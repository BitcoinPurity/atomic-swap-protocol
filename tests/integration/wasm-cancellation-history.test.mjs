import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {cancellationReviewFixture,cancellationHistoryInputs,forkCancellationHistory} from '../helpers/cancellation-review.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof w.BrowserCancellationReview.prototype.verify_recorded_history,'function','native cancellation history required'));
function review(f){return new w.BrowserCancellationReview(...[f.request,f.profile,f.evidence,f.inclusion,f.policy].map(JSON.stringify),f.now);}
function verify(r,f,d){return JSON.parse(r.verify_recorded_history(JSON.stringify(d.history),JSON.stringify(d.proofs),f.now));}
test('four cancellation roles verify recorded Electrum positions and exact conflict anchors without granting authority or renewing expiry',async()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const f=await cancellationReviewFixture(side,initiator),r=review(f),d=cancellationHistoryInputs(f);try{const before=JSON.parse(r.summary(f.now)),s=verify(r,f,d);assert.equal(before.reorg_history,'caller_must_verify');assert.equal(s.reorg_history,'verified_supplied_recorded_paths');assert.equal(s.verified_reorg_floor,'0');assert.equal(s.history_scope,'supplied_records_only');assert.equal(s.expires_at_utc,before.expires_at_utc);assert.equal(verify(r,f,d).recorded_history_digest,s.recorded_history_digest);for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(s[flag],false);assert.equal(s.recorded_history_digest,recoveryDigest('Purity/BrowserCancellationRecordedHistory/v1',{context_id:before.context_id,source_digest:before.source_digest,history:d.history}));const other=structuredClone(d);other.history.prior_tips=[other.history.anchors[0].tip];const fresh=review(f);try{assert.equal(verify(fresh,f,other).verified_reorg_floor,'0');}finally{fresh.free();}assert.throws(()=>verify(r,f,other));assert.throws(()=>r.verify_recorded_history(JSON.stringify(d.history),JSON.stringify(d.proofs),String(BigInt(f.now)+31n)));assert.equal(JSON.parse(r.summary(f.now)).recorded_history_digest,s.recorded_history_digest);}finally{r.free();}}
});
test('an orphaned historical tip blocks inventory even while cancellation is currently confirmed',async()=>{
 for(const priorOnly of [false,true]){
  const f=await cancellationReviewFixture(),d=forkCancellationHistory(f,2);
  if(priorOnly){d.history.prior_tips=[d.history.anchors[0].tip];d.history.anchors=[];}
  for(const allowance of ['0','2']){
   f.policy.recent_reorg_depth=allowance;
   f.policy.chain.max_recent_reorg_depth=allowance;
   const r=review(f);
   try{
    assert.throws(()=>verify(r,f,d));
    const summary=JSON.parse(r.summary(f.now));
    assert.equal(summary.reorg_history,'caller_must_verify');
    assert.equal(summary.cancel_txid,f.request.candidate.txid);
    assert.equal(summary.inventory_release_authorized,false);
   }finally{r.free();}
  }
 }
});
test('uncertain observations cannot be silently omitted from the declared floor',async()=>{
 for(const field of ['observation_fault','unanchored_spend_count','prior_reorg_depth']){const f=await cancellationReviewFixture(),d=cancellationHistoryInputs(f);d.history[field]=field==='observation_fault'?true:'1';let r=review(f);try{assert.throws(()=>verify(r,f,d));}finally{r.free();}f.policy.recent_reorg_depth='1';f.policy.chain.max_recent_reorg_depth='1';r=review(f);try{assert.equal(verify(r,f,d).verified_reorg_floor,'1');}finally{r.free();}}
});
test('bad histories cannot substitute unrelated transactions missing proofs duplicate fields or forged historical work',async()=>{
 const f=await cancellationReviewFixture(),base=cancellationHistoryInputs(f),cb=f.branch.transactions.at(-1)[0],raw=Buffer.from(cb,'hex'),coinbaseTxid=hash(Buffer.concat([raw.subarray(0,4),raw.subarray(6,-38),raw.subarray(-4)]).toString('hex'));for(const change of [d=>d.history.anchors[0].spending_txid=coinbaseTxid,d=>d.history.anchors[0].spending_txid='00'.repeat(32),d=>d.history.anchors[0].tip.tip_chainwork='00'.repeat(32),d=>d.history.anchors[0].tip.observed_at_utc=String(BigInt(f.now)+1n),d=>d.proofs=[],d=>d.proofs[0].electrum.positions=[],d=>d.proofs[0].electrum.positions.push(d.proofs[0].electrum.positions[0]),d=>d.proofs[0].headers=['00'],d=>d.history.anchors.push(d.history.anchors[0]),d=>delete d.history.prior_tip,d=>d.history.extra=true,d=>d.proofs[0].extra=true,d=>d.history.prior_reorg_depth='4294967296']){const d=structuredClone(base);change(d);const r=review(f);try{assert.throws(()=>verify(r,f,d));assert.equal(JSON.parse(r.summary(f.now)).reorg_history,'caller_must_verify');}finally{r.free();}}
 const r=review(f);try{const raw=JSON.stringify(base.history).replace('"prior_tip":null','"prior_tip":null,"prior_tip":null');assert.throws(()=>r.verify_recorded_history(raw,JSON.stringify(base.proofs),f.now));assert.throws(()=>r.verify_recorded_history(' '.repeat(262145),JSON.stringify(base.proofs),f.now));}finally{r.free();}
});
