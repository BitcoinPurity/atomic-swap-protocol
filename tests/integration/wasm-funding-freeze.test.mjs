import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {firstFundingArguments,mineFundingObservation} from '../helpers/funding-observation.mjs';
import {fundingReviewFixture,newReview,fundingInputProof} from '../helpers/funding-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>{assert.equal(typeof wasm.BrowserSwapState.prototype.freeze_funding,'function');assert.equal(typeof wasm.validate_frozen_browser_funding,'function');});
test('native funding state consumes a complete opaque review, binds its own identity and cannot freeze another candidate',()=>{
  for(const leg of ['first','second']){
    const f=fundingReviewFixture();if(leg==='second')mineFundingObservation(f,'first');
    const control=new wasm.BrowserSwapState(JSON.stringify(f.context),f.actor(leg)),review=newReview(wasm,f,leg),first=leg==='second'?firstFundingArguments(wasm,f):undefined,request=f.candidates[leg].funding;
    try{
      const original=control.snapshot();assert.throws(()=>control.freeze_funding(review,f.now));assert.equal(control.snapshot(),original);
      control.record_ready_pair(JSON.stringify(request.initiator_ready),JSON.stringify(request.participant_ready),true,f.now);
      assert.throws(()=>control.freeze_funding({finish:()=>JSON.stringify({funds_authorized:true})},f.now));
      assert.throws(()=>control.freeze_funding(review,f.now));assert.equal(JSON.parse(control.snapshot()).state.funding_released,false);
      review.add_electrum_input(JSON.stringify(fundingInputProof(f,leg)),f.now);if(first)review.add_electrum_first_funding(...first);
      const record=JSON.parse(control.freeze_funding(review,f.now));assert.equal(record.txid,f.candidates[leg].final.txid);assert.equal(record.signed_tx_hex,f.candidates[leg].final.signed_tx_hex);
      assert.equal(record.local_author_pubkey,f.actor(leg));assert.equal(record.frozen_at_utc,f.now);assert.equal(record.review.txid,record.txid);assert.equal(record.funds_authorized,false);assert.equal(record.broadcast_authorized,false);
      assert.equal(JSON.parse(control.snapshot()).state.funding_released,true);assert.throws(()=>control.freeze_funding(review,f.now));
      const restored=JSON.parse(wasm.validate_frozen_browser_funding(JSON.stringify(f.context),record.request_json,f.actor(leg),record.frozen_at_utc));
      for(const key of ['txid','wtxid','signed_tx_hex','trade_id','agreement_id','leg','chain_profile','local_author_pubkey'])assert.equal(restored[key],record[key]);
      assert.throws(()=>wasm.validate_frozen_browser_funding(JSON.stringify(f.context),record.request_json,f.actor(leg==='first'?'second':'first'),f.now));
      assert.throws(()=>wasm.validate_frozen_browser_funding(JSON.stringify(f.context),record.request_json,f.actor(leg),f.context.accept.payload.settlement.deadlines[leg+'_funding_utc']));
    }finally{control.free();review.free();}
  }
});
test('a paused or recovered native state cannot turn a fresh funding review into funding history',()=>{
  const f=fundingReviewFixture(),review=newReview(wasm,f,'first');
  try{
    review.add_electrum_input(JSON.stringify(fundingInputProof(f,'first')),f.now);
    for(const reason of ['ABORT','CHAIN_REORG']){
      const state=new wasm.BrowserSwapState(JSON.stringify(f.context),f.actor('first')),r=f.candidates.first.funding;
      try{state.record_ready_pair(JSON.stringify(r.initiator_ready),JSON.stringify(r.participant_ready),true,f.now);state.halt(reason);assert.throws(()=>state.freeze_funding(review,f.now));assert.equal(JSON.parse(state.snapshot()).state.funding_released,false);}finally{state.free();}
    }
  }finally{review.free();}
});
test('historical funding verification requires the complete request shape and the same valid local value and fee constraints',()=>{
  const f=fundingReviewFixture(),{built,final,...base}=f.candidates.first;
  for(const mutate of [r=>delete r.first_notice,r=>r.first_notice=f.candidates.second.first_notice,r=>r.policy.max_fee_sat='999',r=>r.policy.max_own_amount='1',r=>r.policy.min_refund_headroom_seconds='3600',r=>r.candidate.signed_tx_hex='00']){
    const request=structuredClone(base);mutate(request);
    assert.throws(()=>wasm.validate_frozen_browser_funding(JSON.stringify(f.context),JSON.stringify(request),f.actor('first'),f.now));
  }
  const {built:b,final:v,...second}=f.candidates.second;
  for(const mutate of [r=>r.first_notice.payload.txid='ff'.repeat(32),r=>r.first_notice.payload.ready_events.reverse()]){
    const request=structuredClone(second);mutate(request);assert.throws(()=>wasm.validate_frozen_browser_funding(JSON.stringify(f.context),JSON.stringify(request),f.actor('second'),f.now));
  }
});
