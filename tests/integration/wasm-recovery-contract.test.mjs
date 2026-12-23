import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation,fundingElectrumProof} from '../helpers/funding-observation.mjs';
import {highSFunding} from '../helpers/funding-witness.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {matureRefund} from '../helpers/refund-review.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof w.BrowserRecoveryPoolScan.from_electrum,'function'));
function binding(f,leg,type='frozen'){
 if(type==='notice')return {type,leg,event:firstRevealInputs(f).risk[leg+'_notice']};
 const {built,final,...request}=f.candidates[leg];return {type,request_json:JSON.stringify(request),frozen_at_utc:f.context.now_utc};
}
test('indexed recovery accepts a confirmed high-S witness for the original frozen transaction',()=>{
 const f=fundingReviewFixture(),candidate=f.candidates.first,original=candidate.final;
 const variant=highSFunding(original.signed_tx_hex);
 candidate.final={...original,signed_tx_hex:variant.raw};mineFundingObservation(f,'first');candidate.final=original;
 const proof=fundingElectrumProof(w,f,'first');
 const r=w.BrowserRecoveryPoolScan.from_electrum(JSON.stringify(f.context),f.actor('first'),
  JSON.stringify(binding(f,'first')),JSON.stringify(proof),f.now);
 try{
  const state=JSON.parse(r.confirmed_observation());
  assert.equal(state.funding.txid,original.txid);
  assert.equal(state.funding.wtxid,variant.wtxid);
 }finally{r.free();}
});
function observe(f,leg,{type='frozen',actor=f.actor(leg),raw,request=binding(f,leg,type),
 proof=fundingElectrumProof(w,f,leg)}={}){
 if(raw!==undefined)proof.outpoint.spender.tx_hex=raw;
 const r=w.BrowserRecoveryPoolScan.from_electrum(JSON.stringify(f.context),actor,JSON.stringify(request),JSON.stringify(proof),f.now);
 try{return JSON.parse(r.confirmed_observation());}finally{r.free();}
}
test('own exact funding and an absent funding are observations only for every role and asset',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const f=fundingReviewFixture(side,party);const empty=observe(f,leg);assert.equal(empty.status,'not_observed');assert.equal(empty.funding,null);
  mineFundingObservation(f,leg);const r=observe(f,leg);assert.equal(r.status,'confirmed_no_confirmed_spend');assert.equal(r.funding.txid,f.candidates[leg].final.txid);assert.equal(r.funding.wtxid,f.candidates[leg].final.wtxid);assert.equal(r.funding.amount_sat,f.context.accept.payload.settlement[leg].amount);assert.equal(r.spend,null);
  for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(r[flag],false);
  assert.equal(r.utxo_status,'unknown');assert.equal(r.mempool_status,'unknown');assert(!JSON.stringify(r).includes(f.candidates[leg].final.signed_tx_hex));
 }
});
test('signed peer notices bind both legs independently of the local party owning that funding',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const f=fundingReviewFixture(side,party);mineFundingObservation(f,leg);const r=observe(f,leg,{type:'notice',actor:f.actor(leg==='first'?'second':'first')});assert.equal(r.funding.txid,f.candidates[leg].final.txid);assert.equal(r.binding_type,'notice');assert.equal(r.notice_event_id,binding(f,leg,'notice').event.event_id);
 }
});
test('confirmed redeem and mature refund require exact witness and classify agreed payment without returning a preimage',()=>{
 for(const leg of ['first','second'])for(const branch of ['redeem','refund']){
  const f=fundingReviewFixture();if(branch==='refund')matureRefund(f,leg);else mineFundingObservation(f,leg);
  const spend=htlcObservedSpend(w,f,leg,branch);mineFundingObservation(f,leg,{funding:false,spend});
  const proof=fundingElectrumProof(w,f,leg);proof.outpoint.spender=null;assert.throws(()=>observe(f,leg,{proof}));
  const r=observe(f,leg,{raw:spend.raw});assert.equal(r.status,'confirmed_spent');assert.equal(r.spend.branch,branch);assert.equal(r.spend.agreed_payment,true);assert.equal(r.spend.txid,spend.txid);assert.equal(r.spend.secret_publicly_observed,branch==='redeem');assert(!JSON.stringify(r).includes(spend.raw));assert(!Object.hasOwn(r.spend,'secret_hex'));
  if(branch==='refund')assert(BigInt(r.spend.parent_mtp)>BigInt(f.context.accept.payload.settlement[leg].refund_locktime));
 }
});
test('a confirmed non-protocol spend stays explicitly unresolved instead of becoming a valid settlement',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'first');const h=mineFundingObservation(f,'first',{funding:false,spend:true});const raw=f.legs.first.transactions.at(-1).at(-1),r=observe(f,'first',{raw});assert.equal(r.spend.txid,h.spend_txid);assert.equal(r.spend.branch,'unknown');assert.equal(r.spend.agreed_payment,false);assert.equal(r.recovery_reactivated,false);
});
test('wrong author, notice signature, amount, leg and duplicate binding fields fail',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'first');
 assert.throws(()=>observe(f,'first',{actor:f.actor('second')}));assert.throws(()=>observe(f,'first',{actor:'00'.repeat(32),type:'notice'}));
 for(const change of [v=>v.event.signature='00'.repeat(64),v=>v.event.payload.amount='1',v=>v.leg='second',v=>v.extra='1']){const request=binding(f,'first','notice');change(request);assert.throws(()=>observe(f,'first',{request}));}
 const request=JSON.stringify(binding(f,'first')).replace('"type":','"type":"notice","type":');
 const proof=fundingElectrumProof(w,f,'first');
 assert.throws(()=>w.BrowserRecoveryPoolScan.from_electrum(JSON.stringify(f.context),f.actor('first'),request,JSON.stringify(proof),f.now));
});
test('incomplete, stale or wrong-profile evidence and unrelated spend bytes fail recovery',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(w,f,'first','redeem');mineFundingObservation(f,'first',{funding:false,spend});
 for(const proof of [fundingElectrumProof(w,f,'first',{complete:false}),fundingElectrumProof(w,f,'second')]){
  assert.throws(()=>observe(f,'first',{proof}));
 }
 assert.throws(()=>observe(f,'first',{raw:spend.raw+'00'}));
 assert.throws(()=>observe(f,'first',{raw:f.candidates.first.final.signed_tx_hex}));
 const proof=fundingElectrumProof(w,f,'first');f.now=String(BigInt(f.now)+31n);
 assert.throws(()=>observe(f,'first',{proof}));
});
test('refund maturity uses strict parent MTP rather than current wall-clock or tip MTP',()=>{
 const f=fundingReviewFixture();matureRefund(f,'first',{mature:false});const spend=htlcObservedSpend(w,f,'first','refund');mineFundingObservation(f,'first',{funding:false,spend});const r=observe(f,'first',{raw:spend.raw});assert.equal(r.spend.branch,'refund');assert.equal(r.spend.parent_mtp,f.context.accept.payload.settlement.first.refund_locktime);assert.equal(r.spend.agreed_payment,false);
});
test('valid signature on changed notice terms cannot bind a different agreement or script',()=>{
 const f=fundingReviewFixture(),request=binding(f,'first','notice');mineFundingObservation(f,'first');request.event=signRiskEvent(request.event,b=>b.payload.script_hash='11'.repeat(32),1);assert.throws(()=>observe(f,'first',{request}));
});
