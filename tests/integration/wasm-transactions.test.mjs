import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import canonicalize from "canonicalize";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
const require = createRequire(import.meta.url);
const wasm = require("../../target/wasm-node/purity_wasm.js");
const root = resolve("target/phase7-wasm-money-fixtures"); mkdirSync(root, { recursive: true });
const cases = [];
const scalar = (n) => { const b = Buffer.alloc(32); b[31] = n; return b; };
const pubkey = (n) => Buffer.from(secp256k1.getPublicKey(scalar(n), true)).toString("hex");
const sha = (b) => createHash("sha256").update(b).digest();
const double = (b) => sha(sha(b));
const p2wpkh = (n) => `0014${createHash("ripemd160").update(sha(Buffer.from(pubkey(n), "hex"))).digest("hex")}`;
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(Number(n)); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const variable = (b) => { assert.ok(b.length < 253); return Buffer.concat([Buffer.from([b.length]), b]); };
function script(leg, hash) {
  let n = BigInt(leg.refund_locktime); const bytes = [];
  while (n) { bytes.push(Number(n & 255n)); n >>= 8n; }
  if (bytes.at(-1) & 128) bytes.push(0);
  return Buffer.from(`6382012088a820${hash}8821${leg.redeem_pubkey}ac67${Buffer.from([bytes.length, ...bytes]).toString("hex")}b17521${leg.refund_pubkey}ac68`, "hex");
}
function tx(inputs, outputs, locktime = 0, version = 2) {
  const outpoints = inputs.map((i) => Buffer.concat([Buffer.from(i.txid, "hex").reverse(), u32(i.vout)]));
  const sequences = inputs.map((i) => u32(i.sequence ?? 0xfffffffd));
  const outs = outputs.map((o) => Buffer.concat([u64(o.amount), variable(Buffer.from(o.script, "hex"))]));
  const raw = Buffer.concat([u32(version), Buffer.from([inputs.length]), ...inputs.map((i, k) => Buffer.concat([outpoints[k], variable(Buffer.from(i.script_sig ?? "", "hex")), sequences[k]])), Buffer.from([outputs.length]), ...outs, u32(locktime)]);
  return {
    hex: raw.toString("hex"), txid: Buffer.from(double(raw)).reverse().toString("hex"),
    sighash(index, code, amount) { return double(Buffer.concat([u32(version), double(Buffer.concat(outpoints)), double(Buffer.concat(sequences)), outpoints[index], variable(code), u64(amount), sequences[index], double(Buffer.concat(outs)), u32(locktime), u32(1)])); },
  };
}
function withWitness(rawHex, witnesses) {
  const raw = Buffer.from(rawHex, "hex");
  return Buffer.concat([raw.subarray(0, 4), Buffer.from([0, 1]), raw.subarray(4, -4), ...witnesses.map((items) => Buffer.concat([Buffer.from([items.length]), ...items.map(variable)])), raw.subarray(-4)]).toString("hex");
}
function signed(event, change, n) {
  const { event_id, signature, ...body } = structuredClone(event); change(body);
  const prefix = sha(Buffer.from(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`));
  const id = sha(Buffer.concat([prefix, prefix, Buffer.from(canonicalize(body))]));
  return { ...body, event_id: id.toString("hex"), signature: Buffer.from(schnorr.sign(id, scalar(n), Buffer.alloc(32))).toString("hex") };
}
for (const side of ["SELL", "BUY"]) for (const initiator of ["maker", "taker"]) {
  const dir = mkdtempSync(join(root, `${side}-${initiator}-`));
  const generated = spawnSync(process.execPath, ["tools/generate_vectors.mjs"], { env: { ...process.env, PURITY_VECTOR_OUTPUT_DIR: dir, PURITY_REGTEST_BUY_ORDER: side === "BUY" ? "1" : "0", PURITY_REGTEST_REVERSE_LEGS: initiator === "taker" ? "1" : "0" }, encoding: "utf8" });
  assert.equal(generated.status, 0, "public transaction fixture generation");
  const events = JSON.parse(readFileSync(join(dir, "events.json"))).map((v) => v.event);
  const event = (type) => events.find((e) => e.message_type === type);
  const order = event("ORDER"), take = event("TAKE"), accept = event("ACCEPT");
  const context = { order, take, accept, now_utc: "1800000001", asset_limits: {
    base_asset_profile: order.payload.context.base_asset_profile, quote_asset_profile: order.payload.context.quote_asset_profile,
    base_chain_profile: order.payload.context.base_chain_profile, quote_chain_profile: order.payload.context.quote_chain_profile,
    base_decimals: "8", quote_decimals: "8", base_max_money: "2100000000000000", quote_max_money: "2100000000000000", base_dust: "546", quote_dust: "546",
  } };
  const readies = events.filter((e) => e.message_type === "READY");
  assert.equal(readies.length, 2);
  cases.push({ context, initiatorReady: readies.find((e) => e.payload.sender_role === "Initiator"), participantReady: readies.find((e) => e.payload.sender_role === "Participant") });
}
function funding(c, leg = "first") {
  return { leg, inputs: [{ txid: "42".repeat(32), vout: "1", amount: c.context.accept.payload.settlement[leg].amount, script_pubkey: p2wpkh(10) }, { txid: "43".repeat(32), vout: "2", amount: "101000", script_pubkey: p2wpkh(13) }], change_script: p2wpkh(14), fee_sat: "1000", local_fee_cap: "1000", local_cpfp_reserve: "12000", initiator_ready: c.initiatorReady, participant_ready: c.participantReady };
}
const spend = (leg, branch) => ({ leg, branch, funding_txid: "44".repeat(32), funding_vout: "0", fee_sat: "1000", local_fee_cap: "1000", local_min_net_amount: "90000" });
function invoke(name, context, request, ...args) {
  assert.equal(typeof wasm[name], "function", `${name} export`);
  return JSON.parse(wasm[name](JSON.stringify(context), JSON.stringify(request), ...args));
}
function checkSignature(signature, hash, pub) {
  const encoded = Buffer.from(signature, "hex"); assert.equal(encoded.at(-1), 1);
  const parsed = secp256k1.Signature.fromBytes(encoded.subarray(0, -1), "der");
  assert.ok(parsed.s <= secp256k1.Point.Fn.ORDER / 2n);
  assert.ok(secp256k1.verify(parsed.toBytes(), hash, Buffer.from(pub, "hex"), { prehash: false, lowS: true }));
}
test("WASM funding reconstructs exact two-input SegWit/CPFP templates for both legs and all four role configurations", () => {
  for (const c of cases) for (const leg of ["first", "second"]) {
    const terms = c.context.accept.payload.settlement, r = funding(c, leg);
    const htlc = script(terms[leg], terms.secret_hash);
    const expected = tx(r.inputs, [{ amount: terms[leg].amount, script: `0020${sha(htlc).toString("hex")}` }, { amount: "100000", script: r.change_script }]);
    const actual = invoke("build_swap_funding", c.context, r);
    assert.equal(actual.unsigned_tx_hex, expected.hex); assert.equal(actual.txid, expected.txid);
    assert.equal(actual.htlc_vout, "0"); assert.equal(actual.change_amount, "100000"); assert.equal(actual.fee_sat, "1000");
    assert.equal(actual.trade_id, terms.trade_id); assert.equal(actual.agreement_id, c.context.accept.payload.agreement_id);
    assert.equal(actual.chain_profile, terms[leg].chain_profile);
    assert.equal(actual.leg, leg); assert.equal(Object.hasOwn(actual, "funding_authorized"), false);
  }
});
test("WASM funding signatures independently verify BIP143/SIGHASH_ALL/low-S and input/change ownership", () => {
  for (const c of cases) for (const leg of ["first", "second"]) {
    const terms = c.context.accept.payload.settlement, r = funding(c, leg);
    const built = invoke("build_swap_funding", c.context, r);
    const signed = invoke("sign_swap_funding", c.context, r, built.unsigned_tx_hex, JSON.stringify([10, 13].map((n) => scalar(n).toString("hex"))), scalar(14).toString("hex"));
    const expected = tx(r.inputs, [{ amount: terms[leg].amount, script: `0020${sha(script(terms[leg], terms.secret_hash)).toString("hex")}` }, { amount: "100000", script: r.change_script }]);
    assert.equal(signed.txid, built.txid); assert.equal(signed.signatures.length, 2);
    for (let i = 0; i < 2; i++) {
      const pub = pubkey(i ? 13 : 10), code = Buffer.from(`76a914${r.inputs[i].script_pubkey.slice(4)}88ac`, "hex");
      assert.equal(signed.signatures[i].pubkey, pub);
      checkSignature(signed.signatures[i].signature_hex, expected.sighash(i, code, r.inputs[i].amount), pub);
    }
    assert.equal(Object.hasOwn(signed, "signed_tx_hex"), false);
  }
});
test("WASM final funding revalidates all input signatures and reconstructs exact native SegWit bytes for every role/leg",()=>{
  for(const c of cases)for(const leg of ['first','second']){
    const request=funding(c,leg),built=invoke('build_swap_funding',c.context,request);
    const signed=invoke('sign_swap_funding',c.context,request,built.unsigned_tx_hex,JSON.stringify([10,13].map(n=>scalar(n).toString('hex'))),scalar(14).toString('hex'));
    const final=invoke('finalize_swap_funding',c.context,request,built.unsigned_tx_hex,JSON.stringify(signed.signatures),pubkey(14));
    const expected=withWitness(built.unsigned_tx_hex,signed.signatures.map(v=>[Buffer.from(v.signature_hex,'hex'),Buffer.from(v.pubkey,'hex')]));
    assert.equal(final.signed_tx_hex,expected);assert.equal(final.unsigned_tx_hex,built.unsigned_tx_hex);assert.equal(final.txid,built.txid);
    assert.equal(final.wtxid,Buffer.from(double(Buffer.from(expected,'hex'))).reverse().toString('hex'));assert.notEqual(final.wtxid,final.txid);
    assert.equal(final.trade_id,built.trade_id);assert.equal(final.agreement_id,built.agreement_id);assert.equal(final.chain_profile,built.chain_profile);
    assert.equal(final.htlc_vout,'0');assert.equal(final.fee_sat,'1000');assert.equal(final.change_amount,'100000');
    const weight=Buffer.from(expected,'hex').length+3*Buffer.from(built.unsigned_tx_hex,'hex').length;
    assert.equal(final.vsize,String(Math.ceil(weight/4)));assert.equal(final.funds_authorized,false);assert.equal(final.broadcast_authorized,false);
  }
});
test("WASM final funding refuses substituted templates, wrong owners, malformed signatures and high-S/non-ALL data",()=>{
  const c=cases[0],request=funding(c),built=invoke('build_swap_funding',c.context,request);
  const signed=invoke('sign_swap_funding',c.context,request,built.unsigned_tx_hex,JSON.stringify([10,13].map(n=>scalar(n).toString('hex'))),scalar(14).toString('hex'));
  const reject=records=>assert.throws(()=>invoke('finalize_swap_funding',c.context,request,built.unsigned_tx_hex,JSON.stringify(records),pubkey(14)));
  for(const records of [[],signed.signatures.slice(0,1),[...signed.signatures,...signed.signatures], [...signed.signatures].reverse()])reject(records);
  for(const change of [v=>v[0].pubkey=pubkey(15),v=>v[0].signature_hex='00',v=>v[0].signature_hex=v[0].signature_hex.toUpperCase(),v=>v[0].signature_hex=v[0].signature_hex.slice(0,-2)+'02',v=>v[0].extra=true,v=>v[0].secret='07'.repeat(32),v=>v[0].pubkey='04'+'11'.repeat(64)]){
    const records=structuredClone(signed.signatures);change(records);reject(records);
  }
  const high=structuredClone(signed.signatures),sig=secp256k1.Signature.fromBytes(Buffer.from(high[0].signature_hex.slice(0,-2),'hex'),'der');
  high[0].signature_hex=Buffer.from(new secp256k1.Signature(sig.r,secp256k1.Point.Fn.ORDER-sig.s).toBytes('der')).toString('hex')+'01';reject(high);
  for(const raw of ['01'+built.unsigned_tx_hex.slice(2),built.unsigned_tx_hex+'00',withWitness(built.unsigned_tx_hex,[[Buffer.from([0xaa])],[]])])
    assert.throws(()=>invoke('finalize_swap_funding',c.context,request,raw,JSON.stringify(signed.signatures),pubkey(14)));
  assert.throws(()=>invoke('finalize_swap_funding',c.context,request,built.unsigned_tx_hex,JSON.stringify(signed.signatures),pubkey(15)));
  const duplicate=JSON.stringify(signed.signatures).replace('{','{"pubkey":"'+pubkey(10)+'",');
  assert.throws(()=>wasm.finalize_swap_funding(JSON.stringify(c.context),JSON.stringify(request),built.unsigned_tx_hex,duplicate,pubkey(14)));
  assert.throws(()=>invoke('finalize_swap_funding',{...c.context,now_utc:'1800000400'},request,built.unsigned_tx_hex,JSON.stringify(signed.signatures),pubkey(14)));
});
test("WASM funding refuses unsigned-template substitution, legacy inputs, duplicate UTXOs and wrong keys", () => {
  const c = cases[0], r = funding(c), terms = c.context.accept.payload.settlement;
  const outputs = [{ amount: terms.first.amount, script: `0020${sha(script(terms.first, terms.secret_hash)).toString("hex")}` }, { amount: "100000", script: r.change_script }];
  const built = invoke("build_swap_funding", c.context, r), keys = JSON.stringify([10, 13].map((n) => scalar(n).toString("hex")));
  const rejected = [
    tx(r.inputs, outputs, 0, 1).hex, tx(r.inputs, outputs, 1).hex,
    tx(r.inputs.map((v) => ({ ...v, sequence: 0xffffffff })), outputs).hex,
    tx(r.inputs.map((v) => ({ ...v, script_sig: "00" })), outputs).hex,
    tx(r.inputs, [{ ...outputs[0], amount: String(BigInt(outputs[0].amount) - 1n) }, outputs[1]]).hex,
    tx(r.inputs, [outputs[0], { ...outputs[1], script: p2wpkh(15) }]).hex,
    tx(r.inputs, [outputs[0], { ...outputs[1], amount: "99999" }]).hex,
    built.unsigned_tx_hex.toUpperCase(), built.unsigned_tx_hex + "00",
    withWitness(built.unsigned_tx_hex, [[Buffer.from([0xaa])], []]),
  ];
  for (const raw of rejected) assert.throws(() => invoke("sign_swap_funding", c.context, r, raw, keys, scalar(14).toString("hex")));
  for (const change of [
    (x) => x.inputs = [], (x) => x.inputs[1] = structuredClone(x.inputs[0]),
    (x) => x.inputs[0].script_pubkey = "76a914" + "11".repeat(20) + "88ac",
    (x) => x.inputs[0].vout = "4294967296", (x) => x.inputs[0].amount = "18446744073709551616",
    (x) => x.change_script = "0014" + "00".repeat(20), (x) => x.fee_sat = "1001",
    (x) => x.local_cpfp_reserve = "100000", (x) => x.secret = "forbidden-preimage-field",
  ]) {
    const bad = structuredClone(r); change(bad);
    if (bad.change_script?.includes("00".repeat(20))) assert.throws(() => invoke("sign_swap_funding", c.context, bad, built.unsigned_tx_hex, keys, scalar(14).toString("hex")));
    else assert.throws(() => invoke("build_swap_funding", c.context, bad));
  }
  assert.throws(() => invoke("sign_swap_funding", c.context, r, built.unsigned_tx_hex, JSON.stringify([scalar(10).toString("hex")]), scalar(14).toString("hex")));
  assert.throws(() => invoke("sign_swap_funding", c.context, r, built.unsigned_tx_hex, keys, scalar(15).toString("hex")));
});
test("WASM spend construction fixes branch/destination/locktime and leaves every witness absent", () => {
  for (const c of cases) for (const leg of ["first", "second"]) for (const branch of ["redeem", "refund"]) {
    const r = spend(leg, branch), terms = c.context.accept.payload.settlement, l = terms[leg];
    const raw = tx([{ txid: r.funding_txid, vout: r.funding_vout }], [{ amount: String(BigInt(l.amount) - 1000n), script: branch === "refund" ? l.refund_script : l.payout_script }], branch === "refund" ? l.refund_locktime : 0);
    const actual = invoke("build_swap_spend", c.context, r);
    assert.equal(actual.unsigned_tx_hex, raw.hex); assert.equal(actual.txid, raw.txid);
    assert.equal(actual.sighash, raw.sighash(0, script(l, terms.secret_hash), l.amount).toString("hex"));
    assert.equal(actual.signing_pubkey, l[`${branch}_pubkey`]); assert.equal(actual.secret_hash, terms.secret_hash);
    assert.equal(Object.hasOwn(actual, "secret"), false); assert.equal(Object.hasOwn(actual, "broadcast_authorized"), false);
  }
});
test("WASM HTLC signing revalidates the complete secret-free template and independently verified ECDSA", () => {
  for (const c of cases) for (const leg of ["first", "second"]) for (const branch of ["redeem", "refund"]) {
    const r = spend(leg, branch), l = c.context.accept.payload.settlement[leg];
    const key = Array.from({ length: 40 }, (_, i) => i + 1).find((n) => pubkey(n) === l[`${branch}_pubkey`]); assert.ok(key);
    const built = invoke("build_swap_spend", c.context, r);
    const signed = invoke("sign_swap_spend", c.context, r, built.unsigned_tx_hex, scalar(key).toString("hex"));
    checkSignature(signed.signature_hex, Buffer.from(built.sighash, "hex"), built.signing_pubkey);
    assert.equal(signed.txid, built.txid); assert.equal(Object.hasOwn(signed, "signed_tx_hex"), false);
    assert.throws(() => invoke("sign_swap_spend", c.context, r, built.unsigned_tx_hex, scalar(40).toString("hex")));
    const changed = "01" + built.unsigned_tx_hex.slice(2);
    assert.throws(() => invoke("sign_swap_spend", c.context, r, changed, scalar(key).toString("hex")));
    assert.throws(() => invoke("sign_swap_spend", c.context, r, withWitness(built.unsigned_tx_hex, [[Buffer.from([0xaa]), Buffer.alloc(32, 7), Buffer.from([1]), script(l, c.context.accept.payload.settlement.secret_hash)]]), scalar(key).toString("hex")));
    assert.throws(() => invoke("build_swap_spend", c.context, { ...r, destination: l.refund_script }));
    assert.throws(() => invoke("build_swap_spend", c.context, { ...r, secret: "forbidden-preimage-field" }));
    assert.throws(() => invoke("build_swap_spend", c.context, { ...r, fee_sat: "1001" }));
    assert.throws(() => invoke("build_swap_spend", c.context, { ...r, local_min_net_amount: l.amount }));
  }
});
test("WASM external HTLC signature verification binds the secret-free template for all role/leg/branch configurations",()=>{
  assert.equal(typeof wasm.verify_swap_spend_signature,'function');
  for(const c of cases)for(const leg of ['first','second'])for(const branch of ['redeem','refund']){
    const request=spend(leg,branch),built=invoke('build_swap_spend',c.context,request);
    const n=Array.from({length:40},(_,i)=>i+1).find(n=>pubkey(n)===built.signing_pubkey);
    const external=Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
    const verified=invoke('verify_swap_spend_signature',c.context,request,built.unsigned_tx_hex,external);
    assert.equal(verified.signature_hex,external);assert.equal(verified.unsigned_tx_hex,built.unsigned_tx_hex);
    for(const key of ['txid','trade_id','agreement_id','leg','chain_profile','branch','signing_pubkey','sighash','secret_hash'])assert.equal(verified[key],built[key]);
    assert.equal(verified.fee_sat,'1000');assert.equal(verified.funds_authorized,false);assert.equal(verified.broadcast_authorized,false);assert.equal(verified.secret_exposure_authorized,false);
    for(const key of ['secret','secret_hex','signed_tx_hex','wtxid'])assert.equal(Object.hasOwn(verified,key),false);
    checkSignature(verified.signature_hex,Buffer.from(built.sighash,'hex'),built.signing_pubkey);
  }
});
test("WASM external HTLC signatures reject wrong owner/digest, noncanonical DER, high-S, non-ALL and template substitution",()=>{
  assert.equal(typeof wasm.verify_swap_spend_signature,'function');
  const c=cases[0],request=spend('second','redeem'),built=invoke('build_swap_spend',c.context,request);
  const n=Array.from({length:40},(_,i)=>i+1).find(n=>pubkey(n)===built.signing_pubkey);
  const signature=Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
  const reject=(sig,raw=built.unsigned_tx_hex,req=request)=>assert.throws(()=>invoke('verify_swap_spend_signature',c.context,req,raw,sig));
  const parsed=secp256k1.Signature.fromBytes(Buffer.from(signature.slice(0,-2),'hex'),'der');
  for(const sig of ['', '00',signature.toUpperCase(),signature+'00',signature.slice(0,-2)+'02',signature.slice(0,-2)+'81',
    Buffer.from(new secp256k1.Signature(parsed.r,secp256k1.Point.Fn.ORDER-parsed.s).toBytes('der')).toString('hex')+'01',
    Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(40),{prehash:false,format:'der'})).toString('hex')+'01'])reject(sig);
  for(const raw of ['01'+built.unsigned_tx_hex.slice(2),built.unsigned_tx_hex+'00',built.unsigned_tx_hex.toUpperCase(),
    withWitness(built.unsigned_tx_hex,[[Buffer.from(signature,'hex'),Buffer.alloc(32,7),Buffer.from([1]),script(c.context.accept.payload.settlement.second,c.context.accept.payload.settlement.secret_hash)]]),
    invoke('build_swap_spend',c.context,{...request,fee_sat:'999'}).unsigned_tx_hex,
    invoke('build_swap_spend',c.context,{...request,branch:'refund'}).unsigned_tx_hex])reject(signature,raw);
  for(const bad of [{...request,secret_hex:'forbidden'}, {...request,destination:c.context.accept.payload.settlement.second.refund_script}, {...request,local_fee_cap:'999'}])reject(signature,built.unsigned_tx_hex,bad);
  const duplicate=JSON.stringify(request).replace('{','{"fee_sat":"999",');
  assert.throws(()=>wasm.verify_swap_spend_signature(JSON.stringify(c.context),duplicate,built.unsigned_tx_hex,signature));
});
test("WASM external signature verification supports historical refund templates without claiming MTP maturity",()=>{
  assert.equal(typeof wasm.verify_swap_spend_signature,'function');
  const c=cases[0],request=spend('first','refund'),context={...c.context,now_utc:'1800010000'},built=invoke('build_swap_spend',context,request);
  const signature=invoke('sign_swap_spend',context,request,built.unsigned_tx_hex,scalar(12).toString('hex')).signature_hex;
  const checked=invoke('verify_swap_spend_signature',context,request,built.unsigned_tx_hex,signature);
  assert.equal(checked.signature_hex,signature);assert.equal(checked.secret_exposure_authorized,false);assert.equal(Object.hasOwn(checked,'refund_available'),false);
  assert.throws(()=>invoke('verify_swap_spend_signature',{...context,now_utc:'1799999999'},request,built.unsigned_tx_hex,signature));
});
test("WASM recovery accepts an expired but historically valid transcript without renewing funding/READY deadlines", () => {
  const c = structuredClone(cases[0]), late = { ...c.context, now_utc: "1800010000" };
  const r = spend("first", "refund"), built = invoke("build_swap_spend", late, r);
  assert.equal(invoke("sign_swap_spend", late, r, built.unsigned_tx_hex, scalar(12).toString("hex")).txid, built.txid);
  assert.throws(() => invoke("build_swap_funding", late, funding(c)));
  const bad = structuredClone(c.context);
  bad.accept = signed(bad.accept, (b) => { b.created_at = "1800000350"; b.expires_at = "1800001000"; }, 1); bad.now_utc = "1800000400";
  assert.throws(() => invoke("build_swap_spend", bad, r));
  const future = structuredClone(c.context); future.now_utc = "1799999999";
  assert.throws(() => invoke("build_swap_spend", future, r));
  c.initiatorReady = signed(c.initiatorReady, (b) => b.expires_at = "1800001000", 1);
  c.participantReady = signed(c.participantReady, (b) => b.expires_at = "1800001000", 2);
  const expiredTake = { ...c.context, now_utc: "1800000350" };
  assert.ok(invoke("build_swap_funding", expiredTake, funding(c, "second")));
  assert.throws(() => invoke("build_swap_funding", { ...expiredTake, now_utc: "1800000400" }, funding(c, "first")));
});
test("WASM money APIs reject ambiguous JSON, noncanonical integers, unknown profiles and malformed transaction data", () => {
  for (const name of ["build_swap_funding", "sign_swap_funding", "build_swap_spend", "sign_swap_spend"]) assert.equal(typeof wasm[name], "function", `${name} export`);
  const c = cases[0], r = spend("first", "refund");
  for (const name of ["build_swap_funding", "build_swap_spend"]) {
    const req = name === "build_swap_funding" ? funding(c) : r;
    for (const change of [(ctx) => ctx.now_utc = "01800000001", (ctx) => ctx.asset_limits.base_chain_profile = "00".repeat(32), (ctx) => ctx.asset_limits.base_max_money = "1", (ctx) => ctx.extra = true]) {
      const bad = structuredClone(c.context); change(bad); assert.throws(() => invoke(name, bad, req));
    }
    for (const value of [1000, "01000", "18446744073709551616", "0"]) assert.throws(() => invoke(name, c.context, { ...req, fee_sat: value }));
    const duplicate = JSON.stringify(req).replace('{', '{"fee_sat":"1",');
    assert.throws(() => wasm[name](JSON.stringify(c.context), duplicate));
  }
  for (const bad of [{ ...r, branch: "unknown" }, { ...r, leg: "third" }, { ...r, funding_vout: "4294967296" }, { ...r, funding_txid: "not-a-txid" }]) assert.throws(() => invoke("build_swap_spend", c.context, bad));
});
