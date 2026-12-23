import {checkpointHeaderWindow} from '../helpers/signet-evidence-fixture.mjs';
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import test from "node:test";
import {BrowserSignetReader, SignetTipMovedError, inspectSignetScriptEvidence, reviewSignetEvidenceHistory} from "../../web/dist/signet-reader.js";
import {useSignetDemoWallets} from "../../web/dist/signet-demo-state.js";
useSignetDemoWallets();
import {packSignetEvidence, unpackSignetEvidence} from "../../web/dist/signet-compact-evidence.js";

const fixtures = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-activation-coinbases.json", import.meta.url)));
const endpoints = {
  bitcoin: "https://mempool.space/signet/api",
  purity: "https://mempool.bitcoinpurity.org/signet/api",
};
const json = value => new Response(JSON.stringify(value), {headers: {"content-type": "application/json"}});
const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");

test("Signet reader exposes no whole-block download or continuous synchronization entry", () => {
  assert.equal(BrowserSignetReader.prototype.getVerifiedBlock, undefined);
  assert.equal(BrowserSignetReader.prototype.synchronizeVerifiedSnapshot, undefined);
});

test("the Signet reader defaults to the selected Electrum and rejects legacy transports before network use", () => {
  class Path {}
  const fetcher = () => assert.fail("configuration must not perform a network request");
  const verifier = {BrowserSignetHeaderPath: Path};
  for (const chain of ["bitcoin", "purity"]) {
    const config = {chain, max_tip_age_seconds: "7200"};
    const reader = new BrowserSignetReader(config, verifier, fetcher);
    try {
      assert.match(reader.electrumEndpoint, /^ssl:\/\//);
      for (const retired of [
        {...config, electrum: false},
        {...config, endpoints: ["https://old-signet.example/query"]},
        {...config, electrum: true, endpoints: ["http://127.0.0.1:18443/v1/query"]},
      ]) assert.throws(() => new BrowserSignetReader(retired, verifier, fetcher), /Electrum/);
    } finally { reader.close(); }
  }
});

test("retired public Mempool sources cannot start a Signet reader", () => {
  for (const chain of ["bitcoin", "purity"]) {
    assert.throws(() => new BrowserSignetReader({
      chain, endpoints: [endpoints[chain]], max_tip_age_seconds: "200",
    }, wasm, async () => assert.fail("retired provider received a network request")), /Electrum/);
  }
});
const digest = data => createHash("sha256").update(data).digest();
const rawTxid = raw => digest(digest(Buffer.from(raw, "hex"))).reverse().toString("hex");
const historyScript = "0020" + "33".repeat(32);
const historyFunding = "0200000001" + "a1".repeat(32) + "0000000000ffffffff01e80300000000000022" + historyScript + "00000000";
const historySpend = "0200000001" + Buffer.from(rawTxid(historyFunding), "hex").reverse().toString("hex") +
  "0000000000ffffffff01e803000000000000015100000000";

test("demo Electrum mempool reader binds the actual spending input, raw txid and tip", async () => {
  const chain = "bitcoin", {header_hex, block_hash} = fixtures[chain];
  const frame = {chain, activation_block_hash: block_hash, tip_hash: block_hash, tip_height: 327022};
  const funding = {txid: rawTxid(historyFunding), tx_hex: historyFunding};
  const spend = {txid: rawTxid(historySpend), tx_hex: historySpend};
  const other = historySpend.replace("e803000000000000", "e903000000000000");
  let rows = [funding], tipHash = block_hash;
  const reader = new BrowserSignetReader({chain, max_tip_age_seconds: "7200", demo_trust_electrum: true}, wasm,
    async (url, init) => {
      if (url.endsWith("/window")) return json({...frame, headers_hex: [...checkpointHeaderWindow, header_hex].slice(-12).join("")});
      assert.equal(url, "/electrum/signet/mempool");
      const {scripthash} = JSON.parse(init.body);
      return json({...frame, tip_hash: tipHash, scripthash, transactions: rows});
    }, () => "1792404000");
  try {
    const tip = await reader.getIndexedSnapshot();
    const read = () => reader.getDemoMempoolSpend(tip, historyScript, funding.txid, "0");
    assert.equal(await read(), null);
    rows.push(spend);
    assert.deepEqual(await read(), {...spend, wtxid: spend.txid});
    assert.equal(await reader.getDemoMempoolSpend(tip, historyScript, funding.txid, "1"), null);
    rows.push({txid: rawTxid(other), tx_hex: other});
    await assert.rejects(read, /conflicting/);
    rows = [{...spend, txid: funding.txid}];
    await assert.rejects(read);
    tipHash = "99".repeat(32);
    await assert.rejects(read, SignetTipMovedError);
  } finally {reader.close();}
});

test("Signet watch evidence can open and reopen from a bounded Electrum tip window", async () => {
  for (const chain of ["bitcoin", "purity"]) {
    const tip_height = 352022;
    const now = 1792405000;
    const headers = Array.from({length:12}, (_, i) => {
      const header = Buffer.alloc(80, i + 1);
      header.writeUInt32LE(now - 120 + i * 5, 68);
      return header;
    });
    const headers_hex = Buffer.concat(headers).toString("hex");
    const tip_hash = rawTxid(headers[11].toString("hex"));
    const tip = {chain, activation_block_hash:fixtures[chain].block_hash, tip_hash, tip_height};
    const requests = [];
    const reader = new BrowserSignetReader({chain,max_tip_age_seconds:"200"}, wasm, async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push([url, body]);
      if (url.endsWith("/window")) return json({...tip, headers_hex});
      if (url.endsWith("/headers") && body.tip_only) return json(tip);
      if (url.endsWith("/history")) return json({...tip, height:tip_height,scripthash:body.scripthash,transactions:[
        {txid:rawTxid(historyFunding), tx_hex:historyFunding, block_hash:tip_hash, height:tip_height},
      ]});
      throw Error("unexpected Electrum request " + url);
    }, () => String(now));
    try {
      const snapshot = await reader.getIndexedSnapshot();
      assert.equal(snapshot.tip_hash, tip_hash);
      assert.equal(snapshot.height, String(tip_height));
      assert.equal(snapshot.mtp, String(now - 90));
      assert.equal(reader.getVerifiedParentMtp(snapshot, snapshot.height), String(now - 95));
      assert.throws(() => reader.getVerifiedBlockHash(snapshot, "327050"));
      const raw = await reader.captureScriptEvidence(snapshot, historyScript, snapshot.height);
      const {manifest,chunks} = await packSignetEvidence(raw);
      const packed = new Map(chunks.map(chunk => [chunk.id, chunk.data]));
      const restored = await unpackSignetEvidence(manifest, async id => packed.get(id));
      assert.equal(restored, raw);
      assert.equal(inspectSignetScriptEvidence(restored, wasm).discovery.matches[0].txid, rawTxid(historyFunding));
      assert.deepEqual(requests.map(([url]) => url), ["/electrum/signet/window", "/electrum/signet/history", "/electrum/signet/headers"]);
    } finally {reader.close();}
  }
});

test("Signet watch history retains an installed window with a later observation of the same tip", async () => {
  const chain = "purity", height = "327022", now = "1792404000";
  const {header_hex, block_hash} = fixtures[chain];
  const checkpoint = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-header-checkpoint.json", import.meta.url)));
  const frame = {chain, activation_block_hash:block_hash, tip_hash:block_hash, tip_height:Number(height)};
  const reader = new BrowserSignetReader({chain,max_tip_age_seconds:"7200"}, wasm, async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("/window")) return json({...frame, headers_hex:checkpoint.recent_header_hex.join("") + header_hex});
    if (url.endsWith("/headers")) return json({...frame, headers_hex:body.tip_only ? null : header_hex});
    if (url.endsWith("/history")) return json({...frame, height:Number(height),scripthash:body.scripthash,transactions:[]});
    throw Error("unexpected Electrum request " + url);
  }, () => now);
  try {
    const installed = await reader.captureScriptEvidence(await reader.getIndexedSnapshot(), historyScript, height);
    const current = await reader.captureScriptEvidence(await reader.getVerifiedSnapshot(), historyScript, height);
    const review = reviewSignetEvidenceHistory(current, {txid:rawTxid(historyFunding), vout:"0"}, {
      observations:[{evidence_json:installed,observed_at_utc:now}], prior_reorg_depth:"0", observation_fault:false, unanchored_spend_count:"0",
    }, wasm, now);
    assert.equal(review.path_count, "1");
    assert.equal(review.conservative_reorg_depth, "0");
  } finally {reader.close();}
});

test("an old Signet watch pins only its requested positions and its indexed transactions", async () => {
  const chain = "purity", now = 1792405000, start = 327101, earlier = 327130, tip_height = 352022;
  const anchorHash = "21".repeat(32), earlierHash = "22".repeat(32), creationHash = "23".repeat(32), spendHash = "24".repeat(32);
  const headers = Array.from({length:12}, (_, i) => {
    const value = Buffer.alloc(80, i + 1);
    value.writeUInt32LE(now - 120 + i * 5, 68);
    return value.toString("hex");
  });
  const tip_hash = rawTxid(headers.at(-1));
  const frame = {chain, activation_block_hash:fixtures[chain].block_hash, tip_hash, tip_height};
  const requests = [];
  const reader = new BrowserSignetReader({chain,max_tip_age_seconds:"200"}, wasm, async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push([url, body]);
    if (url.endsWith("/window")) return json({...frame,headers_hex:headers.join("")});
    if (url.endsWith("/positions")) {
      assert.deepEqual(body, {chain, height:tip_height, tip_hash, heights:[start, earlier]});
      return json({...frame,positions:[{height:start,block_hash:anchorHash},{height:earlier,block_hash:earlierHash}]});
    }
    if (url.endsWith("/history")) return json({...frame,height:start,scripthash:body.scripthash,transactions:[
      {txid:rawTxid(historyFunding), tx_hex:historyFunding, block_hash:creationHash, height:start + 1},
      {txid:rawTxid(historySpend), tx_hex:historySpend, block_hash:spendHash, height:start + 2},
    ]});
    if (url.endsWith("/headers") && body.tip_only) return json(frame);
    throw Error("unexpected or historical Electrum request " + url);
  }, () => String(now));
  try {
    const tip = await reader.getWatchSnapshot(String(start), undefined, String(earlier));
    assert.equal(reader.getVerifiedBlockHash(tip, String(start)), anchorHash);
    assert.equal(reader.getVerifiedBlockHash(tip, String(earlier)), earlierHash);
    assert.throws(() => reader.getVerifiedBlockHash(tip, String(start + 3)));
    const raw = await reader.captureScriptEvidence(tip, historyScript, String(start));
    const inspected = inspectSignetScriptEvidence(raw, wasm);
    assert.equal(inspected.discovery.matches[0].spend.block_hash, spendHash);
    assert.equal(inspected.start_block_hash, anchorHash);
    const positions = JSON.parse(raw).header.positions;
    assert.deepEqual(positions.map(row => row.height), [start, start + 1, start + 2, earlier].map(String));
    const duplicate = JSON.parse(raw);
    duplicate.header.positions.splice(1, 0, duplicate.header.positions[0]);
    assert.throws(() => inspectSignetScriptEvidence(JSON.stringify(duplicate), wasm));
    const detached = JSON.parse(raw);
    detached.header.positions[0].block_hash = "40".repeat(32);
    assert.throws(() => inspectSignetScriptEvidence(JSON.stringify(detached), wasm), /history start/);
    const {manifest,chunks} = await packSignetEvidence(raw);
    const packed = new Map(chunks.map(chunk => [chunk.id, chunk.data]));
    assert.equal(await unpackSignetEvidence(manifest, async id => packed.get(id)), raw);
    assert.deepEqual(requests.map(([url]) => url), ["/electrum/signet/window","/electrum/signet/positions","/electrum/signet/history","/electrum/signet/headers"]);
  } finally {reader.close();}
});

test("builds Electrum header metadata without requiring downloaded block or coinbase bytes", () => {
  const {header_hex, block_hash} = fixtures.purity;
  const path = wasm.BrowserSignetHeaderPath.from_electrum_headers("purity", header_hex);
  try {
    assert.equal(JSON.parse(path.tip()).tip_hash, block_hash);
    assert.equal(path.verified_block_hash("327022"), block_hash);
    assert.equal(JSON.parse(path.tip()).height, "327022");
  } finally {path.free();}
  assert.throws(() => wasm.BrowserSignetHeaderPath.from_electrum_headers("bitcoin", header_hex));
});

test("retains an Electrum watch snapshot with only headers and indexed transactions", async () => {
  const chain = "purity", {block_hash, header_hex} = fixtures[chain], seen = [];
  const successor = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-header-successors.json", import.meta.url)))[chain].successors[0];
  const headers = header_hex + successor.header_hex;
  const native = wasm.BrowserSignetHeaderPath.from_electrum_headers(chain, headers);
  const mtp = Number(JSON.parse(native.tip()).mtp);
  native.free();
  let now = mtp + 60;
  const reader = new BrowserSignetReader({chain, electrum:true, max_tip_age_seconds:"200"}, wasm, async (url, init) => {
    const request = JSON.parse(init.body);
    seen.push(url);
    const tip = {chain, activation_block_hash:block_hash, tip_hash:successor.block_hash, tip_height:327023};
    if (url === "/electrum/signet/window") return json({...tip, headers_hex:[...checkpointHeaderWindow, header_hex, successor.header_hex].slice(-12).join("")});
    if (url === "/electrum/signet/headers" && request.tip_only) return json({...tip, headers_hex:null});
    if (url === "/electrum/signet/history") {
      now += 2;
      return json({...tip, height:327022, scripthash:request.scripthash,
        transactions:[{txid:rawTxid(historyFunding), tx_hex:historyFunding, block_hash, height:327022},
          {txid:rawTxid(historySpend), tx_hex:historySpend, block_hash:successor.block_hash, height:327023}]});
    }
    throw Error("unexpected network request " + url);
  }, () => String(now));
  try {
    const tip = await reader.getVerifiedSnapshot();
    const raw = await reader.captureScriptEvidence(tip, historyScript, "327022", undefined, undefined, true);
    const retained = JSON.parse(raw);
    assert.equal(retained.format, "purity-signet-electrum-script-evidence-v1");
    assert.equal(retained.header.observed_at_utc, tip.observed_at_utc);
    assert.equal(retained.start_block_hash, block_hash);
    assert.equal(retained.discovery.matches[0].txid, rawTxid(historyFunding));
    const summary = reviewSignetEvidenceHistory(raw, {txid: rawTxid(historyFunding), vout:"0"}, {
      observations:[{evidence_json:raw, observed_at_utc:String(mtp + 60)}], prior_reorg_depth:"0",
      observation_fault:false, unanchored_spend_count:"0",
    }, wasm, String(now));
    assert.equal(summary.anchors[0].spending_txid, rawTxid(historySpend));
    const spend = await reader.withConfirmedSpend(tip, historyScript, "327022",
      {txid:rawTxid(historyFunding), wtxid:rawTxid(historyFunding), vout:"0"}, (_proof, view) => view);
    assert.equal(spend.spend_txid, rawTxid(historySpend));
    assert.equal(spend.observed_at_utc, summary.observed_at_utc);
    assert.equal(spend.spend_block_hash, successor.block_hash);
    assert.equal(spend.parent_mtp, nativeMtp(chain, header_hex));
    assert(seen.every(url => ["/electrum/signet/window", "/electrum/signet/headers", "/electrum/signet/history"].includes(url)));
  } finally {reader.close();}
});

function nativeMtp(chain, headers) {
  const path = wasm.BrowserSignetHeaderPath.from_electrum_headers(chain, headers);
  try { return JSON.parse(path.tip()).mtp; } finally { path.free(); }
}

test("captures a fresh bounded window at the next Electrum tip", async () => {
  const chain = "purity", {block_hash, header_hex} = fixtures[chain];
  const successor = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-header-successors.json", import.meta.url)))[chain].successors[0];
  const window = (...headers) => [...checkpointHeaderWindow, ...headers].slice(-12).join("");
  let height = 327022;
  const requests = [];
  const reader = new BrowserSignetReader({chain, max_tip_age_seconds:"200"}, wasm, async (url, init) => {
    requests.push(url);
    const request = JSON.parse(init.body), tip_hash = height === 327022 ? block_hash : successor.block_hash;
    const frame = {chain, activation_block_hash:block_hash, tip_hash, tip_height:height};
    if (url.endsWith("/window")) {
      assert.deepEqual(request, {chain});
      return json({...frame, headers_hex:height === 327022 ? window(header_hex) : window(header_hex, successor.header_hex)});
    }
    assert.equal(url, "/electrum/signet/headers");
    assert.equal(request.tip_only, true);
    return json({...frame, headers_hex:null});
  }, () => String(Number(nativeMtp(chain, height === 327022 ? header_hex : header_hex + successor.header_hex)) + 60));
  try {
    await reader.getVerifiedSnapshot();
    height++;
    const tip = await reader.getVerifiedSnapshot();
    assert.equal(tip.tip_hash, successor.block_hash);
    const evidence = JSON.parse(await reader.captureHeaderEvidence(tip));
    assert.equal(evidence.headers_hex, window(header_hex, successor.header_hex));
    assert.deepEqual(requests, ["/electrum/signet/window", "/electrum/signet/window", "/electrum/signet/headers", "/electrum/signet/headers"]);
  } finally {reader.close();}
});

test("reviews isolated inputs using indexed coinbases and ancestors outside the tip window", async () => {
  const successors = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-header-successors.json", import.meta.url)));
  const rootHeight = 327023;
  const encodedHeight = Buffer.alloc(3);
  encodedHeight.writeUIntLE(rootHeight, 0, 3);
  const rootTransaction = suffix => "0200000001" + "00".repeat(32) +
    "ffffffff0503" + encodedHeight.toString("hex") + suffix + "ffffffff01e803000000000000015100000000";
  const coinbases = {bitcoin: rootTransaction("01"), purity: rootTransaction("02")};
  const confirmations = 161;
  const height = rootHeight + confirmations - 1;
  const created = rootHeight + 100;
  const paths = Object.fromEntries(["bitcoin", "purity"].map(chain => {
    const root = successors[chain].successors[0];
    const headers = [fixtures[chain].header_hex, root.header_hex];
    for (let i = 1; i < confirmations; i++) {
      const header = Buffer.from(root.header_hex, "hex");
      Buffer.from(rawTxid(headers.at(-1)), "hex").reverse().copy(header, 4);
      header.writeUInt32LE(header.readUInt32LE(68) + i, 68);
      headers.push(header.toString("hex"));
    }
    return [chain, {root, headers:headers.join(""), window:headers.slice(-12).join(""), creationBlock:rawTxid(headers[created - 327022]), tip:rawTxid(headers.at(-1))}];
  }));
  const ancestry = "0200000001" + Buffer.from(rawTxid(coinbases.purity), "hex").reverse().toString("hex") +
    "0000000000ffffffff018403000000000000015100000000";
  const urls = [];
  let position = 1;
  let mempool = false;
  let available = true;
  let changedPlacement = false;
  let moveTip = 0;
  let lostAncestry = false;
  let alternateCoinbase = false;
  let positionUnavailable = false;
  let fastAncestry = false;
  const fetcher = async (url, options) => {
    urls.push(url);
    const request = JSON.parse(options.body), path = paths[request.chain];
    const window = moveTip ? path.window.slice(0, -2) + (parseInt(path.window.slice(-2), 16) ^ moveTip).toString(16).padStart(2, "0") : path.window;
    const tip = {chain:request.chain, activation_block_hash:fixtures[request.chain].block_hash,
      tip_hash:moveTip ? rawTxid(window.slice(-160)) : path.tip, tip_height:height};
    if (url === "/electrum/signet/window") return json({...tip, headers_hex:window});
    if (url === "/electrum/signet/headers" && request.tip_only) return json({...tip, headers_hex:null});
    if (url === "/electrum/signet/positions") return json({...tip, positions:request.heights.map(at => ({height:at,
      block_hash:at === rootHeight ? path.root.block_hash : lostAncestry ? "99".repeat(32) : path.creationBlock}))});
    const coinbase = coinbases[request.chain];
    if (url === "/electrum/signet/ancestry") return fastAncestry && request.txid === rawTxid(ancestry)
      ? json({...tip, height:created, block_hash:path.creationBlock, position, txid:request.txid, tx_hex:ancestry})
      : new Response(null, {status:502});
    if (url === "/electrum/signet/ancestry-walk") return fastAncestry && request.txid === rawTxid(ancestry)
      ? json({...tip, transactions:[{height:created, block_hash:path.creationBlock, position, txid:request.txid, tx_hex:ancestry},
        {height:rootHeight, block_hash:path.root.block_hash, position:0, txid:rawTxid(coinbase), tx_hex:coinbase}]})
      : new Response(null, {status:502});
    if (url === "/electrum/signet/coinbase") {
      const indexed = alternateCoinbase ? coinbases.bitcoin : coinbase;
      assert.equal(request.height, rootHeight);
      return json({...tip, height:rootHeight, block_hash:path.root.block_hash, position:0, txid:rawTxid(indexed), tx_hex:indexed});
    }
    if (url === "/electrum/signet/transaction" && lostAncestry) return new Response(null, {status:502});
    if (url === "/electrum/signet/transaction" && request.ancestor_lookback === true &&
        (request.height <= created || request.height - created > 32)) return new Response(null, {status:502});
    if (url === "/electrum/signet/transaction" && request.height !== created && request.ancestor_lookback !== true)
      return new Response(null, {status:502});
    if (url === "/electrum/signet/transaction" && request.txid === rawTxid(ancestry))
      return json({...tip, height:created, block_hash:changedPlacement ? "99".repeat(32) : path.creationBlock, position, txid:request.txid, tx_hex:ancestry});
    if (url === "/electrum/signet/raw") return json({...tip, txid:request.txid, tx_hex:request.txid === rawTxid(coinbase) ? coinbase : ancestry});
    if (url === "/electrum/signet/position" && (positionUnavailable || request.txid === rawTxid(coinbase)))
      return new Response(null, {status:502});
    if (url === "/electrum/signet/position") return json({...tip, txid:request.txid, scripthash:request.scripthash,
      height:mempool ? null : created, block_hash:mempool ? null : path.creationBlock, mempool});
    if (url === "/electrum/signet/status") return json({...tip, txid:request.txid, vout:request.vout,
      scripthash:request.scripthash, height:created, block_hash:path.creationBlock, mempool:false, available});
    throw Error("unexpected network request " + url);
  };
  const now = String(Math.max(...["bitcoin", "purity"].map(chain => Number(nativeMtp(chain, paths[chain].headers)))) + 60);
  const reader = (chain, demo = true) => new BrowserSignetReader({chain, electrum:true, max_tip_age_seconds:"86400", demo_evidence_cache:demo}, wasm, fetcher, () => now);
  const intended = reader("purity"), opposite = reader("bitcoin");
  const locator = {root_height:String(rootHeight), root_vout:"0", outpoint_txid:rawTxid(ancestry), outpoint_vout:"0",
    ancestry:[{height:String(created), txid:rawTxid(ancestry), next_vout:"0"}]};
  const policy = {intended_min_depth:"1", opposite_min_depth:"1"};
  try {
    const [tip, other] = await Promise.all([intended, opposite].map(source => source.getVerifiedSnapshot()));
    assert.throws(() => intended.getVerifiedBlockHash(tip, String(rootHeight)));
    const rootTxid = rawTxid(coinbases.purity);
    urls.length = 0;
    assert.deepEqual(await intended.getPublicAncestryHint(tip, rootTxid), {
      height:String(rootHeight), block_hash:paths.purity.root.block_hash, coinbase:true, inputs:[],
    });
    assert.deepEqual(urls, ["/electrum/signet/ancestry-walk", "/electrum/signet/ancestry", "/electrum/signet/raw", "/electrum/signet/coinbase"]);
    alternateCoinbase = true;
    await assert.rejects(intended.getPublicAncestryHint(tip, rootTxid), /coinbase.*identity/i);
    alternateCoinbase = false;
    const hint = await intended.getPublicAncestryHint(tip, rawTxid(ancestry), undefined, "0");
    assert.deepEqual(hint, {height:String(created), block_hash:paths.purity.creationBlock, coinbase:false,
      inputs:[{txid:rawTxid(coinbases.purity), vout:"0"}]});
    positionUnavailable = true;
    assert.equal(await intended.getPublicAncestryHint(tip, rawTxid(ancestry)), "unavailable");
    const standard = reader("purity", false);
    try {
      const standardTip = await standard.getVerifiedSnapshot();
      urls.length = 0;
      await assert.rejects(standard.getPublicAncestryHint(standardTip, rawTxid(ancestry)), /Electrum position unavailable/);
      assert.deepEqual(urls, ["/electrum/signet/raw", "/electrum/signet/position"]);
    } finally {standard.close();}
    positionUnavailable = false;
    urls.length = 0;
    const [outpoint] = await intended.getOutpointStatusHints(tip, rawTxid(ancestry), "0");
    assert.deepEqual(outpoint.mempool_utxo, {amount_sat:"900", script_pubkey:"51", confirmations:String(height - created + 1), coinbase:false});
    available = false;
    const [spent] = await intended.getOutpointStatusHints(tip, rawTxid(ancestry), "0");
    assert.equal(spent.mempool_utxo, null);
    assert.deepEqual(urls, ["/electrum/signet/raw", "/electrum/signet/status", "/electrum/signet/status"]);
    const endpoint = intended.electrumEndpoint;
    assert.deepEqual(tip.sources, [endpoint]);
    assert.equal((await intended.getFundingMempoolHint(tip, endpoint, rawTxid(ancestry))).wtxid, null);
    urls.length = 0;
    positionUnavailable = true;
    const indexedAncestry = await opposite.getPublicAncestryHint(other, rawTxid(ancestry), undefined, "0", String(created));
    assert.deepEqual(indexedAncestry, {height:String(created), block_hash:paths.bitcoin.creationBlock, coinbase:false,
      inputs:[{txid:rawTxid(coinbases.purity), vout:"0"}]});
    assert.deepEqual(urls, ["/electrum/signet/transaction"]);
    positionUnavailable = false;
    urls.length = 0;
    assert.deepEqual(await opposite.getPublicAncestryHint(other, rawTxid(ancestry), undefined, "0", String(created + 1)), indexedAncestry);
    assert.deepEqual(urls, ["/electrum/signet/transaction", "/electrum/signet/raw", "/electrum/signet/position"]);
    urls.length = 0;
    positionUnavailable = true;
    assert.deepEqual(await opposite.getPublicAncestryHint(other, rawTxid(ancestry), undefined, "0", String(created + 31)), indexedAncestry);
    assert.deepEqual(urls, ["/electrum/signet/transaction", "/electrum/signet/raw", "/electrum/signet/position", "/electrum/signet/transaction"]);
    urls.length = 0;
    assert.deepEqual(await opposite.getPublicAncestryHint(other, rawTxid(ancestry), undefined, "0", String(created + 31), true), indexedAncestry);
    assert.deepEqual(urls, ["/electrum/signet/transaction", "/electrum/signet/transaction"]);
    positionUnavailable = false;
    urls.length = 0;
    assert.deepEqual(await opposite.getPublicAncestryHint(other, rawTxid(ancestry), undefined, "0", String(created + 35), true), indexedAncestry);
    assert.deepEqual(urls, ["/electrum/signet/transaction", "/electrum/signet/transaction", "/electrum/signet/raw", "/electrum/signet/position"]);
    mempool = true;
    assert.equal((await intended.getFundingMempoolHint(tip, endpoint, rawTxid(ancestry))).wtxid, rawTxid(ancestry));
    mempool = false;
    fastAncestry = true;
    urls.length = 0;
    assert.deepEqual(await intended.getPublicAncestryHint(tip, rawTxid(ancestry)), hint);
    assert.deepEqual(await intended.getPublicAncestryHint(tip, rootTxid), {
      height:String(rootHeight), block_hash:paths.purity.root.block_hash, coinbase:true, inputs:[],
    });
    assert.deepEqual(urls, ["/electrum/signet/ancestry-walk"]);
    fastAncestry = false;
    urls.length = 0;
    const isolation = await intended.verifyIsolatedInput(tip, opposite, other, locator, policy);
    assert(!urls.includes("/electrum/signet/transaction"), "isolation reuses the indexed ancestor already read at the same tip");
    assert.equal(isolation.amount_sat, "900");
    assert.equal(isolation.root_txid, rawTxid(coinbases.purity));
    assert.equal(isolation.opposite_coinbase_txid, rawTxid(coinbases.bitcoin));
    assert.equal(isolation.creation_block, paths.purity.creationBlock);
    assert.equal(intended.getVerifiedBlockHash(tip, String(rootHeight)), paths.purity.root.block_hash);
    assert.equal(opposite.getVerifiedBlockHash(other, String(rootHeight)), paths.bitcoin.root.block_hash);
    const minimum = BigInt("0x" + intended.getVerifiedWorkFrom(tip, tip.height));
    assert(minimum > 0n);
    assert.equal(BigInt("0x" + intended.getVerifiedWorkFrom(tip, String(created))), minimum * BigInt(height - created + 1));
    urls.length = 0;
    const native = await intended.withInputIsolation(tip, opposite, other, locator, policy, (_transfer, view) => view);
    assert.deepEqual(native.proof, isolation);
    assert.deepEqual(urls, Array(4).fill("/electrum/signet/headers"));

    moveTip = 1;
    const [next, nextOther] = await Promise.all([intended, opposite].map(source => source.getVerifiedSnapshot()));
    urls.length = 0;
    assert.deepEqual(await opposite.getPublicAncestryHint(nextOther, rawTxid(ancestry), undefined, "0", String(created)), indexedAncestry);
    assert.deepEqual(urls, ["/electrum/signet/positions"]);
    urls.length = 0;
    const reused = await intended.verifyIsolatedInput(next, opposite, nextOther, locator, policy);
    assert.equal(reused.creation_block, isolation.creation_block);
    assert.deepEqual(urls, ["/electrum/signet/positions", "/electrum/signet/positions", "/electrum/signet/headers", "/electrum/signet/headers"]);

    moveTip = 2;
    lostAncestry = true;
    const [reorg, reorgOther] = await Promise.all([intended, opposite].map(source => source.getVerifiedSnapshot()));
    urls.length = 0;
    await assert.rejects(intended.verifyIsolatedInput(reorg, opposite, reorgOther, locator, policy), /Electrum transaction unavailable/);
    assert(urls.includes("/electrum/signet/transaction"));

    moveTip = 0;
    lostAncestry = false;
    const cold = reader("purity"), coldOpposite = reader("bitcoin");
    try {
      const [a, b] = await Promise.all([cold, coldOpposite].map(source => source.getVerifiedSnapshot()));
      await cold.getPublicAncestryHint(a, rawTxid(ancestry));
      changedPlacement = true;
      await assert.rejects(cold.verifyIsolatedInput(a, coldOpposite, b, locator, policy), /position|observation/);
      changedPlacement = false;
      position = 0;
      await assert.rejects(cold.verifyIsolatedInput(a, coldOpposite, b, locator, policy));
    } finally {cold.close(); coldOpposite.close();}
  } finally {intended.close(); opposite.close();}
});

test("projects exact Electrum script outputs and confirmed spends from raw transactions alone", () => {
  const row = (raw, height, block_hash) => ({txid: rawTxid(raw), height: String(height), block_hash, tx_hex: raw});
  const rows = [row(historySpend, 332000, "55".repeat(32)), row(historyFunding, 331999, "44".repeat(32))];
  const inspect = values => JSON.parse(wasm.inspect_electrum_script_history(historyScript, "331999", "332000", JSON.stringify(values)));
  const [match] = inspect(rows);
  assert.equal(match.txid, rawTxid(historyFunding));
  assert.equal(match.amount_sat, "1000");
  assert.equal(match.confirmations, "2");
  assert.equal(match.chain_status, "spent");
  assert.equal(match.spend.txid, rawTxid(historySpend));
  assert.equal(match.spend.confirmations, "1");
  assert.throws(() => inspect([rows[0], rows[0], rows[1]]));
  assert.throws(() => inspect([{...rows[0], txid: "22".repeat(32)}, rows[1]]));
});

function fixture(chain, override = {}) {
  const log = [];
  const proof = fixtures[chain];
  const txid = chain === "bitcoin"
    ? "94ba98c39b8526b50ae4e79800e0fb49dcc4324d47c3034f2a7208a84589aab7"
    : "35453173b38a5f533be32e4552740949340255aaa88d3bed2ed513f0e3472155";
  const height = "327022";
  const signed = {raw: "02000000000100000000", txid: "1".repeat(64), wtxid: "2".repeat(64), vsize: "120", fee_sat: "600"};
  class Path {
    static from_electrum_window(selected, selectedHeight, headers) {
      assert.equal(selected, chain);
      assert.equal(selectedHeight, height);
      assert.equal(headers.slice(-160), proof.header_hex);
      return new Path();
    }
    tip() {
      return JSON.stringify({chain, network: "signet", checkpoint_height: "327021", height,
        tip_hash: proof.block_hash, mtp: "1792499900", segment_work: "3".repeat(64)});
    }
    verified_block_hash() {
      assert.equal(override.forbidWalletPathLookup, undefined, "wallet positions come from Electrum");
      return proof.block_hash;
    }
    free() {}
  }
  const fetcher = async (url, init) => {
    if (url === "/electrum/signet/window" || url === "/electrum/signet/headers") {
      log.push(url);
      const {chain: selected, tip_only} = JSON.parse(init.body);
      assert.equal(!!tip_only, url.endsWith("/headers"));
      assert.equal(selected, chain);
      return json({chain, activation_block_hash: proof.block_hash, tip_height: Number(height), tip_hash: override.tipChanged ? "4".repeat(64) : proof.block_hash,
        headers_hex: tip_only ? null : checkpointHeaderWindow.join("") + proof.header_hex});
    }
    if (url === "/electrum/signet/broadcast") {
      const data = JSON.parse(init.body);
      assert.deepEqual(data, {chain, txid: signed.txid, raw: signed.raw, height: Number(height), tip_hash: proof.block_hash});
      assert.equal(log.at(-1), "saved original broadcast attempt");
      log.push(url);
      if (override.dropBroadcast) throw Error("connection dropped");
      return json({chain, activation_block_hash: proof.block_hash, tip_height: Number(height), tip_hash: proof.block_hash,
        txid: signed.txid, state: "accepted"});
    }
    if (url === "/electrum/signet/history") {
      log.push(url);
      const {chain: selected, scripthash, height: start} = JSON.parse(init.body);
      assert.equal(selected, chain);
      assert.equal(start, Number(height));
      assert.equal(scripthash, digest(Buffer.from(historyScript, "hex")).reverse().toString("hex"));
      return json({chain, scripthash, activation_block_hash: proof.block_hash, height: start, tip_height: Number(height),
        tip_hash: override.tipChanged ? "4".repeat(64) : proof.block_hash,
        transactions: override.historyNotIndexed ? [] : [{txid: rawTxid(historyFunding), height: start, tx_hex: historyFunding,
          block_hash: override.tipMoved ? "4".repeat(64) : proof.block_hash}]});
    }
    if (url === "/electrum/signet/transaction") {
      log.push(url);
      assert.deepEqual(JSON.parse(init.body), {chain, txid, height: Number(height)});
      return json({chain, activation_block_hash: proof.block_hash, txid, height: Number(height), tip_height: Number(height),
        tip_hash: override.tipMoved ? "4".repeat(64) : proof.block_hash, block_hash: proof.block_hash, position: 1, tx_hex: signed.raw});
    }
    if (url === "/electrum/signet/outputs") {
      log.push(url);
      const {chain: selected, scripthash, include_positions} = JSON.parse(init.body);
      assert.equal(selected, chain);
      assert.equal(include_positions, true);
      assert.match(scripthash, /^[0-9a-f]{64}$/);
      return json({chain, scripthash, activation_block_hash: proof.block_hash, height: Number(height),
        tip_hash: override.tipMoved ? "4".repeat(64) : proof.block_hash,
        outputs: [{txid, vout: 0, height: Number(height), amount_sat: 100,
          block_hash: override.walletBlockMismatch ? "5".repeat(64) : override.tipMoved ? "4".repeat(64) : proof.block_hash}]});
    }
    assert.fail(`unexpected test path ${url}`);
  };
  const reader = new BrowserSignetReader({chain, max_tip_age_seconds:"200", electrum:true, demo_evidence_cache:override.demoEvidenceCache},
    {BrowserSignetHeaderPath: Path, signet_funding_mempool_wtxid: () => signed.wtxid,
      inspect_electrum_script_history: wasm.inspect_electrum_script_history}, fetcher, () => "1792500000");
  return {reader, proof, log, signed, height, txid};
}

test("demo auto-selection gets outpoints from Electrum and rejects a tip mismatch", async () => {
  const state = {};
  const {reader, proof, log, height, txid} = fixture("purity", state);
  const identity = {address: "unused", script_pubkey: "0014" + "11".repeat(20)};
  try {
    const pinned = await reader.getVerifiedSnapshot();
    assert.deepEqual(log, ["/electrum/signet/window"]);
    log.length = 0;
    state.forbidWalletPathLookup = true;
    assert.deepEqual(await reader.getPublicWalletCoins(pinned, identity), [
      {txid, vout: "0", height, amount_sat: "100", block_hash: proof.block_hash},
    ]);
    assert.deepEqual(log, ["/electrum/signet/outputs"]);
    state.walletBlockMismatch = true;
    await assert.rejects(reader.getPublicWalletCoins(pinned, identity), /invalid Electrum wallet block position/);
    state.walletBlockMismatch = false;
    state.tipMoved = true;
    await assert.rejects(reader.getPublicWalletCoins(pinned, identity), SignetTipMovedError);
  } finally { reader.close(); }
});

test("demo fetches an exact confirmed transaction witness through Electrum without requesting its block", async () => {
  const state = {};
  const {reader, log, height, signed, txid} = fixture("purity", state);
  try {
    const pinned = await reader.getVerifiedSnapshot();
    log.length = 0;
    assert.equal((await reader.getVerifiedTransaction(pinned, height, txid, signed.wtxid)).tx_hex, signed.raw);
    assert.deepEqual(log, ["/electrum/signet/transaction"]);
    await assert.rejects(reader.getVerifiedTransaction(pinned, height, txid, "8".repeat(64)), /witness/);
    state.tipMoved = true;
    await assert.rejects(reader.getVerifiedTransaction(pinned, height, txid, signed.wtxid), SignetTipMovedError);
  } finally { reader.close(); }
});

test("standard Signet readers continue to read confirmed history on each request", async () => {
  const {reader, log, height} = fixture("purity");
  try {
    const tip = await reader.getVerifiedSnapshot();
    log.length = 0;
    for (let i = 0; i < 2; i++) await reader.getConfirmedOutpoint(tip, historyScript, height, rawTxid(historyFunding), "0");
    assert.deepEqual(log, Array(2).fill("/electrum/signet/history"));
  } finally {reader.close();}
});

test("demo confirmed outpoint lookup refreshes incomplete indexed history without downloading its blocks", async () => {
  const state = {demoEvidenceCache: true, historyNotIndexed: true};
  const {reader, log, height} = fixture("purity", state);
  try {
    const tip = await reader.getVerifiedSnapshot();
    log.length = 0;
    await assert.rejects(reader.getConfirmedOutpoint(tip, historyScript, height, rawTxid(historyFunding), "0"), /not found/);
    state.historyNotIndexed = false;
    assert.deepEqual(log.splice(0), ["/electrum/signet/history"]);
    const output = await reader.getConfirmedOutpoint(tip, historyScript, height, rawTxid(historyFunding), "0");
    assert.equal(output.output.amount_sat, "1000");
    assert.equal(output.output.confirmations, "1");
    assert.deepEqual(log, ["/electrum/signet/history"]);
    log.length = 0;
    assert.deepEqual(await reader.getConfirmedOutpoint(tip, historyScript, height, rawTxid(historyFunding), "0"), output);
    assert.deepEqual(log, ["/electrum/signet/history"]);
    state.tipChanged = true;
    await assert.rejects(reader.getConfirmedOutpoint(tip, historyScript, height, rawTxid(historyFunding), "0"), /invalid Electrum history observation/);
    state.tipChanged = false;
    state.tipMoved = true;
    await assert.rejects(reader.captureScriptEvidence(tip, historyScript, height), /block position differs/);
  } finally { reader.close(); }
});

test("Electrum funding broadcasts once only after local witness review and journal commit", async () => {
  const state = {};
  const {reader, log, signed} = fixture("purity", state);
  const endpoint = "ssl://electrum.bitcoinpurity.org:60002";
  try {
    const tip = await reader.getVerifiedSnapshot();
    log.length = 0;
    await assert.rejects(reader.broadcastFunding(tip, endpoint, {...signed, wtxid: "8".repeat(64)}, () => {
      assert.fail("invalid witness must be rejected before journal commit");
    }, undefined, () => {}), /transaction identity mismatch/);
    assert.deepEqual(log, []);
    const save = () => log.push("saved original broadcast attempt");
    await assert.rejects(reader.broadcastFunding(tip, endpoint, signed, save, undefined, () => {
      throw Error("approval expired");
    }), /approval expired/);
    assert.deepEqual(log.splice(0), ["saved original broadcast attempt"]);
    const accepted = await reader.broadcastFunding(tip, endpoint, signed, save, undefined, () => {});
    assert.equal(accepted.source, "signet_electrum_funding_submission");
    assert.equal(accepted.state, "accepted");
    assert.deepEqual(log, ["saved original broadcast attempt", "/electrum/signet/broadcast"]);
    state.dropBroadcast = true;
    log.length = 0;
    assert.equal((await reader.broadcastFunding(tip, endpoint, signed, save, undefined, () => {})).state, "unknown");
    assert.deepEqual(log, ["saved original broadcast attempt", "/electrum/signet/broadcast"]);
  } finally { reader.close(); }
});

test("Electrum tip recheck issues one current read and rejects a changed tip", async () => {
  const state = {};
  const {reader, log} = fixture("purity", state);
  try {
    const snapshot = await reader.getVerifiedSnapshot();
    log.length = 0;
    await reader.recheckVerifiedTip(snapshot);
    assert.deepEqual(log.splice(0), ["/electrum/signet/headers"]);
    state.tipChanged = true;
    await assert.rejects(reader.recheckVerifiedTip(snapshot), /Electrum tip moved/);
    assert.deepEqual(log, ["/electrum/signet/headers"]);
  } finally { reader.close(); }
});

test("trusted demo checks the current wallet outpoint even when Electrum status is unavailable", async () => {
  const chain = "purity", {block_hash, header_hex} = fixtures[chain];
  const script = "0014" + "12".repeat(20);
  const raw = "0200000001" + "a1".repeat(32) + "0000000000ffffffff01e80300000000000016" + script + "00000000";
  const txid = rawTxid(raw), height = 327022;
  const scripthash = digest(Buffer.from(script, "hex")).reverse().toString("hex");
  const frame = {chain, activation_block_hash: block_hash, tip_height: height, tip_hash: block_hash};
  const confirmed = {txid, vout: 0, amount_sat: 1000, height, block_hash};
  let outputs = [confirmed], tipHash = block_hash, outputsUnavailable = false;
  let releaseRaw;
  const calls = [];
  const fetcher = async (url, init) => {
    const request = JSON.parse(init.body);
    calls.push(url.split("/").at(-1));
    if (url.endsWith("/window")) return json({...frame, headers_hex: checkpointHeaderWindow.join("") + header_hex});
    if (url.endsWith("/raw")) {
      if (!releaseRaw) await new Promise((resolve, reject) => {
        releaseRaw = resolve;
        init.signal.addEventListener("abort", () => reject(init.signal.reason), {once: true});
      });
      return json({...frame, txid, tx_hex: raw});
    }
    if (url.endsWith("/outputs")) {
      releaseRaw();
      assert.equal(request.scripthash, scripthash);
      if (outputsUnavailable) return new Response(null, {status: 502});
      return json({...frame, scripthash, height, tip_hash: tipHash, outputs});
    }
    if (url.endsWith("/status")) return new Response(null, {status: 502});
    if (url.endsWith("/position")) return json({...frame, scripthash, txid, height, block_hash, mempool: false});
    assert.fail(url);
  };
  const clock = () => String(Number(nativeMtp(chain, header_hex)) + 60);
  const config = {chain, max_tip_age_seconds: "200"};
  const reader = new BrowserSignetReader({...config, demo_trust_electrum: true, demo_evidence_cache: true}, wasm, fetcher, clock);
  const standard = new BrowserSignetReader(config, wasm, fetcher, clock);
  try {
    const tip = await reader.getVerifiedSnapshot();
    const check = () => reader.getOutpointStatusHints(tip, txid, "0", undefined, script);
    const [hint] = await check();
    assert.deepEqual(hint.chain_utxo, {amount_sat: "1000", script_pubkey: script, confirmations: "1", coinbase: false});
    assert.deepEqual(calls, ["window", "raw", "outputs"]);
    await assert.rejects(reader.getOutpointStatusHints(tip, txid, "0", undefined, "0014" + "34".repeat(20)), /script/i);
    outputs = [{...confirmed, amount_sat: 999}];
    await assert.rejects(check, /amount/i);
    outputs = [{...confirmed, vout: 1}];
    const [missing] = await check();
    assert.equal(missing.chain_utxo, null);
    assert.equal(missing.mempool_utxo, null);
    outputs = [];
    tipHash = "ab".repeat(32);
    await assert.rejects(check, SignetTipMovedError);
    outputs = [confirmed];
    tipHash = block_hash;
    outputsUnavailable = true;
    await assert.rejects(check, /Electrum outputs unavailable/);
    assert.ok(!calls.includes("status"));
    await assert.rejects(standard.getOutpointStatusHints(await standard.getVerifiedSnapshot(), txid, "0"), /Electrum status unavailable/);
    assert.equal(calls.at(-1), "status");
  } finally { reader.close(); standard.close(); }
});

test("demo funding and watch snapshots refresh the tip and reload the window only when it moves", async () => {
  const chain = "purity", first = fixtures[chain];
  const next = JSON.parse(readFileSync(new URL("../../specs/chain-profiles/signet-header-successors.json", import.meta.url)))[chain].successors[0];
  let moved = false, failed = false;
  const calls = [];
  const reader = new BrowserSignetReader({chain, max_tip_age_seconds: "7200", demo_trust_electrum: true}, wasm, async url => {
    const method = url.split("/").at(-1);
    calls.push(method);
    const frame = {chain, activation_block_hash:first.block_hash, tip_height: moved ? 327023 : 327022,
      tip_hash:moved ? next.block_hash : first.block_hash};
    if (method === "headers") return failed ? new Response(null, {status:502}) : json({...frame, headers_hex:null});
    assert.equal(method, "window");
    const headers = [...checkpointHeaderWindow, first.header_hex];
    if (moved) headers.push(next.header_hex);
    return json({...frame, headers_hex: headers.slice(-12).join("")});
  }, () => String(Number(nativeMtp(chain, first.header_hex + next.header_hex)) + 60));
  try {
    const initial = await reader.getIndexedSnapshot();
    const warm = await reader.getWatchSnapshot(initial.height);
    assert.equal(warm.tip_hash, initial.tip_hash);
    assert.throws(() => reader.assertCurrentSnapshot(initial));
    assert.deepEqual(calls, ["window", "headers"]);
    moved = true;
    const refreshed = await reader.getIndexedSnapshot();
    assert.equal(refreshed.tip_hash, next.block_hash);
    assert.deepEqual(calls.slice(-2), ["headers", "window"]);
    failed = true;
    await assert.rejects(reader.getIndexedSnapshot(), /headers unavailable/);
    assert.equal(calls.at(-1), "headers");
  } finally {reader.close();}
});
