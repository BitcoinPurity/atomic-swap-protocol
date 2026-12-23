import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {participantFixture} from '../helpers/participant-redeem.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {mineFundingObservation,observeIndexedFunding} from '../helpers/funding-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function prepare(x,{actor=x.actor,raw=x.raw,knowledge=x.knowledge,parameters=x.parameters,scan=x.scan(),now=x.f.now}={}){
 try{return new wasm.BrowserParticipantRedeemPlan(x.context,raw,JSON.stringify({local_author_pubkey:actor,frozen_at_utc:x.at}),JSON.stringify(knowledge),JSON.stringify(parameters),scan,now);}finally{scan.free();}
}
test('participant redeem binds a post-agreement first notice to its second funding freeze in every role',()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const x=participantFixture(side,role,kind),base=BigInt(x.f.context.now_utc),request=JSON.parse(x.raw);
  request.first_notice=signRiskEvent(request.first_notice,b=>{b.created_at=String(base+1n);b.nonce='c1'.repeat(32);},role==='maker'?1:2);
  x.raw=JSON.stringify(request);x.at=String(base+2n);x.f.now=String(BigInt(x.f.now)>base+3n?BigInt(x.f.now):base+3n);
  if(kind==='mempool')x.knowledge=JSON.parse(wasm.observe_browser_mempool_preimage(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge.node_hint),x.f.now));else{x.knowledge=observeIndexedFunding(wasm,x.f,'second',undefined,{context:x.context,request:x.raw,actor:x.actor,frozenAt:x.at}).spend;}
  const plan=prepare(x);try{const body=JSON.parse(plan.finish(x.f.now)),signature=x.sign(body),record=JSON.parse(plan.assemble(signature,x.f.now));assert.equal(body.first_notice_event_id,request.first_notice.event_id);assert.deepEqual(JSON.parse(wasm.validate_browser_participant_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(record))),record);}finally{plan.free();}
 }
});
test('participant cannot use a first notice signed after its own second funding freeze',()=>{
 const x=participantFixture(),base=BigInt(x.f.context.now_utc),request=JSON.parse(x.raw);
 request.first_notice=signRiskEvent(request.first_notice,b=>{b.created_at=String(base+3n);b.nonce='c2'.repeat(32);},1);
 x.raw=JSON.stringify(request);x.at=String(base+2n);x.f.now=String(base+4n);
 assert.throws(()=>prepare(x));
});
test('participant first-leg plan uses exact public knowledge and one Native target scan without exposing a secret to the signer in every role',()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const x=participantFixture(side,role,kind),plan=prepare(x);
  try{
   const body=JSON.parse(plan.finish(x.f.now));assert.equal(body.local_author_pubkey,x.actor);assert.equal(body.target.funding_txid,x.f.candidates.first.final.txid);assert.equal(body.target.chain_profile,x.f.context.accept.payload.settlement.first.chain_profile);
   assert.equal(body.frozen_funding_txid,x.f.candidates.second.final.txid);assert.equal(JSON.parse(body.spend_request_json).leg,'first');assert.equal(body.refund_race,false);assert.equal(body.funds_authorized,false);assert.equal(body.broadcast_authorized,false);assert.equal(body.secret_exposure_authorized,false);
   assert(!JSON.stringify(body).includes('07'.repeat(32)));assert(!JSON.stringify(body).includes('secret_hex'));assert(!JSON.stringify(body).includes(x.knowledge.spending_tx_hex??x.knowledge.node_hint.spend.raw_hex));
   const signature=x.sign(body),signed=JSON.parse(plan.verify_signature(signature,x.f.now));assert(!JSON.stringify(signed).includes('07'.repeat(32)));
   const result=JSON.parse(plan.assemble(signature,x.f.now));assert.equal(result.txid,body.template.txid);assert.equal(result.secret_hash,x.f.context.accept.payload.settlement.secret_hash);assert.equal(result.signature_hex,signature);assert.equal(result.funds_authorized,false);
   assert.deepEqual(JSON.parse(wasm.validate_browser_participant_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(result))),result);
   assert.throws(()=>plan.finish(String(BigInt(x.f.now)-1n)));assert.throws(()=>plan.finish(String(BigInt(x.f.now)+31n)));
  }finally{plan.free();}
 }
});
test('participant plan rejects foreign actor, changed public knowledge, wrong target, invalid policy and signature',()=>{
 const x=participantFixture();
 assert.throws(()=>prepare(x,{actor:x.f.actor('first')}));assert.throws(()=>prepare(x,{scan:x.scan({leg:'second'})}));
 for(const mutate of [k=>k.secret_hex='08'.repeat(32),k=>k.leg='first',k=>k.funding_txid='ff'.repeat(32),k=>k.funds_authorized=true,k=>k.extra=true]){const k=structuredClone(x.knowledge);mutate(k);assert.throws(()=>prepare(x,{knowledge:k}));}
 for(const mutate of [p=>p.fee_sat='0',p=>p.fee_sat='1001',p=>p.local_fee_cap='999',p=>p.local_min_net_amount=x.f.context.accept.payload.settlement.first.amount,p=>p.policy.min_confirmations='0',p=>p.policy.min_confirmations='2',p=>p.policy.mtp_advance='9',p=>p.policy.max_age='0',p=>p.policy.confirmation_budget='18446744073709551615',p=>p.clock_uncertainty='1',p=>p.allow_refund_race='true',p=>p.secret_hex='07'.repeat(32)]){const p=structuredClone(x.parameters);mutate(p);assert.throws(()=>prepare(x,{parameters:p}));}
 const plan=prepare(x);try{assert.throws(()=>plan.verify_signature('00',x.f.now));assert.throws(()=>plan.assemble('00',x.f.now));}finally{plan.free();}
 mineFundingObservation(x.f,'first',{funding:false,spend:true});assert.throws(()=>prepare(x));assert.throws(()=>prepare(x,{scan:x.scan({complete:false})}));
});
test('participant known-secret recovery survives source disappearance but late refund competition requires explicit risk selection',()=>{
 const x=participantFixture();x.f.legs.second.blocks=[];x.f.legs.second.headers=[];
 const ready=prepare(x);ready.free();
 const lock=Number(x.f.context.accept.payload.settlement.first.refund_locktime);
 for(let i=0;i<6;i++)mineFundingObservation(x.f,'first',{funding:false,timestamp:lock+1});x.f.now=String(lock+2);
 assert.throws(()=>prepare(x));x.parameters.allow_refund_race=true;const plan=prepare(x);
 try{const body=JSON.parse(plan.finish(x.f.now));assert.equal(body.refund_race,true);assert.equal(body.target.refund_locktime,String(lock));assert.equal(body.target.mtp,String(lock+1));assert.equal(body.funds_authorized,false);}finally{plan.free();}
});
test('historical participant records reject altered template, witness, knowledge binding and impossible MTP widths',()=>{
 const x=participantFixture(),plan=prepare(x);let result;try{result=JSON.parse(plan.assemble(x.sign(JSON.parse(plan.finish(x.f.now))),x.f.now));}finally{plan.free();}
 for(const mutate of [r=>r.plan.target.mtp='4294967296',r=>{r.plan.target.mtp='4294967296';r.plan.parameters.allow_refund_race=true;r.plan.refund_race=true;},r=>r.plan.knowledge_id='00'.repeat(32),r=>r.plan.template.unsigned_tx_hex='00',r=>r.signed_tx_hex='00',r=>r.plan.extra=true,r=>r.broadcast_authorized=true,r=>r.signature_hex='00',r=>r.plan.expires_at_utc=String(BigInt(r.plan.expires_at_utc)+1n)]){const changed=structuredClone(result);mutate(changed);assert.throws(()=>wasm.validate_browser_participant_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(changed)));}
});

test('participant recovery accepts bounded large public carriers in mempool and confirmed history without signing their contents',()=>{
 for(const kind of ['mempool','confirmed']){
  const x=participantFixture('BUY','maker',kind,{output_count:1000,fee_sat:'35000'});assert(JSON.stringify(x.knowledge).length>32768);assert(JSON.stringify(x.knowledge).length<1048576);
  const plan=prepare(x);try{const p=JSON.parse(plan.finish(x.f.now));assert.equal(p.funds_authorized,false);assert(!JSON.stringify(p).includes('07'.repeat(32)));const r=JSON.parse(plan.assemble(x.sign(p),x.f.now));assert.deepEqual(JSON.parse(wasm.validate_browser_participant_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(r))),r);}finally{plan.free();}
 }
});
test('explicit refund competition never permits overflow of the checked MTP plus safety budget',()=>{
 const x=participantFixture();x.parameters.clock_uncertainty=String(0xffffffffffffffffn-260n);x.parameters.allow_refund_race=true;assert.throws(()=>prepare(x));
});
