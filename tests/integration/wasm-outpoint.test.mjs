import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { electrumEvidence } from "../helpers/browser-chain.mjs";
import { scanFixture } from "../helpers/outpoint-scan.mjs";
const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");
test("retired whole-block WASM APIs reject legacy regtest evidence", () => {
  const f = scanFixture();
  assert.equal(wasm.BrowserOutpointScan.prototype.advance, undefined);
  assert.equal(wasm.BrowserFundingReview.prototype.add_input, undefined);
  assert.equal(wasm.BrowserFundingReview.prototype.add_first_funding, undefined);
  const shell = new wasm.BrowserOutpointScan(
    JSON.stringify(f.profile), JSON.stringify(f.proof), f.now, "30", JSON.stringify(f.request));
  assert.throws(() => shell.finish(f.now));
  assert.throws(() => wasm.verify_browser_chain(JSON.stringify(f.profile), JSON.stringify(f.proof), f.now, "30"),
    /Electrum chain positions required/);
});

const script_pubkey = "0014" + "11".repeat(20);
function indexed(f, spendHeight) {
  const { txid, vout, creation_height } = f.request;
  const scope = { txid, expected_tip_hash: f.hashes[4] };
  const evidence = electrumEvidence(f.proof.headers, f.now, [2, ...(spendHeight ? [spendHeight] : [])]);
  const outpoint = f.indexedEnvelope({ ...scope, op: "electrum_outpoint", vout, script_pubkey }).result;
  const creation = f.indexedEnvelope({ ...scope, op: "electrum_transaction", height: creation_height }).result;
  return { evidence, request: { txid, vout, creation_height, script_pubkey, outpoint }, creation };
}
function start(f, evidence, request) {
  return wasm.BrowserOutpointScan.from_electrum_unspent(
    JSON.stringify(f.profile), JSON.stringify(evidence), f.now, "30", JSON.stringify(request));
}
test("WASM binds an Electrum unspent output to its transaction, profile and current position", () => {
  const f = scanFixture(), { evidence, request } = indexed(f), scan = start(f, evidence, request);
  try {
    const result = JSON.parse(scan.finish(f.now));
    assert.equal(result.txid, f.request.txid); assert.equal(result.vout, "0");
    assert.equal(result.amount_sat, "1000"); assert.equal(result.confirmations, "3");
    assert.equal(result.chain_status, "no_confirmed_spend"); assert.equal(result.mempool_status, "unknown");
    assert.equal(result.tip_hash, f.hashes[4]); assert.equal(result.funds_authorized, false);
    assert.equal(result.creation_block_hash, f.hashes[2]); assert.equal(result.is_coinbase, false);
    assert.throws(() => scan.finish(String(BigInt(f.now) + 31n)));
    assert.throws(() => scan.finish("01"));
  } finally { scan.free(); }
});
test("WASM binds same-position and later confirmed spends and refuses spent risk inputs", () => {
  for (const at of [2, 3, 4]) {
    const f = scanFixture(at), { evidence, request, creation } = indexed(f, at);
    const { txid, vout, outpoint } = request;
    assert.throws(() => start(f, evidence, request));
    const verify = report => JSON.parse(wasm.verify_browser_electrum_outpoint(
      JSON.stringify(f.profile), JSON.stringify(evidence), f.now, "30",
      JSON.stringify({ txid, vout, height: request.creation_height, creation, outpoint: report })));
    const result = verify(outpoint);
    assert.equal(result.chain_status, "spent"); assert.equal(result.spend.txid, f.spend_txid);
    assert.equal(result.spend.height, String(at)); assert.equal(result.spend.block_hash, f.hashes[at]);
    assert.equal(result.funds_authorized, false);
    assert.throws(() => verify({ ...outpoint, available: true }));
    assert.throws(() => verify({ ...outpoint, spender: { ...outpoint.spender, txid } }));
  }
});
test("WASM rejects a foreign, malformed or stale indexed output", () => {
  const f = scanFixture(), { evidence, request } = indexed(f);
  for (const edit of [
    v => v.vout = "1",
    v => v.vout = "4294967296",
    v => v.txid = "22".repeat(32),
    v => v.creation_height = "1",
    v => v.script_pubkey = "0014" + "22".repeat(20),
    v => v.utxo = true,
    v => v.outpoint.funding.location.block_hash = "22".repeat(32),
    v => v.outpoint.funding.tx_hex += "00",
    v => v.outpoint.available = false,
    v => v.outpoint.tip.hash = "22".repeat(32),
  ]) {
    const changed = structuredClone(request); edit(changed);
    assert.throws(() => start(f, evidence, changed));
  }
  assert.throws(() => start({ ...f, profile: { ...f.profile, network: "main" } }, evidence, request));
  assert.throws(() => start(f, { ...evidence, observed_at_utc: String(BigInt(f.now) - 31n) }, request));
});
