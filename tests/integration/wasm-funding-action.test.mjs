import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {firstFundingArguments,mineFundingObservation} from '../helpers/funding-observation.mjs';
import {fundingReviewFixture,newReview,fundingInputProof} from '../helpers/funding-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof wasm.BrowserSwapState.prototype.funding_action,'function','real compiled native funding action required'));
test('native action binds previously frozen exact request, local actor, trade, complete review and deadline for both legs',()=>{
  for(const leg of ['first','second']){
    const f=fundingReviewFixture();if(leg==='second')mineFundingObservation(f,'first');const state=new wasm.BrowserSwapState(JSON.stringify(f.context),f.actor(leg)),review=newReview(wasm,f,leg),first=leg==='second'?firstFundingArguments(wasm,f):undefined;
    try{
      const r=f.candidates[leg].funding;state.record_ready_pair(JSON.stringify(r.initiator_ready),JSON.stringify(r.participant_ready),true,f.now);
      review.add_electrum_input(JSON.stringify(fundingInputProof(f,leg)),f.now);if(first)review.add_electrum_first_funding(...first);
      const {built,final,...request}=f.candidates[leg],raw=JSON.stringify(request);
      assert.throws(()=>state.funding_action(review,raw,f.now));
      state.freeze_funding(review,f.now);
      const before=state.snapshot(),action=JSON.parse(state.funding_action(review,raw,f.now));
      assert.deepEqual(action,{action_id:'funding:'+final.txid,kind:'BROADCAST_FUNDING',payload:{type:'BROADCAST_FUNDING',txid:final.txid,raw_hex:final.signed_tx_hex},acknowledged:false});
      assert.equal(state.snapshot(),before);assert.throws(()=>state.funding_action(review,raw+' ',f.now));
      assert.throws(()=>state.funding_action({finish:()=>JSON.stringify({funds_authorized:true})},raw,f.now));
      assert.throws(()=>state.funding_action(review,raw,String(BigInt(f.now)+31n)));
      const recovered=wasm.BrowserSwapState.recover(JSON.stringify(f.context),f.actor(leg),state.snapshot());
      try{assert.throws(()=>recovered.funding_action(review,raw,f.now));}finally{recovered.free();}
      state.halt('ABORT');assert.throws(()=>state.funding_action(review,raw,f.now));
    }finally{state.free();review.free();}
  }
});
