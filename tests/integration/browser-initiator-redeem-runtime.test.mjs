import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,fees,wasm} from '../helpers/initiator-reader.mjs';
function snapshot(x){
 const c=new wasm.BrowserSwapState(x.context,x.actor),control=JSON.parse(c.snapshot());c.free();control.state={...control.state,ready_sent:true,peer_ready:true,watch_installed:true,funding_released:true,secret_exposure_possible:true,settled:true};
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(x.context,x.raw,x.actor,x.at)),ready=JSON.parse(x.raw).funding;
 const s={trade_id:control.trade_id,agreement_id:control.agreement_id,state:{...control.state,recovery_only:true},private_material:{signed_context_json:x.context,local_author_pubkey:x.actor,frozen_funding:{...frozen,request_json:x.raw,frozen_at_utc:x.at},private_peer_funding_notice:{inner_event_json:JSON.stringify(x.notice)}},runtime:{control,local_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey===x.actor)),peer_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey!==x.actor))},outbox:[]};
 if(x.knowledge.format==='purity-browser-mempool-preimage-v1'){s.private_material.observed_mempool_preimage=x.knowledge;s.runtime.public_mempool_preimage_observed=true;}
 else {s.private_material.funding_spend_1=x.knowledge;const o=x.knowledge.funding_observation,p=o.funding.spend;s.private_material.observed_secret={format:'purity-browser-observed-secret-v1',trade_id:o.trade_id,agreement_id:o.agreement_id,secret_hash:x.knowledge.secret_hash,secret_hex:x.knowledge.secret_hex,source_txid:x.knowledge.spending_txid,source_wtxid:x.knowledge.spending_wtxid,source_block_hash:p.block_hash,source_height:p.height,observed_at_utc:o.checked_at_utc};s.runtime.public_secret_observed=true;}
 return s;
}
function options(e){return {backend:e.backend,parameters_json:JSON.stringify(e.x.parameters),creation_height:'102',fee_policy:fees,clock:()=>e.x.f.now,approve:r=>{assert.equal(r.operation,'STAGE_INITIATOR_REDEEM');assert(!JSON.stringify(r).includes('07'.repeat(32)));return true;},signer:r=>{assert(!JSON.stringify(r).includes('07'.repeat(32)));return e.x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json});}};}
async function api(){return import('../../web/dist/initiator-redeem.js');}
test('Initiator recovery preparation and strict history retain settled and quarantine for all public sources',async()=>{
 const a=await api();
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const e=environment(side,party,kind),s=snapshot(e.x),before=structuredClone(s);e.x.f.legs.first.blocks=[];e.x.f.legs.first.headers=[];
  const p=await a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{});await p.revalidate();assert.deepEqual(s,before);assert.equal(p.candidate.record.plan.target.funding_txid,e.x.f.candidates.second.final.txid);
  const saved=structuredClone(s);saved.private_material.initiator_redeems=[p.candidate];await a.validateInitiatorRedeemHistory(saved,wasm,'4','1');
  for(const mutate of [v=>v.private_material.initiator_redeems[0].record.signed_tx_hex='00',v=>v.private_material.initiator_redeems[0].review.writer_epoch='2',v=>v.private_material.private_peer_funding_notice.inner_event_json=JSON.stringify(e.x.f.candidates.second.first_notice)]){const bad=structuredClone(saved);mutate(bad);await assert.rejects(a.validateInitiatorRedeemHistory(bad,wasm,'4','1'));}
 }
});
test('private secret, missing public flags and disagreeing notice history fail before reads or signer',async()=>{
 const a=await api();
 for(const mutate of [s=>{delete s.private_material.observed_mempool_preimage;s.private_material.secret_hex='07'.repeat(32);},s=>s.runtime.public_mempool_preimage_observed=false,s=>delete s.private_material.private_peer_funding_notice,s=>s.private_material.first_reveal_exposure={record:{signature_record:{risk_request_json:JSON.stringify({second_notice:{}})}}}]){
  const e=environment(),s=snapshot(e.x);mutate(s);await assert.rejects(a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{}));assert.equal(e.calls.length,0);
 }
});
test('separate Initiator broadcast consent and durable attempt precede every raw upload',async()=>{
 const a=await api(),e=environment(),s=snapshot(e.x),p=await a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{});s.private_material.initiator_redeems=[p.candidate];e.setRecord(p.candidate.record);const before=structuredClone(s);let revision=4;
 e.onRead(q=>{if('raw' in q){assert.equal(s.private_material.initiator_redeem_attempts.length,1);assert.equal(s.private_material.initiator_redeem_deliveries,undefined);}});
 const r=await a.dispatchInitiatorRedeem(s,'4','1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',clock:()=>e.x.f.now,approve:r=>{assert.equal(r.operation,'BROADCAST_INITIATOR_REDEEM');assert(!JSON.stringify(r).includes('07'.repeat(32)));return true;}},async()=>{},async(field,value,gate,check)=>{await check();gate();s.private_material[field]=[...(s.private_material[field]??[]),value];await a.validateInitiatorRedeemHistory(s,wasm,String(++revision),'1');});
 assert.equal(r.state,'accepted');assert.equal(s.private_material.initiator_redeem_deliveries.length,1);assert.deepEqual(s.state,before.state);assert.deepEqual(s.runtime,before.runtime);assert.deepEqual(s.outbox,before.outbox);
});
test('failed Initiator attempt save leaves no raw upload or delivery',async()=>{
 const a=await api(),e=environment(),s=snapshot(e.x),p=await a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{});s.private_material.initiator_redeems=[p.candidate];e.setRecord(p.candidate.record);
 await assert.rejects(a.dispatchInitiatorRedeem(s,'4','1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',approve:()=>true},async()=>{},async()=>{throw Error('durability refused');}));assert(!e.calls.some(q=>'raw' in q));assert.equal(s.private_material.initiator_redeem_deliveries,undefined);
});
test('Initiator notice signature is checked before chain reads or signer',async()=>{
 const a=await api(),e=environment(),s=snapshot(e.x),notice=JSON.parse(s.private_material.private_peer_funding_notice.inner_event_json);
 notice.signature=notice.signature.slice(0,-2)+(notice.signature.endsWith('00')?'01':'00');s.private_material.private_peer_funding_notice.inner_event_json=JSON.stringify(notice);
 await assert.rejects(a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{}));assert.equal(e.calls.length,0);
});
test('Initiator public knowledge requires the durable monotonic exposure flag before new preparation',async()=>{
 const a=await api(),e=environment(),s=snapshot(e.x);s.state.secret_exposure_possible=false;s.runtime.control.state.secret_exposure_possible=false;
 await assert.rejects(a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{}));assert.equal(e.calls.length,0);
});

test('strict retained Initiator inner notice rejects duplicate keys before any chain IO',async()=>{
 const a=await api(),e=environment(),s=snapshot(e.x);
 const raw=s.private_material.private_peer_funding_notice.inner_event_json;
 s.private_material.private_peer_funding_notice.inner_event_json=raw.replace('{','{\"protocol_version\":'+JSON.stringify(JSON.parse(raw).protocol_version)+',');
 await assert.rejects(a.prepareInitiatorRedeem(s,'3','1',wasm,options(e),async()=>{}));assert.equal(e.calls.length,0);
});
