import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetAcceptRecovery} from '../helpers/signet-accept-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),json=JSON.stringify;
const recover=(f,at='1800001001',change={})=>{const q={...f,...change};return JSON.parse(w.recover_signet_accept_signature(new Uint8Array(q.seed),q.parent,q.child,q.ledger,q.take,json(q.draft),q.prepared,q.event,at));};
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Native recovered ACCEPT ${side}/${initiator} reserves expired original without fabricating signing time`,()=>{
 assert.equal(typeof w.recover_signet_accept_signature,'function');const f=signetAcceptRecovery(side,initiator),at='1800001001',r=recover(f,at),a=JSON.parse(f.event),before=f.ledger,ledger=JSON.parse(r.ledger_after_json),entry=ledger.entries[0];
 assert.equal(r.format,'purity-signet-accept-signature-recovery-v1');assert.equal(r.event_json,f.event);assert.equal(r.event_id,a.event_id);assert.equal(r.ledger_before_json,before);
 assert.equal(r.evaluated_at_utc,f.at);assert.equal(r.adopted_at_utc,at);assert.equal(r.signature_time,'not_proved');assert.equal(r.prior_propagation_possible,true);for(const k of flags)assert.equal(r[k],false);
 assert.equal(entry.kind,'Accept');assert.equal(entry.recorded_at_utc,at);assert.equal(entry.signature_recovery.evaluated_at_utc,f.at);assert.equal(entry.signature_recovery.original_prepared_json,f.prepared);
 assert.equal(entry.signature_recovery.signature_time,'not_proved');assert.equal(entry.signature_recovery.prior_propagation_possible,true);
 assert.equal(ledger.reserved_amount,'50000000');assert.equal(ledger.remaining_amount,'100000000');assert.equal(ledger.available_amount,'50000000');assert.equal(f.ledger,before);
 assert.equal(w.validate_browser_order_ledger(r.ledger_after_json,at),r.ledger_after_json);assert.equal(JSON.parse(r.context_json).now_utc,f.at);
 assert.equal(JSON.parse(w.verify_signet_swap_ownership(new Uint8Array(f.seed),f.child,r.context_json)).party,'maker');
 assert.throws(()=>w.prepare_browser_order_accept(f.ledger,f.take,f.event,at));assert.throws(()=>recover(f,at,{ledger:r.ledger_after_json}));
 assert.throws(()=>w.sign_signet_accept(new Uint8Array(f.seed),f.parent,'a3'.repeat(32),r.ledger_after_json,f.take,json(f.draft),json(f.entropy),at));
 assert.throws(()=>w.check_browser_maker_private_action(r.ledger_after_json,a.event_id+':ACCEPT',at));
});
test('Native adoption while original event is live preserves outbound lookup and normal subsequent partial fills',()=>{
 const f=signetAcceptRecovery(),at='1800000041',r=recover(f,at),a=JSON.parse(f.event),action=JSON.parse(w.check_browser_maker_private_action(r.ledger_after_json,a.event_id+':ACCEPT',at));assert.equal(action.inner_json,f.event);
 const take=w.sign_signet_take(new Uint8Array(f.taker),'b2'.repeat(32),f.order,'[]',json(f.takeDraft),json({...f.entropy,nonce:'39'.repeat(32)}),at),event=w.sign_signet_accept(new Uint8Array(f.seed),f.parent,'a3'.repeat(32),r.ledger_after_json,take,json(f.draft),json({...f.entropy,nonce:'40'.repeat(32)}),at);
 const after=JSON.parse(w.prepare_browser_order_accept(r.ledger_after_json,take,event,at)).ledger_json;assert.equal(JSON.parse(after).reserved_amount,'100000000');assert.equal(JSON.parse(after).entries[0].signature_recovery.evaluated_at_utc,f.at);
 assert.throws(()=>w.sign_signet_accept(new Uint8Array(f.seed),f.parent,'a4'.repeat(32),after,f.take,json(f.draft),json(f.entropy),at));
 assert.throws(()=>w.prepare_signet_reject(new Uint8Array(f.seed),f.parent,after,f.take,json({reason_code:'MAKER_DECLINED',expires_at:'1800000300'}),'41'.repeat(32),at));
});
test('Native recovery rejects other wallet branches, changed original preview, malformed bytes and reversed adoption clocks',()=>{
 const f=signetAcceptRecovery();assert.equal(typeof w.recover_signet_accept_signature,'function');
 for(const patch of [{seed:Array(32).fill(18)},{parent:'a4'.repeat(32)},{child:'a3'.repeat(32)},{draft:{...f.draft,expires_at:'1800000250'}},
  {event:f.event+' '},{event:f.event.replace(/.$/,'')},{event:json({...JSON.parse(f.event),signature:'00'.repeat(64)})},
  {prepared:json({...JSON.parse(f.prepared),extra:false})},{prepared:f.prepared+' '.repeat(524288)},{prepared:f.prepared.replace('{','{"body":{},')},
  {prepared:json({...JSON.parse(f.prepared),body:{...JSON.parse(f.prepared).body,nonce:'39'.repeat(32)}})}])assert.throws(()=>recover(f,'1800001001',patch));
 assert.throws(()=>recover(f,'1800000000'));assert.throws(()=>recover(f,'01800001001'));
});
test('Native ledger replay validates recovery stamp, exact historical body and genuine adoption ordering',()=>{
 const f=signetAcceptRecovery(),r=recover(f),base=JSON.parse(r.ledger_after_json);
 for(const mutate of [x=>x.entries[0].signature_recovery.evaluated_at_utc='1800000002',x=>x.entries[0].signature_recovery.format='other',
  x=>x.entries[0].signature_recovery.signature_time='proved',x=>x.entries[0].signature_recovery.prior_propagation_possible=false,
  x=>x.entries[0].signature_recovery.original_prepared_json=json({...JSON.parse(f.prepared),funds_authorized:true}),
  x=>x.entries[0].signature_recovery.extra=0,x=>x.entries[0].recorded_at_utc='1800000000',x=>delete x.entries[0].signature_recovery,
  x=>x.reserved_amount='0',x=>x.entries.push(x.entries[0])]){const next=structuredClone(base);mutate(next);assert.throws(()=>w.validate_browser_order_ledger(json(next),'1800001001'));}
 assert.throws(()=>w.validate_browser_order_ledger(r.ledger_after_json,'1800001000'));
});
test('ordinary ledger serialization and exact signed event canonical bytes remain unchanged',()=>{
 const f=signetAcceptRecovery(),r=JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,f.event,f.at)),l=JSON.parse(r.ledger_json);
 assert.deepEqual(l.entries,[{kind:'Accept',take_json:f.take,accept_json:f.event,recorded_at_utc:f.at}]);assert.equal(w.validate_browser_order_ledger(r.ledger_json,f.at),r.ledger_json);
 assert.equal(f.event,canonicalize(JSON.parse(f.event)));assert.equal(w.validate_event(f.event,f.at),f.event);
 assert.equal(JSON.parse(w.prepare_browser_order_accept(r.ledger_json,f.take,f.event,f.at)).ledger_json,r.ledger_json);
});
