import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {initiatorFixture,participantFixture} from '../helpers/participant-redeem.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function prepare(x,{actor=x.actor,knowledge=x.knowledge,notice=x.notice,parameters=x.parameters,scan=x.scan(),now=x.f.now}={}){
 try{return new wasm.BrowserInitiatorRedeemPlan(x.context,x.raw,JSON.stringify({local_author_pubkey:actor,frozen_at_utc:x.at}),JSON.stringify(knowledge),JSON.stringify(notice),JSON.stringify(parameters),scan,now);}finally{scan.free();}
}
test('Initiator public-secret second-leg Native plan binds every side, role and public carrier without signer exposure',()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const x=initiatorFixture(side,role,kind),plan=prepare(x);
  try{
   const body=JSON.parse(plan.finish(x.f.now));assert.equal(body.format,'purity-browser-initiator-redeem-plan-v1');assert.equal(body.local_author_pubkey,x.actor);
   assert.equal(body.target.funding_txid,x.f.candidates.second.final.txid);assert.equal(body.frozen_funding_txid,x.f.candidates.first.final.txid);assert.equal(JSON.parse(body.spend_request_json).leg,'second');assert.equal(body.second_notice_event_id,x.notice.event_id);
   assert.equal(body.target.chain_profile,x.f.context.accept.payload.settlement.second.chain_profile);assert.equal(body.target.refund_locktime,x.f.context.accept.payload.settlement.second.refund_locktime);
   assert(!JSON.stringify(body).includes('07'.repeat(32)));assert(!JSON.stringify(body).includes('secret_hex'));assert(!JSON.stringify(body).includes(x.knowledge.spending_tx_hex??x.knowledge.node_hint.spend.raw_hex));
   const signature=x.sign(body),signed=JSON.parse(plan.verify_signature(signature,x.f.now));assert(!JSON.stringify(signed).includes('07'.repeat(32)));
   const result=JSON.parse(plan.assemble(signature,x.f.now));assert.equal(result.format,'purity-browser-initiator-redeem-v1');assert.equal(result.txid,body.template.txid);
   for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized'])assert.equal(result[flag],false);
   assert.deepEqual(JSON.parse(wasm.validate_browser_initiator_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(result))),result);
   assert.throws(()=>plan.finish(String(BigInt(x.f.now)-1n)));assert.throws(()=>plan.finish(String(BigInt(x.f.now)+31n)));
  }finally{plan.free();}
 }
});
test('Initiator rejects private secret substitutes, wrong source, role, target and changed signed notice',()=>{
 const x=initiatorFixture();assert.throws(()=>prepare(x,{actor:x.f.actor('second')}));assert.throws(()=>prepare(x,{knowledge:participantFixture().knowledge}));assert.throws(()=>prepare(x,{scan:x.scan({leg:'first'})}));
 for(const mutate of [k=>k.secret_hex='08'.repeat(32),k=>k.leg='second',k=>k.funds_authorized=true,k=>k.extra=true]){const k=structuredClone(x.knowledge);mutate(k);assert.throws(()=>prepare(x,{knowledge:k}));}
 for(const mutate of [n=>n.payload.txid='ff'.repeat(32),n=>n.payload.amount='1',n=>n.payload.script_hash='ff'.repeat(32),n=>n.payload.leg='first',n=>n.author_pubkey=x.actor]){
  const n=signRiskEvent(x.notice,mutate,2);assert.throws(()=>prepare(x,{notice:n}));
 }
 const n=structuredClone(x.notice);n.signature='00'.repeat(64);assert.throws(()=>prepare(x,{notice:n}));
 const p=prepare(x);try{assert.throws(()=>p.verify_signature('00',x.f.now));assert.throws(()=>p.assemble('00',x.f.now));}finally{p.free();}
 mineFundingObservation(x.f,'second',{funding:false,spend:true});assert.throws(()=>prepare(x));assert.throws(()=>prepare(x,{scan:x.scan({complete:false})}));
});
test('Initiator public knowledge survives source loss; late second-leg refund race is explicit and budgets checked',()=>{
 const x=initiatorFixture();x.f.legs.first.blocks=[];x.f.legs.first.headers=[];prepare(x).free();
 for(const mutate of [p=>p.fee_sat='0',p=>p.fee_sat='1001',p=>p.local_fee_cap='999',p=>p.local_min_net_amount=x.f.context.accept.payload.settlement.second.amount,p=>p.policy.min_confirmations='0',p=>p.policy.min_confirmations='2',p=>p.policy.mtp_advance='9',p=>p.policy.max_age='0',p=>p.clock_uncertainty='1',p=>p.allow_refund_race='true',p=>p.secret_hex='07'.repeat(32)]){const p=structuredClone(x.parameters);mutate(p);assert.throws(()=>prepare(x,{parameters:p}));}
 const lock=Number(x.f.context.accept.payload.settlement.second.refund_locktime);for(let i=0;i<6;i++)mineFundingObservation(x.f,'second',{funding:false,timestamp:lock+1});x.f.now=String(lock+2);
 assert.throws(()=>prepare(x));x.parameters.allow_refund_race=true;const p=prepare(x);try{assert.equal(JSON.parse(p.finish(x.f.now)).refund_race,true);}finally{p.free();}
 x.parameters.clock_uncertainty=String(0xffffffffffffffffn-260n);assert.throws(()=>prepare(x));
});
test('Initiator historical record requires exact signature, witness, notice, target and bounded local fields',()=>{
 const x=initiatorFixture(),p=prepare(x);let result;try{result=JSON.parse(p.assemble(x.sign(JSON.parse(p.finish(x.f.now))),x.f.now));}finally{p.free();}
 for(const mutate of [r=>r.plan.target.mtp='4294967296',r=>r.plan.knowledge_id='00'.repeat(32),r=>r.plan.second_notice_event_id='00'.repeat(32),r=>r.plan.template.unsigned_tx_hex='00',r=>r.signed_tx_hex='00',r=>r.plan.extra=true,r=>r.broadcast_authorized=true,r=>r.signature_hex='00',r=>r.plan.expires_at_utc=String(BigInt(r.plan.expires_at_utc)+1n)]){const r=structuredClone(result);mutate(r);assert.throws(()=>wasm.validate_browser_initiator_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(r)));}
 assert.throws(()=>wasm.validate_browser_participant_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(result)));
 assert.throws(()=>wasm.validate_browser_initiator_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.f.candidates.second.first_notice),JSON.stringify(result)));
});
test('Initiator handles bounded large public carriers without leaking their bytes to the signer',()=>{
 for(const kind of ['mempool','confirmed']){
  const x=initiatorFixture('BUY','taker',kind,{output_count:1000,fee_sat:'35000'});assert(JSON.stringify(x.knowledge).length>32768);
  const p=prepare(x);try{const b=JSON.parse(p.finish(x.f.now));assert(!JSON.stringify(b).includes('07'.repeat(32)));const r=JSON.parse(p.assemble(x.sign(b),x.f.now));assert.deepEqual(JSON.parse(wasm.validate_browser_initiator_redeem(x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(r))),r);}finally{p.free();}
 }
});
test('second notice may follow first freeze but must preserve the exact signed READY pair and current UTC bound',()=>{
 const x=initiatorFixture(),later=String(BigInt(x.at)+1n),notice=signRiskEvent(x.notice,n=>{n.created_at=later;},2);
 assert.throws(()=>prepare(x,{notice}));prepare(x,{notice,now:later}).free();
 const changedReady=signRiskEvent(x.notice.payload.ready_events[1],r=>{r.nonce='0a'.repeat(32);},2);
 const changedNotice=signRiskEvent(x.notice,n=>{n.payload.ready_events[1]=changedReady;},2);
 assert.equal(JSON.parse(wasm.validate_event(JSON.stringify(changedReady),x.at)).event_id,changedReady.event_id);
 assert.equal(JSON.parse(wasm.validate_event(JSON.stringify(changedNotice),x.at)).event_id,changedNotice.event_id);
 assert.throws(()=>prepare(x,{notice:changedNotice}));
});
