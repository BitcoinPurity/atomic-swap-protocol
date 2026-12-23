import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryApprovalEnvironment,recoveryWasm as wasm,recoveryDigest,sortedRecovery} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const module=await import('../../web/dist/recovery-approval.js').catch(()=>({}));
test.beforeEach(()=>assert.equal(typeof module.prepareBrowserRecoveryApproval,'function'));
const proof=r=>JSON.stringify(recoveryProof(r.keys,r.context));
const run=(e,extra={})=>module.prepareBrowserRecoveryApproval(e.writer,wasm,{...e.options,proof_provider:proof,approve:()=>true,...extra});
test('eight role/market configurations prove agreed keys with independent challenge hashing and no journal effects',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await recoveryApprovalEnvironment(side,party,leg),before=await e.writer.read();let request,approved;
  const value=await run(e,{proof_provider:r=>{request=r;assert(Object.isFrozen(r)&&Object.isFrozen(r.keys));return proof(r);},approve:r=>{approved=r;assert(Object.isFrozen(r.body.review.chains.first.contract));return true;}});
  assert.equal(value.format,'purity-browser-recovery-approval-v1');assert.equal(value.record.context,recoveryDigest('Purity/LocalRecoveryAuthorization/v1',value.record.body));assert.equal(request.context,value.record.context);assert.equal(request.purpose,'local-recovery-ownership');assert.equal(approved.context,request.context);assert.equal(approved.keys_verified,true);assert.match(value.record.body.nonce,/^[0-9a-f]{64}$/);assert.deepEqual(value.record.body.origin,before.snapshot.private_material.recovery_origin);assert.deepEqual(value.record.body.deadlines_utc,e.f.context.accept.payload.settlement.deadlines);assert.equal(value.record.body.review.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));
  const text=JSON.stringify({request,approved,value});for(const s of ['raw_hex','secret_hex','signed_tx_hex',before.snapshot.private_material.frozen_funding.signed_tx_hex])assert(!text.includes(s));assert.equal(value.recovery_reactivated,false);assert.equal(value.funds_authorized,false);assert.equal(value.broadcast_authorized,false);assert.equal(value.secret_exposure_authorized,false);assert(Object.isFrozen(value.record.key_proof));assert.deepEqual(await e.writer.read(),before);assert(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));assert.equal(e.calls.filter(({q})=>q.op==='electrum_script_mempool').length,24);
 }
});
test('fresh attempt nonce rejects a previously valid proof at the same revision and UTC',async()=>{
 const e=await recoveryApprovalEnvironment(),first=await run(e);let asked=false;await assert.rejects(run(e,{proof_provider:()=>JSON.stringify(first.record.key_proof),approve:()=>{asked=true;return true;}}));assert.equal(asked,false);
});
test('duplicate, wrong digest and incomplete proofs fail before local approval',async()=>{
 for(const mode of ['duplicate','digest','incomplete']){const e=await recoveryApprovalEnvironment();let asked=false;const before=await e.writer.read();await assert.rejects(run(e,{proof_provider:r=>{if(mode==='digest')return JSON.stringify(recoveryProof(r.keys,'ab'.repeat(32)));const p=proof(r);return mode==='duplicate'?p.replace('"identity_signature":','"identity_signature":"bad","identity_signature":'):JSON.stringify({...JSON.parse(p),second_signature:undefined});},approve:()=>{asked=true;return true;}}));assert.equal(asked,false);assert.deepEqual(await e.writer.read(),before);}
});
test('proof and approval callbacks changing chain, pool, revision, epoch or state invalidate evidence',async()=>{
 for(const stage of ['proof','approval'])for(const mode of ['tip','pool','revision','epoch','state']){
  const e=await recoveryApprovalEnvironment();const change=async()=>{if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='pool')e.changePool();if(mode==='revision'){const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}if(mode==='epoch')e.writer.epoch='2';if(mode==='state'){const s=e.saved();s.runtime.changed=true;e.replace(s);}};
  await assert.rejects(run(e,{proof_provider:async r=>{const p=proof(r);if(stage==='proof')await change();return p;},approve:async()=>{if(stage==='approval')await change();return true;}}));
 }
});
test('UTC expiry, rollback and cancellation after proof or approval never produce usable evidence',async()=>{
 for(const stage of ['proof','approval'])for(const mode of ['expiry','rollback','cancel']){const e=await recoveryApprovalEnvironment(),stop=new AbortController(),before=await e.writer.read();const change=()=>{if(mode==='expiry')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rollback')e.f.now=String(BigInt(e.f.now)-1n);if(mode==='cancel')stop.abort();};await assert.rejects(run(e,{signal:stop.signal,proof_provider:r=>{const p=proof(r);if(stage==='proof')change();return p;},approve:()=>{if(stage==='approval')change();return true;}}));assert.deepEqual(await e.writer.read(),before);}
});
test('decline is null and truthy non-boolean approval fails without changing isolated history',async()=>{
 for(const answer of [false,0,1,'yes',{},null]){const e=await recoveryApprovalEnvironment(),before=await e.writer.read();if(answer===false)assert.equal(await run(e,{approve:()=>answer}),null);else await assert.rejects(run(e,{approve:()=>answer}));assert.deepEqual(await e.writer.read(),before);}
});
test('active, invalid source, context or unknown spender cannot request keys or approval',async()=>{
 for(const mode of ['active','revision','origin','context','spender','unagreed']){
  const e=await recoveryApprovalEnvironment(),s=e.saved();let asked=false;
  if(mode==='active')s.state.recovery_only=false;if(mode==='revision')s.private_material.recovery_origin.source_revision='0';if(mode==='origin')s.private_material.recovery_origin.extra=true;if(mode==='context')s.private_material.signed_context_json='{}';e.replace(s);
  if(['spender','unagreed'].includes(mode)){
   const spend=htlcObservedSpend(wasm,e.f,'first','redeem',mode==='spender'?{sequence:0xfffffffc}:{destination:'51'});mineFundingObservation(e.f,'first',{funding:false,spend});
  }
  await assert.rejects(module.prepareBrowserRecoveryApproval(e.writer,wasm,{...e.options,proof_provider:()=>{asked=true;throw Error('forbidden proof');},approve:()=>{asked=true;return true;}}),error=>!['spender','unagreed'].includes(mode)||error.message==='browser recovery approval conflict');assert.equal(asked,false);if(['spender','unagreed'].includes(mode))assert(e.calls.some(({q})=>q.op==='electrum_outpoint'));
 }
});
test('a journal mutation during challenge hashing fails before ownership request',async()=>{
 const e=await recoveryApprovalEnvironment(),original=crypto.subtle.digest;let changed=false,asked=false;
 crypto.subtle.digest=async function(...args){const r=await original.apply(this,args);if(!changed&&new TextDecoder().decode(args[1]).includes('browser-recovery-authorization-v1')){changed=true;const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}return r;};
 try{await assert.rejects(run(e,{proof_provider:()=>{asked=true;throw Error('unexpected key request');}}));assert.equal(changed,true);assert.equal(asked,false);}finally{crypto.subtle.digest=original;}
});
test('fresh UTC observations can advance while identical chain and journal semantics remain bound',async()=>{
 const e=await recoveryApprovalEnvironment();let at=e.f.now;const r=await run(e,{proof_provider:r=>{const p=proof(r);e.f.now=String(BigInt(e.f.now)+1n);return p;},approve:()=>{e.f.now=String(BigInt(e.f.now)+1n);return true;}});assert.equal(r.record.body.review.reviewed_at_utc,at);assert.equal(r.record.body.review.expires_at_utc,String(BigInt(at)+30n));assert.deepEqual(sortedRecovery((await e.writer.read()).snapshot.state),sortedRecovery(r.record.body.review.preserved_state));
});
test('a proof callback cannot replace the independent approval handler through mutable caller options',async()=>{
 const e=await recoveryApprovalEnvironment();let originalCalled=false;const options={...e.options,approve:()=>{originalCalled=true;return false;},proof_provider:r=>{options.approve=()=>true;return proof(r);}};
 assert.equal(await module.prepareBrowserRecoveryApproval(e.writer,wasm,options),null);assert.equal(originalCalled,true);
});
test('waiting for the initial journal read cannot extend the signed outer expiry',async()=>{
 const e=await recoveryApprovalEnvironment(),at=e.f.now,read=e.writer.read;let first=true;e.writer.read=async()=>{if(first){first=false;e.f.now=String(BigInt(e.f.now)+5n);}return read();};
 const r=await run(e);assert.equal(r.record.body.reviewed_at_utc,at);assert.equal(r.record.body.expires_at_utc,String(BigInt(at)+30n));assert.equal(r.record.body.review.reviewed_at_utc,String(BigInt(at)+5n));
});
