import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const f = riskFixture(), c = f.context, now = c.now_utc;
import {half} from '../helpers/order-ledger.mjs';
function initial(context = c) { return wasm.create_browser_order_ledger(JSON.stringify(context.order), JSON.stringify(context.asset_limits), context.order.author_pubkey, context.now_utc); }
function prepare(ledger, context = c, utc = context.now_utc) { return JSON.parse(wasm.prepare_browser_order_accept(ledger, JSON.stringify(context.take), JSON.stringify(context.accept), utc)); }
const digest=(tag,value)=>{const h=createHash('sha256').update(tag).digest();return createHash('sha256').update(Buffer.concat([h,h,Buffer.from(canonicalize(value))])).digest('hex');};

test('native maker ledger reserves exact signed acceptance for all BUY/SELL fixed roles and keeps original bytes', () => {
  assert.equal(typeof wasm.create_browser_order_ledger, 'function'); assert.equal(typeof wasm.prepare_browser_order_accept, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
    const context = riskFixture(side, role).context, first = prepare(initial(context), context), saved = JSON.parse(first.ledger_json);
    assert.equal(saved.order_id, context.order.event_id); assert.equal(saved.remaining_amount, '100000000'); assert.equal(saved.reserved_amount, '100000000'); assert.equal(saved.available_amount, '0');
    assert.equal(first.accept_json, JSON.stringify(context.accept)); assert.equal(first.duplicate, false); assert.equal(first.funds_authorized, false);
    const again = prepare(first.ledger_json, context); assert.equal(again.duplicate, true); assert.equal(again.ledger_json, first.ledger_json); assert.equal(again.accept_json, first.accept_json);
  }
});
test('partial fills share one maker inventory and a third TAKE cannot overbook; stale ORDER never resets it', () => {
  assert.equal(typeof wasm.prepare_browser_order_accept, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
  const context = riskFixture(side, role).context, a = half(context), b = half(context, '93', 3), first = prepare(initial(context), a), second = prepare(first.ledger_json, b);
  assert.notEqual(a.take.author_pubkey, b.take.author_pubkey);
  assert.notEqual(a.take.payload.contact.recipient_mailbox, b.take.payload.contact.recipient_mailbox);
  assert.equal(JSON.parse(first.ledger_json).available_amount, '50000000'); assert.equal(JSON.parse(second.ledger_json).available_amount, '0');
  assert.throws(() => prepare(second.ledger_json, half(context, '94'))); assert.equal(prepare(second.ledger_json, a).accept_json, JSON.stringify(a.accept));
  }
});
test('native acceptance rejects expired inputs, wrong maker, changed limits and semantic signed settlement errors', () => {
  assert.equal(typeof wasm.create_browser_order_ledger, 'function');
  assert.throws(() => wasm.create_browser_order_ledger(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.take.author_pubkey, now));
  const ledger = initial();
  assert.throws(() => prepare(ledger, c, c.accept.payload.reservation_deadline));
  for (const change of [e => { e.payload.settlement.first.refund_locktime = e.payload.settlement.second.refund_locktime; }, e => { e.payload.settlement.first.redeem_pubkey = e.payload.settlement.first.refund_pubkey; }]) {
    const accept = signRiskEvent(c.accept, e => { change(e); e.payload.agreement_id = digest('Purity/Settlement/v1', e.payload.settlement); }, 1);
    assert.throws(() => prepare(ledger, { ...c, accept }));
  }
  const bad = JSON.parse(ledger); bad.asset_limits_json = JSON.stringify({ ...c.asset_limits, base_max_money: '1' }); assert.throws(() => prepare(JSON.stringify(bad)));
});
test('ledger replay rejects forged counters, duplicate history, future timestamps and ambiguous roots', () => {
  assert.equal(typeof wasm.validate_browser_order_ledger, 'function'); const first = prepare(initial()), raw = first.ledger_json;
  const recovered = JSON.parse(wasm.validate_browser_order_ledger(raw, c.order.expires_at)); assert.equal(recovered.reserved_amount, '100000000');
  for (const mutate of [x => { x.reserved_amount = '0'; }, x => { x.entries.push(x.entries[0]); }, x => { x.entries[0].recorded_at_utc = c.order.expires_at; }, x => { x.available_amount = 1; }]) {
    const x = JSON.parse(raw); mutate(x); assert.throws(() => wasm.validate_browser_order_ledger(JSON.stringify(x), now));
  }
  assert.throws(() => wasm.validate_browser_order_ledger(raw.replace('"order_id":', '"order_id":"' + '00'.repeat(32) + '","order_id":'), now));
});
test('signed cancellation closes new acceptance without deleting original obligations and TTL does not release inventory', () => {
  assert.equal(typeof wasm.prepare_browser_order_control, 'function'); const first = prepare(initial(), half(c));
  const cancel = signRiskEvent(c.order, e => { e.message_type = 'CANCEL'; e.nonce = '95'.repeat(32); e.payload = { order_id: c.order.event_id, revision: '1', previous_update_id: c.order.event_id, reason_code: 'maker-cancel' }; }, 1);
  const closed = JSON.parse(wasm.prepare_browser_order_control(first.ledger_json, JSON.stringify(cancel), now));
  assert.equal(JSON.parse(closed.ledger_json).closed, true); assert.equal(JSON.parse(closed.ledger_json).reserved_amount, '50000000');
  assert.throws(() => prepare(closed.ledger_json, half(c, '93')));
  assert.equal(JSON.parse(wasm.validate_browser_order_ledger(closed.ledger_json, c.order.expires_at)).reserved_amount, '50000000');
});

test('maker ledger rejects secret hash reuse and inconsistent, missing or equivocal inventory revisions', () => {
  const a = half(c), b = half(c, '93'), first = prepare(initial(), a);
  const reused = signRiskEvent(b.accept, e => {
    e.payload.settlement.secret_hash = a.accept.payload.settlement.secret_hash;
    e.payload.agreement_id = digest('Purity/Settlement/v1', e.payload.settlement);
  }, 1);
  assert.throws(() => prepare(first.ledger_json, { ...b, accept: reused }));
  const update = signRiskEvent(c.order, e => {
    e.message_type = 'ORDER_UPDATE'; e.nonce = '96'.repeat(32);
    e.payload = { order_id: c.order.event_id, revision: '1', previous_update_id: c.order.event_id,
      remaining_amount: '100000000', reserved_amount: '50000000', status: 'OPEN' };
  }, 1);
  const updated = JSON.parse(wasm.prepare_browser_order_control(first.ledger_json, JSON.stringify(update), now));
  assert.equal(JSON.parse(updated.ledger_json).entries.length, 2);
  assert.equal(JSON.parse(prepare(updated.ledger_json, b).ledger_json).available_amount, '0');
  for (const change of [e => { e.payload.reserved_amount = '0'; }, e => { e.payload.revision = '2'; }, e => { e.payload.previous_update_id = '00'.repeat(32); }]) {
    assert.throws(() => wasm.prepare_browser_order_control(first.ledger_json, JSON.stringify(signRiskEvent(update, change, 1)), now));
  }
  assert.throws(() => wasm.prepare_browser_order_control(updated.ledger_json, JSON.stringify(update), now));
  assert.throws(() => wasm.prepare_browser_order_control(updated.ledger_json, JSON.stringify(signRiskEvent(update, e => { e.nonce = '97'.repeat(32); }, 1)), now));
});

test('ledger replay bounds local history and never converts protocol integers through floating point', () => {
  const first = prepare(initial()), parsed = JSON.parse(first.ledger_json);
  for (const value of ['01', '18446744073709551616', '9007199254740993']) {
    const changed = structuredClone(parsed); changed.entries[0].recorded_at_utc = value;
    assert.throws(() => wasm.validate_browser_order_ledger(JSON.stringify(changed), now));
  }
  for (const value of ['01', '18446744073709551616', '9007199254740993']) {
    const changed = structuredClone(parsed); changed.remaining_amount = value;
    assert.throws(() => wasm.validate_browser_order_ledger(JSON.stringify(changed), now));
  }
  const changed = structuredClone(parsed); changed.entries = Array(129).fill(parsed.entries[0]);
  assert.throws(() => wasm.validate_browser_order_ledger(JSON.stringify(changed), now));
  assert.throws(() => wasm.validate_browser_order_ledger(first.ledger_json + ' '.repeat(524288), now));
});

test('an open fill keeps room for its resolution and a closing CANCEL at the ledger cap', () => {
  let ledger = prepare(initial(), half(c)).ledger_json, previous = c.order.event_id, revision = 1;
  for (;;) {
    const update = signRiskEvent(c.order, e => {
      e.message_type = 'ORDER_UPDATE'; e.nonce = revision.toString(16).padStart(64, '0');
      e.payload = { order_id: c.order.event_id, revision: String(revision), previous_update_id: previous,
        remaining_amount: '100000000', reserved_amount: '50000000', status: 'OPEN' };
    }, 1);
    try { ledger = JSON.parse(wasm.prepare_browser_order_control(ledger, JSON.stringify(update), now)).ledger_json; } catch { break; }
    previous = update.event_id; revision += 1;
  }
  assert.equal(JSON.parse(ledger).entries.length, 126);
  const cancel = signRiskEvent(c.order, e => { e.message_type = 'CANCEL'; e.nonce = '95'.repeat(32); e.payload = { order_id: c.order.event_id, revision: String(revision), previous_update_id: previous, reason_code: 'maker-cancel' }; }, 1);
  const closed = JSON.parse(wasm.prepare_browser_order_control(ledger, JSON.stringify(cancel), now));
  assert.equal(JSON.parse(closed.ledger_json).closed, true);
});
