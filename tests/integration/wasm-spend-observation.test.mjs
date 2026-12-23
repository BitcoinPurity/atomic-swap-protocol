import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {mineFundingObservation,fundingElectrumSource,observeIndexedFunding} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function observe(f,leg,spend,options={}){
 const source=fundingElectrumSource(wasm,f,leg,options);
 if(source.proof.outpoint.spender)source.proof.outpoint.spender.tx_hex=spend.raw;
 const result=observeIndexedFunding(wasm,f,leg,source).spend;
 assert(result,'confirmed spend required');
 return result;
}
test('exact complete native HTLC spend observes both branches for all asset and identity roles without granting settlement',()=>{
  assert.equal(typeof wasm.observe_electrum_browser_funding,'function');
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second'])for(const branch of ['redeem','refund']){
    const f=fundingReviewFixture(side,initiator);if(leg==='second')appendFundingModel(f);mineFundingObservation(f,leg);if(branch==='refund'){for(let i=0;i<6;i++)mineFundingObservation(f,leg,{funding:false,timestamp:Number(f.context.accept.payload.settlement[leg].refund_locktime)+1});f.now=String(BigInt(f.context.accept.payload.settlement[leg].refund_locktime)+2n);}const spend=htlcObservedSpend(wasm,f,leg,branch);mineFundingObservation(f,leg,{funding:false,spend});const r=observe(f,leg,spend);
    assert.equal(r.format,'purity-browser-funding-spend-v1');assert.equal(r.branch,branch);assert.equal(r.agreed_payment,true);assert.equal(r.spending_txid,spend.txid);assert.equal(r.spending_tx_hex,spend.raw);assert.equal(r.funding_observation.status,'confirmed_spent');assert.equal(r.secret_hex,branch==='redeem'?'07'.repeat(32):null);assert.equal(r.funds_authorized,false);assert.equal(r.secret_exposure_authorized,false);
  }
});
test('confirmed public preimage survives off-template sequence destination or signature while never claiming agreed payment',()=>{
  assert.equal(typeof wasm.observe_electrum_browser_funding,'function');
  for(const options of [{sequence:0xfffffffc},{destination:'0014'+'ff'.repeat(20)},{signatureCorrupt:true}]){
    const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(wasm,f,'first','redeem',options);mineFundingObservation(f,'first',{funding:false,spend});const r=observe(f,'first',spend);assert.equal(r.agreed_payment,false);assert.equal(r.secret_hex,'07'.repeat(32));assert.equal(r.funds_authorized,false);
  }
  const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(wasm,f,'first','redeem',{secret:Buffer.alloc(32,8)});mineFundingObservation(f,'first',{funding:false,spend});assert.equal(observe(f,'first',spend).secret_hex,null);
});
test('spend observer refuses unconfirmed incomplete stale foreign and witness-substituted raw despite an unchanged txid',()=>{
  assert.equal(typeof wasm.observe_electrum_browser_funding,'function');const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(wasm,f,'first','redeem');assert.throws(()=>observe(f,'first',spend));mineFundingObservation(f,'first',{funding:false,spend});assert.throws(()=>observe(f,'first',spend,{complete:false}));
  const changed={...spend,raw:spend.raw.slice(0,-10)+'ff'+spend.raw.slice(-8)};assert.throws(()=>observe(f,'first',changed));
  const source=fundingElectrumSource(wasm,f,'first');
  assert.throws(()=>observeIndexedFunding(wasm,f,'first',{profile:source.profile,proof:{}}));
  assert.throws(()=>observeIndexedFunding(wasm,f,'first',source,{now:String(BigInt(f.now)+31n)}));
});
test('historical spend validator binds nested funding identity and refuses classification secret or authority corruption',()=>{
  const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(wasm,f,'first','redeem');mineFundingObservation(f,'first',{funding:false,spend});const record=observe(f,'first',spend),{built,final,...request}=f.candidates.first;
  const validate=r=>JSON.parse(wasm.validate_frozen_browser_spend(JSON.stringify(f.context),JSON.stringify(request),f.actor('first'),f.now,JSON.stringify(r)));
  assert.deepEqual(validate(record),record);
  for(const change of [r=>r.funding_observation.leg='second',r=>r.funding_observation.local_author_pubkey='ff'.repeat(32),r=>r.funding_observation.wtxid='ff'.repeat(32),r=>r.funding_observation.profile='ff'.repeat(32),r=>r.funding_observation.funds_authorized=true,r=>r.branch='refund',r=>r.secret_hex='08'.repeat(32),r=>r.spending_wtxid='ff'.repeat(32),r=>r.extra=true]){const bad=structuredClone(record);change(bad);assert.throws(()=>validate(bad));}
});
test('refund payment requires the containing blocks parent MTP strictly beyond its agreed lock',()=>{
  const f=fundingReviewFixture();mineFundingObservation(f,'first');const spend=htlcObservedSpend(wasm,f,'first','refund');mineFundingObservation(f,'first',{funding:false,spend});const record=observe(f,'first',spend);assert.equal(record.branch,'refund');assert.equal(record.agreed_payment,false);
});
