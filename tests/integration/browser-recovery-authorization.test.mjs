import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryApprovalEnvironment,recoveryWasm as wasm,recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
const {prepareBrowserRecoveryAuthorization,validateRecoveryAuthorizationHistory}=await import('../../web/dist/recovery-authorization.js');
const options=e=>({...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true});
test('authorized checkpoint preparation adds no journal effects and keeps a fourth independent review after encryption boundary',async()=>{
 const e=await recoveryApprovalEnvironment(),before=await e.writer.read(),prepared=await prepareBrowserRecoveryAuthorization(e.writer,wasm,options(e));
 try{assert.deepEqual(await e.writer.read(),before);assert.equal(e.calls.filter(({q})=>q.op==='electrum_script_mempool').length,24);await prepared.revalidate();assert.equal(e.calls.filter(({q})=>q.op==='electrum_script_mempool').length,32);assert.equal(prepared.record.body.review.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));prepared.check();}finally{prepared.close();}
 assert.throws(prepared.check);
});
test('fresh tip, pool, clock, revision and cancellation changes before protected CAS fail even after approval',async()=>{
 for(const mode of ['tip','pool','clock','rollback','revision','abort']){
  const e=await recoveryApprovalEnvironment(),stop=new AbortController(),prepared=await prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),signal:stop.signal});
  try{if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='pool')e.changePool();if(mode==='clock')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rollback')e.f.now=String(BigInt(e.f.now)-1n);if(mode==='revision'){const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}if(mode==='abort')stop.abort();await assert.rejects(prepared.revalidate());}finally{prepared.close();}
 }
});
test('history is ordered, context-unique and origin-immutable, and active history cannot forget exposed funding flags',async()=>{
 const e=await recoveryApprovalEnvironment(),p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,options(e));p.close();
 const s=e.saved(),r=p.record,revision=String(BigInt(r.body.review.journal_revision)+1n);s.private_material.recovery_authorizations=[r];s.state.recovery_only=false;s.runtime.control.state.recovery_only=false;
 assert.doesNotThrow(()=>validateRecoveryAuthorizationHistory(s,wasm,revision,e.writer.epoch));
 for(const mutate of [s=>s.private_material.recovery_authorizations=[],s=>s.private_material.recovery_authorizations.push(r),s=>s.private_material.recovery_origin.state_digest='ab'.repeat(32),s=>s.state.funding_released=false]){const bad=structuredClone(s);mutate(bad);assert.throws(()=>validateRecoveryAuthorizationHistory(bad,wasm,revision,e.writer.epoch));}
 const missing=structuredClone(s);delete missing.private_material.recovery_authorizations;assert.throws(()=>validateRecoveryAuthorizationHistory(missing,wasm,revision,e.writer.epoch));
});
test('declining authorization preserves isolation and cannot turn ownership proof into permission',async()=>{
 const e=await recoveryApprovalEnvironment(),before=await e.writer.read();assert.equal(await prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),approve:()=>false}),null);assert.deepEqual(await e.writer.read(),before);
});
