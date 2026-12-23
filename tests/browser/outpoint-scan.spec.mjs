import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { config, electrumEvidence, hash, indexedTransaction } from "../helpers/browser-chain.mjs";
import { scanFixture } from "../helpers/outpoint-scan.mjs";
const fixtures = [scanFixture(), scanFixture(4)], servers = [], endpoints = [], calls = [];
let broken = false;
test.beforeAll(async ({}, testInfo) => {
  const origin=new URL(testInfo.project.use.baseURL).origin;
  for (const [i, f] of fixtures.entries()) {
    const server = createServer(async (req, res) => {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-headers", "content-type");
      res.setHeader("access-control-allow-methods", "POST, OPTIONS");
      if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
      let raw = ""; for await (const chunk of req) raw += chunk;
      const query = JSON.parse(raw), value = f.indexedEnvelope(query);
      calls.push({ i, query, cookie: req.headers.cookie, authorization: req.headers.authorization });
      if (broken && query.op === "electrum_outpoint") value.result.funding.location.block_hash=f.hashes[3];
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify(value));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server); endpoints.push(`http://127.0.0.1:${server.address().port}/v1/query`);
  }
});
test.afterAll(async () => { for (const server of servers) await new Promise((resolve) => server.close(resolve)); });
test("browser reads indexed output and spend facts through two Electrum gateways", async ({ page }) => {
  await page.goto("/");
  const proof = await page.evaluate(async ({ endpoints, options, now, txid }) => {
    const wasm = await import("/wasm/purity_wasm.js"); await wasm.default();
    const { BrowserChainBackend } = await import("/dist/chain-backend.js");
    const proofs = [];
    for (const endpoint of endpoints) {
      const reader = new BrowserChainBackend({ ...options, endpoint }, wasm, undefined, () => now);
      const tip = await reader.getVerifiedSnapshot(), outpoint = await reader.scanConfirmedOutpoint(tip, txid, "0", "2");
      proofs.push(outpoint);
    }
    return proofs;
  }, { endpoints, options: config(), now: fixtures[0].now, txid: fixtures[0].request.txid });
  expect(proof.map((p) => p.chain_status)).toEqual(["no_confirmed_spend", "spent"]);
  expect(proof[1].spend.txid).toBe(fixtures[1].spend_txid);
  for (const [i, p] of proof.entries()) {
    expect(p.tip_hash).toBe(fixtures[i].hashes[4]); expect(p.mempool_status).toBe("unknown"); expect(p.funds_authorized).toBe(false);
    expect(calls.filter((c) => c.i === i && c.query.op === "electrum_outpoint")).toHaveLength(1);
    expect(calls.some((c) => c.i === i && ["header", "block"].includes(c.query.op))).toBe(false);
  }
  expect(calls.every((c) => !c.cookie && !c.authorization)).toBe(true);
  broken = true;
  const rejected = await page.evaluate(async ({ endpoint, options, now, txid }) => {
    const wasm = await import("/wasm/purity_wasm.js");
    const { BrowserChainBackend } = await import("/dist/chain-backend.js");
    const reader = new BrowserChainBackend({ ...options, endpoint }, wasm, undefined, () => now), tip = await reader.getVerifiedSnapshot();
    try { await reader.scanConfirmedOutpoint(tip, txid, "0", "2"); return false; } catch { return true; }
  }, { endpoint: endpoints[0], options: config(), now: fixtures[0].now, txid: fixtures[0].request.txid });
  expect(rejected).toBe(true);
});
test("browser refuses stripped bytes for the Electrum witness identity", async ({ page }) => {
  const { readFileSync } = await import("node:fs");
  const f = JSON.parse(readFileSync("test-vectors/browser-witness.json"));
  const evidence = electrumEvidence(f.proof.headers, f.now, [Number(f.height)]);
  const transaction = indexedTransaction(evidence, f.height, f.transaction, hash(f.stripped_transaction));
  const report = { format: "regtest-electrum-transaction-v1", tip: evidence.electrum.tip, transaction };
  await page.goto("/");
  const result = await page.evaluate(async (f) => {
    const wasm = await import("/wasm/purity_wasm.js"); await wasm.default();
    const verify = tx_hex => wasm.verify_browser_electrum_transaction(JSON.stringify(f.profile), JSON.stringify(f.evidence),
      JSON.stringify({ ...f.report, transaction: { ...f.report.transaction, tx_hex } }), f.report.transaction.txid, f.height, f.now, f.max_age);
    const good = JSON.parse(verify(f.transaction));
    let strippedRejected = false;
    try { verify(f.stripped_transaction); } catch { strippedRejected = true; }
    return { strippedRejected, authority: good.funds_authorized, depth: good.confirmations };
  }, { ...f, evidence, report });
  expect(result).toEqual({ strippedRejected: true, authority: false, depth: "3" });
});
