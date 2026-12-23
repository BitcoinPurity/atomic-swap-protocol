import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { config, indexedEnvelope, fixture, hashes, txid } from "../helpers/browser-chain.mjs";
let servers = [], endpoints = [], calls = [], broken = false, origin;
test.beforeAll(async ({}, testInfo) => {
  origin = new URL(testInfo.project.use.baseURL).origin;
  for (let i = 0; i < 2; i++) {
    const server = createServer(async (req, res) => {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-methods", "POST, OPTIONS"); res.setHeader("access-control-allow-headers", "content-type");
      if (req.method === "OPTIONS") { calls.push({ i, preflight: true, origin: req.headers.origin }); res.writeHead(204); res.end(); return; }
      let raw = ""; for await (const part of req) raw += part;
      const body = JSON.parse(raw); calls.push({ i, body, origin: req.headers.origin, cookie: req.headers.cookie, authorization: req.headers.authorization, referrer: req.headers.referer });
      const value = indexedEnvelope(body);
      if (broken && body.op === "electrum_positions") value.result.positions[0].block_hash = hashes[3];
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify(value));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); servers.push(server);
    endpoints.push(`http://127.0.0.1:${server.address().port}/v1/query`);
  }
});
test.afterAll(async () => { for (const server of servers) await new Promise((resolve) => server.close(resolve)); });
test("browser reads two replaceable Electrum gateways and refuses a mismatched indexed position", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async ({ endpoints, config, now, txid }) => {
    const wasm = await import("/wasm/purity_wasm.js"); await wasm.default();
    const { BrowserChainBackend } = await import("/dist/chain-backend.js");
    const proofs = [];
    for (const endpoint of endpoints) {
      const b = new BrowserChainBackend({ ...config, endpoint }, wasm, undefined, () => now);
      const snapshot = await b.getVerifiedSnapshot(); const tx = await b.getConfirmedTransaction(snapshot, txid, "2");
      const next = await b.getVerifiedSnapshot();
      proofs.push({ tip: snapshot.tip.tip_hash, txid: tx.txid, confirmations: tx.confirmations, source: snapshot.tip.source, utxo: tx.utxo_status, authority: tx.funds_authorized, sameTip: next.tip.tip_hash === snapshot.tip.tip_hash });
    }
    return proofs;
  }, { endpoints, config: config(), now: fixture.now, txid });
  expect(result).toEqual([0, 1].map(() => ({ tip: hashes[4], txid, confirmations: "3", source: "electrum", utxo: "unknown", authority: false, sameTip: true })));
  for (const i of [0, 1]) {
    expect(calls.some((c) => c.i === i && c.preflight)).toBe(true);
    expect(calls.filter((c) => c.i === i && c.body?.op === "electrum_positions")).toHaveLength(3);
    expect(calls.some((c) => c.i === i && ["header", "block"].includes(c.body?.op))).toBe(false);
  }
  expect(calls.filter((c) => c.body).every((c) => c.origin === origin && !c.cookie && !c.authorization && !c.referrer)).toBe(true);
  broken = true;
  const rejected = await page.evaluate(async ({ endpoint, config, now }) => {
    const wasm = await import("/wasm/purity_wasm.js");
    const { BrowserChainBackend } = await import("/dist/chain-backend.js");
    const b = new BrowserChainBackend({ ...config, endpoint }, wasm, undefined, () => now);
    try { await b.getVerifiedSnapshot(); return false; } catch { return true; }
  }, { endpoint: endpoints[0], config: config(), now: fixture.now });
  expect(rejected).toBe(true);
});
