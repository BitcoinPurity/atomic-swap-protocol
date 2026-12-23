import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { BrowserChainBackend } from '../../web/dist/chain-backend.js';
import { intended, opposite, now, branch } from '../helpers/isolation.mjs';
import { hash, profileId } from '../helpers/browser-chain.mjs';
import { readerConfig, locatorFor } from '../helpers/isolation-reader.mjs';
import { recoveryIndex } from '../helpers/recovery-index.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const policy = { min_root_height:'0', min_root_depth:'2' };
beforeEach(() => assert.equal(typeof BrowserChainBackend.prototype.getIsolatedInputEvidence, 'function', 'combined evidence reader required'));
function make(b, transform=(v)=>v, clock=()=>now, config={}, verifier=wasm) {
  const calls=[];
  const fetcher=async (_url,opts)=>{const q=JSON.parse(opts.body);calls.push(q);return new Response(JSON.stringify(transform(recoveryIndex(wasm,b,now,[],q),q,calls)),{headers:{'content-type':'application/json'}});};
  return { reader:new BrowserChainBackend(readerConfig(b,config),verifier,fetcher,clock), calls };
}
async function pair(a=intended,b=opposite,options={}) {
  const first=make(a,options.transformA,options.clockA,options.configA,options.verifierA),second=make(b,options.transformB,options.clockB,options.configB,options.verifierB);
  const snapA=await first.reader.getVerifiedSnapshot(),snapB=await second.reader.getVerifiedSnapshot();
  first.calls.length=0;second.calls.length=0;return {a:first,b:second,snapA,snapB};
}
function get(p,locator=locatorFor(intended),localPolicy=policy,signal) { return p.a.reader.getIsolatedInputEvidence(p.snapA,p.b.reader,p.snapB,locator,localPolicy,signal); }
test('both asset directions fetch exact indexed coinbases and the terminal output',async()=>{
  for(const [a,b] of [[intended,opposite],[opposite,intended]]) {
    const p=await pair(a,b), result=await get(p,locatorFor(a));
    assert.equal(result.ancestry.intended_profile,profileId(a.profile));assert.equal(result.ancestry.opposite_profile,profileId(b.profile));
    assert.equal(result.consumption.chain_status,'no_confirmed_spend');assert.equal(result.consumption.txid,a.rootTxid);
    assert.equal(result.funds_authorized,false);assert.equal(result.mempool_status,'unknown');
    assert(Object.isFrozen(result)&&Object.isFrozen(result.ancestry)&&Object.isFrozen(result.consumption));
    for(const reader of [p.a,p.b])assert.deepEqual(reader.calls.filter(q=>q.op==='electrum_coinbase').map(q=>q.height),['1']);
    assert.deepEqual(p.a.calls.filter(q=>q.op==='electrum_outpoint').map(q=>q.txid),[a.rootTxid]);
    assert([...p.a.calls,...p.b.calls].every(q=>['tip','electrum_positions','electrum_coinbase','electrum_outpoint'].includes(q.op)));
  }
});
test('descendant transaction lookup binds each exact outpoint and uses the stricter age',async()=>{
  const a=branch('bitcoin',11,101,true),p=await pair(a,opposite,{configB:{max_age_seconds:'20'}}), locator=locatorFor(a);
  const result=await get(p,locator);
  assert.equal(result.ancestry.outpoint_txid,locator.outpoint_txid);assert.equal(result.consumption.creation_height,'101');
  assert.equal(result.expires_at_utc,String(BigInt(now)+20n));assert.equal(result.checked_at_utc,now);
  assert.deepEqual(p.a.calls.filter(q=>q.op==='electrum_outpoint').map(q=>q.txid),[a.rootTxid,locator.outpoint_txid]);
});
test('a terminal input already spent on the service cannot become usable inventory',async()=>{
  const a=branch('bitcoin',11,101,true),p=await pair(a);
  await assert.rejects(get(p,locatorFor(a,true)));
  assert(p.a.calls.some(q=>q.op==='electrum_outpoint'&&q.txid===a.rootTxid));
});
test('foreign snapshots and malformed locators/policy fail before network',async()=>{
  const p=await pair();
  await assert.rejects(p.a.reader.getIsolatedInputEvidence(structuredClone(p.snapA),p.b.reader,p.snapB,locatorFor(intended),policy));
  await assert.rejects(p.a.reader.getIsolatedInputEvidence(p.snapA,p.b.reader,structuredClone(p.snapB),locatorFor(intended),policy));
  for(const l of [{...locatorFor(intended),root_height:'0'},{...locatorFor(intended),outpoint_vout:'4294967296'},{...locatorFor(intended),steps:Array(129).fill({txid:intended.rootTxid,height:'1',next_output_vout:'0'})}]) await assert.rejects(get(p,l));
  for(const local of [{...policy,min_root_depth:'0'},{...policy,min_root_height:'01'},{...policy,isolated:true}]) await assert.rejects(get(p,locatorFor(intended),local));
  assert.equal(p.a.calls.length,0);assert.equal(p.b.calls.length,0);
});
test('same coinbase or incorrect provider root never becomes isolation evidence',async()=>{
  const fake={...intended,profile:{...intended.profile,chain:'purity'}},p=await pair(intended,fake);
  await assert.rejects(get(p),/invalid|isolat|ancestr/i);
  const bad=await pair(intended,opposite,{transformB:(v,q)=>q.op==='electrum_coinbase'?{...v,result:{...v.result,transaction:{...v.result.transaction,tx_hex:intended.transactions[0][0]}}}:v});
  await assert.rejects(get(bad),/invalid|isolat|ancestr/i);
});
test('transaction metadata cannot substitute another valid included transaction for a hint',async()=>{
  const a=branch('bitcoin',11,101,true),p=await pair(a,opposite,{transformA:(v,q)=>q.op==='electrum_outpoint'&&v.result.spender?{...v,result:{...v.result,spender:{...v.result.spender,tx_hex:a.transactions[100][0]}}}:v});
  await assert.rejects(get(p,locatorFor(a)),/invalid|binding|locator|transaction/i);
});
test('caller mutation during fetch does not replace local policy or graph hints',async()=>{
  const a=branch('bitcoin',11,101,true),locator=locatorFor(a),local={...policy};let armed=false;
  const p=await pair(a,opposite,{transformA:(v,q)=>{if(armed&&q.op==='electrum_coinbase'){locator.steps[0].txid='22'.repeat(32);local.min_root_depth='999';}return v;}});armed=true;
  const result=await get(p,locator,local);assert.equal(result.ancestry.outpoint_txid,hash(a.transactions.at(-1).at(-1)));
});
test('changed opposite tip, stale clocks and final microtask cancellation fail closed',async()=>{
  let armed=false,count=0;
  const p=await pair(intended,opposite,{transformB:(v,q)=>armed&&q.op==='tip'&&++count===1?{...v,result:{...v.result,bestblockhash:'22'.repeat(32)}}:v});armed=true;
  await assert.rejects(get(p),/tip|current/i);
  let time=now;const stale=await pair(intended,opposite,{clockA:()=>time});time=String(BigInt(now)+31n);await assert.rejects(get(stale),/invalid Electrum chain positions|stale|fresh/i);
  assert.equal(stale.a.calls.length+stale.b.calls.length,0);
  const controller=new AbortController();let proofs=0;
  const verifier={...wasm,verify_browser_electrum_isolated_input(...args){const result=wasm.verify_browser_electrum_isolated_input(...args);if(++proofs===1)queueMicrotask(()=>controller.abort());return result;}};
  const cancelled=await pair(intended,opposite,{verifierA:verifier,verifierB:verifier});await assert.rejects(get(cancelled,locatorFor(intended),policy,controller.signal),/cancel|time/i);
});
test('both readers share the stricter monotonic deadline even for synchronous fetch delay',async()=>{
  let arm=false;
  const p=await pair(intended,opposite,{configA:{timeout_ms:30000},configB:{timeout_ms:200},transformA:(v,q)=>{if(arm&&q.op==='electrum_coinbase'){const end=performance.now()+250;while(performance.now()<end){}}return v;}});arm=true;
  await assert.rejects(get(p),/cancel|time/i);
});
test('aggregate indexed proof quota rejects before collecting unbounded ancestry',async()=>{
  const a=branch('bitcoin',11,101,true),huge='00'.repeat(3998900);
  const expand=(v,q)=>['electrum_outpoint','electrum_coinbase'].includes(q.op)?{...v,result:{...v.result,huge}}:v;
  const p=await pair(a,opposite,{transformA:expand,transformB:expand});
  await assert.rejects(get(p,locatorFor(a)),/evidence limit/);
  assert.equal(p.a.calls.filter(q=>q.op==='electrum_outpoint').length,1);
});

test('parent cancellation during indexed ancestry stops before fetching the terminal output',async()=>{
  const controller=new AbortController(),a=branch('bitcoin',11,101,true);
  const p=await pair(a,opposite,{transformA:(v,q)=>{
    if(q.op==='electrum_outpoint')queueMicrotask(()=>controller.abort());
    return v;
  }});
  await assert.rejects(get(p,locatorFor(a),policy,controller.signal),/cancel|time/i);
  assert.equal(p.a.calls.filter(q=>q.op==='electrum_outpoint').length,1);
});
