import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetControlRecovery} from '../helpers/signet-control-signature-recovery.mjs';
import {validateSignetMakerControl,validateSignetMakerAccept,replaySignetMakerLedger} from '../../web/dist/signet-order-journal.js';
import {validateSignetControlSignatureRecovery,signetControlRecoveryFlags} from '../../web/dist/signet-control-signature-recovery.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify;
function fixture(kind='ORDER_UPDATE',side='SELL',initiator='maker'){
 const f=signetControlRecovery(kind,side,initiator),wallet='71'.repeat(32),nonce='c1'.repeat(32),original={format:'purity-signet-maker-control-v1',wallet_id:wallet,order_nonce:f.parent,session_nonce:nonce,sequence:'1',draft_json:j(f.draft),created_at_utc:f.at,approval_deadline_utc:'1800000032',prepared_json:f.prepared,ledger_before_json:f.ledger,ledger_after_json:null,completed_at_utc:null,status:'prepared',event_json:null,event_id:null,funds_authorized:false,broadcast_authorized:false};
 const row={format:'purity-signet-wallet-control-signature-recovery-v1',wallet_id:wallet,order_nonce:f.parent,session_nonce:nonce,original_record_json:canonicalize(original),candidate_json:canonicalize(JSON.parse(w.recover_signet_control_signature(new Uint8Array(f.seed),f.parent,f.ledger,j(f.draft),f.prepared,f.event,'1800001001'))),operation_nonce:'77'.repeat(32),source_digest:'88'.repeat(32),capacity_mode:'reserved',created_at_utc:'1800001000',approved_at_utc:'1800001001',completed_at_utc:'1800001002',approval_deadline_utc:'1800001030',recovery_only_at_adoption:false,signature_time:'not_proved',prior_propagation_possible:true,source_authenticated:false,history_completeness_proved:false,...signetControlRecoveryFlags};
 const at=JSON.parse(f.accept).created_at,base=w.create_browser_order_ledger(f.order,j(f.market.asset_limits),JSON.parse(f.order).author_pubkey,at),accept={format:'purity-signet-maker-accept-v1',wallet_id:wallet,order_nonce:f.parent,session_nonce:f.child,sequence:'1',take_json:f.take,draft_json:j(f.acceptDraft),created_at_utc:at,approval_deadline_utc:String(BigInt(at)+30n),prepared_json:w.prepare_signet_accept(new Uint8Array(f.seed),f.parent,f.child,base,f.take,j(f.acceptDraft),JSON.parse(f.accept).nonce,at),ledger_before_json:base,ledger_after_json:f.ledger,completed_at_utc:at,context_json:j({order:JSON.parse(f.order),take:JSON.parse(f.take),accept:JSON.parse(f.accept),asset_limits:f.market.asset_limits,now_utc:at,maker_identity_nonce:f.parent}),status:'signed',event_json:f.accept,event_id:JSON.parse(f.accept).event_id,funds_authorized:false,broadcast_authorized:false};
 return {f,nonce,original,row,accept};
}
for(const kind of ['ORDER_UPDATE','CANCEL'])for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`control recovery journal ${kind}/${side}/${initiator} preserves original clocks and mixed obligations`,()=>{
 const {f,nonce,original,row,accept}=fixture(kind,side,initiator),view=validateSignetControlSignatureRecovery(new Uint8Array(f.seed),row.wallet_id,nonce,row,w,'1800001003');
 assert.equal(view.format,'purity-signet-maker-control-recovered-v1');assert.equal(view.status,'signed');assert.equal(view.event_json,f.event);assert.equal(view.approval_deadline_utc,original.approval_deadline_utc);assert.equal(view.completed_at_utc,row.completed_at_utc);assert.equal(view.sequence,'1');assert.equal(view.signature_recovery.original_prepared_record_json,canonicalize(original));
 assert.throws(()=>validateSignetMakerControl(new Uint8Array(f.seed),row.wallet_id,nonce,view,w,'1800001003'));
 assert.throws(()=>validateSignetMakerControl(new Uint8Array(f.seed),row.wallet_id,nonce,{...original,status:'signed',event_json:view.event_json,event_id:view.event_id,ledger_after_json:view.ledger_after_json,completed_at_utc:row.completed_at_utc},w,'1800001003'));
 validateSignetMakerAccept(new Uint8Array(f.seed),row.wallet_id,f.child,accept,w,'1800001003');
 const stored={format:'purity-signet-order-ledger-v1',wallet_id:row.wallet_id,order_nonce:f.parent,ledger_json:view.ledger_after_json,funds_authorized:false,broadcast_authorized:false},order={status:'signed',event_json:f.order,event_id:JSON.parse(f.order).event_id};
 const ledger=replaySignetMakerLedger(row.wallet_id,f.parent,order,[accept],stored,w,[view]);assert.equal(ledger.completed_accepts,1);assert.equal(ledger.completed_controls,1);assert.equal(ledger.pending_control_nonce,null);assert.equal(ledger.pending_accept_nonce,null);assert.equal(JSON.parse(ledger.ledger_json).reserved_amount,'50000000');assert.equal(JSON.parse(ledger.ledger_json).closed,kind==='CANCEL');
});
test('control recovery journal rejects changed original, candidate, time, source and permission fields',()=>{
 const {f,nonce,row}=fixture();for(const edit of [x=>x.wallet_id='99'.repeat(32),x=>x.order_nonce='99'.repeat(32),x=>x.capacity_mode='other',x=>x.signature_time='proved',x=>x.prior_propagation_possible=false,x=>x.source_authenticated=true,x=>x.funds_authorized=true,x=>x.extra=0,
  x=>x.completed_at_utc=x.approval_deadline_utc,x=>x.approved_at_utc='1800000999',x=>x.completed_at_utc='1800001000',x=>x.operation_nonce='0'.repeat(64),x=>x.recovery_only_at_adoption='true',
  x=>{const o=JSON.parse(x.original_record_json);o.status='signed';x.original_record_json=canonicalize(o);},x=>{const o=JSON.parse(x.original_record_json);o.approval_deadline_utc='1800001002';x.original_record_json=canonicalize(o);},
  x=>{const c=JSON.parse(x.candidate_json);c.adopted_at_utc='1800001000';x.candidate_json=canonicalize(c);},x=>{const c=JSON.parse(x.candidate_json);c.ledger_after_json=f.ledger;x.candidate_json=canonicalize(c);}
 ]){const q=structuredClone(row);edit(q);assert.throws(()=>validateSignetControlSignatureRecovery(new Uint8Array(f.seed),row.wallet_id,nonce,q,w,'1800001003'));}
});
