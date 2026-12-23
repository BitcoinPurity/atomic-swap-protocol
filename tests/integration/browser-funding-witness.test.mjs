import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {mineFundingObservation,observeIndexedFunding} from '../helpers/funding-observation.mjs';
import {highSFunding} from '../helpers/funding-witness.mjs';
import {matureRefund,refundRequest,refundReview} from '../helpers/refund-review.mjs';
import {environment} from '../helpers/browser-funding-runtime.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('confirmed valid high-S funding keeps the frozen txid and permits an owned mature refund in every role and leg',()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
    const f=fundingReviewFixture(side,role,2);if(leg==='second')appendFundingModel(f);
    const original=f.candidates[leg].final,variant=highSFunding(original.signed_tx_hex);
    assert.equal(variant.txid,original.txid);assert.notEqual(variant.wtxid,original.wtxid);
    f.candidates[leg].final={...original,signed_tx_hex:variant.raw};mineFundingObservation(f,leg);f.candidates[leg].final=original;
    const {built,final,...frozen}=f.candidates[leg];
    const funding=observeIndexedFunding(wasm,f,leg).observation;
    assert.equal(funding.status,'confirmed_no_confirmed_spend');assert.equal(funding.txid,original.txid);assert.equal(funding.wtxid,original.wtxid);
    assert.equal(funding.funding.confirmed_wtxid,variant.wtxid);assert.equal(funding.funds_authorized,false);
    matureRefund(f,leg,{include:false});const {request,expected}=refundRequest(f,leg),review=refundReview(f,leg,request);
    try{
      const record=JSON.parse(review.finish(f.now));assert.equal(record.signed_tx_hex,expected.raw);
      assert.equal(record.funding_observation.funding.confirmed_wtxid,variant.wtxid);
      assert.equal(record.frozen_funding_wtxid,original.wtxid);assert.equal(record.broadcast_authorized,false);
      assert.deepEqual(JSON.parse(wasm.validate_browser_refund_record(JSON.stringify(f.context),JSON.stringify(frozen),f.actor(leg),f.context.now_utc,JSON.stringify(record))),record);
    }finally{review.free();}
  }
});

test('browser watcher queues the original outpoint refund after a changed confirmed funding witness and retains recovery-only history',async()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,role,leg),watcher=e.watcher(),stop=new AbortController();let round=0;
    const original=e.f.candidates[leg].final,variant=highSFunding(original.signed_tx_hex);
    await watcher.run(async()=>{
      if(++round===1){
        await e.stage(watcher);e.f.candidates[leg].final={...original,signed_tx_hex:variant.raw};
        mineFundingObservation(e.f,leg);e.f.candidates[leg].final=original;matureRefund(e.f,leg,{include:false});return;
      }
      assert.equal(e.saved().runtime.funding_observation.funding.confirmed_wtxid,variant.wtxid);
      const {request,expected}=refundRequest(e.f,leg);await watcher.queueRefund(JSON.stringify(request),()=>true);
      assert.equal(e.saved().outbox.at(-1).payload.raw_hex,expected.raw);
      assert.equal(e.saved().private_material.frozen_funding.wtxid,original.wtxid);
      assert.equal(e.saved().state.settled,false);assert.equal(e.broadcasts.length,1);stop.abort();
    },stop.signal);
    const saved=e.saved(),reopened=e.watcher(),cold=new AbortController();let entered=false;
    const {revision}=await e.writer.read();
    const history=JSON.parse(wasm.validate_browser_ordinary_refund_history(JSON.stringify(saved),revision,e.writer.epoch));
    assert.equal(history.candidate_count,'1');assert.equal(history.broadcast_authorized,false);
    await reopened.run(status=>{entered=true;assert.equal(status.recovery_only,true);cold.abort();},cold.signal);
    assert(entered);assert.deepEqual(e.saved().private_material,saved.private_material);
    assert.deepEqual(e.saved().outbox,saved.outbox);assert.equal(e.broadcasts.length,1);
  }
});
