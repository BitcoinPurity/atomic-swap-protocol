import test from 'node:test';import assert from 'node:assert/strict';import {BrowserSwapJournal as J} from '../../web/dist/journal.js';
import {publicRedeemHistory} from '../helpers/public-redeem-history.mjs';import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
async function fixture(kind='mempool'){const e=await publicRedeemHistory('Participant','SELL','taker',kind),s=e.s;for(const f of ['participant_redeems','participant_redeem_attempts','participant_redeem_deliveries'])delete s.private_material[f];s.outbox=[];s.state.settled=false;s.runtime.control.state.settled=false;s.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_epoch:'1',source_revision:'0',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',s)};const c=JSON.parse(s.private_material.signed_context_json),state=new w.BrowserSwapState(JSON.stringify(c),s.private_material.local_author_pubkey),meta=JSON.parse(state.snapshot());state.free();const initial={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:JSON.stringify(c),local_author_pubkey:s.private_material.local_author_pubkey},runtime:{},outbox:[]},id='66'.repeat(32),key=new Uint8Array(32).fill(22),aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join(''),seal=async(snapshot,epoch='2',revision=String(BigInt(e.revision)+2n))=>{const iv=crypto.getRandomValues(new Uint8Array(12));return {format:'purity-browser-journal-v2',epoch,revision,iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',id,epoch,revision]))},aes,new TextEncoder().encode(JSON.stringify(snapshot))))};};return {s,initial,id,key,seal,revision:e.revision};}
async function pure(action){const saved=new Map(['isSecureContext','indexedDB','navigator'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));let stores=0;const deny=()=>{stores++;throw Error('pure source proof cannot use a store or writer');};Object.defineProperties(globalThis,{isSecureContext:{value:true,configurable:true},indexedDB:{value:{open:deny},configurable:true},navigator:{value:{locks:{request:deny}},configurable:true}});try{const result=await action();assert.equal(stores,0);return result;}finally{for(const [k,d]of saved){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}}}
test('pure sealed history inspection exists independently of registration and returns only public proof',async()=>{assert.equal(typeof J.inspectSealedRecoveryHistory,'function');const f=await fixture();await pure(async()=>{const source=await f.seal(f.s),current=await f.seal(f.s,'3',String(BigInt(f.revision)+3n)),r=await J.inspectSealedRecoveryHistory(f.id,f.key,current,f.initial,w,{original_source:source});assert.equal(r.history_retained,true);assert.equal(r.source_checkpoint.source_epoch,'2');assert.equal(r.checkpoint.source_epoch,'3');assert.deepEqual(r.registration_scopes,[]);assert.equal(r.funds_authorized,false);assert.equal(r.signing_authorized,false);assert.equal(/secret_hex|signed_context_json|snapshot/.test(JSON.stringify(r)),false);});});
for(const kind of ['mempool','confirmed'])test(`pure history rejects a Native-valid later snapshot that forgets ${kind} secret knowledge`,async()=>{assert.equal(typeof J.inspectSealedRecoveryHistory,'function');const f=await fixture(kind);await pure(async()=>{const after=structuredClone(f.s);for(const k of ['observed_secret','observed_mempool_preimage','funding_spend_1'])delete after.private_material[k];for(const k of ['public_secret_observed','public_mempool_preimage_observed'])delete after.runtime[k];const source=await f.seal(f.s),current=await f.seal(after,'3',String(BigInt(f.revision)+3n));await J.inspectSealedRecoverySource(f.id,f.key,current,f.initial,w);await assert.rejects(J.inspectSealedRecoveryHistory(f.id,f.key,current,f.initial,w,{original_source:source}));});});
for(const kind of ['epoch','revision','same-counters'])test(`pure history refuses ${kind} rollback or sealed replacement`,async()=>{assert.equal(typeof J.inspectSealedRecoveryHistory,'function');const f=await fixture();await pure(async()=>{const source=await f.seal(f.s),current=await f.seal(f.s,kind==='epoch'?'1':'2',String(BigInt(f.revision)+(kind==='revision'?1n:2n)));await J.inspectSealedRecoverySource(f.id,f.key,current,f.initial,w);await assert.rejects(J.inspectSealedRecoveryHistory(f.id,f.key,current,f.initial,w,{original_source:source}));});});
test('pure history captures source key and guard before asynchronous work and leaves the caller key intact',async()=>{assert.equal(typeof J.inspectSealedRecoveryHistory,'function');const f=await fixture();await pure(async()=>{const source=await f.seal(f.s),current=await f.seal(f.s,'3',String(BigInt(f.revision)+3n)),key=new Uint8Array(f.key);let checks=0;const options={original_source:source,check:()=>{checks++;}};const pending=J.inspectSealedRecoveryHistory(f.id,key,current,f.initial,w,options);options.original_source={opaque:true};options.check=()=>{throw Error('replaced guard');};key.fill(0);const r=await pending;assert.equal(r.history_retained,true);assert.ok(checks>0);await assert.rejects(J.inspectSealedRecoveryHistory(f.id,f.key,current,f.initial,w,{original_source:source,check:()=>{throw Error('cancelled');}}));assert.ok(f.key.every(x=>x===22));});});
test('added registration metadata remains distinguishable and exact source context is still mandatory',async()=>{const f=await fixture();await pure(async()=>{const source=await f.seal(f.s),before=await J.inspectSealedRecoverySource(f.id,f.key,source,f.initial,w),registration={scope:'a1'.repeat(32),context:'{"kind":"archive"}'},after=structuredClone(f.s);after.private_material.recovery_registrations=[{format:'purity-browser-recovery-registration-v1',...registration,source_checkpoint:before.checkpoint,migrated_epoch:'3',migrated_revision:String(BigInt(f.revision)+3n)}];const current=await f.seal(after,'3',String(BigInt(f.revision)+3n)),history=await J.inspectSealedRecoveryHistory(f.id,f.key,current,f.initial,w,{original_source:source});assert.deepEqual(history.source_registration_scopes,[]);assert.deepEqual(history.registration_scopes,[registration.scope]);const valid=await J.inspectSealedRecoveryContinuation(f.id,f.key,current,f.initial,w,{original_source:source,registration,retain_history:true});assert.equal(valid.continuation,'registered');assert.equal(valid.history_retained,true);await assert.rejects(J.inspectSealedRecoveryContinuation(f.id,f.key,current,f.initial,w,{original_source:source,registration:{...registration,context:'{"kind":"changed"}'},retain_history:true}));});});

test('completed migration proof permits retained observation progress while binding the exact completion snapshot',async()=>{
 const {inspectMigrationCompletion}=await import('../../web/dist/wallet-migration-completion.js'),f=await fixture();await pure(async()=>{
  const baseline=await f.seal(f.s),cp=(await J.inspectSealedRecoverySource(f.id,f.key,baseline,f.initial,w)).checkpoint,later=structuredClone(f.s);later.runtime.recovery_observation_round='1';const current=await f.seal(later,'3',String(BigInt(f.revision)+3n));
  const proof=await inspectMigrationCompletion(f.id,f.key,current,f.initial,w,{checkpoint:cp,source:baseline});assert.equal(proof.history_retained,true);assert.notEqual(proof.checkpoint.state_digest,cp.state_digest);assert.deepEqual(proof.source_checkpoint,cp);assert.equal(proof.funds_authorized,false);assert.equal(/secret_hex|signed_context_json|snapshot/.test(JSON.stringify(proof)),false);
 });
});
test('completed migration proof refuses a mismatched completion digest and forgotten known secret',async()=>{
 const {inspectMigrationCompletion}=await import('../../web/dist/wallet-migration-completion.js'),f=await fixture();await pure(async()=>{
  const baseline=await f.seal(f.s),cp=(await J.inspectSealedRecoverySource(f.id,f.key,baseline,f.initial,w)).checkpoint,current=await f.seal(f.s,'3',String(BigInt(f.revision)+3n));await assert.rejects(inspectMigrationCompletion(f.id,f.key,current,f.initial,w,{checkpoint:{...cp,state_digest:'ff'.repeat(32)},source:baseline}));
  const forgotten=structuredClone(f.s);for(const name of ['observed_secret','observed_mempool_preimage','funding_spend_1'])delete forgotten.private_material[name];for(const name of ['public_secret_observed','public_mempool_preimage_observed'])delete forgotten.runtime[name];const raw=await f.seal(forgotten,'3',String(BigInt(f.revision)+3n));await J.inspectSealedRecoverySource(f.id,f.key,raw,f.initial,w);await assert.rejects(inspectMigrationCompletion(f.id,f.key,raw,f.initial,w,{checkpoint:cp,source:baseline}));
 });
});


test('sealed SDK obligation metadata counts pending outbox without exposing private payloads or authority',async()=>{
 assert.equal(typeof J.inspectSealedRecoveryObligations,'function');const f=await fixture();f.s.outbox=[{action_id:'pending-fixture',kind:'RECOVERY_METADATA',payload:{private_marker:'not-for-report'},acknowledged:false},{action_id:'acknowledged-fixture',kind:'RECOVERY_METADATA',payload:{private_marker:'also-not-for-report'},acknowledged:true}];
 await pure(async()=>{const source=await f.seal(f.s),r=await J.inspectSealedRecoveryObligations(f.id,f.key,source,f.initial,w);assert.equal(r.format,'purity-sealed-recovery-obligations-v1');assert.equal(r.outbox_total,2);assert.equal(r.outbox_pending,1);assert.equal(r.checkpoint.namespace,f.id);assert.equal(r.funding_released,f.s.state.funding_released);assert.equal(r.secret_exposure_possible,f.s.state.secret_exposure_possible);assert.equal(r.source_recovery_only,f.s.state.recovery_only);assert.equal(r.recovery_only,true);for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[flag],false);for(const text of ['seed_hex','secret_hex','signed_context_json','payload','private_marker','not-for-report','pending-fixture'])assert.equal(JSON.stringify(r).includes(text),false);});
});
test('sealed SDK obligation counts retain schema bounds and reject malformed or changed source',async()=>{
 assert.equal(typeof J.inspectSealedRecoveryObligations,'function');const f=await fixture();await pure(async()=>{const source=await f.seal(f.s);await assert.rejects(J.inspectSealedRecoveryObligations(f.id,f.key,{...source,ciphertext:'00'.repeat(16)},f.initial,w));const bad=structuredClone(f.s);bad.outbox=[{action_id:'bad-ack',kind:'RECOVERY_METADATA',payload:{},acknowledged:'false'}];await assert.rejects(J.inspectSealedRecoveryObligations(f.id,f.key,await f.seal(bad),f.initial,w));const full=structuredClone(f.s);full.outbox=Array.from({length:1024},(_,i)=>({action_id:'entry-'+i,kind:'RECOVERY_METADATA',payload:{},acknowledged:i%2===0}));const r=await J.inspectSealedRecoveryObligations(f.id,f.key,await f.seal(full),f.initial,w);assert.equal(r.outbox_total,1024);assert.equal(r.outbox_pending,512);full.outbox.push({action_id:'overflow',kind:'RECOVERY_METADATA',payload:{},acknowledged:false});await assert.rejects(J.inspectSealedRecoveryObligations(f.id,f.key,await f.seal(full),f.initial,w));});
});
test('sealed SDK obligation metadata captures its original source key verifier and guard',async()=>{
 assert.equal(typeof J.inspectSealedRecoveryObligations,'function');const f=await fixture();await pure(async()=>{const source=await f.seal(f.s),key=new Uint8Array(f.key),verifier={...w},options={check:()=>{}};const pending=J.inspectSealedRecoveryObligations(f.id,key,source,f.initial,verifier,options);key.fill(0);source.ciphertext='00';for(const name of Object.keys(verifier))if(typeof verifier[name]==='function')verifier[name]=()=>{throw Error('replaced verifier');};options.check=()=>{throw Error('replaced guard');};assert.equal((await pending).outbox_total,0);let calls=0;const good=await f.seal(f.s);await assert.rejects(J.inspectSealedRecoveryObligations(f.id,f.key,good,f.initial,w,{check:()=>{if(++calls===3)throw Error('late cancelled');}}));await assert.rejects(J.inspectSealedRecoveryObligations(f.id,f.key,good,f.initial,w,{check:()=>false}));assert.ok(f.key.every(x=>x===22));});
});

test('combined recovery review opens each original journal once and projects the same public evidence',async()=>{
 const f=await fixture();
 await pure(async()=>{
  f.s.outbox=[{action_id:'pending',kind:'RECOVERY_METADATA',payload:{private_marker:'not-for-report'},acknowledged:false}];
  const before=await f.seal(f.s),after=await f.seal(f.s,'3',String(BigInt(f.revision)+3n));
  const expected={
   history:await J.inspectSealedRecoveryHistory(f.id,f.key,after,f.initial,w,{original_source:before}),
   obligations:await J.inspectSealedRecoveryObligations(f.id,f.key,after,f.initial,w),
   references:await J.inspectSealedRecoveryReferences(f.id,f.key,after,f.initial,w,{original_swap:before}),
  };
  const decrypt=crypto.subtle.decrypt,reads=[];
  crypto.subtle.decrypt=function(algorithm,...args){
   const aad=JSON.parse(new TextDecoder().decode(algorithm.additionalData));
   if(aad[0]==='Purity/BrowserJournal/v2')reads.push(aad.slice(2));
   return Reflect.apply(decrypt,this,[algorithm,...args]);
  };
  try{
   const options={original_source:before};
   for(let run=0;run<2;run++){
    reads.length=0;
    const actual=await J.inspectSealedRecoveryMetadata(f.id,f.key,after,f.initial,w,options);
    assert.deepEqual(actual,expected);
    assert.deepEqual(reads,[[before.epoch,before.revision],[after.epoch,after.revision]]);
    assert.doesNotMatch(JSON.stringify(actual),/private_marker|signed_context_json|secret_hex|snapshot/);
   }
   reads.length=0;
   const unchanged=await J.inspectSealedRecoveryMetadata(f.id,f.key,before,f.initial,w,options);
   assert.deepEqual(unchanged.history.source_checkpoint,unchanged.obligations.checkpoint);
   assert.deepEqual(reads,[[before.epoch,before.revision]]);
  }finally{crypto.subtle.decrypt=decrypt;}
 });
});

test('combined recovery review preserves exact source authentication, retention and cancellation',async()=>{
 const f=await fixture();
 await pure(async()=>{
  const before=await f.seal(f.s),after=await f.seal(f.s,'3',String(BigInt(f.revision)+3n));
  const review=(current,options={original_source:before})=>J.inspectSealedRecoveryMetadata(f.id,f.key,current,f.initial,w,options);
  assert.equal(typeof J.inspectSealedRecoveryMetadata,'function');
  const forgotten=structuredClone(f.s);
  for(const key of ['observed_secret','observed_mempool_preimage','funding_spend_1'])delete forgotten.private_material[key];
  for(const key of ['public_secret_observed','public_mempool_preimage_observed'])delete forgotten.runtime[key];
  await assert.rejects(review(await f.seal(forgotten,'3',String(BigInt(f.revision)+3n))));
  await assert.rejects(review({...after,ciphertext:'00'.repeat(16)}));
  await assert.rejects(review(after,{original_source:before,check:()=>{throw Error('cancelled');}}),/cancelled/);
  const key=new Uint8Array(f.key),source=structuredClone(after),baseline=structuredClone(before),options={original_source:baseline};
  const result=J.inspectSealedRecoveryMetadata(f.id,key,source,f.initial,w,options);
  key.fill(0);source.ciphertext='00';baseline.ciphertext='00';options.original_source=null;
  assert.equal((await result).history.checkpoint.source_epoch,'3');
 });
});
