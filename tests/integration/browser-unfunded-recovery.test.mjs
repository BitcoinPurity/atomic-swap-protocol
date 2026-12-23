import test from 'node:test';
import assert from 'node:assert/strict';
import {unfundedEnvironment} from '../helpers/browser-unfunded-recovery.mjs';
import {recoveryWasm as wasm,recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {electrumEvidence,hash} from '../helpers/browser-chain.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {prepareBrowserRecoveryAuthorization,validateRecoveryAuthorizationHistory} from '../../web/dist/recovery-authorization.js';
const options=e=>({...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true});
test('unfunded draft and READY cold recovery uses separate scope with source revision zero and never creates funding authority',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const role of ['Initiator','Participant'])for(const ready of [false,true]){
  const e=await unfundedEnvironment(side,party,role,ready),before=await e.writer.read(),p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,options(e));
  try{const r=p.record;assert.equal(r.body.review.format,'purity-browser-unfunded-recovery-review-v1');assert.equal(r.context,recoveryDigest('Purity/LocalRecoveryAuthorization/v1',r.body));assert.equal(r.body.review.preserved_state.funding_released,false);assert.equal(r.body.origin.source_revision,e.source.revision);assert.equal(r.body.review.preserved_state.ready_sent,ready);assert.deepEqual(await e.writer.read(),before);await p.revalidate();
   const s=structuredClone(before.snapshot);s.state.recovery_only=false;s.private_material.recovery_authorizations=[r];const revision=String(BigInt(before.revision)+1n);validateRecoveryAuthorizationHistory(s,wasm,revision,e.writer.epoch);
   const c=new wasm.BrowserSwapState(s.private_material.signed_context_json,s.private_material.local_author_pubkey),saved=s.runtime.control??JSON.parse(c.snapshot());c.free();saved.state=structuredClone(s.state);
   const restored=wasm.BrowserSwapState.recover_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(saved),JSON.stringify(r));try{assert.equal(JSON.parse(restored.snapshot()).state.recovery_only,false);}finally{restored.free();}
   for(const chain of Object.values(r.body.review.chains)){assert.deepEqual(chain.script.matches,[]);assert.deepEqual(chain.candidate_scan.candidates,[]);assert.equal(chain.script.start_height,'1');}
   assert(!JSON.stringify(r).includes('raw_hex'));assert(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));
  }finally{p.close();}
 }
});
test('locally signed funding, exposure or historical script hit refuses before ownership proof despite current empty chains',async()=>{
 for(const mode of ['signed','released','secret','candidate','delivery','hit','spend','unboundNotice']){
  const e=await unfundedEnvironment('SELL','maker','Initiator',true),s=e.saved();let asked=false;
  if(mode==='signed')s.private_material.frozen_funding={};if(mode==='released')s.state.funding_released=true;if(mode==='secret')s.state.secret_exposure_possible=true;if(mode==='candidate')s.outbox.push({action_id:'x',kind:'BROADCAST_FUNDING',payload:{},acknowledged:false});if(mode==='delivery')s.runtime.funding_deliveries=[];if(mode==='hit')s.runtime.watch.legs.first.known_outputs.push({});if(mode==='spend')s.private_material.observed_secret={};if(mode==='unboundNotice')s.private_material.peer_funding_notice={};e.replace(s);
  await assert.rejects(prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),proof_provider:()=>{asked=true;throw Error('forbidden proof');}}));assert.equal(asked,false);assert.equal(e.calls.length,0);
 }
});
test('matching confirmed or local pool funding blocks unfunded control restoration without treating unrelated pool transactions as funding',async()=>{
 for(const mode of ['confirmed','mempool']){
  const e=await unfundedEnvironment();let asked=false;
  if(mode==='confirmed')mineFundingObservation(e.f,'second');
  else{
   const t=e.f.candidates.first.final;
   e.pools.first.push({txid:t.txid,wtxid:t.wtxid,tx_hex:t.signed_tx_hex});
  }
  await assert.rejects(prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),proof_provider:()=>{asked=true;throw Error('forbidden proof');}}),error=>error.message==='observed funding prevents unfunded recovery');assert.equal(asked,false);
 }
});
test('fresh review after approval and encryption boundary rejects tip/pool/cancellation changes and preserves original checkpoint',async()=>{
 for(const mode of ['pool','tip','cancel']){const e=await unfundedEnvironment(),stop=new AbortController(),before=await e.writer.read(),p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),signal:stop.signal});
  try{if(mode==='pool')e.changePool();if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='cancel')stop.abort();await assert.rejects(p.revalidate());assert.deepEqual(await e.writer.read(),before);}finally{p.close();}
 }
});
test('Native independently rejects signed malformed unfunded state, script coverage, scope and profile commitments',async()=>{
 const e=await unfundedEnvironment(),p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,options(e));p.close();
 for(const mutate of [b=>b.review.preserved_state.funding_released=true,b=>b.review.preserved_state.secret_exposure_possible=true,b=>b.review.chains.first.script.matches=[{}],b=>b.review.chains.first.script.start_height='2',b=>b.review.chains.first.script_pubkey='51',b=>b.review.chains.first.script.tip_hash='ab'.repeat(32),b=>b.review.chains.first.candidate_scan.candidates=[{}],b=>b.review.format='purity-browser-recovery-review-v1']){
  const r=structuredClone(p.record);mutate(r.body);r.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',r.body);r.key_proof=recoveryProof(r.body.keys,r.context);assert.throws(()=>wasm.validate_browser_recovery_authorization(e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,JSON.stringify(r),'9','1'));
 }
});

test('unknown scopes, missing funded notice or a notice injected into unfunded scope fail before chain reads',async()=>{
 for(const extra of [{scope:'future'},{scope:'funded'},{scope:undefined},{peer_notice_json:'{}'}]){const e=await unfundedEnvironment();await assert.rejects(prepareBrowserRecoveryAuthorization(e.writer,wasm,{...options(e),...extra}));assert.deepEqual(e.calls,[]);}
});
test('unrelated pool transactions stay outside the unfunded script scope and grant no money permission',async()=>{
 const e=await unfundedEnvironment(),tx_hex='0200000001'+'11'.repeat(32)+'0000000000fdffffff02e8030000000000000151d007000000000000015200000000',txid=hash(tx_hex);
 e.pools.first.push({txid,wtxid:txid,tx_hex});
 const p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,options(e));
 try{
  assert.equal(p.record.body.review.chains.first.candidate_scan.pool_transactions_supplied,'0');
  assert.equal(p.record.body.review.funds_authorized,false);
 }finally{p.close();}
});
test('a revision-zero draft origin remains usable after subsequent funding only with an authenticated prior unfunded authorization',async()=>{
 const {recoveryApprovalEnvironment}=await import('../helpers/browser-recovery-approval.mjs'),u=await unfundedEnvironment(),p=await prepareBrowserRecoveryAuthorization(u.writer,wasm,options(u));p.close();const e=await recoveryApprovalEnvironment(),s=e.saved();assert.equal(s.private_material.signed_context_json,u.saved().private_material.signed_context_json);s.private_material.recovery_origin=p.record.body.origin;e.replace(s);
 const funded={...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true};await assert.rejects(prepareBrowserRecoveryAuthorization(e.writer,wasm,funded));
 s.private_material.recovery_authorizations=[p.record];e.replace(s);const next=await prepareBrowserRecoveryAuthorization(e.writer,wasm,funded);
 try{const active=e.saved();active.private_material.recovery_authorizations.push(next.record);active.state.recovery_only=false;validateRecoveryAuthorizationHistory(active,wasm,String(BigInt(next.record.body.review.journal_revision)+1n),e.writer.epoch);assert.equal(next.record.body.origin.source_revision,'0');}finally{next.close();}
});
test('the funded review API never silently selects locally-unfunded when its peer notice argument is missing',async()=>{
 const e=await unfundedEnvironment();await assert.rejects(e.watcher().getRecoveryReview(undefined));assert.deepEqual(e.calls,[]);
});
test('funding after a recovered draft keeps a zero origin and still has the protected isolated refund route',async()=>{
 const {recoveryApprovalEnvironment}=await import('../helpers/browser-recovery-approval.mjs'),{matureRefund,refundRequest}=await import('../helpers/refund-review.mjs'),{prepareEmergencyRefund,validateEmergencyRefundHistory}=await import('../../web/dist/emergency-refund.js');
 const u=await unfundedEnvironment(),p=await prepareBrowserRecoveryAuthorization(u.writer,wasm,options(u));p.close();const e=await recoveryApprovalEnvironment(),s=e.saved();s.private_material.recovery_origin=p.record.body.origin;s.private_material.recovery_authorizations=[p.record];e.replace(s);matureRefund(e.f,'first',{include:false});
 const chain=e.f.legs.first,t=JSON.parse(wasm.verify_browser_chain(JSON.stringify(chain.profile),JSON.stringify(electrumEvidence(chain.headers,e.f.now,[])),e.f.now,'30')),terms=e.f.context.accept.payload.settlement.first,frozen=s.private_material.frozen_funding,amount={amount_sat:terms.amount,script_pubkey:JSON.parse(wasm.validate_swap_agreement(JSON.stringify(e.f.context.order),JSON.stringify(e.f.context.take),JSON.stringify(e.f.context.accept),JSON.stringify(e.f.context.asset_limits),e.f.context.now_utc)).first.script_pubkey,confirmations:'7',coinbase:false};
 e.onQuery((q,name)=>q.op==='outpoint_status'?{version:'experimental-1',network:'regtest',profile:t.profile,result:{source:'core_outpoint_hint',txid:frozen.txid,vout:'0',tip_hash:t.tip_hash,tip_height:t.height,tip_mtp:t.mtp,tip_chainwork:t.chainwork,node_version:t.chain==='bitcoin'?'310100':'290400',mempool_sequence:'1',rbf:'unknown',chain_utxo:amount,mempool_utxo:amount,spend:null,funds_authorized:false,broadcast_authorized:false}}:undefined);
 const revision=(await e.writer.read()).revision,signature=refundRequest(e.f,'first').request.signature_hex,opts={backend:e.readers.first,parameters_json:JSON.stringify({fee_sat:'1000',local_fee_cap:'2000',local_min_net_amount:'90000'}),clock:()=>e.f.now,approve:()=>true,signer:()=>signature};
 const missing=structuredClone(s);delete missing.private_material.recovery_authorizations;let asked=false;await assert.rejects(prepareEmergencyRefund(missing,revision,e.writer.epoch,wasm,{...opts,approve:()=>{asked=true;return true;}},async()=>{}));assert.equal(asked,false);assert.equal(e.calls.length,0);
 const staged=await prepareEmergencyRefund(s,revision,e.writer.epoch,wasm,opts,async()=>{});await staged.revalidate();s.private_material.emergency_refunds=[staged.candidate];await validateEmergencyRefundHistory(s,wasm,String(BigInt(revision)+1n),e.writer.epoch);assert.equal(staged.candidate.body.review.origin.source_revision,'0');assert(e.calls.every(({q})=>!['funding_preflight','broadcast'].includes(q.op)));
});
