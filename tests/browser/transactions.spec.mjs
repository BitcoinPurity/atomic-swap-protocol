import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
const events = JSON.parse(readFileSync("test-vectors/events.json")).map((v) => v.event);
const event = (kind) => events.find((v) => v.message_type === kind);
const order = event("ORDER"), take = event("TAKE"), accept = event("ACCEPT");
const scalar = (n) => { const b = Buffer.alloc(32); b[31] = n; return b; };
const script = (n) => `0014${createHash("ripemd160").update(createHash("sha256").update(secp256k1.getPublicKey(scalar(n), true)).digest()).digest("hex")}`;
const context = { order, take, accept, now_utc: "1800000001", asset_limits: {
  base_asset_profile: order.payload.context.base_asset_profile, quote_asset_profile: order.payload.context.quote_asset_profile,
  base_chain_profile: order.payload.context.base_chain_profile, quote_chain_profile: order.payload.context.quote_chain_profile,
  base_decimals: "8", quote_decimals: "8", base_max_money: "2100000000000000", quote_max_money: "2100000000000000", base_dust: "546", quote_dust: "546",
} };
const funding = { leg: "first", inputs: [{ txid: "42".repeat(32), vout: "1", amount: String(BigInt(accept.payload.settlement.first.amount) + 101000n), script_pubkey: script(10) }], change_script: script(14), fee_sat: "1000", local_fee_cap: "1000", local_cpfp_reserve: "12000", initiator_ready: events.find((e) => e.payload.sender_role === "Initiator"), participant_ready: events.find((e) => e.payload.sender_role === "Participant") };
test("browser WASM builds and signs secret-free funding/refund templates without a wallet bridge", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async ({ context, funding, inputKey, changeKey, refundKey }) => {
    const wasm = await import("/wasm/purity_wasm.js"); await wasm.default();
    const ctx = JSON.stringify(context), request = JSON.stringify(funding);
    const built = JSON.parse(wasm.build_swap_funding(ctx, request));
    const signed = JSON.parse(wasm.sign_swap_funding(ctx, request, built.unsigned_tx_hex, JSON.stringify([inputKey]), changeKey));
    const late = JSON.stringify({ ...context, now_utc: "1800010000" });
    const refundRequest = JSON.stringify({ leg: "first", branch: "refund", funding_txid: built.txid, funding_vout: "0", fee_sat: "1000", local_fee_cap: "1000", local_min_net_amount: "90000" });
    const refund = JSON.parse(wasm.build_swap_spend(late, refundRequest));
    const refundSignature = JSON.parse(wasm.sign_swap_spend(late, refundRequest, refund.unsigned_tx_hex, refundKey));
    let expiredFundingRejected = false, populatedRequestRejected = false;
    try { wasm.build_swap_funding(late, request); } catch { expiredFundingRejected = true; }
    try { wasm.build_swap_spend(late, JSON.stringify({ ...JSON.parse(refundRequest), secret: "forbidden-preimage-field" })); } catch { populatedRequestRejected = true; }
    return { fundingSignatureCount: signed.signatures.length, fundingTxidMatches: signed.txid === built.txid, change: built.change_amount, refundTxidMatches: refundSignature.txid === refund.txid, sighashAll: refundSignature.signature_hex.endsWith("01"), noSendableWitness: !Object.hasOwn(signed, "signed_tx_hex") && !Object.hasOwn(refundSignature, "signed_tx_hex"), expiredFundingRejected, populatedRequestRejected };
  }, { context, funding, inputKey: scalar(10).toString("hex"), changeKey: scalar(14).toString("hex"), refundKey: scalar(12).toString("hex") });
  expect(result).toEqual({ fundingSignatureCount: 1, fundingTxidMatches: true, change: "100000", refundTxidMatches: true, sighashAll: true, noSendableWitness: true, expiredFundingRejected: true, populatedRequestRejected: true });
});
test("browser verifies externally signed HTLC templates without receiving a key or preimage",async({page})=>{
  await page.goto('/');
  for(const [leg,branch] of [['first','refund'],['second','redeem']]){
    const request={leg,branch,funding_txid:'44'.repeat(32),funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'};
    const built=await page.evaluate(async({context,request})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
      return JSON.parse(wasm.build_swap_spend(JSON.stringify(context),JSON.stringify(request)));
    },{context,request});
    const n=Array.from({length:40},(_,i)=>i+1).find(n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex')===built.signing_pubkey);
    expect(n).toBeTruthy();
    const signature=Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
    const checked=await page.evaluate(async({context,request,built,signature})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
      const check=sig=>JSON.parse(wasm.verify_swap_spend_signature(JSON.stringify(context),JSON.stringify(request),built.unsigned_tx_hex,sig));
      const verified=check(signature);let nonAll=false,wrongTemplate=false,secretField=false;
      try{check(signature.slice(0,-2)+'02');}catch{nonAll=true;}
      try{wasm.verify_swap_spend_signature(JSON.stringify(context),JSON.stringify(request),'01'+built.unsigned_tx_hex.slice(2),signature);}catch{wrongTemplate=true;}
      try{wasm.verify_swap_spend_signature(JSON.stringify(context),JSON.stringify({...request,secret_hex:'forbidden'}),built.unsigned_tx_hex,signature);}catch{secretField=true;}
      return {verified,nonAll,wrongTemplate,secretField};
    },{context,request,built,signature});
    expect(checked.nonAll&&checked.wrongTemplate&&checked.secretField).toBe(true);
    expect(checked.verified.signature_hex).toBe(signature);expect(checked.verified.sighash).toBe(built.sighash);expect(checked.verified.unsigned_tx_hex).toBe(built.unsigned_tx_hex);
    expect(checked.verified.funds_authorized).toBe(false);expect(checked.verified.broadcast_authorized).toBe(false);expect(checked.verified.secret_exposure_authorized).toBe(false);
    for(const field of ['secret','secret_hex','signed_tx_hex','wtxid'])expect(Object.hasOwn(checked.verified,field)).toBe(false);
  }
});
