import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {fundingReviewFixture,appendFundingModel,newReview,fundingInputProof} from '../helpers/funding-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {matureRefund,refundRequest,refundReview} from '../helpers/refund-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof wasm.BrowserRefundReview,'function','compiled refund review export'));
test('native refund review binds exact mature frozen funding and externally signed refund in every role/leg',()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const f=fundingReviewFixture(side,initiator);if(leg==='second')appendFundingModel(f);matureRefund(f,leg);
    const {request,expected}=refundRequest(f,leg),review=refundReview(f,leg,request);
    try{
      const r=JSON.parse(review.finish(f.now));assert.equal(r.signed_tx_hex,expected.raw);assert.equal(r.txid,expected.txid);
      const sha=b=>createHash('sha256').update(b).digest();assert.equal(r.wtxid,Buffer.from(sha(sha(Buffer.from(expected.raw,'hex')))).reverse().toString('hex'));
      assert.equal(r.funding_observation.txid,f.candidates[leg].final.txid);assert.equal(r.funding_observation.local_author_pubkey,f.actor(leg));assert.equal(r.funding_observation.leg,leg);
      assert.equal(r.tip_mtp,String(Number(f.context.accept.payload.settlement[leg].refund_locktime)+1));assert.equal(r.fee_sat,'1000');assert.equal(r.funds_authorized,false);assert.equal(r.broadcast_authorized,false);assert.equal(r.secret_exposure_authorized,false);
      assert.equal(r.request_json,JSON.stringify(request));assert.equal(Object.hasOwn(r,'secret_hex'),false);
      assert.throws(()=>review.finish(String(BigInt(f.now)-1n)));assert.throws(()=>review.finish(String(BigInt(f.now)+31n)));
    }finally{review.free();}
  }
});
test('native refund gate refuses equal-MTP, missing/spent/wrong-witness funding and incomplete scan',()=>{
  for(const mode of ['equal','missing','spent','witness','incomplete']){
    const f=fundingReviewFixture();
    if(mode==='spent')mineFundingObservation(f,'first',{spend:true});
    if(mode==='witness')mineFundingObservation(f,'first',{wrongWitness:true});
    matureRefund(f,'first',{mature:mode!=='equal',include:!['missing','spent','witness'].includes(mode)});
    const {request}=refundRequest(f,'first');assert.throws(()=>refundReview(f,'first',request,{complete:mode!=='incomplete'}),mode);
  }
});
test('native refund review rejects changed signature/limits, unsupported fields and historical record substitutions',()=>{
  assert.equal(typeof wasm.validate_browser_refund_record,'function');
  const f=fundingReviewFixture();matureRefund(f,'first');const {request}=refundRequest(f,'first');
  for(const mutate of [r=>r.signature_hex='00',r=>r.signature_hex=r.signature_hex.slice(0,-2)+'02',r=>r.signature_hex=r.signature_hex.toUpperCase(),r=>r.fee_sat='999',r=>r.local_fee_cap='999',r=>r.local_min_net_amount=f.context.accept.payload.settlement.first.amount,r=>r.secret_hex='forbidden',r=>r.leg='second']){
    const bad=structuredClone(request);mutate(bad);assert.throws(()=>refundReview(f,'first',bad));
  }
  const review=refundReview(f,'first',request),record=JSON.parse(review.finish(f.now));review.free();
  const {built,final,...frozen}=f.candidates.first;
  const validate=r=>wasm.validate_browser_refund_record(JSON.stringify(f.context),JSON.stringify(frozen),f.actor('first'),f.context.now_utc,JSON.stringify(r));
  assert.deepEqual(JSON.parse(validate(record)),record);
  for(const mutate of [r=>r.signed_tx_hex='00',r=>r.wtxid='aa'.repeat(32),r=>r.funds_authorized=true,r=>r.tip_mtp=r.refund_locktime,r=>r.tip_mtp='4294967296',r=>r.funding_observation.txid='aa'.repeat(32),r=>r.frozen_at_utc='0',r=>r.request_json='{}',r=>r.extra=true]){
    const bad=structuredClone(record);mutate(bad);assert.throws(()=>validate(bad));
  }
});
test('native control requires real refund review, matching local frozen history and live funded state',()=>{
  const f=fundingReviewFixture(),context=JSON.stringify(f.context),actor=f.actor('first'),control=new wasm.BrowserSwapState(context,actor),funding=newReview(wasm,f,'first');
  funding.add_electrum_input(JSON.stringify(fundingInputProof(f,'first')),f.now);
  const {built,final,...frozen}=f.candidates.first;
  matureRefund(f,'first');const {request}=refundRequest(f,'first'),review=refundReview(f,'first',request);
  try{
    assert.throws(()=>control.refund_action(review,JSON.stringify(frozen),f.context.now_utc,f.now));
    const pair=[frozen.funding.initiator_ready,frozen.funding.participant_ready];control.record_ready_pair(...pair.map(JSON.stringify),true,f.context.now_utc);control.freeze_funding(funding,f.context.now_utc);
    const action=JSON.parse(control.refund_action(review,JSON.stringify(frozen),f.context.now_utc,f.now));assert.equal(action.kind,'BROADCAST_REFUND');assert.equal(action.payload.raw_hex,JSON.parse(review.finish(f.now)).signed_tx_hex);assert.equal(action.acknowledged,false);
    assert.throws(()=>control.refund_action({},JSON.stringify(frozen),f.context.now_utc,f.now));
    assert.throws(()=>control.refund_action(review,'{}',f.context.now_utc,f.now));
    const recovered=wasm.BrowserSwapState.recover(context,actor,control.snapshot());try{assert.throws(()=>recovered.refund_action(review,JSON.stringify(frozen),f.context.now_utc,f.now));}finally{recovered.free();}
  }finally{control.free();funding.free();review.free();}
});
