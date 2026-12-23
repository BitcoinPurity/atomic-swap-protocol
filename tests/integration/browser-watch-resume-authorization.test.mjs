import test from 'node:test';
import assert from 'node:assert/strict';
import {watchApprovalFixture as fixture} from '../helpers/browser-watch-resume-approval.mjs';
import {recoveryWasm as wasm} from '../helpers/browser-recovery-approval.mjs';
import {prepareBrowserWatchResumeApproval} from '../../web/dist/watch-resume-approval.js';
const path='../../web/dist/watch-resume-authorization.js';
test('dedicated Native watch restore preserves agreed flags and ordinary restores cannot use watch approval to activate',async()=>{
 assert.equal(typeof wasm.BrowserSwapState.recover_watch_authorized,'function');
 for(const scope of ['funded','locally-unfunded'])for(const leg of ['first','second']){
  const e=await fixture(scope,'SELL','maker',leg),r=(await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options)).record,s=e.saved(),c=structuredClone(s.runtime.control);c.state=structuredClone(s.state);c.state.recovery_only=false;
  const n=wasm.BrowserSwapState.recover_watch_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(c),JSON.stringify(r));try{assert.deepEqual(JSON.parse(n.snapshot()).state,c.state);}finally{n.free();}
  assert.throws(()=>wasm.BrowserSwapState.recover_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(c),JSON.stringify(r)));
  const ordinary=wasm.BrowserSwapState.recover(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(c));try{assert.equal(JSON.parse(ordinary.snapshot()).state.recovery_only,true);}finally{ordinary.free();}
  c.state.watch_installed=false;assert.throws(()=>wasm.BrowserSwapState.recover_watch_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(c),JSON.stringify(r)));
 }
});
test('watch preparation retains one live session through final chain revalidation and closes without effects',async()=>{
 const {prepareBrowserWatchResumeAuthorization}=await import(path);
 for(const scope of ['funded','locally-unfunded']){
  const e=await fixture(scope),before=await e.writer.read(),p=await prepareBrowserWatchResumeAuthorization(e.writer,wasm,e.options);assert(p);p.check();await p.revalidate();assert.deepEqual(await e.writer.read(),before);assert.equal(e.calls.filter(c=>c.q.op==='electrum_fee').length,8);p.close();assert.throws(()=>p.check());await assert.rejects(p.revalidate());
 }
});
test('protected projection restores current views while preserving original histories and can invalidate a later loss in the same funding block',async()=>{
 const {prepareBrowserWatchResumeAuthorization,projectWatchResume,fundingWatchRiskUnresolved}=await import(path),e=await fixture(),before=e.saved();
 before.runtime.funding_confirmation_lost=true;before.runtime.funding_confirmation_risk_round=before.runtime.watch.round;before.runtime.watch.legs.first.reorg_seen=true;e.replace(before);
 const p=await prepareBrowserWatchResumeAuthorization(e.writer,wasm,e.options);try{
  const s=structuredClone(before);s.private_material.recovery_authorizations=[p.record];projectWatchResume(s,p.record);s.state.recovery_only=false;s.runtime.control.state.recovery_only=false;
  assert.equal(s.runtime.watch.paused,false);assert.equal(s.runtime.watch.legs.first.reorg_seen,false);assert.equal(s.runtime.watch.legs.first.known_outputs.length,1);assert.equal(s.runtime.funding_confirmation_lost,true);assert.equal(s.runtime.watch_resume_context,p.record.context);assert.equal(fundingWatchRiskUnresolved(s),false);
  assert.deepEqual(p.record.body.watch_review.preserved_watch,before.runtime.watch);assert.deepEqual(s.runtime.watch_pause_causes,before.runtime.watch_pause_causes);assert.deepEqual(s.outbox,before.outbox);
  s.runtime.funding_confirmation_risk_round=s.runtime.watch.round;assert.equal(fundingWatchRiskUnresolved(s),true);
 }finally{p.close();}
});
test('a pool, fee, tip, revision or clock change after approval fails final watch revalidation',async()=>{
 const {prepareBrowserWatchResumeAuthorization}=await import(path);
 for(const mode of ['pool','fee','revision','clock','cancel']){
  const e=await fixture(),stop=new AbortController(),p=await prepareBrowserWatchResumeAuthorization(e.writer,wasm,{...e.options,signal:stop.signal});try{
   if(mode==='pool')e.changePool();
   if(mode==='fee')e.onQuery((q,name)=>q.op==='electrum_fee'?{error:'changed'}:e.chainQuery(q,name));
   if(mode==='revision'){const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}if(mode==='clock')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='cancel')stop.abort();await assert.rejects(p.revalidate());
  }finally{p.close();}
 }
});
test('mixed ordinary and watch authorization history retains origin and refuses replay, reordered and unknown records',async()=>{
 const {prepareBrowserRecoveryAuthorization,validateRecoveryAuthorizationHistory}=await import('../../web/dist/recovery-authorization.js'),{projectWatchResume,validateWatchResumeReference}=await import(path),e=await fixture();
 const ordinary=await prepareBrowserRecoveryAuthorization(e.writer,wasm,e.options);ordinary.close();let s=await e.writer.read();s.snapshot.private_material.recovery_authorizations=[ordinary.record];await e.writer.commit(s.revision,s.snapshot);
 const watch=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);s=await e.writer.read();const active=s.snapshot;active.private_material.recovery_authorizations.push(watch.record);projectWatchResume(active,watch.record);active.state.recovery_only=false;active.runtime.control.state.recovery_only=false;
 const revision=String(BigInt(s.revision)+1n);assert.doesNotThrow(()=>validateRecoveryAuthorizationHistory(active,wasm,revision,e.writer.epoch));assert.doesNotThrow(()=>validateWatchResumeReference(active,wasm,revision,e.writer.epoch));
 for(const mutate of [v=>v.private_material.recovery_authorizations.reverse(),v=>v.private_material.recovery_authorizations.push(watch.record),v=>v.private_material.recovery_authorizations[1].body.kind='unknown',v=>v.private_material.recovery_origin.state_digest='ab'.repeat(32)]){
  const v=structuredClone(active);mutate(v);assert.throws(()=>validateRecoveryAuthorizationHistory(v,wasm,revision,e.writer.epoch));
 }
 for(const mutate of [v=>v.runtime.watch_resume_context=ordinary.record.context,v=>v.runtime.watch.round=watch.record.body.watch_review.preserved_watch.round,v=>v.runtime.watch_pause_causes=[],v=>v.runtime.funding_confirmation_risk_round=String(BigInt(v.runtime.watch.round)+1n)]){
  const v=structuredClone(active);mutate(v);assert.throws(()=>validateWatchResumeReference(v,wasm,revision,e.writer.epoch));
 }
});
test('unfunded watch authorization preserves the zero-revision origin as valid lineage after later funding',async()=>{
 const {validateFundedRecoveryOrigin}=await import('../../web/dist/recovery-origin.js'),{projectWatchResume}=await import(path),{environment}=await import('../helpers/browser-funding-runtime.mjs'),{recoveryDigest}=await import('../helpers/browser-recovery-approval.mjs'),e=await fixture('locally-unfunded');
 const source=environment().saved(),before=e.saved();assert.equal(source.trade_id,before.trade_id);before.private_material.recovery_origin.source_revision='0';before.private_material.recovery_origin.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',source);e.replace(before);
 const a=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options),s=e.saved();
 assert.equal(s.private_material.recovery_origin.source_revision,'0');s.private_material.recovery_authorizations=[a.record];projectWatchResume(s,a.record);s.state.funding_released=true;
 const revision=String(BigInt(a.record.body.watch_review.review.journal_revision)+1n);assert.doesNotThrow(()=>validateFundedRecoveryOrigin(s,wasm,revision,e.writer.epoch));
 const v=structuredClone(s);v.private_material.recovery_authorizations[0].body.origin.state_digest='ab'.repeat(32);assert.throws(()=>validateFundedRecoveryOrigin(v,wasm,revision,e.writer.epoch));
});
test('a watcher records a fresh loss round and cannot reuse the earlier approval when the identical funding block returns',async()=>{
 const {BrowserSwapWatcher}=await import('../../web/dist/watcher.js'),{projectWatchResume,fundingWatchRiskUnresolved}=await import(path),e=await fixture(),a=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options),s=e.saved();
 s.private_material.recovery_authorizations=[a.record];projectWatchResume(s,a.record);s.state.recovery_only=false;s.runtime.control.state.recovery_only=false;e.replace(s);
 const original=structuredClone(e.f.legs.first),b=e.f.legs.first;b.headers=b.headers.slice(0,-1);b.blocks=b.blocks.slice(0,-1);b.transactions=b.transactions.slice(0,-1);b.tipHeight--;
 const run=async()=>{const stop=new AbortController();let status;await new BrowserSwapWatcher(e.writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now}).run(v=>{status=v;stop.abort();},stop.signal);return status;};
 const lost=await run(),lostSnapshot=e.saved();assert.equal(lost.paused,true);assert.equal(lostSnapshot.runtime.funding_confirmation_lost,true);assert(BigInt(lostSnapshot.runtime.funding_confirmation_risk_round)>BigInt(a.record.body.watch_review.preserved_watch.round));assert.equal(fundingWatchRiskUnresolved(lostSnapshot),true);
 Object.assign(e.f.legs.first,original);const returned=await run();assert.equal(returned.paused,true);assert.equal(fundingWatchRiskUnresolved(e.saved()),true);assert.equal(e.saved().runtime.funding_observation.funding.creation_block_hash,s.runtime.funding_observation.funding.creation_block_hash);
});
