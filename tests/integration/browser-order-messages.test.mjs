import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import { half } from '../helpers/order-ledger.mjs';
import { BrowserPrivateReceiver } from '../../web/dist/private-relay.js';
import { nostrFilter, wrap } from '../helpers/nostr.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const f = riskFixture(), c = f.context, key = n => n.toString(16).padStart(64, '0');
const context = party => JSON.stringify({ order_json: JSON.stringify(c.order), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c[party === 'maker' ? 'order' : 'take'].author_pubkey, ...(party === 'taker' ? { take_json: JSON.stringify(c.take) } : {}) });
const seal = (inner, recipient, author = 2, nonce = 81) => wasm.seal_event(JSON.stringify(inner), JSON.stringify(recipient), key(author), JSON.stringify({ nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2) }), c.now_utc);
const take = seal(c.take, c.order), accept = seal(c.accept, c.take, 1);
const otherTakeReply = seal(half(c, '94').accept, c.take, 1);
async function receive(party = 'maker', mode = 'normal', settings = {}) {
  const original = globalThis.WebSocket, sent = [], calls = [], seen = new Set(); let opened = 0, time = c.now_utc, entered = false, drained = false;
  const stop = new AbortController();
  class Socket {
    extensions = 'permessage-deflate; client_no_context_takeover'; constructor() {
      opened++;
      if (settings.open_delay) setTimeout(() => this.onopen?.(), settings.open_delay);
      else queueMicrotask(() => this.onopen?.());
    }
    close() {}
    send(raw) {
      const message = JSON.parse(raw); sent.push(message);
      if (message[0] !== 'REQ') return;
      const id = message[1], stored = [];
      if (settings.single_tag_relay && Object.keys(message[2]).filter(name => name.startsWith('#')).length > 1) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(['EOSE', id]) }));
        return;
      }
      let outer = party === 'maker' ? take : accept;
      if (mode === 'bad-amount') outer = seal(signRiskEvent(c.take, e => { e.payload.quote_amount = '1'; }, 2), c.order);
      if (mode === 'bad-aad') outer = JSON.stringify(signRiskEvent(JSON.parse(take), e => { e.nonce = key(95); }, 2));
      if (mode === 'clock') time = String(BigInt(time) - 1n);
      if (mode === 'expired') time = (party === 'maker' ? c.take : c.accept).expires_at;
      if (mode === 'unrelated') {
        const ready = f.request.first_notice.payload.ready_events.find(e => e.author_pubkey === c.take.author_pubkey);
        stored.push(seal(ready, c.order));
      }
      if (mode === 'poisoned') stored.push(seal(signRiskEvent(c.take, e => { e.payload.quote_amount = '1'; }, 2), c.order));
      if (mode === 'other-take') outer = otherTakeReply;
      stored.push(outer);
      const emit = value => this.onmessage?.({ data: JSON.stringify(value) });
      queueMicrotask(() => {
        for (const event of stored) emit(['EVENT', id, wrap(JSON.parse(event))]);
        if (mode !== 'incomplete') emit(['EOSE', id]);
        if (mode === 'normal') emit(['EVENT', id, wrap(JSON.parse(outer))]);
      });
    }
  }
  globalThis.WebSocket = Socket;
  const verifier = settings.slow_pin ? { ...wasm, browser_order_mailbox(...args) { const until = performance.now() + 20; while (performance.now() < until) {} return wasm.browser_order_mailbox(...args); } } : wasm;
  let result, error;
  try {
    const receiver = new BrowserPrivateReceiver(verifier, () => time);
    assert.equal(typeof receiver.receiveOrder, 'function');
    try { result = await receiver.receiveOrder(context(party), key(settings.wrong_key ? 23 : party === 'maker' ? 21 : 22), settings.endpoint ?? 'ws://127.0.0.1:18877/ws', async (candidate, outer, source, check) => {
      entered = true; check();
      if (settings.fail_storage) throw Error('fixture storage failure');
      if (settings.sink_delay) await settings.sink_delay();
      if (settings.abort) stop.abort();
      drained = true; check();
      const changed = !seen.has(candidate.inner_event_id); seen.add(candidate.inner_event_id); calls.push({ candidate, outer, source }); return { changed };
    }, { timeout_ms: settings.slow_pin ? 1 : settings.timeout_ms, signal: stop.signal, check() {} }); } catch (e) { error = e; }
    return { result, error, calls, sent, opened, entered, drained };
  } finally { globalThis.WebSocket = original; }
}
test('browser order receiver authenticates TAKE before sink and uses unpinned maker authors only until TAKE is selected', async () => {
  const r = await receive(); assert.equal(r.error, undefined); assert.deepEqual(r.result, { snapshot_complete: true, received: 1, changed: 1 });
  assert.equal(r.calls.length, 1); assert.equal(r.calls[0].candidate.message_type, 'TAKE'); assert.equal(r.calls[0].candidate.funds_authorized, false);
  const req = r.sent.find(m => m[0] === 'REQ'); assert.deepEqual(req[2], nostrFilter({ message_types: ['PRIVATE'], mailboxes: [c.order.payload.contact.recipient_mailbox] }));
  assert.equal(r.calls[0].outer, take); assert.match(r.calls[0].source.cursor, /^[0-9]+:1$/);
});
test('browser taker receives only the frozen TAKE reply and returns a verified compatible signed context', async () => {
  const r = await receive('taker', 'normal', { single_tag_relay: true }); assert.equal(r.error, undefined); assert.equal(r.result.changed, 1);
  assert.equal(r.calls[0].candidate.trade_id, c.accept.payload.trade_id); assert.equal(JSON.parse(r.calls[0].candidate.signed_context_json).take.event_id, c.take.event_id);
  assert.deepEqual(r.sent.find(m => m[0] === 'REQ')[2], { '#b': [c.take.payload.contact.recipient_mailbox], limit: 1024 });
});
test('shared mailbox unrelated READY and another TAKE reply are authenticated but never enter negotiation sink', async () => {
  const r = await receive('maker', 'unrelated'); assert.equal(r.error, undefined); assert.equal(r.result.received, 2); assert.equal(r.calls.length, 1);
  const other = await receive('taker', 'other-take'); assert.equal(other.error, undefined); assert.equal(other.result.received, 1); assert.equal(other.result.changed, 0); assert.equal(other.calls.length, 0);
});
test('browser clock regression cannot reach authenticated order sink', async () => {
  const r = await receive('maker', 'clock'); assert(r.error); assert.equal(r.calls.length, 0);
});
test('an expired TAKE remains outside the order sink without invalidating an otherwise complete snapshot', async () => {
  const r = await receive('maker', 'expired'); assert.equal(r.error, undefined); assert.equal(r.calls.length, 0);
  assert.deepEqual(r.result, {snapshot_complete: true, received: 0, changed: 0});
});
test('an expired ACCEPT remains outside the taker sink even when the mailbox query succeeds', async () => {
  const r = await receive('taker', 'expired', { single_tag_relay: true });
  assert.equal(r.error, undefined);
  assert.equal(r.calls.length, 0);
  assert.deepEqual(r.result, { snapshot_complete: true, received: 0, changed: 0 });
});
test('signed but semantically invalid TAKE cannot poison delivery of the next valid candidate', async () => {
  const r = await receive('maker', 'poisoned'); assert.equal(r.error, undefined); assert.equal(r.calls.length, 1); assert.equal(r.result.received, 2); assert.equal(r.result.changed, 1);
});
for (const fault of ['bad-amount', 'bad-aad']) test(`browser ${fault} is rejected before sink without granting authority`, async () => {
  const r = await receive('maker', fault); assert.equal(r.error, undefined); assert.equal(r.calls.length, 0); assert.equal(r.result.changed, 0);
});
test('browser snapshot without EOSE cannot claim complete delivery or reach the sink', async () => {
  const r = await receive('maker', 'incomplete'); assert(r.error); assert.equal(r.calls.length, 0); assert.equal(r.result, undefined);
});
for (const settings of [{ wrong_key: true }, { slow_pin: true }, { endpoint: 'ws://relay.example/' }]) test(`browser invalid preflight ${JSON.stringify(settings)} cannot connect`, async () => {
  const r = await receive('maker', 'normal', settings); assert(r.error); assert.equal(r.opened, 0);
});
for (const settings of [{ fail_storage: true }, { abort: true }]) test(`browser order sink failure or cancellation ${JSON.stringify(settings)} is drained and not accepted`, async () => {
  const r = await receive('maker', 'normal', settings); assert(r.error); assert.equal(r.entered, true); assert.equal(r.calls.length, 0); assert.equal(r.drained, !settings.fail_storage);
});

test('browser order sink is drained and not accepted when its deadline expires', async t => {
  const timeout_ms = 30;
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await receive('maker', 'normal', {
    timeout_ms,
    async sink_delay() {
      elapsed = timeout_ms;
      t.mock.timers.tick(timeout_ms);
      // Let the receiver observe the timeout while the sink is still pending.
      await new Promise(resolve => setImmediate(resolve));
    },
  });
  assert(r.error);
  assert.equal(r.entered, true);
  assert.equal(r.drained, true);
  assert.equal(r.calls.length, 0);
});

test('order receiver fixture keeps a valid snapshot within the production default receive budget', async () => {
  const r = await receive('maker', 'normal', { open_delay: 150 });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.result, { snapshot_complete: true, received: 1, changed: 1 });
});
