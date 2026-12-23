import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import canonicalize from "canonicalize";
import { electrumEvidence, indexedTransaction } from "../helpers/browser-chain.mjs";
const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");
test("retired block-based transaction and isolation exports are absent from WASM", () => {
  assert.equal(wasm.verify_browser_transaction, undefined);
  assert.equal(wasm.verify_browser_isolated_input, undefined);
});
const sha = (b) => createHash("sha256").update(b).digest();
const double = (b) => sha(sha(b));
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const genesis = Buffer.from(`01000000${"00".repeat(32)}3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000`, "hex");
const hash = (b) => Buffer.from(double(b)).reverse().toString("hex");
const start = genesis.readUInt32LE(68);
const now = start + 10000;
function mine(previous, merkle, time) {
  const h = Buffer.concat([u32(4), double(previous), merkle, u32(time), u32(0x207fffff), u32(0)]);
  for (let n = 0; ; n++) {
    h.writeUInt32LE(n, 76);
    if (BigInt(`0x${hash(h)}`) <= (0x7fffffn << 232n)) return h;
  }
}
function coinbase(height) {
  return Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(32), u32(0xffffffff), Buffer.from([2, 1, height]), u32(0xffffffff), Buffer.from([1]), u64(5000000000), Buffer.from([1, 0x51]), u32(0)]);
}
const transaction = Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(32, 7), u32(0), Buffer.from([0]), u32(0xfffffffd), Buffer.from([1]), u64(1000), Buffer.from([22]), Buffer.from(`0014${"11".repeat(20)}`, "hex"), u32(0)]);
const headers = [genesis]; const blocks = [];
for (let height = 1; height <= 4; height++) {
  const cb = coinbase(height); const txs = height === 2 ? [cb, transaction] : [cb];
  const merkle = txs.length === 1 ? double(cb) : double(Buffer.concat(txs.map(double)));
  const h = mine(headers.at(-1), merkle, start + height * 600); headers.push(h);
  blocks.push(Buffer.concat([h, Buffer.from([txs.length]), ...txs]));
}
function profile(chain = "bitcoin") {
  return { profile_version: "1", chain, network: "regtest", runtime_enabled: true,
    identity: { genesis_hash: hash(genesis), anchor_height: "1", anchor_hash: hash(headers[1]) },
    decimals: "8", max_money: "2100000000000000", capabilities: ["bip113", "bip34", "cltv", "p2wpkh", "p2wsh", "sha256"] };
}
const proof = { headers: headers.map((h) => h.toString("hex")), observed_at_utc: String(now) };
const fixture = { profile: profile(), proof, now: String(now), max_age: "30", transaction: transaction.toString("hex"), block: blocks[1].toString("hex"), height: "2" };
mkdirSync("target/phase7-browser-proof-fixtures", { recursive: true });
writeFileSync("target/phase7-browser-proof-fixtures/proof.json", JSON.stringify(fixture));
function chain(p = profile(), evidence = indexed, time = String(now), age = "30") {
  return JSON.parse(wasm.verify_browser_chain(JSON.stringify(p), JSON.stringify(evidence), time, age));
}
const indexed = electrumEvidence(proof.headers, String(now), [2]);
function inclusion(report, height = "2") {
  return JSON.parse(wasm.verify_browser_electrum_transaction(JSON.stringify(profile()), JSON.stringify(indexed),
    JSON.stringify(report), hash(transaction), height, String(now), "30"));
}
test("browser chain exports are present in compiled wasm", () => {
  assert.equal(typeof wasm.verify_browser_chain, "function");
  assert.equal(typeof wasm.verify_browser_electrum_transaction, "function");
});
test("indexed Electrum tips bind profile identity, MTP and work for both assets", () => {
  for (const name of ["bitcoin", "purity"]) {
    const p = profile(name); const result = chain(p);
    const tag = sha(Buffer.from("Purity/ChainProfile/v1"));
    assert.equal(result.profile, sha(Buffer.concat([tag, tag, Buffer.from(canonicalize(p))])).toString("hex"));
    assert.equal(result.chain, name); assert.equal(result.network, "regtest");
    assert.equal(result.source, "electrum");
    assert.equal(result.tip_hash, hash(headers[4])); assert.equal(result.height, "4");
    assert.equal(result.mtp, String(start + 1200)); assert.equal(result.chainwork, "0".repeat(63) + "a");
    assert.equal(result.funds_authorized, false);
  }
});
test("reject raw header sequences and mismatched Electrum anchors and tips", () => {
  assert.throws(() => chain(profile(), proof), /Electrum chain positions required/);
  assert.throws(() => chain(profile(), { ...indexed, headers: proof.headers }));
  const p = profile(); p.identity.anchor_hash = "22".repeat(32); assert.throws(() => chain(p));
  const absent = profile(); absent.identity.anchor_height = "10"; assert.throws(() => chain(absent));
  for (const edit of [
    v => v.electrum.tip.hash = "22".repeat(32),
    v => v.electrum.positions.splice(0, 1),
    v => v.electrum.positions.push(v.electrum.positions.at(-1)),
  ]) {
    const q = structuredClone(indexed); edit(q); assert.throws(() => chain(profile(), q));
  }
});
test("observation freshness and future timestamps use local canonical UTC", () => {
  assert.throws(() => chain(profile(), indexed, String(now - 1)));
  assert.throws(() => chain(profile(), indexed, String(now + 31)));
  assert.throws(() => chain(profile(), indexed, "01")); assert.throws(() => chain(profile(), indexed, String(now), "0"));
  const q = structuredClone(indexed); q.observed_at_utc = String(now + 1);
  assert.throws(() => chain(profile(), q));
  assert.equal(chain(profile(), indexed, String(now + 30)).height, "4");
});
test("strict proof schema, bounds and regtest-only profile", () => {
  for (const p of [{ ...profile(), network: "main" }, { ...profile(), runtime_enabled: false }]) assert.throws(() => chain(p));
  for (const q of [{ ...indexed, unspent: true }, { ...indexed, observed_at_utc: "01" }, { ...indexed, electrum: undefined }]) assert.throws(() => chain(profile(), q));
  assert.throws(() => wasm.verify_browser_chain(JSON.stringify(profile()), `{"headers":[],"headers":[],"observed_at_utc":"${now}"}`, String(now), "30"));
  const q = structuredClone(indexed);
  q.electrum.positions = Array(129).fill(indexed.electrum.positions[0]);
  assert.throws(() => chain(profile(), q));
});
test("Electrum inclusion binds transaction bytes, outputs, confirmed depth and work", () => {
  const report = { format: "regtest-electrum-transaction-v1", tip: indexed.electrum.tip,
    transaction: indexedTransaction(indexed, "2", fixture.transaction) };
  const result = inclusion(report);
  assert.equal(result.txid, hash(transaction)); assert.equal(result.block_hash, hash(headers[2]));
  assert.equal(result.height, "2"); assert.equal(result.confirmations, "3");
  assert.equal(result.chainwork_delta, "0".repeat(63) + "6");
  assert.deepEqual(result.outputs, [{ vout: "0", amount_sat: "1000", script_pubkey: `0014${"11".repeat(20)}` }]);
  assert.equal(result.utxo_status, "unknown"); assert.equal(result.funds_authorized, false);
  for (const height of ["1", "5", "02"]) assert.throws(() => inclusion(report, height));
  for (const change of [
    v => v.transaction.tx_hex += "00",
    v => v.transaction.location.confirmations = "2",
    v => v.transaction.location.block_hash = hash(headers[1]),
    v => v.transaction.txid = "11".repeat(32),
    v => v.block = fixture.block,
  ]) {
    const bad = structuredClone(report); change(bad);
    assert.throws(() => inclusion(bad));
  }
});
test("Electrum report binds exact witness bytes to the asserted witness identity", () => {
  const spend = Buffer.concat([transaction.subarray(0, 4), Buffer.from([0, 1]), transaction.subarray(4, -4),
    Buffer.from([1, 32]), Buffer.alloc(32, 42), transaction.subarray(-4)]);
  const reported = indexedTransaction(indexed, "2", spend.toString("hex"), hash(transaction));
  const report = { format: "regtest-electrum-transaction-v1", tip: indexed.electrum.tip, transaction: reported };
  assert.equal(inclusion(report).txid, hash(transaction));
  const wrongSpend = Buffer.from(spend); wrongSpend[wrongSpend.length - 5] ^= 1;
  for (const bytes of [fixture.transaction, wrongSpend.toString("hex")]) {
    assert.throws(() => inclusion({ ...report, transaction: { ...reported, tx_hex: bytes } }));
  }
});
