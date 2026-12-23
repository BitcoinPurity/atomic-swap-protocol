import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { electrumEvidence, indexedTransaction } from "../helpers/browser-chain.mjs";
const fixture = JSON.parse(readFileSync("target/phase7-browser-proof-fixtures/proof.json"));
test("browser WASM binds Electrum confirmation and exact transaction without granting UTXO authority", async ({ page }) => {
  const evidence = electrumEvidence(fixture.proof.headers, fixture.now, [2]);
  const transaction = indexedTransaction(evidence, fixture.height, fixture.transaction);
  const report = { format: "regtest-electrum-transaction-v1", tip: evidence.electrum.tip, transaction };
  await page.goto("/");
  const result = await page.evaluate(async (f) => {
    const wasm = await import("/wasm/purity_wasm.js"); await wasm.default();
    const p = JSON.stringify(f.profile), proof = JSON.stringify(f.evidence);
    const inclusion = height => wasm.verify_browser_electrum_transaction(p, proof, JSON.stringify(f.report), f.report.transaction.txid, height, f.now, f.max_age);
    const tip = JSON.parse(wasm.verify_browser_chain(p, proof, f.now, f.max_age));
    const tx = JSON.parse(inclusion(f.height));
    const rejects = [];
    const changedAnchor = structuredClone(f.profile); changedAnchor.identity.anchor_hash = "22".repeat(32);
    for (const call of [
      () => wasm.verify_browser_chain(JSON.stringify(changedAnchor), proof, f.now, f.max_age),
      () => wasm.verify_browser_chain(p, proof, String(BigInt(f.now) + 31n), f.max_age),
      () => wasm.verify_browser_chain(p, JSON.stringify({ ...f.evidence, unspent: true }), f.now, f.max_age),
      () => inclusion("1"),
    ]) { try { call(); rejects.push(false); } catch { rejects.push(true); } }
    return { source: tip.source, height: tip.height, confirmations: tx.confirmations,
      amount: tx.outputs[0].amount_sat, utxo: tx.utxo_status, funds: [tip.funds_authorized, tx.funds_authorized], rejects };
  }, { ...fixture, evidence, report });
  expect(result).toEqual({ source: "electrum", height: "4", confirmations: "3", amount: "1000", utxo: "unknown", funds: [false, false], rejects: [true, true, true, true] });
});
