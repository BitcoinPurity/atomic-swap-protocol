import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import { half } from '../helpers/order-ledger.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture = riskFixture(), c = fixture.context;
const key = n => n.toString(16).padStart(64, '0');
const random = nonce => JSON.stringify({ nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2) });
function context(c, local, withTake = local === 'taker') {
  return JSON.stringify({ order_json: JSON.stringify(c.order), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c[local === 'maker' ? 'order' : 'take'].author_pubkey, ...(withTake ? { take_json: JSON.stringify(c.take) } : {}) });
}
function generic(inner, to, scalar = 2) { return wasm.seal_event(JSON.stringify(inner), JSON.stringify(to), key(scalar), random(81), c.now_utc); }
const digest = (tag, value) => { const h = createHash('sha256').update(tag).digest(); return createHash('sha256').update(Buffer.concat([h, h, Buffer.from(canonicalize(value))])).digest('hex'); };
function reject(c) { return signRiskEvent(c.order, e => { e.message_type = 'REJECT'; e.nonce = key(93); e.payload = { order_id: c.order.event_id, take_id: c.take.event_id, reason_code: 'maker-declined' }; }, 1); }

test('pre-agreement native private TAKE and ACCEPT pin identities in all fixed roles and produce compatible signed contexts', () => {
  assert.equal(typeof wasm.browser_order_mailbox, 'function'); assert.equal(typeof wasm.open_browser_order_message, 'function'); assert.equal(typeof wasm.seal_browser_order_message, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
    const f = riskFixture(side, role), c = f.context, maker = context(c, 'maker'), taker = context(c, 'taker');
    const pinned = JSON.parse(wasm.browser_order_mailbox(maker, key(21), c.now_utc));
    assert.equal(pinned.recipient_mailbox, c.order.payload.contact.recipient_mailbox); assert.equal(pinned.peer_pubkey, null);
    assert.equal(JSON.parse(wasm.browser_order_mailbox(taker, key(22), c.now_utc)).peer_pubkey, c.order.author_pubkey);
    const take = wasm.seal_browser_order_message(taker, JSON.stringify(c.take), key(2), random(81), c.now_utc);
    const received = JSON.parse(wasm.open_browser_order_message(maker, take, key(21), c.now_utc));
    assert.equal(received.disposition, 'candidate'); assert.equal(received.message_type, 'TAKE'); assert.equal(received.take_id, c.take.event_id);
    assert.deepEqual(JSON.parse(received.inner_event_json), c.take); assert.equal(received.inventory_authorized, false);
    const ac = wasm.seal_browser_order_message(context(c, 'maker', true), JSON.stringify(c.accept), key(1), random(84), c.now_utc);
    const accepted = JSON.parse(wasm.open_browser_order_message(taker, ac, key(22), c.now_utc));
    assert.equal(accepted.disposition, 'candidate'); assert.equal(accepted.agreement_id, c.accept.payload.agreement_id); assert.equal(accepted.trade_id, c.accept.payload.trade_id);
    const state = new wasm.BrowserSwapState(accepted.signed_context_json, c.take.author_pubkey);
    try { assert.equal(JSON.parse(state.snapshot()).trade_id, accepted.trade_id); } finally { state.free(); }
    assert.equal(accepted.funds_authorized, false); assert.equal(accepted.secret_exposure_authorized, false);
  }
});

test('native REJECT binds the frozen TAKE and cannot claim ACCEPT, inventory or funds authority', () => {
  assert.equal(typeof wasm.open_browser_order_message, 'function');
  const r = reject(c), outer = wasm.seal_browser_order_message(context(c, 'maker', true), JSON.stringify(r), key(1), random(85), c.now_utc);
  const parsed = JSON.parse(wasm.open_browser_order_message(context(c, 'taker'), outer, key(22), c.now_utc));
  assert.equal(parsed.message_type, 'REJECT'); assert.equal(parsed.take_id, c.take.event_id); assert.equal(parsed.signed_context_json, undefined);
  assert.equal(parsed.funds_authorized, false); assert.deepEqual(JSON.parse(parsed.inner_event_json), r);
});

test('authenticated shared mailbox traffic is unrelated, never an alternative TAKE or accepted trade', () => {
  assert.equal(typeof wasm.open_browser_order_message, 'function');
  const ready = fixture.request.first_notice.payload.ready_events.find(e => e.author_pubkey === c.take.author_pubkey);
  const unrelatedReady = JSON.parse(wasm.open_browser_order_message(context(c, 'maker'), generic(ready, c.order), key(21), c.now_utc));
  assert.equal(unrelatedReady.disposition, 'unrelated'); assert.equal(unrelatedReady.inner_event_json, undefined);
  const other = half(c, '94');
  const otherReply = generic(other.accept, c.take, 1);
  const unrelatedReply = JSON.parse(wasm.open_browser_order_message(context(c, 'taker'), otherReply, key(22), c.now_utc));
  assert.equal(unrelatedReply.disposition, 'unrelated'); assert.equal(unrelatedReply.signed_context_json, undefined);
  assert.throws(() => wasm.seal_browser_order_message(context(c, 'maker', true), JSON.stringify(other.accept), key(1), random(85), c.now_utc));
});

test('native pre-agreement keys, context, deadlines, author, exact TAKE and canonical input are independently checked', () => {
  assert.equal(typeof wasm.browser_order_mailbox, 'function');
  const maker = context(c, 'maker'), taker = context(c, 'taker'), take = generic(c.take, c.order);
  for (const k of [key(22), '00', 'GG'.repeat(32), '0A'.repeat(32)]) assert.throws(() => wasm.browser_order_mailbox(maker, k, c.now_utc));
  const bad = JSON.parse(maker); bad.local_author_pubkey = c.take.author_pubkey; assert.throws(() => wasm.browser_order_mailbox(JSON.stringify(bad), key(22), c.now_utc));
  for (const change of [x => { x.take_json = null; }, x => { x.extra = true; }, x => { x.asset_limits_json = JSON.stringify({ ...c.asset_limits, base_chain_profile: '00'.repeat(32) }); }]) {
    const x = JSON.parse(maker); change(x); assert.throws(() => wasm.browser_order_mailbox(JSON.stringify(x), key(21), c.now_utc));
  }
  assert.throws(() => wasm.browser_order_mailbox(maker.replace('"order_json":', '"order_json":"x","order_json":'), key(21), c.now_utc));
  assert.throws(() => wasm.open_browser_order_message(maker, take, key(21), c.take.expires_at));
  assert.throws(() => wasm.open_browser_order_message(maker, take.replace('"message_type":"PRIVATE"', '"message_type":"PRIVATE","message_type":"PRIVATE"'), key(21), c.now_utc));
  assert.throws(() => wasm.seal_browser_order_message(taker, JSON.stringify(half(c, '94').take), key(2), random(82), c.now_utc));
  assert.throws(() => wasm.seal_browser_order_message(taker, JSON.stringify(c.take), key(1), random(82), c.now_utc));
  assert.throws(() => wasm.open_browser_order_message(maker, generic(signRiskEvent(c.take, e => { e.payload.quote_amount = '1'; }, 2), c.order), key(21), c.now_utc));
});

test('a valid signature cannot bypass ACCEPT settlement semantics, reservation expiry or strict swap keys', () => {
  assert.equal(typeof wasm.open_browser_order_message, 'function'); const taker = context(c, 'taker');
  const ac = generic(c.accept, c.take, 1);
  assert.throws(() => wasm.open_browser_order_message(taker, ac, key(22), c.accept.payload.reservation_deadline));
  for (const change of [e => { e.payload.settlement.first.refund_locktime = e.payload.settlement.second.refund_locktime; }, e => { e.payload.settlement.first.payout_script = '0014' + '00'.repeat(20); }, e => { e.payload.settlement.risk.clock_uncertainty_seconds = '99'; }]) {
    const accept = signRiskEvent(c.accept, e => { change(e); e.payload.agreement_id = digest('Purity/Settlement/v1', e.payload.settlement); }, 1);
    const ciphertext = generic(accept, c.take, 1);
    assert.throws(() => wasm.open_browser_order_message(taker, ciphertext, key(22), c.now_utc));
  }
  const invalidKey = signRiskEvent(c.take, e => { e.payload.keysets[0].redeem_pubkey = '02' + '00'.repeat(32); }, 2);
  assert.throws(() => wasm.open_browser_order_message(context(c, 'maker'), generic(invalidKey, c.order), key(21), c.now_utc));
});
