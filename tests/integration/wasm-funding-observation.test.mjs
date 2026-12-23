import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation,fundingElectrumSource,observeIndexedFunding} from '../helpers/funding-observation.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof wasm.observe_electrum_browser_funding,'function'));
function environment(){
 const f=fundingReviewFixture(),{built,final,...request}=f.candidates.first;
 return {f,raw:JSON.stringify(request),observe:(source,overrides)=>observeIndexedFunding(wasm,f,'first',source,overrides).observation};
}
test('funding observation rebuilds historical READY plan at original freeze time when journal context predates READY',()=>{
 const e=environment(),context=JSON.stringify({...e.f.context,now_utc:String(BigInt(e.f.now)-10n)});
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(context,e.raw,e.f.actor('first'),e.f.now));
 const result=e.observe(undefined,{context});
 assert.equal(frozen.txid,e.f.candidates.first.final.txid);assert.equal(result.status,'not_observed');
 assert.equal(result.txid,frozen.txid);assert.equal(result.funds_authorized,false);
 assert.throws(()=>e.observe(undefined,{context,now:String(BigInt(e.f.now)-1n)}));
});
test('later signed READY pair remains observable from original journal context without granting current funding authority',()=>{
 const e=environment(),request=JSON.parse(e.raw),readyAt=String(BigInt(e.f.now)+5n),frozenAt=String(BigInt(e.f.now)+10n);
 for(const [name,scalar] of [['initiator_ready',1],['participant_ready',2]])request.funding[name]=signRiskEvent(request.funding[name],body=>{body.created_at=readyAt;},scalar);
 const raw=JSON.stringify(request),context=JSON.stringify(e.f.context),frozen=JSON.parse(wasm.validate_frozen_browser_funding(context,raw,e.f.actor('first'),frozenAt));
 for(const confirmed of [false,true]){
  if(confirmed)mineFundingObservation(e.f,'first');
  const source=fundingElectrumSource(wasm,e.f,'first'),options={context,request:raw,frozenAt,now:frozenAt};
  const r=e.observe(source,options);assert.equal(r.txid,frozen.txid);
  assert.equal(r.status,confirmed?'confirmed_no_confirmed_spend':'not_observed');assert.equal(r.broadcast_authorized,false);
  assert.throws(()=>e.observe(source,{...options,now:String(BigInt(e.f.now)+31n)}));
 }
});
test('indexed observation binds exact signed funding and distinguishes absent, confirmed and spent without authority',()=>{
 const e=environment();
 for(const status of ['not_observed','confirmed_no_confirmed_spend','confirmed_spent']){
  if(status==='confirmed_no_confirmed_spend')mineFundingObservation(e.f,'first');
  if(status==='confirmed_spent')mineFundingObservation(e.f,'first',{funding:false,spend:true});
  const result=e.observe();assert.equal(result.status,status);assert.equal(result.txid,e.f.candidates.first.final.txid);
  assert.equal(result.wtxid,e.f.candidates.first.final.wtxid);assert.equal(result.funds_authorized,false);
  assert.equal(result.broadcast_authorized,false);assert.equal(result.secret_exposure_authorized,false);
  assert.equal(result.mempool_status,'unknown');assert.equal(result.utxo_status,'unknown');
  if(status==='not_observed')assert.equal(result.funding,null);else{
   assert.equal(result.funding.creation_height,'102');assert.equal(result.funding.confirmations,status==='confirmed_spent'?'2':'1');
   assert.equal(result.funding.spend!==null,status==='confirmed_spent');
  }
 }
});
test('native observation refuses incomplete, stale, wrong-script and wrong-chain facts and invalid witnesses',()=>{
 const e=environment();mineFundingObservation(e.f,'first',{wrongWitness:true});assert.throws(()=>e.observe());
 const v=environment();mineFundingObservation(v.f,'first');
 for(const options of [{complete:false},{script:'51'}])assert.throws(()=>v.observe(fundingElectrumSource(wasm,v.f,'first',options)));
 assert.throws(()=>v.observe(fundingElectrumSource(wasm,v.f,'second')));
 assert.throws(()=>v.observe({profile:JSON.stringify(v.f.legs.first.profile),proof:{funds_authorized:true}}));
 const source=fundingElectrumSource(wasm,v.f,'first');
 assert.throws(()=>v.observe(source,{now:String(BigInt(v.f.now)+31n)}));
 const changed=JSON.parse(v.raw);changed.candidate.signed_tx_hex='00';
 assert.throws(()=>v.observe(source,{request:JSON.stringify(changed)}));
});
