import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const key = n => n.toString(16).padStart(64, '0');
import {negotiationFixture as fixture} from '../helpers/negotiated-snapshot.mjs';
test('native negotiated swap binds exact durable agreement and local keys for all eight party configurations', () => {
  assert.equal(typeof wasm.prepare_browser_negotiated_swap, 'function');
  assert.equal(typeof wasm.validate_browser_negotiated_binding, 'function');
  for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) for (const maker of [false, true]) {
    const f = fixture(side, role, maker), raw = wasm.prepare_browser_negotiated_swap(f.kind, f.source, f.action, JSON.stringify(f.material), f.c.now_utc), s = JSON.parse(raw);
    assert.equal(s.trade_id, f.c.accept.payload.trade_id); assert.equal(s.agreement_id, f.c.accept.payload.agreement_id);
    assert.equal(s.state.role, f.creator ? 'Initiator' : 'Participant'); assert.ok(Object.entries(s.state).every(([k,v]) => k === 'role' || v === false));
    assert.deepEqual(s.outbox, []); assert.deepEqual(s.runtime, {}); assert.equal(s.private_material.negotiation_binding.source_json, f.source);
    assert.equal(s.private_material.local_author_pubkey, f.actor); assert.equal(s.private_material.local_secret?.secret_hex, f.creator ? f.material.secret_hex : undefined);
    assert.equal(JSON.parse(wasm.validate_browser_negotiated_binding(raw)).funds_authorized, false);
    const historical = structuredClone(s); historical.state.recovery_only = true;
    assert.equal(JSON.parse(wasm.validate_browser_negotiated_binding(JSON.stringify(historical))).secret_exposure_authorized, false);
  }
});
test('native binding rejects wrong actions, sources, identities, contacts, HTLC keys and secret commitments', () => {
  assert.equal(typeof wasm.prepare_browser_negotiated_swap, 'function');
  for (const maker of [false, true]) {
    const f = fixture('SELL', 'maker', maker), prepare = m => wasm.prepare_browser_negotiated_swap(f.kind, f.source, f.action, JSON.stringify(m), f.c.now_utc);
    for (const mutate of [m=>{m.identity_key_hex=key(9)},m=>{m.encryption_key_hex=key(9)},m=>{m.swap_keys[0].key_hex=key(9)},m=>{m.swap_keys[0].key_hex='00'.repeat(32)},m=>{m.swap_keys[0].chain_profile='00'.repeat(32)},m=>{m.swap_keys.reverse()},m=>{m.swap_keys[0].purpose='unknown'},m=>{m.extra=true},m=>{m.secret_hex=null},m=>{m.secret_hex='03'.repeat(32)},...(f.creator?[m=>{delete m.secret_hex}]:[])]) {
      const m=structuredClone(f.material);mutate(m);assert.throws(()=>prepare(m));
    }
    assert.throws(()=>wasm.prepare_browser_negotiated_swap(f.kind,f.source,f.c.take.event_id+':TAKE',JSON.stringify(f.material),f.c.now_utc));
    assert.throws(()=>wasm.prepare_browser_negotiated_swap(f.kind,f.source,f.action,JSON.stringify(f.material),f.c.accept.payload.reservation_deadline));
    const s=JSON.parse(prepare(f.material));
    for (const mutate of [s=>{s.trade_id='00'.repeat(32)},s=>{s.state.role=s.state.role==='Initiator'?'Participant':'Initiator'},s=>{s.private_material.local_author_pubkey=f.c[maker?'take':'order'].author_pubkey},s=>{s.private_material.negotiation_binding.source_json='{}'},s=>{s.private_material.negotiation_keys.identity_key_hex=key(9)},s=>{s.private_material.signed_context_json='{}'}]) {
      const v=structuredClone(s);mutate(v);assert.throws(()=>wasm.validate_browser_negotiated_binding(JSON.stringify(v)));
    }
  }
});
test('uncommitted, rejected, conflicting or corrupt source never becomes a bound settlement journal',()=>{
  assert.equal(typeof wasm.prepare_browser_negotiated_swap,'function');
  for(const maker of [false,true]) {
    const f=fixture('SELL','maker',maker), prepare=source=>wasm.prepare_browser_negotiated_swap(f.kind,source,f.action,JSON.stringify(f.material),f.c.now_utc);
    const original=JSON.parse(f.source);
    const pending=structuredClone(original);if(maker){pending.entries=[];pending.reserved_amount='0';pending.available_amount='100000000'}else{pending.replies=[]}
    assert.throws(()=>prepare(JSON.stringify(pending)));
    assert.throws(()=>prepare(f.source.replace('"format":','"format":"bad","format":')));
    const corrupt=structuredClone(original),field=maker?'accept_json':'inner_event_json',entry=maker?corrupt.entries[0]:corrupt.replies[0];
    const signature=JSON.parse(entry[field]);signature.signature='00'.repeat(64);entry[field]=JSON.stringify(signature);assert.throws(()=>prepare(JSON.stringify(corrupt)));
    assert.throws(()=>wasm.prepare_browser_negotiated_swap('unknown',f.source,f.action,JSON.stringify(f.material),f.c.now_utc));
    if(!maker){
      const reject=signRiskEvent(f.c.order,e=>{e.message_type='REJECT';e.nonce=key(85);e.payload={order_id:f.c.order.event_id,take_id:f.c.take.event_id,reason_code:'declined'}},1);
      const outer=wasm.seal_event(JSON.stringify(reject),JSON.stringify(f.c.take),key(1),JSON.stringify({nonce:key(86),entropy:key(87),aux:key(88)}),f.c.now_utc);
      const conflict=JSON.parse(wasm.prepare_browser_taker_reply(f.source,outer,key(22),JSON.stringify({relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'binding',cursor:'42:2'}),f.c.now_utc));
      assert.throws(()=>prepare(conflict.intent_json));
      const rejected=JSON.parse(wasm.prepare_browser_taker_reply(JSON.stringify(pending),outer,key(22),JSON.stringify({relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'binding',cursor:'42:2'}),f.c.now_utc));
      assert.throws(()=>prepare(rejected.intent_json));
    }
  }
});
