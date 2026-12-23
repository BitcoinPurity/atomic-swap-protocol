import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cancellationInventoryEnvironment} from '../helpers/cancellation-inventory.mjs';
import {cancellationReorgEnvironment,cancellationJournalWasm as w} from '../helpers/cancellation-journal.mjs';
import {projectCancellationSourceHistory} from '../../web/dist/cancellation-source-history.js';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
test.beforeEach(()=>assert.equal(typeof w.BrowserCancellationReview.prototype.verify_journal_source,'function'));
const rebound=source=>{const body=structuredClone(source);delete body.source_digest;return {...body,source_digest:recoveryDigest('Purity/BrowserCancellationSourceCatalogue/v1',body)};};
async function withReview(e,source,job,history=projectCancellationSourceHistory(source)){
 const reader=e.e.readers[e.leg],chain=await reader.getVerifiedSnapshot();
 return reader.withCancellationReview(chain,source.request_json,e.location,e.parameters,r=>job(r),undefined,history);
}
test('Native binds the complete cancellation journal and independently reprojects the verified history in four maker mappings',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const e=await cancellationInventoryEnvironment(side,party),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
  await withReview(e,s,r=>{
   const result=JSON.parse(r.verify_journal_source(JSON.stringify(e.saved()),JSON.stringify(s),e.e.f.now));
   assert.equal(result.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',e.saved()));assert.equal(result.source_digest,s.source_digest);
   assert.deepEqual(result.history,projectCancellationSourceHistory(s));
   const binding={order_revision:'1',swap_revision:s.journal_revision,writer_epoch:s.writer_epoch,state_digest:s.state_digest,source_digest:s.source_digest,nonce:'cd'.repeat(32)};
   const request=JSON.parse(r.inventory_resolution_request(e.orderState().ledger,JSON.stringify(binding),e.e.f.now));assert.equal(request.body.binding.source_digest,s.source_digest);
   for(const field of ['swap_revision','writer_epoch','state_digest','source_digest'])assert.throws(()=>r.inventory_resolution_request(e.orderState().ledger,JSON.stringify({...binding,[field]:field.endsWith('digest')?'ab'.repeat(32):'9'}),e.e.f.now));
   for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(result[flag],false);
  });
 }
});
test('rehashed reduced or changed catalogues cannot stand in for the complete retained snapshot',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const change of [v=>v.funding_fee_candidates=[],v=>v.funding_status.lost=true,v=>v.current_watch.legs.first.last=null,v=>v.preserved_state.funding_released=false,v=>v.state_digest='ab'.repeat(32),v=>v.journal_revision='0',v=>v.request_json=JSON.stringify({...JSON.parse(v.request_json),frozen_at_utc:'1'}),v=>v.extra=true]){
  const copy=structuredClone(s);change(copy);await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(e.saved()),JSON.stringify(rebound(copy)),e.e.f.now)));
 }
 await withReview(e,s,r=>{const changed=e.saved();changed.runtime.test_marker='opaque mutation';assert.throws(()=>r.verify_journal_source(JSON.stringify(changed),JSON.stringify(s),e.e.f.now));});
});
test('Native independently retained original funding anchor cannot be replaced by a weaker authenticated empty history',async()=>{
 const e=await cancellationReorgEnvironment();e.parameters.recent_reorg_depth='1';e.parameters.chain.max_recent_reorg_depth='1';const s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 assert(projectCancellationSourceHistory(s).anchors.some(a=>a.spending_txid===JSON.parse(s.request_json).candidate.frozen_funding_txid));
 await assert.rejects(withReview(e,s,()=>assert.fail('removed funding anchor reached consumer')));
 const empty={anchors:[],prior_tip:null,prior_tips:[],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(e.saved()),JSON.stringify(s),e.e.f.now)),empty);
});
test('journal source binding is immutable and expiry remains its original UTC even on a newer opaque review',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 await withReview(e,s,r=>{const raw=JSON.stringify(s),snapshot=JSON.stringify(e.saved());assert(r.verify_journal_source(snapshot,raw,e.e.f.now));const changed=structuredClone(s);changed.journal_revision='9';assert.throws(()=>r.verify_journal_source(snapshot,JSON.stringify(rebound(changed)),e.e.f.now));assert.throws(()=>r.verify_journal_source(snapshot,raw,String(BigInt(e.e.f.now)+31n)));});
});
test('even consistently rehashed snapshots cannot introduce unknown money records or an unbound broadcast',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const change of [v=>v.private_material.queued_cancel={},v=>v.private_material.initiator_redeem_attempts=[],v=>v.runtime.initiator_redeem_dispatch={},v=>v.runtime.cancel_dispatch={},v=>v.outbox.find(a=>a.kind==='BROADCAST_FUNDING').payload.raw_hex='00',v=>v.outbox.push({action_id:'cancel:'+ 'ab'.repeat(32),kind:'BROADCAST_CANCEL',payload:{type:'BROADCAST_CANCEL',txid:'ab'.repeat(32),raw_hex:'00'},acknowledged:false})]){
  const snapshot=e.saved();change(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.e.f.now)));
 }
});
test('rehashed watch metadata must still bind the signed contract and canonical loss and pause evidence',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const change of [v=>v.runtime.watch.legs[e.leg].script_pubkey='0014'+'ab'.repeat(20),v=>v.runtime.funding_confirmation_lost='true',v=>v.runtime.funding_confirmation_risk_round='999',v=>v.runtime.watch_pause_causes=[{reason:'FUNDING_TERMINATED',leg:null}],v=>v.runtime.watch.checked_at_utc=String(BigInt(e.e.f.now)+1n)]){
  const snapshot=e.saved();change(snapshot);const copy=structuredClone(s);copy.current_watch=snapshot.runtime.watch;copy.pause_causes=snapshot.runtime.watch_pause_causes;copy.funding_status.risk_round=snapshot.runtime.funding_confirmation_risk_round??null;copy.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',snapshot);
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(rebound(copy)),e.e.f.now)));
 }
});
test('Native source hashing preserves historical Core rejection codes and complete large opaque snapshot metadata',async()=>{
 for(const mode of ['rpc','large']){
  const e=await cancellationInventoryEnvironment(),snapshot=e.saved();
  if(mode==='rpc')snapshot.runtime.funding_deliveries[0].result={state:'rejected',txid:snapshot.private_material.frozen_funding.txid,code:-26};
  else snapshot.runtime.local_note='x'.repeat(1_048_576);
  e.replace(snapshot);const source=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
  await withReview(e,source,r=>{const bound=JSON.parse(r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.e.f.now));assert.equal(bound.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',snapshot));assert.equal(bound.inventory_release_authorized,false);assert(!JSON.stringify(bound).includes('local_note'));});
 }
});

test('actual Native cancellation source rejects rehashed inconsistent original funding reviews and fabricated READY acknowledgements',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const mutate of [v=>v.private_material.frozen_funding.review.inputs[0].opposite_root_depth='1',v=>v.private_material.queued_funding.assessment.required_fee_sat='1',v=>v.outbox.find(a=>a.kind==='READY').acknowledged=true]){
  const snapshot=e.saved();mutate(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.e.f.now)));
 }
});
test('actual Native cancellation source rejects orphan accepted financial history families even after rehashing',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const mutate of [v=>v.runtime.refund_deliveries=[],v=>v.runtime.first_redeem_deliveries=[],v=>v.private_material.emergency_refund_attempts=[],v=>v.private_material.participant_redeem_attempts=[]]){
  const snapshot=e.saved();mutate(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.e.f.now)));
 }
});
test('actual Native source binding rejects malformed preserved metadata rather than committing opaque authorization records',async()=>{
 const e=await cancellationInventoryEnvironment(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 for(const name of ['managed_refunds','inventory_resolution','negotiation_binding']){
  const snapshot=e.saved();snapshot.private_material[name]={};const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.e.f.now)));
 }
});
