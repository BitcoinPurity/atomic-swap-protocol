import {recoveryIndex} from '../helpers/recovery-index.mjs';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';
import { riskBranch, riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import { readerConfig } from '../helpers/isolation-reader.mjs';
import { nostrFilter, wrap } from '../helpers/nostr.mjs';
const native = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture = riskFixture('SELL', 'maker', { mailboxNamespace: 'private-intake', anchor: Math.floor(Date.now() / 1000) - 1 }), context = fixture.context;
const branches = Object.fromEntries(Object.entries(fixture.legs).map(([name,leg])=>[name,riskBranch(leg)])), actor = context.order.author_pubkey;
const peer = fixture.request.first_notice.payload.ready_events.find(e => e.author_pubkey !== actor);
const own = fixture.request.first_notice.payload.ready_events.find(e => e.author_pubkey === actor);
const key = n => n.toString(16).padStart(64, '0');
const seal = (inner = peer, nonce = 71) => native.seal_event(JSON.stringify(inner), JSON.stringify(context.order), key(inner.author_pubkey === actor ? 1 : 2), JSON.stringify({ nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2) }), context.now_utc);
const abort=signRiskEvent(peer,e=>{e.message_type='ABORT';e.payload={trade_id:context.accept.payload.trade_id,agreement_id:context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},2), abortOuter=seal(abort,101);
const outer = seal(), copy = seal(peer, 81), servers = [], endpoints = {};
let relay, relayUrl, mode = 'normal', frames = [];
test.beforeAll(async () => {
  for (const name of ['first', 'second']) {
    const service = createServer(async (req, res) => {
      res.setHeader('access-control-allow-origin', 'http://127.0.0.1:18080'); res.setHeader('access-control-allow-methods', 'POST, OPTIONS'); res.setHeader('access-control-allow-headers', 'content-type');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      let raw = ''; for await (const chunk of req) raw += chunk;
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(recoveryIndex(native,branches[name],context.now_utc,[],JSON.parse(raw))));
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve)); servers.push(service); endpoints[name] = `http://127.0.0.1:${service.address().port}/v1/query`;
  }
  relay = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(resolve => relay.once('listening', resolve)); relayUrl = `ws://127.0.0.1:${relay.address().port}/`;
  relay.on('connection', ws => ws.on('message', raw => {
    const f = JSON.parse(raw.toString()); frames.push(f);
    if (f[0] !== 'REQ') return;
    const id = f[1], send = json => ws.send(JSON.stringify(['EVENT', id, wrap(JSON.parse(json))])), live = () => ws.send(JSON.stringify(['EOSE', id]));
    if (mode === 'negotiation_before_ready') { send(seal(context.take, 91)); send(outer); live(); send(copy); return; }
    let encrypted = ['abort','abort_then_ready'].includes(mode)?abortOuter:outer;
    if (mode === 'self') encrypted = seal(own);
    if (mode === 'forged') encrypted = JSON.stringify({ ...JSON.parse(outer), signature: '00'.repeat(64) });
    if (mode === 'bad-role') encrypted = seal(signRiskEvent(peer, e => { e.payload.sender_role = 'Initiator'; }, 2));
    if (mode === 'bad-aad') encrypted = JSON.stringify(signRiskEvent(JSON.parse(outer), e => { e.nonce = 'aa'.repeat(32); }, 2));
    send(encrypted); live();
    if (mode === 'normal'||mode==='abort_then_ready') send(mode==='abort_then_ready'?outer:copy);
  }));
});
test.afterAll(async () => { for (const ws of relay.clients) ws.terminate(); await new Promise(resolve => relay.close(resolve)); for (const s of servers) await new Promise(resolve => s.close(resolve)); });
test.beforeEach(() => { mode = 'normal'; frames = []; });
const args = (namespace, settings = {}) => ({ context, actor, own, peer, namespace, relayUrl, settings, configs: Object.fromEntries(['first', 'second'].map(name => [name, readerConfig(branches[name], { endpoint: endpoints[name] })])) });

async function exercise(page, namespace, settings = {}) {
  await page.goto('/');
  return page.evaluate(async ({ context, actor, namespace, relayUrl, configs, settings, own, peer }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserSwapJournal, BROWSER_JOURNAL_DB } = await import('/dist/journal.js'), { BrowserChainBackend } = await import('/dist/chain-backend.js'), { BrowserSwapWatcher } = await import('/dist/watcher.js');
    const raw = JSON.stringify(context), control = new wasm.BrowserSwapState(raw, actor), meta = JSON.parse(control.snapshot()); control.free();
    const localKey = new Uint8Array(32).fill(51), journal = await BrowserSwapJournal.create(namespace, localKey, { trade_id: meta.trade_id, agreement_id: meta.agreement_id, state: meta.state, private_material: { signed_context_json: raw, local_author_pubkey: actor }, runtime: {}, outbox: [] });
    let result;
    try { result = await journal.withWriter(async writer => {
      let entered = false, committed = false, deniedAfter = false, time = context.now_utc, outcome, error, round = 0;
      const cancelled = new AbortController(), proxy = { ...writer, commit: async (revision, snapshot) => {
        if (!entered && (snapshot.private_material.private_peer_ready !== undefined||snapshot.private_material.private_peer_abort !== undefined)) {
          entered = true;
          if (settings.storage_failure) throw Error('fixture private commit failure');
          if (settings.delay_commit) await new Promise(resolve => setTimeout(resolve, 450));
          if (settings.abort_commit) cancelled.abort();
          const r = await writer.commit(revision, snapshot); committed = true; return r;
        }
        return writer.commit(revision, snapshot);
      } };
      const readers = Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, new BrowserChainBackend(config, wasm, undefined, () => time)]));
      const watcher = new BrowserSwapWatcher(proxy, raw, actor, wasm, readers, { interval_ms: 1, clock: () => time }), stop = new AbortController();
      await watcher.run(async () => {
        if (++round !== 1) { stop.abort(); return; }
        if (typeof watcher.pollPrivateReady !== 'function') throw Error('missing private intake');
        if (settings.expired) time = peer.expires_at;
        try {
          outcome = await watcher[settings.control?'pollPrivateControl':'pollPrivateReady']((settings.wrong_key ? 22 : 21).toString(16).padStart(64, '0'), settings.endpoint ?? relayUrl, { timeout_ms: settings.delay_commit ? 200 : 500, signal: cancelled.signal });
          if (settings.second_relay) await watcher[settings.control?'pollPrivateControl':'pollPrivateReady']('15'.padStart(64, '0'), settings.second_relay, { timeout_ms: 500 });
        } catch (e) { error = String(e); }
        if (settings.storage_failure || settings.delay_commit || settings.abort_commit) try { await watcher.queueLocalReady(JSON.stringify(own)); } catch { deniedAfter = true; }
        stop.abort();
      }, stop.signal);
      const saved = (await writer.read()).snapshot;
      const disk = await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_JOURNAL_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, tx = db.transaction('journals'), q = tx.objectStore('journals').get(namespace); tx.oncomplete = () => { db.close(); resolve(q.result); }; }; });
      return { saved, outcome, error, entered, committed, deniedAfter, encrypted: !JSON.stringify(disk).includes(peer.event_id) && !JSON.stringify(disk).includes('private_peer_ready')&&!JSON.stringify(disk).includes('private_peer_abort'), active: watcher.active };
    }); } finally { journal.close(); }
    const reopened = await BrowserSwapJournal.open(namespace, localKey);
    try { result.cold = await reopened.withWriter(async writer => {
      const readers = Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, new BrowserChainBackend(config, wasm, undefined, () => context.now_utc)])), watcher = new BrowserSwapWatcher(writer, raw, actor, wasm, readers, { interval_ms: 1, clock: () => context.now_utc }), stop = new AbortController();
      let rejected = false;
      await watcher.run(async () => { try { await watcher.pollPrivateReady('15'.padStart(64, '0'), relayUrl, { timeout_ms: 10 }); } catch { rejected = true; } stop.abort(); }, stop.signal);
      return { rejected, saved: (await writer.read()).snapshot };
    }); } finally { reopened.close(); }
    return result;
  }, args(namespace, settings));
}

test('Chrome active watcher authenticates snapshot and live READY, encrypts immutable evidence and cold reload never subscribes', async ({ page }) => {
  const r = await exercise(page, 'b1'.repeat(32));
  expect(r.error).toBeUndefined(); expect(r.outcome).toEqual({ snapshot_complete: true, received: 2, changed: 1 }); expect(r.encrypted).toBe(true); expect(r.active).toBe(false);
  expect(r.saved.state.peer_ready).toBe(true); expect(r.saved.state.funding_released).toBe(false); expect(r.saved.state.secret_exposure_possible).toBe(false); expect(r.saved.outbox).toEqual([]);
  expect(r.saved.private_material.private_peer_ready.outer_event_json).toBe(outer); expect(r.saved.runtime.private_ready_sources[relayUrl].cursor).toMatch(/^[0-9]+:2$/);
  expect(r.cold.rejected).toBe(true); expect(r.cold.saved.state.recovery_only).toBe(true); expect(r.cold.saved.private_material.private_peer_ready).toEqual(r.saved.private_material.private_peer_ready);
  const subscriptions = frames.filter(f => f[0] === 'REQ'); expect(subscriptions).toHaveLength(1);
  expect(subscriptions[0][2]).toEqual(nostrFilter({ message_types: ['PRIVATE'], authors: [peer.author_pubkey], mailboxes: [context.order.payload.contact.recipient_mailbox] }));
});
test('Chrome READY watcher safely demultiplexes authenticated TAKE in the same mailbox before peer READY', async ({ page }) => {
  mode = 'negotiation_before_ready'; const r = await exercise(page, 'b2'.repeat(32));
  expect(r.error).toBeUndefined(); expect(r.outcome).toEqual({ snapshot_complete: true, received: 3, changed: 1 });
  expect(r.saved.state.peer_ready).toBe(true); expect(r.saved.state.funding_released).toBe(false); expect(r.saved.outbox).toEqual([]);
});
for (const fault of ['bad-role', 'bad-aad']) test(`Chrome rejects ${fault} without deriving funds permission`, async ({ page }) => {
  mode = fault; const r = await exercise(page, (190 + ['bad-role', 'bad-aad'].indexOf(fault)).toString(16).repeat(32));
  expect(r.error).toBeDefined(); expect(r.saved.state.peer_ready).toBe(false); expect(r.saved.state.funding_released).toBe(false);
  expect(r.saved.runtime.private_ready_sources).toBeUndefined();
});
for (const [name, settings] of Object.entries({ wrong_key: { wrong_key: true }, plaintext: { endpoint: 'ws://relay.example/' }, expired: { expired: true }, storage: { storage_failure: true }, timeout: { delay_commit: true }, cancelled: { abort_commit: true } })) test(`Chrome private intake ${name} fences pending work before writer release`, async ({ page }) => {
  const r = await exercise(page, (200 + Object.keys({ wrong_key: 0, plaintext: 0, expired: 0, storage: 0, timeout: 0, cancelled: 0 }).indexOf(name)).toString(16).repeat(32), settings);
  if (name === 'expired') {
    expect(r.error).toBeUndefined(); expect(r.outcome).toEqual({ snapshot_complete: true, received: 0, changed: 0 });
    expect(r.entered).toBe(false); expect(r.committed).toBe(false); expect(r.saved.state.peer_ready).toBe(false);
    expect(r.saved.private_material.private_peer_ready).toBeUndefined(); expect(r.saved.runtime.private_ready_sources).toBeUndefined();
    expect(r.saved.state.secret_exposure_possible).toBe(false); expect(r.cold.saved.state.peer_ready).toBe(false);
    expect(r.cold.saved.private_material.private_peer_ready).toBeUndefined(); expect(r.cold.saved.runtime.private_ready_sources).toBeUndefined();
  } else expect(r.error).toBeDefined();
  expect(r.active).toBe(false); expect(r.saved.state.funding_released).toBe(false); expect(r.saved.outbox).toEqual([]);
  if (['wrong_key', 'plaintext'].includes(name)) expect(frames).toEqual([]);
  if (name === 'storage') { expect(r.committed).toBe(false); expect(r.saved.state.peer_ready).toBe(false); expect(r.deniedAfter).toBe(true); }
  if (['timeout', 'cancelled'].includes(name)) { expect(r.entered).toBe(true); expect(r.committed).toBe(true); expect(r.deniedAfter).toBe(true); }
});

for (const [fault, namespace, settings] of [['forged', 'e7', { expired: true }], ['self', 'e8', {}]]) test(`Chrome drops ${fault} PRIVATE without advancing peer evidence or funds permission`, async ({ page }) => {
  mode = fault; const r = await exercise(page, namespace.repeat(32), settings);
  expect(r.error).toBeUndefined(); expect(r.outcome).toEqual({ snapshot_complete: true, received: 0, changed: 0 }); expect(r.entered).toBe(false); expect(r.committed).toBe(false);
  expect(r.saved.state.peer_ready).toBe(false); expect(r.saved.state.funding_released).toBe(false); expect(r.saved.state.secret_exposure_possible).toBe(false); expect(r.saved.outbox).toEqual([]);
  expect(r.saved.private_material.private_peer_ready).toBeUndefined(); expect(r.saved.runtime.private_ready_sources).toBeUndefined(); expect(r.active).toBe(false);
  expect(r.cold.saved.private_material.private_peer_ready).toBeUndefined(); expect(r.cold.saved.runtime.private_ready_sources).toBeUndefined();
});

test('Chrome actual watcher receives one signed READY through two replaceable native Rust relays', async ({ page }) => {
  await page.goto('/');
  for (const url of ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws']) {
    const ack = await page.evaluate(async ({ url, outer }) => { const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { NostrRelaySocket } = await import('/dist/nostr-relay.js'); return new Promise((resolve, reject) => {
      const socket = new NostrRelaySocket(url, wasm), timer = setTimeout(() => { socket.close(); reject(Error('fixture publication timeout')); }, 1000);
      socket.onopen = () => socket.send(JSON.stringify({ type: 'HELLO', request_id: 'h', versions: ['1'] }));
      socket.onerror = () => { clearTimeout(timer); reject(Error('fixture relay connection failed')); };
      socket.onmessage = e => { const f = JSON.parse(e.data); if (f.type === 'ERROR') { clearTimeout(timer); socket.close(); reject(Error('fixture relay: ' + f.code)); } if (f.type === 'WELCOME') socket.send(JSON.stringify({ type: 'PUBLISH', request_id: 'p', event: JSON.parse(outer) })); if (f.type === 'ACK') { clearTimeout(timer); socket.close(); resolve(f); } };
    }); }, { url, outer });
    expect(ack.accepted).toBe(true);
  }
  const r = await exercise(page, 'd9'.repeat(32), { endpoint: 'ws://127.0.0.1:18877/ws', second_relay: 'ws://127.0.0.1:18878/ws' });
  expect(r.error).toBeUndefined(); expect(r.saved.state.peer_ready).toBe(true); expect(Object.keys(r.saved.runtime.private_ready_sources)).toHaveLength(2);
  expect(r.saved.private_material.private_peer_ready.outer_event_id).toBe(JSON.parse(outer).event_id); expect(r.saved.state.secret_exposure_possible).toBe(false);
});

test('Chrome peer ABORT atomically persists signed cause, ignores later READY and survives cold isolation',async({page})=>{
 mode='abort_then_ready';const r=await exercise(page,'e1'.repeat(32),{control:true});
 expect(r.error).toBeUndefined();expect(r.outcome).toEqual({snapshot_complete:true,received:2,changed:1});
 expect(r.saved.state.recovery_only).toBe(true);expect(r.saved.state.peer_ready).toBe(false);expect(r.saved.state.funding_released).toBe(false);expect(r.saved.outbox).toEqual([]);
 expect(r.saved.private_material.private_peer_abort.inner_event_id).toBe(abort.event_id);expect(r.saved.runtime.watch_pause_causes.map(x=>x.reason)).toEqual(['PEER_ABORT']);
 expect(r.saved.runtime.private_abort_sources[relayUrl].cursor).toMatch(/^[0-9]+:1$/);expect(r.cold.saved.private_material.private_peer_abort).toEqual(r.saved.private_material.private_peer_abort);expect(r.cold.saved.runtime.watch.paused).toBe(true);expect(r.encrypted).toBe(true);
});
test('Chrome peer ABORT write failure fences the job without committing cause or cursor',async({page})=>{
 mode='abort_then_ready';const r=await exercise(page,'e2'.repeat(32),{control:true,storage_failure:true});
 expect(r.error).toBeDefined();expect(r.entered).toBe(true);expect(r.committed).toBe(false);expect(r.deniedAfter).toBe(true);expect(r.saved.private_material.private_peer_abort).toBeUndefined();expect(r.saved.runtime.private_abort_sources).toBeUndefined();expect(r.saved.runtime.watch_pause_causes).toEqual([]);
});
test('Chrome collects immutable peer ABORT through two replaceable native relays while paused',async({page})=>{
 await page.goto('/');for(const url of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']){
  const ack=await page.evaluate(async({url,event})=>{const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const{NostrRelaySocket}=await import('/dist/nostr-relay.js');return new Promise((resolve,reject)=>{
   const socket=new NostrRelaySocket(url,wasm),timer=setTimeout(()=>{socket.close();reject(Error('fixture ABORT publication timeout'));},1000);
   socket.onopen=()=>socket.send(JSON.stringify({type:'HELLO',request_id:'h',versions:['1']}));
   socket.onerror=()=>{clearTimeout(timer);reject(Error('fixture relay connection failed'));};
   socket.onmessage=e=>{const f=JSON.parse(e.data);if(f.type==='ERROR'){clearTimeout(timer);socket.close();reject(Error('fixture relay: '+f.code));}if(f.type==='WELCOME')socket.send(JSON.stringify({type:'PUBLISH',request_id:'p',event:JSON.parse(event)}));if(f.type==='ACK'){clearTimeout(timer);socket.close();resolve(f);}};
  });},{url,event:abortOuter});expect(ack.accepted).toBe(true);
 }
 const r=await exercise(page,'e3'.repeat(32),{control:true,endpoint:'ws://127.0.0.1:18877/ws',second_relay:'ws://127.0.0.1:18878/ws'});
 expect(r.error).toBeUndefined();expect(r.saved.private_material.private_peer_abort.inner_event_id).toBe(abort.event_id);expect(Object.keys(r.saved.runtime.private_abort_sources)).toHaveLength(2);expect(r.saved.state.recovery_only).toBe(true);expect(r.saved.runtime.watch.paused).toBe(true);expect(r.saved.outbox).toEqual([]);
});

test('Chrome active READY entry routes ABORT without attempting readiness activation',async({page})=>{
 mode='abort';const r=await exercise(page,'e4'.repeat(32));expect(r.error).toBeUndefined();expect(r.outcome).toEqual({snapshot_complete:true,received:1,changed:1});expect(r.saved.state.peer_ready).toBe(false);expect(r.saved.runtime.watch.paused).toBe(true);expect(r.saved.private_material.private_peer_abort.inner_event_id).toBe(abort.event_id);
});

test('Chrome active READY poll preserves an ABORT received before a late READY in the same subscription',async({page})=>{
 mode='abort_then_ready';const r=await exercise(page,'e5'.repeat(32));
 expect(r.error).toBeUndefined();expect(r.outcome).toEqual({snapshot_complete:true,received:2,changed:1});
 expect(r.saved.state.peer_ready).toBe(false);expect(r.saved.state.recovery_only).toBe(true);expect(r.saved.runtime.watch.paused).toBe(true);
 expect(r.saved.private_material.private_peer_abort.inner_event_id).toBe(abort.event_id);expect(r.saved.private_material.private_peer_ready).toBeUndefined();expect(r.saved.runtime.private_ready_sources).toBeUndefined();
 expect(r.saved.state.funding_released).toBe(false);expect(r.saved.state.secret_exposure_possible).toBe(false);expect(r.saved.outbox).toEqual([]);
 expect(r.cold.saved.private_material.private_peer_abort).toEqual(r.saved.private_material.private_peer_abort);expect(r.cold.rejected).toBe(true);
});
