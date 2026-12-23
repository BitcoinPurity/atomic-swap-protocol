import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetAcceptRecovery} from '../helpers/signet-accept-recovery.mjs';
import {validateSignetMakerAccept,replaySignetMakerLedger} from '../../web/dist/signet-order-journal.js';
import {validateSignetAcceptSignatureRecovery,signetAcceptRecoveryFlags} from '../../web/dist/signet-accept-signature-recovery.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function fixture(side='SELL',initiator='maker'){
 const f=signetAcceptRecovery(side,initiator),wallet='71'.repeat(32),original={format:'purity-signet-maker-accept-v1',wallet_id:wallet,order_nonce:f.parent,session_nonce:f.child,sequence:'1',take_json:f.take,draft_json:JSON.stringify(f.draft),created_at_utc:f.at,approval_deadline_utc:'1800000031',prepared_json:f.prepared,ledger_before_json:f.ledger,ledger_after_json:null,completed_at_utc:null,context_json:null,status:'prepared',event_json:null,event_id:null,funds_authorized:false,broadcast_authorized:false},approved='1800001001';
 const candidate=w.recover_signet_accept_signature(new Uint8Array(f.seed),f.parent,f.child,f.ledger,f.take,original.draft_json,f.prepared,f.event,approved);
 const row={format:'purity-signet-wallet-accept-signature-recovery-v1',wallet_id:wallet,order_nonce:f.parent,session_nonce:f.child,original_record_json:canonicalize(original),candidate_json:canonicalize(JSON.parse(candidate)),operation_nonce:'77'.repeat(32),source_digest:'88'.repeat(32),capacity_mode:'reserved',created_at_utc:'1800001000',approved_at_utc:approved,completed_at_utc:'1800001002',approval_deadline_utc:'1800001030',recovery_only_at_adoption:false,signature_time:'not_proved',prior_propagation_possible:true,source_authenticated:false,history_completeness_proved:false,...signetAcceptRecoveryFlags};return {f,original,row};
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`recovered ACCEPT journal ${side}/${initiator} preserves original clocks and replays the existing reservation`,()=>{
 const {f,row,original}=fixture(side,initiator),view=validateSignetAcceptSignatureRecovery(new Uint8Array(f.seed),row.wallet_id,f.child,row,w,'1800001003');
 assert.equal(view.format,'purity-signet-maker-accept-recovered-v1');assert.equal(view.status,'signed');assert.equal(view.event_json,f.event);assert.equal(view.approval_deadline_utc,original.approval_deadline_utc);assert.equal(view.completed_at_utc,row.completed_at_utc);
 assert.equal(view.signature_recovery.original_prepared_record_json,canonicalize(original));assert.equal(view.signature_recovery.signature_time,'not_proved');assert.equal(JSON.parse(view.context_json).now_utc,f.at);
 assert.throws(()=>validateSignetMakerAccept(new Uint8Array(f.seed),row.wallet_id,f.child,view,w,'1800001003'));
 assert.throws(()=>validateSignetMakerAccept(new Uint8Array(f.seed),row.wallet_id,f.child,{...original,status:'signed',event_json:view.event_json,event_id:view.event_id,ledger_after_json:view.ledger_after_json,context_json:view.context_json,completed_at_utc:row.completed_at_utc},w,'1800001003'));
 const stored={format:'purity-signet-order-ledger-v1',wallet_id:row.wallet_id,order_nonce:f.parent,ledger_json:view.ledger_after_json,funds_authorized:false,broadcast_authorized:false},order={status:'signed',event_json:f.order,event_id:JSON.parse(f.order).event_id};
 const ledger=replaySignetMakerLedger(row.wallet_id,f.parent,order,[view],stored,w);assert.equal(ledger.completed_accepts,1);assert.equal(ledger.pending_accept_nonce,null);assert.equal(JSON.parse(ledger.ledger_json).reserved_amount,'50000000');
});
test('recovery journal rejects changed originals, candidates, adoption clocks and permission fields',()=>{
 const {f,row}=fixture();for(const edit of [x=>x.wallet_id='99'.repeat(32),x=>x.order_nonce='99'.repeat(32),x=>x.capacity_mode='other',x=>x.signature_time='proved',x=>x.prior_propagation_possible=false,x=>x.source_authenticated=true,x=>x.funds_authorized=true,x=>x.extra=0,
  x=>x.completed_at_utc=x.approval_deadline_utc,x=>x.approved_at_utc='1800000999',x=>x.completed_at_utc='1800001000',x=>x.operation_nonce='0'.repeat(64),x=>x.recovery_only_at_adoption='true',
  x=>{const o=JSON.parse(x.original_record_json);o.status='signed';x.original_record_json=canonicalize(o);},x=>{const o=JSON.parse(x.original_record_json);o.approval_deadline_utc='1800001002';x.original_record_json=canonicalize(o);},
  x=>{const c=JSON.parse(x.candidate_json);c.adopted_at_utc='1800001000';x.candidate_json=canonicalize(c);},x=>{const c=JSON.parse(x.candidate_json);c.ledger_after_json=f.ledger;x.candidate_json=canonicalize(c);}
 ]){const copy=structuredClone(row);edit(copy);assert.throws(()=>validateSignetAcceptSignatureRecovery(new Uint8Array(f.seed),row.wallet_id,f.child,copy,w,'1800001003'));}
});
