import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.getFundingObservation,'function'));
function environment({confirmed=true,legacy=false,wrongWitness=false}={}){
  const f=fundingReviewFixture();if(confirmed)mineFundingObservation(f,'first',{wrongWitness});const {built,final,...request}=f.candidates.first,context=JSON.stringify(f.context),raw=JSON.stringify(request),calls=[];
  let mutate=()=>{},now=f.now;
  const reader=new BrowserChainBackend(readerConfig(f.legs.first),wasm,async(_url,options)=>{
    const q=JSON.parse(options.body);calls.push(q);
    const value=legacy?branchEnvelope(f.legs.first)(q):recoveryIndex(wasm,f.legs.first,now,[],q);
    mutate(value,q);return Response.json(value);
  },()=>now);
  const script=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.now)).first.script_pubkey;
  return {f,reader,calls,onRead:h=>mutate=h,time:v=>now=v,async run(signal){const snapshot=await reader.getVerifiedSnapshot();return reader.getFundingObservation(snapshot,context,raw,f.actor('first'),f.now,script,'1',signal);},context,raw,script};
}
test('legacy funding gateways are rejected at the tip before funding or spend reads',async()=>{
  const e=environment({legacy:true});
  await assert.rejects(()=>e.reader.getVerifiedSnapshot(),/requires Electrum/);
  assert.deepEqual(e.calls,[{op:'tip'}]);
});
test('client observes exact historical funding from the exact indexed output with no body or broadcast request',async()=>{
  for(const confirmed of [false,true]){
    const e=environment({confirmed}),result=await e.run();assert.equal(result.status,confirmed?'confirmed_no_confirmed_spend':'not_observed');assert.equal(result.txid,e.f.candidates.first.final.txid);assert.equal(result.funds_authorized,false);assert.equal(result.secret_exposure_authorized,false);assert.equal(result.broadcast_authorized,false);assert(Object.isFrozen(result));if(confirmed)assert(Object.isFrozen(result.funding));assert(e.calls.every(q=>['tip','electrum_positions','electrum_outpoint'].includes(q.op)));
  }
});
test('observation remains available after negotiation expiry using current proofs but never renews an old funding authorization',async()=>{
  const e=environment();e.time(String(BigInt(e.f.now)+20000n));const result=await e.run();assert.equal(result.status,'confirmed_no_confirmed_spend');assert.equal(result.funds_authorized,false);assert.equal(result.checked_at_utc,String(BigInt(e.f.now)+20000n));
});
test('an indexed confirmation cannot substitute an invalid witness with the original txid',async()=>{
  const e=environment({wrongWitness:true});
  await assert.rejects(()=>e.run());
});
test('malformed index data, cancellation, tip change and expiry return no partial observation',async()=>{
  for(const fault of ['outpoint','cancel','tip','expiry']){
    const e=environment(),stop=new AbortController();let scanned=false;
    e.onRead((r,q)=>{if(q.op==='electrum_outpoint'){scanned=true;if(fault==='outpoint')r.result.funding.tx_hex+='00';if(fault==='cancel')stop.abort();if(fault==='expiry')e.time(String(BigInt(e.f.now)+31n));}if(scanned&&fault==='tip'&&q.op==='tip')r.result.bestblockhash='ff'.repeat(32);});
    await assert.rejects(()=>e.run(stop.signal));
  }
});
test('foreign snapshots and invalid scan birthdays fail before any block read',async()=>{
  const e=environment(),snapshot=await e.reader.getVerifiedSnapshot();e.calls.length=0;
  for(const [s,height] of [[{...snapshot},'1'],[snapshot,'0'],[snapshot,'01'],[snapshot,'999']])await assert.rejects(()=>e.reader.getFundingObservation(s,e.context,e.raw,e.f.actor('first'),e.f.now,e.script,height));
  assert.equal(e.calls.length,0);
});
