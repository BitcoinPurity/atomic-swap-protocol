import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const key = n => n.toString(16).padStart(64, '0');
const f = riskFixture(), c = f.context;
const ctx = c => JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey });
const material = c => JSON.stringify(c.order.payload.initiator_party === 'taker' ? { secret_hex: '07'.repeat(32) } : {});
const source = { relay_url: 'ws://127.0.0.1:18877/ws', subscription_id: 'intent', cursor: '42:1' };
const reject = c => signRiskEvent(c.order, e => { e.message_type = 'REJECT'; e.nonce = key(81); e.payload = { order_id: c.order.event_id, take_id: c.take.event_id, reason_code: 'maker-declined' }; }, 1);
const seal = (c, inner, nonce = 83) => wasm.seal_event(JSON.stringify(inner), JSON.stringify(c.take), key(1), JSON.stringify({ nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2) }), c.now_utc);

test('native durable taker intent freezes exact proposal and role-bound secret in all fixed roles', () => {
  assert.equal(typeof wasm.create_browser_taker_intent, 'function'); assert.equal(typeof wasm.validate_browser_taker_intent, 'function'); assert.equal(typeof wasm.prepare_browser_taker_reply, 'function'); assert.equal(typeof wasm.check_browser_taker_intent_current, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
    const c = riskFixture(side, role).context, raw = wasm.create_browser_taker_intent(ctx(c), material(c), c.now_utc), intent = JSON.parse(raw);
    assert.equal(intent.context_json, ctx(c)); assert.equal(intent.private_material_json, material(c)); assert.equal(intent.take_id, c.take.event_id); assert.equal(intent.order_id, c.order.event_id); assert.equal(intent.conflicted, false); assert.deepEqual(intent.replies, []);
    assert.equal(wasm.validate_browser_taker_intent(raw, c.now_utc), raw);
    const pending = JSON.parse(wasm.check_browser_taker_intent_current(raw, c.now_utc)); assert.equal(pending.take_json, JSON.stringify(c.take)); assert.equal(pending.action_id, c.take.event_id + ':TAKE'); assert.equal(pending.transport_authorized, false); assert.equal(pending.private_material_json, undefined);
    assert.equal(wasm.validate_browser_taker_intent(raw, c.take.expires_at), raw); assert.throws(() => wasm.check_browser_taker_intent_current(raw, c.take.expires_at));
  }
});

test('native intent cannot silently accept missing, wrong, malformed or prematurely supplied secret material', () => {
  assert.equal(typeof wasm.create_browser_taker_intent, 'function');
  const creator = riskFixture('SELL', 'taker').context;
  for (const m of ['{}', '{"secret_hex":null}', JSON.stringify({ secret_hex: '03'.repeat(32) }), JSON.stringify({ secret_hex: 'GG'.repeat(32) }), JSON.stringify({ secret_hex: '07'.repeat(31) }), JSON.stringify({ secret_hex: '07'.repeat(32), extra: true }), '{"secret_hex":"x","secret_hex":"' + '07'.repeat(32) + '"}']) assert.throws(() => wasm.create_browser_taker_intent(ctx(creator), m, creator.now_utc));
  assert.throws(() => wasm.create_browser_taker_intent(ctx(c), JSON.stringify({ secret_hex: '07'.repeat(32) }), c.now_utc));
  const bad = JSON.parse(ctx(c)); bad.local_author_pubkey = c.order.author_pubkey; assert.throws(() => wasm.create_browser_taker_intent(JSON.stringify(bad), '{}', c.now_utc));
});

test('native authenticated ACCEPT evidence is frozen and duplicate re-encryption preserves the original receipt and context', () => {
  assert.equal(typeof wasm.prepare_browser_taker_reply, 'function');
  const raw = wasm.create_browser_taker_intent(ctx(c), material(c), c.now_utc), outer = seal(c, c.accept);
  const prepared = JSON.parse(wasm.prepare_browser_taker_reply(raw, outer, key(22), JSON.stringify(source), c.now_utc));
  assert.equal(prepared.duplicate, false); assert.equal(prepared.funds_authorized, false); assert.equal(prepared.candidate.trade_id, c.accept.payload.trade_id);
  const intent = JSON.parse(prepared.intent_json); assert.equal(intent.replies.length, 1); assert.equal(intent.replies[0].outer_event_json, outer); assert.deepEqual(JSON.parse(intent.replies[0].inner_event_json), c.accept);
  assert.equal(wasm.validate_browser_taker_intent(prepared.intent_json, c.take.expires_at), prepared.intent_json);
  const duplicate = JSON.parse(wasm.prepare_browser_taker_reply(prepared.intent_json, seal(c, c.accept, 87), key(22), JSON.stringify({ ...source, relay_url: 'ws://127.0.0.1:18878/ws' }), c.now_utc));
  assert.equal(duplicate.duplicate, true); assert.equal(duplicate.intent_json, prepared.intent_json); assert.deepEqual(duplicate.candidate, prepared.candidate);
  assert.throws(() => wasm.check_browser_taker_intent_current(prepared.intent_json, c.now_utc));
});

test('native valid conflicting maker replies preserve obligations and expose a derived conflict without picking a winner', () => {
  assert.equal(typeof wasm.prepare_browser_taker_reply, 'function');
  const raw = wasm.create_browser_taker_intent(ctx(c), material(c), c.now_utc);
  const first = JSON.parse(wasm.prepare_browser_taker_reply(raw, seal(c, reject(c)), key(22), JSON.stringify(source), c.now_utc));
  const second = JSON.parse(wasm.prepare_browser_taker_reply(first.intent_json, seal(c, c.accept), key(22), JSON.stringify(source), c.now_utc));
  const intent = JSON.parse(second.intent_json); assert.equal(intent.conflicted, true); assert.equal(intent.replies.length, 2); assert.equal(JSON.parse(intent.replies[0].inner_event_json).message_type, 'REJECT'); assert.equal(JSON.parse(intent.replies[1].inner_event_json).event_id, c.accept.event_id);
  assert.equal(wasm.validate_browser_taker_intent(second.intent_json, c.now_utc), second.intent_json); assert.throws(() => wasm.check_browser_taker_intent_current(second.intent_json, c.now_utc));
  intent.conflicted = false; assert.throws(() => wasm.validate_browser_taker_intent(JSON.stringify(intent), c.now_utc));
});

test('native intent history requires strict signatures, pinned context, evidence metadata, bounded source and monotonic UTC', () => {
  assert.equal(typeof wasm.validate_browser_taker_intent, 'function');
  const raw = wasm.create_browser_taker_intent(ctx(c), material(c), c.now_utc), outer = seal(c, c.accept);
  for (const s of [{ ...source, relay_url: 'ws://relay.example/' }, { ...source, extra: true }, { ...source, cursor: 'x' }, { ...source, subscription_id: '' }]) assert.throws(() => wasm.prepare_browser_taker_reply(raw, outer, key(22), JSON.stringify(s), c.now_utc));
  assert.throws(() => wasm.prepare_browser_taker_reply(raw, outer, key(21), JSON.stringify(source), c.now_utc));
  const prepared = JSON.parse(wasm.prepare_browser_taker_reply(raw, outer, key(22), JSON.stringify(source), c.now_utc));
  for (const mutate of [x => { x.extra = true; }, x => { x.created_at_utc = String(BigInt(c.now_utc) + 1n); }, x => { x.take_id = '00'.repeat(32); }, x => { x.replies[0].received_at_utc = String(BigInt(c.now_utc) - 1n); }, x => { x.replies[0].inner_event_json = JSON.stringify(reject(c)); }, x => { x.replies.push(x.replies[0]); }, x => { x.context_json = ctx(riskFixture('BUY').context); }]) { const x = JSON.parse(prepared.intent_json); mutate(x); assert.throws(() => wasm.validate_browser_taker_intent(JSON.stringify(x), c.now_utc)); }
  assert.throws(() => wasm.validate_browser_taker_intent(raw.replace('"take_id":', '"take_id":"x","take_id":'), c.now_utc));
  assert.throws(() => wasm.validate_browser_taker_intent(' '.repeat(524289), c.now_utc));
});

test('current reply review requires a single fresh ACCEPT and never reactivates conflicting or rejected negotiation', () => {
  assert.equal(typeof wasm.check_browser_taker_reply_current, 'function');
  const raw = wasm.create_browser_taker_intent(ctx(c), material(c), c.now_utc);
  assert.throws(() => wasm.check_browser_taker_reply_current(raw, c.now_utc));
  const accepted = JSON.parse(wasm.prepare_browser_taker_reply(raw, seal(c, c.accept), key(22), JSON.stringify(source), c.now_utc));
  const current = JSON.parse(wasm.check_browser_taker_reply_current(accepted.intent_json, c.now_utc)); assert.equal(current.candidate.agreement_id, c.accept.payload.agreement_id); assert.equal(current.funds_authorized, false); assert.equal(current.conflicted, false);
  assert.throws(() => wasm.check_browser_taker_reply_current(accepted.intent_json, c.accept.payload.reservation_deadline));
  const rejected = JSON.parse(wasm.prepare_browser_taker_reply(raw, seal(c, reject(c)), key(22), JSON.stringify(source), c.now_utc));
  assert.throws(() => wasm.check_browser_taker_reply_current(rejected.intent_json, c.now_utc));
  const conflict = JSON.parse(wasm.prepare_browser_taker_reply(rejected.intent_json, seal(c, c.accept), key(22), JSON.stringify(source), c.now_utc));
  assert.throws(() => wasm.check_browser_taker_reply_current(conflict.intent_json, c.now_utc));
});
