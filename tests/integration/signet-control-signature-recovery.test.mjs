import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetControlRecovery} from '../helpers/signet-control-signature-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify;
const recover=(f,at='1800001001',patch={})=>{const q={...f,...patch};return JSON.parse(w.recover_signet_control_signature(new Uint8Array(q.seed),q.parent,q.ledger,j(q.draft),q.prepared,q.event,at));};
for(const kind of ['ORDER_UPDATE','CANCEL'])for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Native recovered ${kind} ${side}/${initiator} retains original reservation and distinct adoption UTC`,()=>{
 assert.equal(typeof w.recover_signet_control_signature,'function');const f=signetControlRecovery(kind,side,initiator),r=recover(f),l=JSON.parse(r.ledger_after_json),e=l.entries[1];
 assert.equal(r.format,'purity-signet-control-signature-recovery-v1');assert.equal(r.event_json,f.event);assert.equal(r.event_id,JSON.parse(f.event).event_id);assert.equal(r.message_type,kind);assert.equal(r.ledger_before_json,f.ledger);
 assert.equal(r.evaluated_at_utc,f.at);assert.equal(r.adopted_at_utc,'1800001001');assert.equal(r.signature_time,'not_proved');assert.equal(r.prior_propagation_possible,true);
 for(const k of ['source_authenticated','history_completeness_proved','funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(r[k],false);
 assert.deepEqual(l.entries[0],JSON.parse(f.ledger).entries[0]);assert.deepEqual(e,{kind:'Control',event_json:f.event,recorded_at_utc:'1800001001',signature_recovery:{format:'purity-signet-control-recovery-stamp-v1',original_prepared_json:f.prepared,evaluated_at_utc:f.at,signature_time:'not_proved',prior_propagation_possible:true}});
 assert.equal(l.remaining_amount,'100000000');assert.equal(l.reserved_amount,'50000000');assert.equal(l.available_amount,'50000000');assert.equal(l.closed,kind==='CANCEL');
 assert.equal(w.validate_browser_order_ledger(r.ledger_after_json,'1800001001'),r.ledger_after_json);assert.throws(()=>w.prepare_browser_order_control(f.ledger,f.event,'1800001001'));assert.throws(()=>recover(f,'1800001001',{ledger:r.ledger_after_json}));
 assert.throws(()=>w.prepare_signet_order_control(new Uint8Array(f.seed),f.parent,r.ledger_after_json,j(f.draft),f.entropy.nonce,'1800001001'));
});
test('Native recovered expired UPDATE preserves revision progression and subsequent current partial fills',()=>{
 assert.equal(typeof w.recover_signet_control_signature,'function');const f=signetControlRecovery(),now='1800000151',r=recover(f,now),entropy={nonce:'43'.repeat(32),aux:'44'.repeat(32)},draft={message_type:'ORDER_UPDATE',expires_at:'1800000400'};
 const second=w.sign_signet_order_control(new Uint8Array(f.seed),f.parent,r.ledger_after_json,j(draft),j(entropy),now),body=JSON.parse(second);
 assert.equal(body.payload.revision,'2');assert.equal(body.payload.previous_update_id,JSON.parse(f.event).event_id);
 const after=JSON.parse(w.prepare_browser_order_control(r.ledger_after_json,second,now)).ledger_json;
 const take=w.sign_signet_take(new Uint8Array(f.taker),'b2'.repeat(32),f.order,j([JSON.parse(f.event),body]),j({...f.takeDraft,observed_revision:'2'}),j({...entropy,nonce:'45'.repeat(32)}),now);
 const accept=w.sign_signet_accept(new Uint8Array(f.seed),f.parent,'a3'.repeat(32),after,take,j(f.acceptDraft),j({...entropy,nonce:'46'.repeat(32)}),now);
 const full=JSON.parse(JSON.parse(w.prepare_browser_order_accept(after,take,accept,now)).ledger_json);assert.equal(full.reserved_amount,'100000000');assert.deepEqual(full.entries[1],JSON.parse(r.ledger_after_json).entries[1]);
});
test('Native original control recovery rejects wrong branch, original preview, malformed signed bytes and adoption time',()=>{
 assert.equal(typeof w.recover_signet_control_signature,'function');const f=signetControlRecovery();
 for(const patch of [{seed:Array(32).fill(18)},{parent:'a3'.repeat(32)},{draft:{...f.draft,expires_at:'1800000100'}},{event:f.event+' '},{event:'\ufeff'+f.event},
  {event:j({...JSON.parse(f.event),signature:'00'.repeat(64)})},{prepared:j({...JSON.parse(f.prepared),extra:false})},{prepared:f.prepared.replace('{','{"body":{},')},
  {ledger:j({...JSON.parse(f.ledger),reserved_amount:'0'})}])assert.throws(()=>recover(f,'1800001001',patch));
 assert.throws(()=>recover(f,'1800000001'));assert.throws(()=>recover(f,'01800001001'));
});
test('live recovered CANCEL blocks new accepts but retains the original accepted obligation',()=>{
 assert.equal(typeof w.recover_signet_control_signature,'function');const f=signetControlRecovery('CANCEL'),now='1800000041',r=recover(f,now);
 const take=w.sign_signet_take(new Uint8Array(f.taker),'b2'.repeat(32),f.order,'[]',j(f.takeDraft),j({...f.entropy,nonce:'45'.repeat(32)}),now);
 assert.throws(()=>w.prepare_signet_accept(new Uint8Array(f.seed),f.parent,'a3'.repeat(32),r.ledger_after_json,take,j(f.acceptDraft),'46'.repeat(32),now));
 const action=JSON.parse(w.check_browser_maker_private_action(r.ledger_after_json,JSON.parse(f.accept).event_id+':ACCEPT',now));assert.equal(action.inner_json,f.accept);
});
test('Native recovered control stamp validates historical body, monotonic placement and fields',()=>{
 assert.equal(typeof w.recover_signet_control_signature,'function');const f=signetControlRecovery(),r=recover(f),base=JSON.parse(r.ledger_after_json);
 for(const mutate of [x=>delete x.entries[1].signature_recovery,x=>x.entries[1].signature_recovery.format='purity-signet-accept-recovery-stamp-v1',x=>x.entries[1].signature_recovery.signature_time='proved',
  x=>x.entries[1].signature_recovery.prior_propagation_possible=false,x=>x.entries[1].signature_recovery.evaluated_at_utc='1800000003',x=>x.entries[1].signature_recovery.extra=1,
  x=>x.entries[1].signature_recovery.original_prepared_json=j({...JSON.parse(f.prepared),funds_authorized:true}),x=>x.entries[1].recorded_at_utc='1800000001',
  x=>x.entries[1].signature_recovery.evaluated_at_utc='1800001002',x=>x.entries.push(x.entries[1]),x=>x.reserved_amount='0']){const q=structuredClone(base);mutate(q);assert.throws(()=>w.validate_browser_order_ledger(j(q),'1800001001'));}
 assert.throws(()=>w.validate_browser_order_ledger(r.ledger_after_json,'1800001000'));
});
test('ordinary control ledger bytes and signed event remain unchanged',()=>{
 for(const kind of ['ORDER_UPDATE','CANCEL']){const f=signetControlRecovery(kind),raw=JSON.parse(w.prepare_browser_order_control(f.ledger,f.event,f.at)).ledger_json,l=JSON.parse(raw);
  assert.deepEqual(l.entries[1],{kind:'Control',event_json:f.event,recorded_at_utc:f.at});assert.equal(w.validate_browser_order_ledger(raw,f.at),raw);assert.equal(f.event,canonicalize(JSON.parse(f.event)));}
});
