import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { config, fakeFetch, fixture, hash, hashes, indexedEnvelope, profileId, txid } from "../helpers/browser-chain.mjs";
import { branch } from "../helpers/isolation.mjs";
const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");
let Backend;
try { ({ BrowserChainBackend: Backend } = await import("../../web/dist/chain-backend.js")); } catch {}
const backend = (source, options = config(), clock = () => fixture.now, verifier = wasm) => {
  assert.equal(typeof Backend, "function", "compiled BrowserChainBackend export is required");
  return new Backend(options, verifier, source.fetcher, clock);
};
test("browser backend compiles and exports the reader API", () => {
  assert.equal(typeof Backend, "function");
  assert.equal(typeof Backend.prototype.getVerifiedSnapshot, "function");
  assert.equal(typeof Backend.prototype.getConfirmedTransaction, "function");
});
test("regtest browser matches wallet transactions through the Electrum index without downloading blocks", async () => {
  const own = config().expected_profile_id;
  const raw = fixture.transaction;
  const start = "1";
  const height = "5000";
  const tip = {hash:hashes[4],height,mtp:fixture.now,chainwork:"0".repeat(60)+"2712",observed_at_utc:fixture.now};
  const script = wasm.inspect_electrum_outpoint(raw, txid, "0");
  const {script_pubkey} = JSON.parse(script);
  const calls = [];
  let changed = false;
  const fetcher = async (_url, options) => {
    const q = JSON.parse(options.body);
    calls.push(q);
    let result;
    switch (q.op) {
      case "tip":
        result = {chain:"regtest",source:"electrum",bestblockhash:hashes[4],blocks:Number(height)};
        break;
      case "electrum_script_history":
        assert.deepEqual(q, {op:"electrum_script_history",script_pubkey,from_height:start,expected_tip_hash:hashes[4]});
        result = {format:"regtest-electrum-script-history-v1",tip:changed?{...tip,hash:hashes[3]}:tip,
          script_pubkey,from_height:start,next_height:"5001",
          transactions:[{tx_hex:raw,txid,height:"4999",block_hash:hashes[2]}]};
        break;
      default:
        assert.fail("unexpected data request " + q.op);
    }
    return Response.json({version:"experimental-1",profile:own,network:"regtest",result});
  };
  const b = backend({fetcher}, {...config(),max_headers:100}, () => fixture.now, {
    ...wasm, verify_browser_chain: () => assert.fail("local header verification")
  });
  const readTip = await b.getElectrumTip();
  assert.deepEqual(readTip,{profile:own,chain:fixture.profile.chain,hash:tip.hash,height});
  const result = await b.discoverElectrumScript(readTip,script_pubkey,start);
  assert.equal(result.source,"electrum");
  assert.equal(result.funds_authorized,false);
  assert.deepEqual(result.matches.map(({txid,confirmations,amount_sat})=>({txid,confirmations,amount_sat})),[
    {txid,confirmations:"2",amount_sat:"1000"},
  ]);
  assert.deepEqual(calls.map(q=>q.op),["tip","electrum_script_history","tip"]);
  await assert.rejects(()=>b.discoverElectrumScript({...readTip},script_pubkey,start),/snapshot/);
  changed = true;
  await assert.rejects(()=>b.discoverElectrumScript(readTip,script_pubkey,start),/tip/);
});
test("regtest browser decodes an indexed coinbase at the requested position without reading a block", async () => {
  const chain = branch("bitcoin",34,4);
  const source = {...config(),profile_json:JSON.stringify(chain.profile),expected_profile_id:profileId(chain.profile)};
  const raw = chain.transactions[1][0], id = hash(raw), header = hash(chain.headers[2]), best = hash(chain.headers[4]);
  const call = [];
  let mismatch = false, badPosition = false;
  const fetcher = async (_url, options) => {
    const q = JSON.parse(options.body);
    call.push(q);
    const result = q.op === "tip" ? {chain:"regtest",source:"electrum",bestblockhash:best,blocks:4}
      : {format:"regtest-electrum-coinbase-v1",tip:{hash:best,height:"4"},
        transaction:{txid:mismatch?txid:id,wtxid:id,tx_hex:raw,
          location:{status:"confirmed",block_hash:header,height:"2",confirmations:badPosition?"2":"3"}}};
    return Response.json({version:"experimental-1",profile:source.expected_profile_id,network:"regtest",result});
  };
  const b = backend({fetcher},source);
  const tip = await b.getElectrumTip();
  assert.deepEqual(await b.getElectrumCoinbase(tip,"2","0"),{txid:id,wtxid:id,block_hash:header,
    height:"2",confirmations:"3",amount_sat:"5000000000",script_pubkey:"0014"+"22".repeat(20)});
  mismatch = true;
  await assert.rejects(()=>b.getElectrumCoinbase(tip,"2","0"),/identity/);
  badPosition = true;
  await assert.rejects(()=>b.getElectrumCoinbase(tip,"2","0"),/position/);
  assert.deepEqual(call,[{op:"tip"}, ...Array.from({length:3},()=>({op:"electrum_coinbase",height:"2",expected_tip_hash:best}))]);
});
test("a snapshot uses only the selected Electrum tip and requested positions", async () => {
  const source = fakeFetch(undefined, indexedEnvelope);
  const snapshot = await backend(source).getVerifiedSnapshot(undefined, ["2"]);
  assert.equal(snapshot.tip.profile, config().expected_profile_id);
  assert.equal(snapshot.tip.tip_hash, hashes[4]);
  assert.equal(snapshot.tip.height, "4");
  assert.equal(snapshot.tip.chainwork, "0".repeat(63) + "a");
  assert.equal(snapshot.tip.mtp, String(Number(fixture.now) - 8800));
  assert.equal(snapshot.tip.funds_authorized, false);
  assert.deepEqual(snapshot.evidence.headers, []);
  assert.deepEqual(source.calls.map(({request}) => request), [
    {op: "tip"},
    {op: "electrum_positions", heights: [fixture.profile.identity.anchor_height, "4", "2"], expected_tip_hash: hashes[4]},
  ]);
  for (const {options} of source.calls) {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.mode, "cors");
  }
});
test("each snapshot refreshes the indexed tip and retains ownership and immutable positions", async () => {
  const source = fakeFetch(undefined, indexedEnvelope);
  const b = backend(source);
  const first = await b.getVerifiedSnapshot(undefined, ["2"]);
  const second = await b.getVerifiedSnapshot();
  assert.notEqual(first, second);
  assert(Object.isFrozen(first) && Object.isFrozen(first.tip) && Object.isFrozen(first.evidence.electrum.positions));
  assert.throws(() => { first.evidence.electrum.positions[0].block_hash = "00"; });
  assert.deepEqual(source.calls.map(({request}) => request.op), ["tip", "electrum_positions", "tip", "electrum_positions"]);
  assert.equal(b.getSnapshotBlock(first, "2").block_hash, hashes[2]);
  assert.throws(() => b.getSnapshotBlock(second, "2"), /not requested/);
  const foreign = backend(fakeFetch(undefined, indexedEnvelope));
  await assert.rejects(() => foreign.getConfirmedTransaction(first, txid, "2"));
  await assert.rejects(() => b.getConfirmedTransaction(structuredClone(first), txid, "2"));
});
test("confirmed transaction binds requested txid, exact block, snapshot and outputs without UTXO authority", async () => {
  const source = fakeFetch(undefined,indexedEnvelope); const b = backend(source); const snapshot = await b.getVerifiedSnapshot();
  const proved = await b.getConfirmedTransaction(snapshot, txid, "2");
  assert.equal(proved.txid, txid); assert.equal(proved.block_hash, hashes[2]); assert.equal(proved.confirmations, "3");
  assert.equal(proved.outputs[0].amount_sat, "1000"); assert.equal(proved.utxo_status, "unknown"); assert.equal(proved.funds_authorized, false);
  assert(Object.isFrozen(proved) && Object.isFrozen(proved.outputs) && Object.isFrozen(proved.outputs[0]));
  assert(!source.calls.some((c) => ["block","header","utxo","broadcast","fee"].includes(c.request.op)));
  const count = source.calls.length;
  for (const pair of [["AA".repeat(32), "2"], [txid, "02"], [txid, "5"]]) await assert.rejects(() => b.getConfirmedTransaction(snapshot, ...pair));
  assert.equal(source.calls.length, count);
});
test("local configuration refuses insecure remote URLs, credentials, fragments and mainnet before fetch", () => {
  assert.equal(typeof Backend, "function");
  for (const endpoint of ["http://chain.example/v1/query", "https://u:p@chain.example/v1/query", "https://chain.example/v1/query?token=x", "https://chain.example/v1/query#x", "ws://localhost/v1/query"]) assert.throws(() => backend(fakeFetch(), { ...config(), endpoint }));
  for (const edit of [{ expected_profile_id: "AA".repeat(32) }, { max_age_seconds: "0" }, { max_age_seconds: "01" }, { timeout_ms: 0 }, { profile_json: JSON.stringify({ ...fixture.profile, network: "main" }) }]) assert.throws(() => backend(fakeFetch(), { ...config(), ...edit }));
  for (const endpoint of ["http://localhost/v1/query", "http://127.0.0.1/v1/query", "http://[::1]/v1/query"]) backend(fakeFetch(), { ...config(), endpoint });
});
test("wrong source envelopes and unstable Electrum positions cannot produce a snapshot", async () => {
  const edits = [
    value => ({ ...value, profile: "22".repeat(32) }),
    value => ({ ...value, network: "main" }),
    value => ({ ...value, version: "2" }),
    (value, query) => query.op === "tip" ? { ...value, result: { ...value.result, chain: "main" } } : value,
    (value, query) => query.op === "tip" ? { ...value, result: { ...value.result, blocks: 2 ** 32 } } : value,
    (value, query) => query.op === "electrum_positions" ? { ...value, result: { ...value.result, tip_hash: hashes[3] } } : value,
    (value, query) => query.op === "electrum_positions" ? { ...value, result: { ...value.result, tip: { ...value.result.tip, height: "3" } } } : value,
  ];
  for (const edit of edits) await assert.rejects(() => backend(fakeFetch(edit, indexedEnvelope)).getVerifiedSnapshot());
});
test("wrong indexed anchor or incomplete and malformed positions are rejected", async () => {
  for (const mutate of [
    positions => { positions[0].block_hash = hashes[0]; },
    positions => { positions[0].height = "01"; },
    positions => { positions[0].block_hash = "ff"; },
    positions => { positions.pop(); },
  ]) {
    const source = fakeFetch((value, query) => {
      if (query.op === "electrum_positions") mutate(value.result.positions);
      return value;
    }, indexedEnvelope);
    await assert.rejects(() => backend(source).getVerifiedSnapshot());
  }
});
test("caller cancellation, body limit and total monotonic budget fail closed", async () => {
  const source = fakeFetch(); const b = backend(source); const c = new AbortController(); c.abort();
  await assert.rejects(() => b.getVerifiedSnapshot(c.signal)); assert.equal(source.calls.length, 0);
  let cancelled = false;
  const oversized = { fetcher: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(32769)); }, cancel() { cancelled = true; } }), { headers: { "content-type": "application/json" } }) };
  await assert.rejects(() => backend(oversized).getVerifiedSnapshot()); assert.equal(cancelled, true);
  const slow = { ...wasm, verify_browser_chain(...args) { const value = wasm.verify_browser_chain(...args); const until = performance.now() + 20; while (performance.now() < until) {} return value; } };
  await assert.rejects(() => backend(fakeFetch(undefined, indexedEnvelope), { ...config(), timeout_ms: 5 }, () => fixture.now, slow).getVerifiedSnapshot());
});
test("stale snapshots, provider disappearance, wrong tx bytes and competing tip never return inclusion", async () => {
  let now = fixture.now; const source = fakeFetch(undefined,indexedEnvelope); const b = backend(source, config(), () => now); const snapshot = await b.getVerifiedSnapshot();
  now = String(BigInt(now) + 31n); const count = source.calls.length; await assert.rejects(() => b.getConfirmedTransaction(snapshot, txid, "2")); assert.equal(source.calls.length, count);
  for (const edit of [
    (v, q) => {if (q.op === "electrum_transaction") v.result.transaction.tx_hex += "00"; return v;},
    (v, q) => {if (q.op === "electrum_transaction") v.result.transaction.location.block_hash = hashes[3]; return v;},
    (v, q, cs) => q.op === "tip" && cs.length > 2 ? { ...v, result: { ...v.result, bestblockhash: hashes[3], blocks: 3 } } : v,
  ]) { const s = fakeFetch(edit,indexedEnvelope); const bb = backend(s); const snap = await bb.getVerifiedSnapshot(); await assert.rejects(() => bb.getConfirmedTransaction(snap, txid, "2")); }
  const failed = backend({ fetcher: async () => new Response("down", { status: 503 }) }); await assert.rejects(() => failed.getVerifiedSnapshot());
});
test("cancellation queued during the final verification rejects the operation result", async () => {
  const controller = new AbortController(); let ticks = 0;
  const clock = () => { if (++ticks === 2) queueMicrotask(() => controller.abort()); return fixture.now; };
  await assert.rejects(() => backend(fakeFetch(undefined, indexedEnvelope), config(), clock).getVerifiedSnapshot(controller.signal));
});
test("a rejected observation leaves the next Electrum snapshot free to refresh", async () => {
  let bad = true;
  const source = fakeFetch((value, query) => {
    if (bad && query.op === "electrum_positions") value.result.positions[0].block_hash = hashes[0];
    return value;
  }, indexedEnvelope);
  const b = backend(source);
  await assert.rejects(() => b.getVerifiedSnapshot());
  bad = false;
  await b.getVerifiedSnapshot();
  assert.deepEqual(source.calls.map(({request}) => request.op), ["tip", "electrum_positions", "tip", "electrum_positions"]);
});

test('regtest rejects legacy chain state at the tip before requesting any headers',async()=>{
 const source=fakeFetch(),reader=backend(source);
 await assert.rejects(()=>reader.getVerifiedSnapshot(),/requires Electrum/);
 assert.deepEqual(source.calls.map(({request})=>request.op),['tip']);
 await assert.rejects(()=>reader.getElectrumTip(),/requires Electrum/);
 assert.deepEqual(source.calls.map(({request})=>request.op),['tip','tip']);
});

test("node-only observations and unauthenticated fee candidates never reach Electrum", async () => {
  const source = fakeFetch(undefined, indexedEnvelope);
  const reader = backend(source);
  const snapshot = await reader.getVerifiedSnapshot();
  source.calls.length = 0;
  for (const run of [
    () => reader.getOutpointStatusHint(snapshot, txid, "0"),
    () => reader.getFeePolicyHint(snapshot, "6"),
    () => reader.getMempoolSnapshotHint(snapshot),
    () => reader.getMempoolPackageHint(snapshot, txid),
    () => reader.getMempoolAncestorHint(snapshot, txid),
  ]) await assert.rejects(run, /unavailable through Electrum/);
  let entered = false;
  const unexpected = () => { entered = true; };
  await assert.rejects(() => reader.dispatchFundingFee(snapshot, "{}", "{}", "", fixture.now,
    '{"parameters":{"kind":"CPFP"}}', "[]", {}, fixture.now, unexpected, unexpected, unexpected));
  assert.equal(entered, false);
  assert.deepEqual(source.calls, []);
});
