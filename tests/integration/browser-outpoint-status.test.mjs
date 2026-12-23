import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BrowserChainBackend } from "../../web/dist/chain-backend.js";
import { config, envelope, fixture, hash, hashes, txid } from "../helpers/browser-chain.mjs";

const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");
const inputTxid = "07".repeat(32);
test("WASM binds distinct witness IDs and rejects noncanonical or impossible mempool inputs", () => {
  assert.equal(typeof wasm.verify_browser_spender, "function");
  const witnessed = fixture.transaction.slice(0, 8) + "0001" + fixture.transaction.slice(8, -8) + "010101" + fixture.transaction.slice(-8);
  const wtxid = hash(witnessed);
  assert.notEqual(wtxid, txid);
  assert.equal(wasm.verify_browser_spender(witnessed, txid, wtxid, inputTxid, "0"), true);
  assert.throws(() => wasm.verify_browser_spender(witnessed, wtxid, wtxid, inputTxid, "0"));
  assert.throws(() => wasm.verify_browser_spender(witnessed, txid, txid, inputTxid, "0"));
  const duplicate = fixture.transaction.slice(0, 8) + "02" + fixture.transaction.slice(10, 92).repeat(2) + fixture.transaction.slice(92);
  assert.throws(() => wasm.verify_browser_spender(duplicate, hash(duplicate), hash(duplicate), inputTxid, "0"));
  const coinbase = "0200000001" + "00".repeat(32) + "ffffffff020102ffffffff0100f2052a01000000015100000000";
  assert.throws(() => wasm.verify_browser_spender(coinbase, hash(coinbase), hash(coinbase), "00".repeat(32), "4294967295"));
  for (const raw of [fixture.transaction + "00", fixture.transaction.toUpperCase(), "00".repeat(400001),
    fixture.transaction.slice(0, 8) + "fd0100" + fixture.transaction.slice(10)]) {
    assert.throws(() => wasm.verify_browser_spender(raw, txid, txid, inputTxid, "0"));
  }
  for (const vout of ["00", "4294967296"]) assert.throws(() => wasm.verify_browser_spender(fixture.transaction, txid, txid, inputTxid, vout));
});
