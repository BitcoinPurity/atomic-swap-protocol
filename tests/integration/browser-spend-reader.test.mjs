import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function setup(){const f=fundingReviewFixture(),spend=htlcObservedSpend(wasm,f,'first','redeem');mineFundingObservation(f,'first');mineFundingObservation(f,'first',{funding:false,spend});const {built,final,...request}=f.candidates.first;let hook=(_q,r)=>r;const calls=[],reader=new BrowserChainBackend(readerConfig(f.legs.first),wasm,async(_url,o)=>{
    const q=JSON.parse(o.body);calls.push(q);
    return Response.json(hook(q,recoveryIndex(wasm,f.legs.first,f.now,[],q)));
  },()=>f.now);
  return {f,reader,calls,onRead:h=>hook=h,async read(signal){const snapshot=await reader.getVerifiedSnapshot(signal),agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.now));return reader.getFundingLifecycle(snapshot,JSON.stringify(f.context),JSON.stringify(request),f.actor('first'),f.now,agreement.first.script_pubkey,'1',signal);}};}
test('browser lifecycle reads the exact indexed spend witness and returns deeply immutable observations',async()=>{
  const e=setup(),r=await e.read();
  assert.equal(r.observation.status,'confirmed_spent');assert.equal(r.spend.branch,'redeem');
  assert.equal(r.spend.secret_hex,'07'.repeat(32));assert.equal(r.spend.funds_authorized,false);
  assert.equal(r.spend.secret_exposure_authorized,false);
  assert(Object.isFrozen(r));assert(Object.isFrozen(r.spend));assert(Object.isFrozen(r.spend.funding_observation.funding));
  assert.deepEqual(e.calls.map(q=>q.op),['tip','electrum_positions','electrum_outpoint','tip']);
});
test('wrong indexed witness, locator, cancellation or final tip return no partial spend',async()=>{
  for(const mode of ['witness','locator','cancel','tip']){
    const e=setup(),stop=new AbortController();
    e.onRead((q,r)=>{
      if(q.op==='electrum_outpoint'){
        if(mode==='witness')r.result.spender.tx_hex+='00';
        if(mode==='locator')r.result.spender.location.height='1';
        if(mode==='cancel')stop.abort();
        if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});
      }
      return r;
    });
    await assert.rejects(e.read(stop.signal));
  }
});
