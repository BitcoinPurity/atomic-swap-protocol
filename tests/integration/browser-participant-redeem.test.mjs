import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {participantFixture} from '../helpers/participant-redeem.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
import {environment,fees,participantSnapshot} from '../helpers/participant-reader.mjs';
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.withCheckedParticipantRedeem,'function','owned target preparation required'));
test('owned participant preparation revalidates target and raw-free fees before and after signer in all roles and sources',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const e=environment(side,role,kind);e.x.f.legs.second.blocks=[];e.x.f.legs.second.headers=[];
  let escaped;
  const r=await e.prepare(async(handle,a,revalidate)=>{escaped=handle;assert(Object.isFrozen(a.plan));assert(Object.isFrozen(a.plan.template));assert.equal(JSON.stringify(a).includes('07'.repeat(32)),false);await revalidate();const sig=e.x.sign(a.plan);await revalidate();return JSON.parse(handle.assemble(sig,e.x.f.now));});
  assert.equal(r.plan.target.chain_profile,e.x.f.context.accept.payload.settlement.first.chain_profile);assert.equal(r.funds_authorized,false);assert.equal(e.calls.some(q=>'raw' in q),false);assert.throws(()=>escaped.finish(e.x.f.now));
 }
});
test('invalid target, fee, version and replacement requirements fail before signer; changed tip, time and cancellation invalidate held scope',async()=>{
 for(const mode of ['unavailable','fee-spike','wrong-witness','no-rbf']){const e=environment();e.mode(mode);if(mode==='no-rbf')e.x.parameters.policy.require_replacement=true;let called=false;await assert.rejects(()=>e.prepare(()=>{called=true;}));assert.equal(called,false);}
 for(const mode of ['tip','time','cancel']){const e=environment(),stop=new AbortController();await assert.rejects(()=>e.prepare(async(h,a,revalidate)=>{if(mode==='tip')mineFundingObservation(e.x.f,'first',{funding:false});if(mode==='time')e.x.f.now=String(BigInt(e.x.f.now)+31n);if(mode==='cancel')stop.abort();await revalidate();},stop.signal));assert.equal(e.calls.some(q=>q.op==='electrum_redeem_broadcast'),false);}
});
test('participant dispatch targets first leg only, requires durable before-upload gate and preserves source independence',async()=>{
 for(const mode of ['accepted','rejected','unknown']){const e=environment();const record=await e.prepare(async(h,a,r)=>{await r();return JSON.parse(h.assemble(e.x.sign(a.plan),e.x.f.now));});e.setRecord(record);const snap=await e.backend.getVerifiedSnapshot();e.mode(mode);let persisted=false,checks=0;
  e.onRead(q=>{if('raw' in q)assert.equal(persisted,true);if(q.op==='funding_preflight'){e.x.f.legs.second.headers=[];e.x.f.legs.second.blocks=[];}});
  const result=await e.backend.dispatchParticipantRedeem(snap,record,fees,null,false,async()=>{persisted=true;},async()=>{checks++;},()=>{});assert.equal(result.state,mode==='rejected'?'unknown':mode);assert.equal(result.txid,record.txid);assert.equal(checks,1);
 }
 const e=environment(),record=await e.prepare((h,a)=>JSON.parse(h.assemble(e.x.sign(a.plan),e.x.f.now)));e.setRecord(record);const snapshot=await e.backend.getVerifiedSnapshot();await assert.rejects(()=>e.backend.dispatchParticipantRedeem(snapshot,record,fees,null,false,async()=>{throw Error('storage failed');},async()=>{},()=>{}));assert.equal(e.calls.some(q=>'raw' in q),false);
});
test('participant journal preparation requires independent consent and keeps recovery and public knowledge intact',async()=>{
 const api=await import('../../web/dist/participant-redeem.js');assert.equal(typeof api.prepareParticipantRedeem,'function');
 const e=environment(),x=e.x,snapshot=participantSnapshot(wasm,x);
 const before=structuredClone(snapshot);let approved=false,signs=0;
 const options={backend:e.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:r=>{assert.equal(r.operation,'STAGE_PARTICIPANT_REDEEM');assert(Object.isFrozen(r.review));assert.equal(JSON.stringify(r).includes('07'.repeat(32)),false);approved=true;return true;},signer:r=>{assert(approved);signs++;assert.equal(JSON.stringify(r).includes('07'.repeat(32)),false);return x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json});}};
 const prepared=await api.prepareParticipantRedeem(snapshot,'3','1',wasm,options,async()=>{});await prepared.revalidate();assert.equal(signs,1);assert.deepEqual(snapshot,before);assert.equal(prepared.candidate.record.plan.target.funding_txid,x.f.candidates.first.final.txid);
 const retained=structuredClone(snapshot);retained.private_material.participant_redeems=[prepared.candidate];await api.validateParticipantRedeemHistory(retained,wasm,'4','1');
 for(const mutate of [s=>s.private_material.participant_redeems[0].record.signed_tx_hex='00',s=>s.private_material.participant_redeems[0].review.writer_epoch='2',s=>s.private_material.observed_mempool_preimage.secret_hex='00'.repeat(32)]){const bad=structuredClone(retained);mutate(bad);await assert.rejects(()=>api.validateParticipantRedeemHistory(bad,wasm,'4','1'));}
 for(const answer of [false,'yes'])await assert.rejects(()=>api.prepareParticipantRedeem(snapshot,'3','1',wasm,{...options,approve:()=>answer},async()=>{}));assert.equal(signs,1);
});
test('participant dedicated dispatch requires new consent and durable attempt, without changing recovery, state or outbox',async()=>{
 const api=await import('../../web/dist/participant-redeem.js');
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const outcome of ['accepted','rejected','unknown']){
  const e=environment(side,role),x=e.x,snapshot=participantSnapshot(wasm,x),options={backend:e.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})};
  const prepared=await api.prepareParticipantRedeem(snapshot,'3','1',wasm,options,async()=>{});snapshot.private_material.participant_redeems=[prepared.candidate];e.setRecord(prepared.candidate.record);const before=structuredClone(snapshot);let revision=4;
  e.mode(outcome);e.onRead(q=>{if('raw' in q){assert.equal(snapshot.private_material.participant_redeem_attempts.length,1);assert.equal(snapshot.private_material.participant_redeem_deliveries,undefined);}});
  const result=await api.dispatchParticipantRedeem(snapshot,String(revision),'1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',clock:()=>x.f.now,approve:r=>{assert.equal(r.operation,'BROADCAST_PARTICIPANT_REDEEM');assert.equal(JSON.stringify(r).includes('07'.repeat(32)),false);return true;}},async()=>{},async(field,value,gate,revalidate)=>{await revalidate();gate();snapshot.private_material[field]=[...(snapshot.private_material[field]??[]),value];await api.validateParticipantRedeemHistory(snapshot,wasm,String(++revision),'1');});
  assert.equal(result.state,outcome==='rejected'?'unknown':outcome);assert.equal(snapshot.private_material.participant_redeem_deliveries.length,1);assert.deepEqual(snapshot.state,before.state);assert.deepEqual(snapshot.runtime,before.runtime);assert.deepEqual(snapshot.outbox,before.outbox);assert.deepEqual(snapshot.private_material.observed_mempool_preimage,before.private_material.observed_mempool_preimage);
 }
});
test('participant mempool public knowledge blocks both emergency refund preparation and dispatch before any target read',async()=>{
 const api=await import('../../web/dist/emergency-refund.js'),e=environment(),x=e.x,snapshot=participantSnapshot(wasm,x);
 const own=new BrowserChainBackend(readerConfig(x.f.legs.second),wasm,async(_u,o)=>{const q=JSON.parse(o.body);e.calls.push(q);return new Response(JSON.stringify(branchEnvelope(x.f.legs.second)(q)),{headers:{'content-type':'application/json'}});},()=>x.f.now);
 await assert.rejects(()=>api.prepareEmergencyRefund(snapshot,'3','1',wasm,{backend:own,parameters_json:'{"fee_sat":"1000","local_fee_cap":"1000","local_min_net_amount":"546"}',clock:()=>x.f.now,approve:()=>true,signer:()=>{throw Error('must not sign');}},async()=>{}),/participant public preimage forbids refund/);
 assert.equal(e.calls.length,0,'known public preimage must block refunds before any chain read');
 await assert.rejects(()=>api.dispatchEmergencyRefund(snapshot,'3','1',wasm,{backend:own,fee_policy:fees,max_fee_sat:'1000',clock:()=>x.f.now,approve:()=>true},async()=>{},async()=>{}),/participant public preimage forbids refund/);assert.equal(e.calls.length,0);
});
test('a cancelled hanging participant reader callback cannot retain its Native handle',async()=>{
 const e=environment(),stop=new AbortController();let escaped,release;const work=e.prepare(async h=>{escaped=h;stop.abort();await new Promise(resolve=>{release=resolve;});},stop.signal);
 await assert.rejects(()=>Promise.race([work,new Promise((_,reject)=>setTimeout(()=>reject(Error('reader did not cancel hanging callback')),1000))]),e=>e.message!=='reader did not cancel hanging callback');assert.throws(()=>escaped.finish(e.x.f.now));release();await work.catch(()=>{});
});
test('participant failed attempt storage never uploads; delivery failure and target drift after attempt persistence retain unresolved history',async()=>{
 const api=await import('../../web/dist/participant-redeem.js');
 for(const mode of ['attempt-storage','delivery-storage','target-drift']){
  const e=environment(),x=e.x,snapshot=participantSnapshot(wasm,x),opts={backend:e.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})};
  const p=await api.prepareParticipantRedeem(snapshot,'3','1',wasm,opts,async()=>{});snapshot.private_material.participant_redeems=[p.candidate];e.setRecord(p.candidate.record);let revision=4;
  await assert.rejects(()=>api.dispatchParticipantRedeem(snapshot,'4','1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',clock:()=>x.f.now,approve:()=>true},async()=>{},async(field,value,gate,revalidate)=>{
   if(mode==='attempt-storage'&&field==='participant_redeem_attempts'||mode==='delivery-storage'&&field==='participant_redeem_deliveries')throw Error('storage revoked');await revalidate();gate();snapshot.private_material[field]=[...(snapshot.private_material[field]??[]),value];await api.validateParticipantRedeemHistory(snapshot,wasm,String(++revision),'1');
   if(mode==='target-drift'&&field==='participant_redeem_attempts')mineFundingObservation(x.f,'first',{funding:false});
  }));
  assert.equal(snapshot.private_material.participant_redeem_deliveries,undefined);assert.equal(snapshot.private_material.participant_redeem_attempts?.length??0,mode==='attempt-storage'?0:1);assert(!e.calls.some(q=>q.op==='funding_preflight'));assert.equal(e.calls.some(q=>q.op==='electrum_redeem_broadcast'),mode==='delivery-storage');assert.equal(snapshot.state.recovery_only,true);assert.equal(snapshot.state.settled,false);
 }
});

test('historical settled marker does not strand a currently unspent first HTLC with verified public knowledge',async()=>{
 const api=await import('../../web/dist/participant-redeem.js');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const e=environment(side,party,kind),x=e.x,s=participantSnapshot(wasm,x);s.state.settled=true;s.runtime.control.state.settled=true;const before=structuredClone(s);let approvals=0;
  const p=await api.prepareParticipantRedeem(s,'3','1',wasm,{backend:e.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>{approvals++;return true;},signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})},async()=>{});
  assert.equal(approvals,1);assert.equal(p.candidate.record.plan.target.funding_txid,x.f.candidates.first.final.txid);assert.deepEqual(s,before);
  s.private_material.participant_redeems=[p.candidate];e.setRecord(p.candidate.record);let revision=4;
  const r=await api.dispatchParticipantRedeem(s,'4','1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',clock:()=>x.f.now,approve:()=>{approvals++;return true;}},async()=>{},async(field,value,gate,revalidate)=>{await revalidate();gate();s.private_material[field]=[...(s.private_material[field]??[]),value];await api.validateParticipantRedeemHistory(s,wasm,String(++revision),'1');});
  assert.equal(r.state,'accepted');assert.equal(approvals,2);assert.deepEqual(s.state,before.state);assert.deepEqual(s.runtime,before.runtime);
 }
});
