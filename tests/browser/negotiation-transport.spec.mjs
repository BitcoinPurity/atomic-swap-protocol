import { test, expect } from '@playwright/test';
import { riskFixture } from '../helpers/reveal-risk.mjs';
import { half } from '../helpers/order-ledger.mjs';
import { independentlyOpen } from '../helpers/private-envelope.mjs';
import { bindingMaterial } from '../helpers/swap-binding.mjs';
import { WebSocketServer } from 'ws';
import {registerPrivateRelayTrace} from '../helpers/private-relay-protocol-trace.mjs';
registerPrivateRelayTrace(test);
const key = n => n.toString(16).padStart(64, '0');
const urls = ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws'];
let server, fakeUrl, mode = 'accept', publications = 0;
test.beforeAll(async () => {
  server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(resolve => server.once('listening', resolve)); fakeUrl = `ws://127.0.0.1:${server.address().port}/`;
  server.on('connection', socket => socket.on('message', raw => {
    const message = JSON.parse(raw.toString());
    if (message[0] !== 'EVENT') return;
    publications++; if (mode === 'drop') { socket.close(); return; }
    const ok = ['OK', mode === 'wrong_id' ? '00'.repeat(32) : message[1].id, mode !== 'reject', mode === 'reject' ? 'rate-limited: fixture' : ''];
    socket.send(JSON.stringify(mode === 'malformed' ? ok.slice(0, 3) : ok));
  }));
});
test.afterAll(async () => { for (const client of server.clients) client.terminate(); await new Promise(resolve => server.close(resolve)); });
test.beforeEach(() => { mode = 'accept'; publications = 0; });
for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) for (const maker of [false, true]) test(`Chrome ${side}/${role} durable ${maker ? 'ACCEPT' : 'TAKE'} sends through two replaceable relays`, async ({ page }) => {
  await page.goto('/'); const c = riskFixture(side, role, { anchor: Math.floor(Date.now() / 1000) - 1 }).context;
  const result = await page.evaluate(async ({ c, maker, urls }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserNegotiationPublisher } = await import('/dist/negotiation-transport.js');
    const localKey = new Uint8Array(32).fill(71), options = { clock: () => c.now_utc };
    let journal;
    if (maker) {
      const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js');
      journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, localKey, wasm, options);
      await journal.accept(JSON.stringify(c.take), JSON.stringify(c.accept));
    } else {
      const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
      const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey });
      journal = await BrowserTakerIntentJournal.create(context, JSON.stringify(c.order.payload.initiator_party === 'taker' ? { secret_hex: '07'.repeat(32) } : {}), localKey, wasm, options);
    }
    const event = maker ? c.accept : c.take, id = event.event_id + ':' + event.message_type, scalar = (maker ? 1 : 2).toString(16).padStart(64, '0');
    try {
      const publisher = new BrowserNegotiationPublisher(journal, wasm, { ...options, timeout_ms: 1000 });
      const first = await publisher.publish(id, scalar, urls[0]);
      const automatic = await publisher.publish(id, scalar, urls[1]);
      const second = await publisher.publish(id, scalar, urls[1], { republish: true });
      const saved = await journal.read(), original = JSON.parse(maker ? saved.ledger_json : saved.intent_json);
      const envelopes = saved.transport.map(a => JSON.parse(a.outer_json));
      const documentUnchanged = maker ? original.reserved_amount === '100000000' && original.entries.length === 1 : original.replies.length === 0;
      journal.close();
      const module = await import(maker ? '/dist/order-journal.js' : '/dist/taker-intent.js');
      const cold = maker ? await module.BrowserMakerOrderJournal.open(c.order.event_id, localKey, wasm, options) : await module.BrowserTakerIntentJournal.open(c.take.event_id, localKey, wasm, options);
      let coldDenied = false;
      try { const restored = await cold.read(); try { await new BrowserNegotiationPublisher(cold, wasm, options).publish(id, scalar, urls[0]); } catch { coldDenied = true; } return { first, automatic, second, envelopes, count: restored.transport.length, coldDenied, documentUnchanged }; }
      finally { cold.close(); }
    } finally { journal.close(); }
  }, { c, maker, urls });
  expect(result.first.status).toBe('accepted'); expect(result.automatic.status).toBe('already_acknowledged'); expect(result.second.status).toBe('accepted');
  expect(result.count).toBe(2); expect(result.coldDenied).toBe(true); expect(result.documentUnchanged).toBe(true);
  expect(result.envelopes[0].event_id).not.toBe(result.envelopes[1].event_id);
  for (const outer of result.envelopes) expect(await independentlyOpen(outer, key(maker ? 22 : 21))).toEqual(maker ? c.accept : c.take);
});
for (const fault of ['wrong_id', 'malformed', 'drop', 'reject', 'abort_write', 'expire_encrypt', 'abort_complete', 'close_complete']) test(`Chrome negotiation ${fault} preserves durable uncertainty without inventory permission`, async ({ page }) => {
  mode = fault; await page.goto('/'); const c = riskFixture().context;
  const result = await page.evaluate(async ({ c, url, fault }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js'), { BrowserNegotiationPublisher } = await import('/dist/negotiation-transport.js');
    let now = c.now_utc; const localKey = new Uint8Array(32).fill(71), opts = { clock: () => now }, context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey });
    const journal = await BrowserTakerIntentJournal.create(context, '{}', localKey, wasm, opts), cancelled = new AbortController();
    const encrypt = crypto.subtle.encrypt, put = IDBObjectStore.prototype.put, transaction = IDBDatabase.prototype.transaction;
    if (fault === 'expire_encrypt') crypto.subtle.encrypt = async function (...args) { const r = await encrypt.apply(this, args); now = c.take.expires_at; return r; };
    if (fault === 'abort_write') IDBObjectStore.prototype.put = function (...args) { const r = put.apply(this, args); if (this.name === 'intents') this.transaction.abort(); return r; };
    if (['abort_complete', 'close_complete'].includes(fault)) IDBDatabase.prototype.transaction = function (...args) { const t = transaction.apply(this, args); if (args[1] === 'readwrite') t.addEventListener('complete', () => fault === 'close_complete' ? journal.close() : cancelled.abort()); return t; };
    let outcome, retry;
    try {
      const publisher = new BrowserNegotiationPublisher(journal, wasm, { ...opts, timeout_ms: 500 });
      try { outcome = await publisher.publish(c.take.event_id + ':TAKE', (2).toString(16).padStart(64, '0'), url, { signal: cancelled.signal }); } catch { outcome = { status: 'local_failure' }; }
      if (['wrong_id', 'malformed', 'drop', 'reject'].includes(fault)) retry = await publisher.publish(c.take.event_id + ':TAKE', (2).toString(16).padStart(64, '0'), url);
    } finally { crypto.subtle.encrypt = encrypt; IDBObjectStore.prototype.put = put; IDBDatabase.prototype.transaction = transaction; journal.close(); }
    now = c.now_utc; const cold = await BrowserTakerIntentJournal.open(c.take.event_id, localKey, wasm, opts);
    try { const saved = await cold.read(); return { outcome, retry, count: saved.transport.length, pending: saved.transport.filter(a => a.delivery === null).length, recoveryOnly: saved.recovery_only, replies: JSON.parse(saved.intent_json).replies.length }; } finally { cold.close(); }
  }, { c, url: fakeUrl, fault });
  const published = ['wrong_id', 'malformed', 'drop', 'reject'].includes(fault);
  expect(publications).toBe(published ? 1 : 0); expect(result.recoveryOnly).toBe(true); expect(result.replies).toBe(0);
  expect(result.count).toBe(published || ['abort_complete', 'close_complete'].includes(fault) ? 1 : 0);
  expect(result.outcome.status).toBe(published ? fault === 'reject' ? 'rejected' : 'unknown' : 'local_failure');
  if (published) expect(result.retry.status).toBe('retry_requires_consent');
  if (['abort_complete', 'close_complete'].includes(fault)) expect(result.pending).toBe(1);
});
test('Chrome one durable negotiation attempt cannot be transmitted twice within a live scope', async ({ page }) => {
  await page.goto('/'); const c = riskFixture().context;
  const result = await page.evaluate(async c => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
    const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey }), journal = await BrowserTakerIntentJournal.create(context, '{}', new Uint8Array(32).fill(71), wasm, { clock: () => c.now_utc });
    let calls = 0, denied = false;
    try { await journal.withPrivateSender(c.take.event_id + ':TAKE', async port => {
      const key = n => n.toString(16).padStart(64, '0'), view = port.view(), outer = wasm.seal_browser_order_message(view.context_json, view.inner_json, key(2), JSON.stringify({ nonce: key(350), entropy: key(351), aux: key(352) }), c.now_utc);
      const request = await port.attempt(outer, 'ws://127.0.0.1:18877/ws', () => {});
      await port.transmit(request, () => { calls++; }, () => {});
      try { await port.transmit(request, () => { calls++; }, () => {}); } catch { denied = true; }
    }); return { calls, denied }; } finally { journal.close(); }
  }, c); expect(result.calls).toBe(1); expect(result.denied).toBe(true);
});
test('Chrome actual private TAKE receipt selects locally, sends durable ACCEPT and preserves taker transport on reply commit', async ({ page }) => {
  await page.goto('/'); const c = riskFixture('SELL', 'maker', { anchor: Math.floor(Date.now() / 1000) - 1 }).context;
  const result = await page.evaluate(async ({ c, material }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js'), { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js'), { BrowserNegotiationPublisher } = await import('/dist/negotiation-transport.js'), { BrowserPrivateReceiver } = await import('/dist/private-relay.js');
    const key = n => n.toString(16).padStart(64, '0'), opts = { clock: () => c.now_utc, timeout_ms: 1000 }, limits = JSON.stringify(c.asset_limits);
    const makerContext = JSON.stringify({ order_json: JSON.stringify(c.order), asset_limits_json: limits, local_author_pubkey: c.order.author_pubkey }), takerContext = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: limits, local_author_pubkey: c.take.author_pubkey });
    const maker = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), limits, c.order.author_pubkey, new Uint8Array(32).fill(70), wasm, opts), taker = await BrowserTakerIntentJournal.create(takerContext, '{}', new Uint8Array(32).fill(71), wasm, opts);
    try {
      const receiver = new BrowserPrivateReceiver(wasm, () => c.now_utc);
      await new BrowserNegotiationPublisher(taker, wasm, opts).publish(c.take.event_id + ':TAKE', key(2), 'ws://127.0.0.1:18877/ws');
      const accepted = await receiver.receiveOrder(makerContext, key(21), 'ws://127.0.0.1:18877/ws', async (candidate, outer, source, check) => {
        check(); const saved = await maker.accept(candidate.inner_event_json, JSON.stringify(c.accept)); check(); return { changed: !saved.duplicate };
      }, { timeout_ms: 400, check() {} });
      await new BrowserNegotiationPublisher(maker, wasm, opts).publish(c.accept.event_id + ':ACCEPT', key(1), 'ws://127.0.0.1:18878/ws');
      const replied = await receiver.receiveOrder(takerContext, key(22), 'ws://127.0.0.1:18878/ws', async (candidate, outer, source, check) => {
        const saved = await taker.recordReply(outer, key(22), source, { check }); return { changed: !saved.duplicate };
      }, { timeout_ms: 400, check() {} });
      const a = await maker.read(), b = await taker.read(), fresh = await taker.currentReply(); let resendDenied = false;
      try { await new BrowserNegotiationPublisher(taker, wasm, opts).publish(c.take.event_id + ':TAKE', key(2), 'ws://127.0.0.1:18877/ws', { republish: true }); } catch { resendDenied = true; }
      const swap=await taker.createSwap(c.accept.event_id+':ACCEPT',JSON.stringify(material),new Uint8Array(32).fill(51),wasm);let bound;
      try{bound=await swap.withWriter(async w=>{const s=(await w.read()).snapshot;return {trade:s.trade_id,role:s.state.role,funding:s.state.funding_released,ready:s.state.ready_sent,source_id:s.private_material.negotiation_binding.source_id}})}finally{swap.close()}
      return { accepted: accepted.changed, replied: replied.changed, reserved: JSON.parse(a.ledger_json).reserved_amount, replies: JSON.parse(b.intent_json).replies.length, makerAttempts: a.transport.length, takerAttempts: b.transport.length, trade: fresh.candidate.trade_id, resendDenied, fundsAuthorized: fresh.funds_authorized, bound };
    } finally { maker.close(); taker.close(); }
  }, { c, material: bindingMaterial(c,false) });
  expect(result.accepted).toBe(1); expect(result.replied).toBe(1); expect(result.reserved).toBe('100000000'); expect(result.replies).toBe(1); expect(result.makerAttempts).toBe(1); expect(result.takerAttempts).toBe(1); expect(result.trade).toBe(c.accept.payload.trade_id); expect(result.resendDenied).toBe(true); expect(result.fundsAuthorized).toBe(false);
  expect(result.bound.trade).toBe(c.accept.payload.trade_id);expect(result.bound.role).toBe('Participant');expect(result.bound.funding).toBe(false);expect(result.bound.ready).toBe(false);expect(result.bound.source_id).toBe(c.take.event_id);
});
test('Chrome maker subsequent partial acceptance preserves earlier transport history and independent actions', async ({ page }) => {
  await page.goto('/'); const c = riskFixture('SELL', 'maker', { anchor: Math.floor(Date.now() / 1000) - 1 }).context, a = half(c), b = half(c, '93', 3);
  const result = await page.evaluate(async ({ c, a, b }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js'), { BrowserNegotiationPublisher } = await import('/dist/negotiation-transport.js');
    const opts = { clock: () => c.now_utc, timeout_ms: 1000 }, journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, new Uint8Array(32).fill(71), wasm, opts);
    try { const sender = new BrowserNegotiationPublisher(journal, wasm, opts); for (const fill of [a, b]) { await journal.accept(JSON.stringify(fill.take), JSON.stringify(fill.accept)); await sender.publish(fill.accept.event_id + ':ACCEPT', (1).toString(16).padStart(64, '0'), 'ws://127.0.0.1:18877/ws'); }
      const saved = await journal.read(), doc = JSON.parse(saved.ledger_json); return { count: saved.transport.length, entries: doc.entries.length, reserved: doc.reserved_amount, available: doc.available_amount, envelopes: saved.transport.map(a => JSON.parse(a.outer_json)) };
    } finally { journal.close(); }
  }, { c, a, b }); expect(result.count).toBe(2); expect(result.entries).toBe(2); expect(result.reserved).toBe('100000000'); expect(result.available).toBe('0');
  expect(await independentlyOpen(result.envelopes[0], key(22))).toEqual(a.accept); expect(await independentlyOpen(result.envelopes[1], key(23))).toEqual(b.accept);
});
test('Chrome negotiation scope drains ignored writes and revokes escaped callbacks', async ({ page }) => {
  await page.goto('/'); const c = riskFixture().context;
  const result = await page.evaluate(async c => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
    const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey }), journal = await BrowserTakerIntentJournal.create(context, '{}', new Uint8Array(32).fill(71), wasm, { clock: () => c.now_utc });
    let escaped, rejected = false;
    try { await journal.withPrivateSender(c.take.event_id + ':TAKE', async port => {
      escaped = port; const key = n => n.toString(16).padStart(64, '0'), v = port.view(), outer = wasm.seal_browser_order_message(v.context_json, v.inner_json, key(2), JSON.stringify({ nonce: key(350), entropy: key(351), aux: key(352) }), c.now_utc);
      void port.attempt(outer, 'ws://127.0.0.1:18877/ws', () => {}).catch(() => { rejected = true; });
    }); let denied = false; try { escaped.view(); } catch { denied = true; } const s = await journal.read(); return { denied, rejected, count: s.transport.length }; } finally { journal.close(); }
  }, c); expect(result.denied).toBe(true); expect(result.rejected).toBe(true); expect(result.count).toBe(0);
});
test('Chrome a fresh scope cannot transmit an earlier unresolved attempt without creating a new attempt', async ({ page }) => {
  await page.goto('/'); const c = riskFixture().context;
  const result = await page.evaluate(async c => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
    const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey }), journal = await BrowserTakerIntentJournal.create(context, '{}', new Uint8Array(32).fill(71), wasm, { clock: () => c.now_utc });
    let request, calls = 0, denied = false;
    try {
      await journal.withPrivateSender(c.take.event_id + ':TAKE', async port => { const key = n => n.toString(16).padStart(64, '0'), v = port.view(), outer = wasm.seal_browser_order_message(v.context_json, v.inner_json, key(2), JSON.stringify({ nonce: key(350), entropy: key(351), aux: key(352) }), c.now_utc); request = await port.attempt(outer, 'ws://127.0.0.1:18877/ws', () => {}); await port.transmit(request, () => { calls++; }, () => {}); });
      await journal.withPrivateSender(c.take.event_id + ':TAKE', async port => { try { await port.transmit(request, () => { calls++; }, () => {}); } catch { denied = true; } });
      return { calls, denied, count: (await journal.read()).transport.length };
    } finally { journal.close(); }
  }, c); expect(result.calls).toBe(1); expect(result.denied).toBe(true); expect(result.count).toBe(1);
});
