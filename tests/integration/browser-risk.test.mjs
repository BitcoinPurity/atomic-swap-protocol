import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { BrowserChainBackend } from '../../web/dist/chain-backend.js';
import { riskFixture } from '../helpers/reveal-risk.mjs';
import { hash,profileId } from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
function reader(leg, clock, transform=(v)=>v, verifier=wasm, options={},legacy=false) {
  const headers=leg.evidence.headers,hashes=headers.map(hash),calls=[];
  const times=headers.map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)),height=String(headers.length-1);
  const tip={hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[Math.floor(times.length/2)]),
    block_time:String(times.at(-1)),chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:leg.evidence.observed_at_utc};
  const fetcher=async(_url,options)=>{
    const q=JSON.parse(options.body);calls.push(q);let result;
    if(q.op==='tip')result={chain:'regtest',...(legacy?{}:{source:'electrum'}),blocks:Number(height),bestblockhash:tip.hash};
    else if(q.op==='electrum_positions'){
      assert.equal(q.expected_tip_hash,tip.hash);
      result={tip,tip_hash:tip.hash,tip_height:height,positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
    }else if(q.op==='electrum_outpoint'){
      assert.equal(q.expected_tip_hash,tip.hash);
      const raw=leg.indexed_transactions[0].raw,locator=leg.notice.payload;
      assert.deepEqual([q.txid,q.vout,q.script_pubkey],[locator.txid,locator.vout,'0020'+locator.script_hash]);
      result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:true,
        funding:{txid:locator.txid,wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',height:'2',block_hash:hashes[2],confirmations:String(BigInt(height)-1n)}},
        spender:null,spend_parent_mtp:null,spend_block_mtp:null};
    }else throw Error('unexpected query '+q.op);
    const value={version:'experimental-1',network:'regtest',profile:profileId(leg.profile),result};
    return new Response(JSON.stringify(transform(value,q)),{headers:{'content-type':'application/json'}});
  };
  return {backend:new BrowserChainBackend({endpoint:'https://chain.example/v1/query',profile_json:JSON.stringify(leg.profile),expected_profile_id:profileId(leg.profile),max_age_seconds:'30',...options},verifier,fetcher,clock),calls};
}
async function pair(c,options={}) {
  const clock=options.clock??(()=>c.context.now_utc),a=reader(c.legs.first,clock,options.first,options.verifier,options.config,options.legacy),b=reader(c.legs.second,clock,options.second,options.verifier,options.config,options.legacy);
  return {a,b,snapshots:await Promise.all([a.backend.getVerifiedSnapshot(),b.backend.getVerifiedSnapshot()])};
}
const heights={first:'2',second:'2'};
function review(p,c,signal) {return p.a.backend.assessSwapReveal(p.snapshots[0],p.b.backend,p.snapshots[1],JSON.stringify(c.context),JSON.stringify(c.request),heights,signal);}
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.assessSwapReveal,'function','reader risk API required'));
test('legacy gateways cannot request blocks to assess disclosure risk',async()=>{
  const c=cases[0];
  for(const leg of Object.values(c.legs)){
    const current=reader(leg,()=>c.context.now_utc,undefined,undefined,undefined,true);
    await assert.rejects(()=>current.backend.getVerifiedSnapshot(),/requires Electrum/);
    assert.deepEqual(current.calls,[{op:'tip'}]);
  }
});
test('dual Electrum reveal assessment rechecks both unspent contracts and reads no blocks',async()=>{
  const c=cases[0];let secondAvailable=true;
  const p=await pair(c,{second:(value,q)=>{
    if(q.op==='electrum_outpoint')value.result.available=secondAvailable;
    return value;
  }});
  const result=await review(p,c);
  assert.equal(result.first.funding_txid,c.legs.first.notice.payload.txid);
  assert.equal(result.second.funding_txid,c.legs.second.notice.payload.txid);
  assert.equal(result.secret_exposure_authorized,false);
  secondAvailable=false;
  await assert.rejects(()=>review(p,c));
  assert([...p.a.calls,...p.b.calls].every(({op})=>['tip','electrum_positions','electrum_outpoint'].includes(op)));
});
test('reader holds both complete scans for signed HTLC assessment in all four role configurations',async()=>{
  for(const c of cases){const p=await pair(c),r=await review(p,c);
    assert.equal(r.trade_id,c.context.accept.payload.settlement.trade_id);assert.equal(r.first.funding_txid,c.legs.first.request.txid);assert.equal(r.second.tip_hash,p.snapshots[1].tip.tip_hash);
    assert.equal(r.funds_authorized,false);assert.equal(r.secret_exposure_authorized,false);assert.equal(r.utxo_status,'unknown');
    for(const x of [r,r.first,r.second,r.policy,r.policy.first,r.policy.second])assert(Object.isFrozen(x));
    for(const [name,side] of [['first',p.a],['second',p.b]])assert(side.calls.filter(q=>q.op==='electrum_outpoint').every(q=>q.txid===c.legs[name].request.txid));
  }
});
test('reader rejects foreign snapshots, same chain and wrong locators before block reads',async()=>{
  const c=cases[0],p=await pair(c),a=p.a.backend,b=p.b.backend,ctx=JSON.stringify(c.context),req=JSON.stringify(c.request);
  p.a.calls.length=0;p.b.calls.length=0;
  await assert.rejects(a.assessSwapReveal(structuredClone(p.snapshots[0]),b,p.snapshots[1],ctx,req,heights));
  await assert.rejects(a.assessSwapReveal(p.snapshots[0],a,p.snapshots[0],ctx,req,heights));
  for(const h of [{first:'0',second:'2'},{first:'02',second:'2'},{first:'4',second:'2'},{...heights,extra:true}])await assert.rejects(a.assessSwapReveal(p.snapshots[0],b,p.snapshots[1],ctx,req,h));
  assert.deepEqual([...p.a.calls,...p.b.calls],[]);
});
test('reader rejects a first-chain tip change while the second-chain scan runs',async()=>{
  const c=cases[0];let changed=false;
  const p=await pair(c,{first:(v,q)=>changed&&q.op==='tip'?{...v,result:{...v.result,bestblockhash:'ab'.repeat(32)}}:v,second:(v,q)=>{if(q.op==='electrum_outpoint')changed=true;return v;}});
  await assert.rejects(review(p,c),/tip|current/);
});
test('reader refuses a time window overrun and cancellation triggered by final WASM evaluation',async()=>{
  const c=cases[0];let now=c.context.now_utc;
  const p=await pair(c,{clock:()=>now,second:(v,q)=>{if(q.op==='electrum_outpoint')now='1800000003';return v;}});
  await assert.rejects(review(p,c),/UTC|clock|window/);
  const controller=new AbortController(),verifier={...wasm,assess_swap_reveal(...args){const r=wasm.assess_swap_reveal(...args);queueMicrotask(()=>controller.abort());return r;}};
  const cancelled=await pair(c,{verifier});await assert.rejects(review(cancelled,c,controller.signal),/cancel|timed/);
});
test('both held scan objects are freed after a second scan failure or rejected risk policy',async()=>{
  const c=cases[0];let freed=0,created=0;
  class TrackedScan{
    constructor(inner){this.inner=inner;created++;}
    static from_electrum_unspent(...args){return new TrackedScan(wasm.BrowserOutpointScan.from_electrum_unspent(...args));}
    advance(...args){return this.inner.advance(...args);}finish(...args){return this.inner.finish(...args);}free(){freed++;return this.inner.free();}
  }
  const verifier={...wasm,BrowserOutpointScan:TrackedScan,assess_swap_reveal(ctx,req,a,b){return wasm.assess_swap_reveal(ctx,req,a.inner,b.inner);}};
  let p=await pair(c,{verifier,second:(v,q)=>q.op==='electrum_outpoint'?{...v,result:{...v.result,available:false}}:v});
  await assert.rejects(review(p,c));assert.equal(created,1);assert.equal(freed,1);
  created=freed=0;p=await pair(c,{verifier});const bad=structuredClone(c);bad.request.policy.second.require_mempool=true;
  await assert.rejects(review(p,bad));assert.equal(created,2);assert.equal(freed,2);
});
