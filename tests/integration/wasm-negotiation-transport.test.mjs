import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import { half } from '../helpers/order-ledger.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const key = n => n.toString(16).padStart(64, '0');
const context = (c, maker) => JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: maker ? c.order.author_pubkey : c.take.author_pubkey });
test('native transport validates exact durable maker ACCEPT and taker TAKE in every role', () => {
  assert.equal(typeof wasm.check_browser_maker_private_action, 'function');
  assert.equal(typeof wasm.validate_browser_negotiation_attempt, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
    const c = riskFixture(side, role).context;
    let ledger = wasm.create_browser_order_ledger(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, c.now_utc);
    ledger = JSON.parse(wasm.prepare_browser_order_accept(ledger, JSON.stringify(c.take), JSON.stringify(c.accept), c.now_utc)).ledger_json;
    const view = JSON.parse(wasm.check_browser_maker_private_action(ledger, c.accept.event_id + ':ACCEPT', c.now_utc));
    assert.equal(view.inner_json, JSON.stringify(c.accept)); assert.deepEqual(JSON.parse(view.context_json), JSON.parse(context(c, true))); assert.equal(view.funds_authorized, false);
    for (const maker of [true, false]) {
      const raw = context(c, maker), inner = JSON.stringify(maker ? c.accept : c.take), outer = wasm.seal_browser_order_message(raw, inner, key(maker ? 1 : 2), JSON.stringify({ nonce: key(300), entropy: key(301), aux: key(302) }), c.now_utc);
      const bound = JSON.parse(wasm.validate_browser_negotiation_attempt(raw, inner, outer, c.now_utc));
      assert.equal(bound.action_id, (maker ? c.accept : c.take).event_id + (maker ? ':ACCEPT' : ':TAKE')); assert.equal(bound.event_id, JSON.parse(outer).event_id); assert.equal(bound.funds_authorized, false);
    }
  }
});
test('native transport rejects stale, uncommitted, wrong action, recipient and author bindings', () => {
  assert.equal(typeof wasm.validate_browser_negotiation_attempt, 'function');
  const c = riskFixture().context, raw = context(c, true), inner = JSON.stringify(c.accept);
  const empty = wasm.create_browser_order_ledger(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, c.now_utc);
  assert.throws(() => wasm.check_browser_maker_private_action(empty, c.accept.event_id + ':ACCEPT', c.now_utc));
  const ledger = JSON.parse(wasm.prepare_browser_order_accept(empty, JSON.stringify(c.take), inner, c.now_utc)).ledger_json;
  for (const id of [c.take.event_id + ':TAKE', c.accept.event_id + ':READY', c.accept.event_id]) assert.throws(() => wasm.check_browser_maker_private_action(ledger, id, c.now_utc));
  assert.throws(() => wasm.check_browser_maker_private_action(ledger, c.accept.event_id + ':ACCEPT', c.accept.payload.reservation_deadline));
  const randomness = JSON.stringify({ nonce: key(300), entropy: key(301), aux: key(302) });
  const outer = wasm.seal_browser_order_message(raw, inner, key(1), randomness, c.now_utc);
  assert.throws(() => wasm.validate_browser_negotiation_attempt(context(c, false), inner, outer, c.now_utc));
  const wrongRecipient = wasm.seal_event(inner, JSON.stringify(c.order), key(1), randomness, c.now_utc);
  assert.throws(() => wasm.validate_browser_negotiation_attempt(raw, inner, wrongRecipient, c.now_utc));
  assert.throws(() => wasm.validate_browser_negotiation_attempt(raw, inner, outer, c.accept.payload.reservation_deadline));
  const changed = signRiskEvent(JSON.parse(outer), e => { e.created_at = String(BigInt(e.created_at) + 1n); }, 1);
  assert.throws(() => wasm.validate_browser_negotiation_attempt(raw, inner, JSON.stringify(changed), String(BigInt(c.now_utc) + 1n)));
});
test('an expired unrelated acceptance does not hide a different active maker outbox action', () => {
  const c = riskFixture().context, a = half(c), b = half(c, '93', 3);
  a.accept = signRiskEvent(a.accept, e => { e.expires_at = String(BigInt(c.now_utc) + 40n); e.payload.reservation_deadline = String(BigInt(c.now_utc) + 30n); }, 1);
  let ledger = wasm.create_browser_order_ledger(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, c.now_utc);
  for (const fill of [a, b]) ledger = JSON.parse(wasm.prepare_browser_order_accept(ledger, JSON.stringify(fill.take), JSON.stringify(fill.accept), c.now_utc)).ledger_json;
  const result = JSON.parse(wasm.check_browser_maker_private_action(ledger, b.accept.event_id + ':ACCEPT', String(BigInt(c.now_utc) + 50n)));
  assert.equal(result.inner_json, JSON.stringify(b.accept));
});
