import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const feePolicy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
async function environment(side='SELL',role='maker',change=r=>r){
  const c=riskFixture(side,role),terms=c.context.accept.payload.settlement,calls=[],tip={},readers={};let rate='1234',signed=0;
  for(const name of ['first','second']){
    const l=c.legs[name],b={profile:l.profile,headers:l.evidence.headers,transactions:[1,2,3].map(height=>['',...l.indexed_transactions.filter(row=>row.height===height).map(row=>row.raw)])};
    const fetcher=async(_url,options)=>{const q=JSON.parse(options.body);calls.push({name,q});
      const response=recoveryIndex(wasm,b,c.context.now_utc,[],q);assert(response,'unexpected query '+q.op);
      if(q.op==='electrum_fee'){response.result.estimate=rate===null?null:{blocks:q.blocks,sat_per_kvb:rate};change(response.result);}
      return Response.json(response);
    };
    readers[name]=new BrowserChainBackend(readerConfig(b),wasm,fetcher,()=>c.context.now_utc);tip[name]=await readers[name].getVerifiedSnapshot();
  }
  let key;for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.second.redeem_pubkey){key=Buffer.from(k).toString('hex');break;}}
  const actor=terms.initiator_party==='maker'?c.context.order.author_pubkey:c.context.take.author_pubkey;
  const spend={leg:'second',branch:'redeem',funding_txid:c.legs.second.request.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
  return {calls,rate:r=>rate=r,signed:()=>signed,clock:v=>c.context.now_utc=v,
    run:(policy=feePolicy,onSign=()=>{},signal)=>readers.first.prepareCheckedSwapReveal(tip.first,readers.second,tip.second,JSON.stringify(c.context),actor,JSON.stringify(c.request),JSON.stringify(spend),{first:'2',second:'2'},policy,async(plan,preview)=>{
      signed++;assert(Object.isFrozen(preview));assert(Object.isFrozen(preview.node_hint));assert.equal(preview.secret_exposure_authorized,false);assert.equal(preview.plan,plan);await onSign();
      return JSON.parse(wasm.sign_swap_spend(JSON.stringify(c.context),plan.spend_request_json,plan.template.unsigned_tx_hex,key)).signature_hex;
    },signal)};
}
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.prepareCheckedSwapReveal,'function','raw-free checked reveal API required'));
test('all four roles gate secret-free signatures on current integer fee policy before and after signing',async()=>{
  for(const side of ['SELL','BUY'])for(const role of ['maker','taker']){
    const e=await environment(side,role),r=await e.run();assert.equal(r.format,'purity-browser-checked-reveal-preparation-v1');assert.equal(r.signature.format,'purity-browser-reveal-signature-v1');assert.equal(r.secret_exposure_authorized,false);assert.equal(r.effective_sat_per_kvb,'1234');assert.equal(r.required_fee_sat,String((BigInt(r.fee_vsize_limit)*1234n+999n)/1000n));assert.equal(e.signed(),1);assert.equal(e.calls.filter(c=>c.q.op==='electrum_fee').length,2);assert(e.calls.every(c=>!('raw' in c.q)));for(const v of [r,r.signature,r.final_node_hint,r.fee_policy])assert(Object.isFrozen(v));
  }
});
test('a high initial estimate, unavailable required estimate or invalid local policy prevents signer invocation',async()=>{
  const high=await environment();high.rate('1000000');await assert.rejects(()=>high.run(),/fee/);assert.equal(high.signed(),0);
  const absent=await environment();absent.rate(null);await assert.rejects(()=>absent.run({...feePolicy,require_estimate:true}),/estimate/);assert.equal(absent.signed(),0);
  for(const policy of [{...feePolicy,min_sat_per_kvb:'0'},{...feePolicy,max_sat_per_kvb:'999'},{...feePolicy,target_blocks:'06'},{...feePolicy,require_estimate:1},{...feePolicy,authorized:true}]){const e=await environment();await assert.rejects(()=>e.run(policy));assert.equal(e.signed(),0);assert.equal(e.calls.filter(c=>c.q.op==='electrum_fee').length,0);}
});
test('fee spike or cancellation after signing discards the preparation without any raw request',async()=>{
  const e=await environment();await assert.rejects(()=>e.run(feePolicy,()=>e.rate('1000000')),/fee/);assert.equal(e.signed(),1);assert(e.calls.every(c=>!('raw' in c.q)));
  const stop=new AbortController(),cancelled=await environment();await assert.rejects(()=>cancelled.run(feePolicy,()=>stop.abort(),stop.signal),/cancel/);assert.equal(cancelled.signed(),1);assert(cancelled.calls.every(c=>!('raw' in c.q)));
});
test('the Electrum estimate obeys the local floor and ceiling, with a local fallback when explicitly permitted',async()=>{
  const e=await environment();e.rate('3333');const r=await e.run({...feePolicy,min_sat_per_kvb:'3500'});assert.equal(r.effective_sat_per_kvb,'3500');
  const fallback=await environment();fallback.rate(null);assert.equal((await fallback.run()).effective_sat_per_kvb,'1000');
  const overflow=await environment();overflow.rate('1000001');await assert.rejects(()=>overflow.run(),/fee/);assert.equal(overflow.signed(),0);
});
test('risk window overrun during the pre-sign fee query prevents the external signer',async()=>{
  let overrun;const e=await environment('SELL','maker',()=>overrun());overrun=()=>e.clock('1800000003');
  await assert.rejects(()=>e.run(),/UTC|window|clock|reveal/);assert.equal(e.signed(),0);
});
