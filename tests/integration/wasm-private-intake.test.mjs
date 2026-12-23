import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const f = riskFixture(), ctx = f.context, raw = JSON.stringify(ctx), now = ctx.now_utc;
const key = n => n.toString(16).padStart(64, '0');
const ready = author => f.request.first_notice.payload.ready_events.find(e => e.author_pubkey === author);
const outer = (inner, to, scalar) => wasm.seal_event(JSON.stringify(inner), JSON.stringify(to), key(scalar), JSON.stringify({ nonce: key(81), entropy: key(82), aux: key(83) }), now);

test('explicit risk fixture UTC keeps signed events, chain tips and observation budgets in one clock domain', () => {
  const anchored = riskFixture('SELL', 'maker', { anchor: 1700000000 });
  assert.equal(anchored.context.now_utc, '1700000001');
  assert.equal(anchored.request.utc_lower, '1700000000');
  for (const leg of Object.values(anchored.legs)) {
    assert.equal(leg.evidence.observed_at_utc, '1700000001');
    assert.equal(Buffer.from(leg.evidence.headers.at(-1), 'hex').readUInt32LE(68), 1700000001);
    assert.equal(leg.notice.created_at, '1700000000');
  }
});

test('native mailbox and peer READY bind both identities and all BUY/SELL Initiator roles without granting funds', () => {
  assert.equal(typeof wasm.browser_swap_mailbox, 'function'); assert.equal(typeof wasm.open_browser_peer_ready, 'function');
  for (const side of ['BUY', 'SELL']) for (const initiator of ['maker', 'taker']) {
    const f = riskFixture(side, initiator), c = f.context, context = JSON.stringify(c);
    for (const local of ['maker', 'taker']) {
      const own = c[local === 'maker' ? 'order' : 'take'], peer = c[local === 'maker' ? 'take' : 'order'];
      const inbox = JSON.parse(wasm.browser_swap_mailbox(context, own.author_pubkey, key(local === 'maker' ? 21 : 22)));
      assert.equal(inbox.recipient_mailbox, own.payload.contact.recipient_mailbox); assert.equal(inbox.peer_pubkey, peer.author_pubkey);
      const r = f.request.first_notice.payload.ready_events.find(e => e.author_pubkey === peer.author_pubkey), sealed = outer(r, own, local === 'maker' ? 2 : 1);
      const result = JSON.parse(wasm.open_browser_peer_ready(context, own.author_pubkey, sealed, key(local === 'maker' ? 21 : 22), c.now_utc));
      assert.equal(result.inner_event_id, r.event_id); assert.equal(result.trade_id, c.accept.payload.trade_id);
      assert.deepEqual(JSON.parse(result.inner_event_json), r); assert.equal(result.funds_authorized, false); assert.equal(result.secret_exposure_authorized, false);
    }
  }
});

test('pinned peer decoder rejects wrong key/actor, self author, context, role, expiry and non-READY', () => {
  assert.equal(typeof wasm.open_browser_peer_ready, 'function');
  const own = ctx.order, peer = ctx.take, r = ready(peer.author_pubkey), encrypted = outer(r, own, 2);
  for (const bad of ['00', 'GG'.repeat(32), '0A'.repeat(32), key(22)]) {
    assert.throws(() => wasm.browser_swap_mailbox(raw, own.author_pubkey, bad));
    assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, encrypted, bad, now));
  }
  assert.throws(() => wasm.browser_swap_mailbox(raw, '00'.repeat(32), key(21)));
  assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, outer(ready(own.author_pubkey), own, 1), key(21), now));
  const wrongContext = signRiskEvent(JSON.parse(encrypted), e => { e.network_context = '00'.repeat(32); }, 2);
  assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, JSON.stringify(wrongContext), key(21), now));
  for (const change of [e => { e.payload.sender_role = 'Initiator'; }, e => { e.payload.agreement_id = '00'.repeat(32); }]) {
    const bad = signRiskEvent(r, change, 2);
    assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, outer(bad, own, 2), key(21), now));
  }
  assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, encrypted, key(21), r.expires_at));
  assert.throws(() => wasm.open_browser_peer_ready(raw, own.author_pubkey, outer(peer, own, 2), key(21), now));
});
test('native READY channel authenticates before demultiplexing negotiation and never ignores conflicting acceptance', () => {
  assert.equal(typeof wasm.browser_swap_private_disposition, 'function');
  const maker = ctx.order.author_pubkey, taker = ctx.take.author_pubkey;
  const take = outer(ctx.take, ctx.order, 2), accept = outer(ctx.accept, ctx.take, 1);
  const classify = (actor, encrypted, secret) => JSON.parse(wasm.browser_swap_private_disposition(raw, actor, encrypted, key(secret), now));
  assert.equal(classify(maker, take, 21).disposition, 'unrelated'); assert.equal(classify(taker, accept, 22).disposition, 'unrelated');
  assert.equal(classify(maker, outer(ready(taker), ctx.order, 2), 21).disposition, 'candidate');
  const other = signRiskEvent(ctx.accept, e => { e.payload.reservation_deadline = String(BigInt(e.payload.reservation_deadline) - 1n); }, 1);
  assert.equal(classify(taker, outer(other, ctx.take, 1), 22).disposition, 'candidate');
  const reject = signRiskEvent(ctx.accept, e => { e.message_type = 'REJECT'; e.payload = { order_id: ctx.order.event_id, take_id: ctx.take.event_id, reason_code: 'maker-declined' }; }, 1);
  assert.equal(classify(taker, outer(reject, ctx.take, 1), 22).disposition, 'candidate');
  const abort = signRiskEvent(ctx.accept, e => { e.protocol = ready(taker).protocol; e.message_type = 'ABORT'; e.payload = { trade_id: ctx.accept.payload.trade_id, agreement_id: ctx.accept.payload.agreement_id, phase: 'NEGOTIATED', reason_code: 'cancelled', known_transactions: [] }; }, 1);
  assert.equal(classify(taker, outer(abort, ctx.take, 1), 22).disposition, 'candidate');
  const changed = signRiskEvent(JSON.parse(take), e => { e.nonce = key(91); }, 2);
  assert.throws(() => classify(maker, JSON.stringify(changed), 21)); assert.throws(() => classify(maker, take, 22));
});

test('native mailbox frames retain exact raw event bytes and reject duplicate fields, numeric tokens and wrong variants', () => {
  assert.equal(typeof wasm.validate_private_mailbox_frame, 'function');
  const e = outer(ready(ctx.take.author_pubkey), ctx.order, 2), event = JSON.parse(e), frame = { type: 'EVENT', request_id: 'live', subscription_id: 's', cursor: 'boot:1', event };
  const checked = JSON.parse(wasm.validate_private_mailbox_frame(JSON.stringify(frame), now));
  assert.equal(checked.type, 'EVENT'); assert.deepEqual(JSON.parse(checked.outer_event_json), event);
  for (const type of ['SNAPSHOT_BEGIN', 'SNAPSHOT_END']) assert.equal(JSON.parse(wasm.validate_private_mailbox_frame(JSON.stringify({ type, request_id: 's', subscription_id: 's', boundary_cursor: 'boot:1' }), now)).type, type);
  for (const invalid of [JSON.stringify(frame).replace('"cursor":"boot:1"', '"cursor":"boot:0","cursor":"boot:1"'), JSON.stringify(frame).replace('"message_type":"PRIVATE"', '"message_type":"PRIVATE","message_type":"PRIVATE"'), JSON.stringify({ ...frame, extra: true }), JSON.stringify({ ...frame, cursor: 1 }), JSON.stringify({ ...frame, event: ctx.order }), JSON.stringify({ ...frame, type: 'PUBLISH' }), JSON.stringify({ ...frame, boundary_cursor: 'boot:1' }), ' '.repeat(65537)]) assert.throws(() => wasm.validate_private_mailbox_frame(invalid, now));
  const oversize = JSON.stringify(frame).replace('"event":{', '"event":{' + ' '.repeat(32769));
  assert.ok(oversize.length < 65536); assert.throws(() => wasm.validate_private_mailbox_frame(oversize, now));
});

const abortFor=(f,party)=>{
 const c=f.context,base=f.request.first_notice.payload.ready_events.find(e=>e.author_pubkey===c[party==='maker'?'order':'take'].author_pubkey);
 return signRiskEvent(base,e=>{e.message_type='ABORT';e.payload={trade_id:c.accept.payload.trade_id,agreement_id:c.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},party==='maker'?1:2);
};
test('native signed private ABORT binds all role/market parties without funds permissions',()=>{
 assert.equal(typeof wasm.open_browser_peer_abort,'function');assert.equal(typeof wasm.validate_browser_peer_abort,'function');
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const local of ['maker','taker']){
  const f=riskFixture(side,initiator),c=f.context,own=c[local==='maker'?'order':'take'],peer=local==='maker'?'taker':'maker',abort=abortFor(f,peer);
  const sealed=outer(abort,own,peer==='maker'?1:2),decoded=JSON.parse(wasm.open_browser_peer_abort(JSON.stringify(c),own.author_pubkey,sealed,key(local==='maker'?21:22),c.now_utc));
  const checked=JSON.parse(wasm.validate_browser_peer_abort(JSON.stringify(c),own.author_pubkey,decoded.inner_event_json,abort.created_at));
  assert.equal(decoded.inner_event_id,abort.event_id);assert.equal(checked.trade_id,c.accept.payload.trade_id);assert.equal(decoded.local_role,local===initiator?'Initiator':'Participant');
  assert.equal(decoded.funds_authorized,false);assert.equal(decoded.secret_exposure_authorized,false);assert.deepEqual(JSON.parse(decoded.inner_event_json),abort);
 }
});
test('native ABORT rejects wrong key, author, agreement, trade, network, expiry and READY',()=>{
 assert.equal(typeof wasm.open_browser_peer_abort,'function');const a=abortFor(f,'taker'),encrypted=outer(a,ctx.order,2);
 for(const change of [e=>e.payload.trade_id='ab'.repeat(32),e=>e.payload.agreement_id='ab'.repeat(32),e=>e.network_context='ab'.repeat(32)]){
  const bad=signRiskEvent(a,change,2);assert.throws(()=>wasm.open_browser_peer_abort(raw,ctx.order.author_pubkey,outer(bad,ctx.order,2),key(21),now));
 }
 assert.throws(()=>wasm.open_browser_peer_abort(raw,ctx.order.author_pubkey,encrypted,key(22),now));
 assert.throws(()=>wasm.open_browser_peer_abort(raw,ctx.order.author_pubkey,encrypted,key(21),a.expires_at));
 assert.throws(()=>wasm.validate_browser_peer_abort(raw,ctx.order.author_pubkey,JSON.stringify(abortFor(f,'maker')),now));
 assert.throws(()=>wasm.open_browser_peer_abort(raw,ctx.order.author_pubkey,outer(ready(ctx.take.author_pubkey),ctx.order,2),key(21),now));
 assert.throws(()=>wasm.validate_browser_peer_abort(raw,'ab'.repeat(32),JSON.stringify(a),now));
});
