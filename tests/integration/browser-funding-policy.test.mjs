import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.withCheckedFunding,'function','compiled funding policy composition required'));
const policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:true};
function environment(leg='first') {
  const f=fundingReviewFixture();if(leg==='second')appendFundingModel(f);
  const {built,final,...request}=f.candidates[leg],calls=[],now={value:f.now};let mutate=()=>{},consumed=0,free=0;
  const verifier={...wasm,BrowserFundingReview:function(...args){const r=new wasm.BrowserFundingReview(...args),release=r.free.bind(r);r.free=()=>{free++;release();};return r;}};
  const evidenceTip=name=>hash(f.legs[name].headers.at(-1));
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(f.legs[name]),verifier,async(_url,opts)=>{
    const q=JSON.parse(opts.body);calls.push({name,q});let envelope;
    if(q.op==='electrum_funding_broadcast'){
      assert.deepEqual(q,{op:'electrum_funding_broadcast',raw:request.candidate.signed_tx_hex,txid:final.txid,wtxid:final.wtxid,
        expected_tip_hash:evidenceTip(name)});
      envelope={version:'experimental-1',network:'regtest',profile:readerConfig(f.legs[name]).expected_profile_id,
        result:{state:'accepted',txid:final.txid}};
    }else{
      envelope=recoveryIndex(wasm,f.legs[name],f.now,[],q);
      if(q.op==='electrum_fee')envelope.result.estimate={blocks:'6',sat_per_kvb:'1234'};
    }
    await mutate(envelope,q,name,opts);return new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}});
  },()=>now[name]??now.value)]));
  const locator={root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]};
  return {f,request,calls,now,readers,onRead:fn=>mutate=fn,consumed:()=>consumed,freed:()=>free,async run(p=policy,signal,action=()=>{}){
    const a=await readers.first.getVerifiedSnapshot(),b=await readers.second.getVerifiedSnapshot();
    return readers.first.withCheckedFunding(a,readers.second,b,JSON.stringify(f.context),JSON.stringify(request),f.actor(leg),[locator],p,async(review,evidence,send)=>{consumed++;assert(review instanceof wasm.BrowserFundingReview);assert.equal(JSON.parse(review.finish(now.value)).txid,final.txid);await action(review,evidence,send);return evidence;},leg==='second'?'102':undefined,signal);
  }};
}
test('current funding check composes exact native review, integer fee estimates from the own-chain service for both legs without broadcasting',async()=>{
  for(const leg of ['first','second']){const e=environment(leg),r=await e.run();assert.equal(r.review.leg,leg);assert.equal(r.node_hint.txid,r.review.txid);assert.equal(r.node_hint.vsize,r.review.vsize);assert.equal(r.required_fee_sat,String((1234n*BigInt(r.review.vsize)+999n)/1000n));assert.equal(r.effective_sat_per_kvb,'1234');assert.equal(r.funds_authorized,false);assert.equal(r.broadcast_authorized,false);assert.equal(r.review.utxo_status,'unknown');assert(Object.isFrozen(r));assert(Object.isFrozen(r.node_hint));assert(Object.isFrozen(r.node_hint.estimate));assert(Object.isFrozen(r.fee_policy));assert.equal(e.consumed(),1);assert.equal(e.freed(),1);const calls=e.calls.filter(c=>c.q.op==='electrum_fee');assert.equal(calls.length,1);assert.equal(calls[0].name,leg);assert.deepEqual(calls[0].q,{op:'electrum_fee',blocks:'6',expected_tip_hash:r.node_hint.tip_hash});assert(!e.calls.some(c=>c.q.op==='electrum_funding_broadcast'));}
});
test('missing estimates fail closed unless the local policy explicitly uses a bounded minimum rate',async()=>{
  const e=environment();e.onRead((r,q)=>{if(q.op==='electrum_fee')r.result.estimate=null;});await assert.rejects(()=>e.run());assert.equal(e.consumed(),0);
  const r=await e.run({...policy,require_estimate:false,min_sat_per_kvb:'2000'});assert.equal(r.node_hint.estimate,null);assert.equal(r.effective_sat_per_kvb,'2000');
});
test('fee spikes and malformed fee or chain state cannot reach the approver',async()=>{
  for(const change of [h=>h.estimate.sat_per_kvb='10001',h=>h.estimate.sat_per_kvb='10000',
    h=>h.tip.hash='ff'.repeat(32),h=>h.tip.height='1',h=>h.tip.chainwork='ff'.repeat(32),
    h=>h.tip.mtp='1',h=>h.tip.block_time='1',h=>h.requested_blocks='5',h=>h.estimate.blocks='7',
    h=>h.estimate.sat_per_kvb='01',h=>h.estimate.extra=true]){
    const e=environment();e.onRead((r,q)=>{if(q.op==='electrum_fee')change(r.result);});
    await assert.rejects(()=>e.run());assert.equal(e.consumed(),0);assert.equal(e.freed(),1);
  }
});
test('local fee policy is mandatory, canonical and bounded before any proof reads',async()=>{
  for(const p of [{...policy,target_blocks:'0'},{...policy,target_blocks:'1009'},{...policy,min_sat_per_kvb:'0'},{...policy,min_sat_per_kvb:'10001'},{...policy,max_sat_per_kvb:'18446744073709551616'},{...policy,require_estimate:'false'},{...policy,extra:true}]){
    const e=environment();await assert.rejects(()=>e.run(p));assert(!e.calls.some(c=>c.q.op==='electrum_fee'));assert.equal(e.consumed(),0);
  }
});
test('expiry, clock rewind, cancellation and current tip changes after the hint refuse the native consumer',async()=>{
  for(const fault of ['expiry','rewind','cancel','first_tip','second_tip']){
    const e=environment(),stop=new AbortController();let hint=false;
    e.onRead((r,q,name)=>{if(q.op==='electrum_fee'){hint=true;if(fault==='expiry')e.now.value=String(BigInt(e.f.now)+31n);if(fault==='rewind')e.now.value=String(BigInt(e.f.now)-1n);if(fault==='cancel')stop.abort();}if(hint&&q.op==='tip'&&name===fault.replace('_tip',''))r.result.bestblockhash='ff'.repeat(32);});
    await assert.rejects(()=>e.run(policy,stop.signal));assert.equal(e.consumed(),0);assert.equal(e.freed(),1);
  }
});
test('consumer failure or expiry retains rejection and releases the opaque native object',async()=>{
  for(const expires of [false,true]){const e=environment();await assert.rejects(()=>e.run(policy,undefined,()=>{if(expires)e.now.value=String(BigInt(e.f.now)+31n);else throw Error('consumer failed');}));assert.equal(e.consumed(),1);assert.equal(e.freed(),1);}
});

test('clock disagreement before the consumer and clock rewind after a successful consumer remain forbidden',async()=>{
  const e=environment();
  const uncertainty=BigInt(e.f.context.accept.payload.settlement.risk.clock_uncertainty_seconds);
  e.onRead((_r,q)=>{if(q.op==='electrum_fee'){e.now.first=String(BigInt(e.f.now)+uncertainty+1n);e.now.second=e.f.now;}});
  await assert.rejects(()=>e.run());assert.equal(e.consumed(),0);
  const r=environment();r.onRead((_reply,q)=>{if(q.op==='electrum_fee')r.now.value=String(BigInt(r.f.now)+2n);});
  await assert.rejects(()=>r.run(policy,undefined,()=>{r.now.value=String(BigInt(r.f.now)+1n);}));assert.equal(r.consumed(),1);assert.equal(r.freed(),1);
});

test('scoped sender drains an unawaited network attempt and cannot be reused after its native consumer ends',async()=>{
  const e=environment();let captured,release,entered;
  const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
  e.onRead(async(_r,q)=>{if(q.op==='electrum_funding_broadcast'){entered();await blocked;}});
  let pending;
  const operation=e.run(policy,undefined,(_review,_evidence,send)=>{captured=send;pending=send(async()=>{},()=>{});});
  await started;assert.equal(e.freed(),0);release();await operation;assert.equal((await pending).state,'accepted');assert.equal(e.freed(),1);
  await assert.rejects(()=>captured(async()=>{},()=>{}));assert.equal(e.calls.filter(c=>c.q.op==='electrum_funding_broadcast').length,1);
});

test('a captured unused sender is revoked before post-consumer asynchronous tip validation',async()=>{
  const e=environment();let captured,ended=false,attempted=false,late;
  e.onRead(async(_r,q)=>{if(ended&&!attempted&&q.op==='tip'){attempted=true;late=captured(async()=>{},()=>{});late.catch(()=>{});await late.catch(()=>{});}});
  await e.run(policy,undefined,(_review,_evidence,send)=>{captured=send;ended=true;});
  assert.equal(attempted,true);await assert.rejects(()=>late);assert.equal(e.calls.filter(c=>c.q.op==='electrum_funding_broadcast').length,0);assert.equal(e.freed(),1);
});

test('an unawaited sender rejection is retained without an unhandled rejection while its consumer finishes',async()=>{
  const e=environment();let hints=0;
  e.onRead((r,q)=>{if(q.op==='electrum_fee'&&++hints===2)r.result.tip.height='1';});
  await assert.rejects(()=>e.run(policy,undefined,async(_review,_evidence,send)=>{send(async()=>{},()=>{});await new Promise(resolve=>setTimeout(resolve,20));}),/Electrum fee estimate changed chain state/);
  assert.equal(e.freed(),1);assert.equal(e.calls.filter(c=>c.q.op==='electrum_funding_broadcast').length,0);
});
