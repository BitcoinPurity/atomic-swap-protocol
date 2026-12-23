import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {cancellationReviewFixture,cancellationHistoryInputs,forkCancellationHistory,cancellationElectrumEnvelope} from '../helpers/cancellation-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
let server,endpoint,source,calls=[],mode='',changed=false;
test.beforeAll(async()=>{
 server=createServer(async(req,res)=>{
  res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
  let raw='';for await(const part of req)raw+=part;const q=JSON.parse(raw);calls.push({q,origin:req.headers.origin,cookie:req.headers.cookie,authorization:req.headers.authorization,referer:req.headers.referer});
  const v=source(q);if(q.op==='electrum_transaction'){if(mode==='tip')changed=true;if(mode==='missing')v.result=null;}if(q.op==='tip'&&changed)v.result.bestblockhash='00'.repeat(32);
  res.setHeader('content-type','application/json');res.end(JSON.stringify(v));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));endpoint=`http://127.0.0.1:${server.address().port}/v1/query`;
});
test.afterAll(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
function input(f,extra={}){source=cancellationElectrumEnvelope(f.branch,f.now,f.request.candidate);calls=[];mode='';changed=false;return {f,config:readerConfig(f.branch,{endpoint,...extra}),location:{height:f.inclusion.height,block_hash:f.inclusion.report.transaction.location.block_hash}};}
test('Chrome reads exact confirmed cancellation across four maker roles through a replaceable CORS endpoint',async({page})=>{
 await page.goto('/');for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
  const data=input(await cancellationReviewFixture(side,initiator,side==='SELL'&&initiator==='maker'?20000:0));
  const result=await page.evaluate(async({f,config,location})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let borrowed,freed=false,counts={created:0,freed:0};
   const native={...w,BrowserCancellationReview:class extends w.BrowserCancellationReview{constructor(...a){super(...a);counts.created++;}free(){counts.freed++;super.free();}}};
   const reader=new BrowserChainBackend(config,native,undefined,()=>f.now),snapshot=await reader.getVerifiedSnapshot();
   const summary=await reader.withCancellationReview(snapshot,JSON.stringify(f.request),location,f.policy,(r,s)=>{borrowed=r;if(!Object.isFrozen(s)||!Object.isFrozen(s.policy.chain)||!Object.isFrozen(s.conflicting_inputs))throw Error('mutable summary');return s;});
   try{borrowed.summary(f.now);}catch{freed=true;}return {summary,counts,freed};
  },data);
  expect(result.counts).toEqual({created:1,freed:1});expect(result.freed).toBe(true);expect(result.summary.cancel_txid).toBe(data.f.request.candidate.txid);expect(result.summary.cancel_block).toBe(data.location.block_hash);
  for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(result.summary[flag]).toBe(false);
  expect(calls.filter(c=>c.q.op==='electrum_transaction')).toHaveLength(1);expect(calls.every(c=>['tip','electrum_positions','electrum_transaction'].includes(c.q.op)&&c.origin==='http://127.0.0.1:18080'&&!c.cookie&&!c.authorization&&!c.referer)).toBe(true);
 }
});
test('Chrome rejects changed tip missing inclusion expired scope or altered native permissions before consuming',async({page})=>{
 await page.goto('/');for(const selected of ['tip','missing','expiry','permissions']){
  const data=input(await cancellationReviewFixture());mode=selected;
  const result=await page.evaluate(async({f,config,location,selected})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let consumed=0,counts={created:0,freed:0};
   const native={...w,BrowserCancellationReview:class extends w.BrowserCancellationReview{constructor(...a){super(...a);counts.created++;if(selected==='expiry')f.now=String(BigInt(f.now)+31n);}summary(at){const s=JSON.parse(super.summary(at));if(selected==='permissions')s.inventory_release_authorized=true;return JSON.stringify(s);}free(){counts.freed++;super.free();}}};
   const reader=new BrowserChainBackend(config,native,undefined,()=>f.now),snapshot=await reader.getVerifiedSnapshot();let rejected=false;
   try{await reader.withCancellationReview(snapshot,JSON.stringify(f.request),location,f.policy,()=>consumed++);}catch{rejected=true;}return {rejected,consumed,counts};
  },{...data,selected});expect(result.rejected).toBe(true);expect(result.consumed).toBe(0);expect(result.counts.created).toBe(result.counts.freed);
 }
});
test('Chrome cancellation or timeout of a pending consumer frees the borrowed native handle',async({page})=>{
 await page.goto('/');for(const selected of ['abort','timeout']){
  const data=input(await cancellationReviewFixture(),{timeout_ms:1000});
  const result=await page.evaluate(async({f,config,location,selected})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let counts={created:0,freed:0},borrowed;
   const native={...w,BrowserCancellationReview:class extends w.BrowserCancellationReview{constructor(...a){super(...a);counts.created++;}free(){counts.freed++;super.free();}}};
   const reader=new BrowserChainBackend(config,native,undefined,()=>f.now),snapshot=await reader.getVerifiedSnapshot(),stop=new AbortController(),started=performance.now();let rejected=false,freed=false;
   try{await reader.withCancellationReview(snapshot,JSON.stringify(f.request),location,f.policy,r=>{borrowed=r;if(selected==='abort')stop.abort();return new Promise(()=>{});},stop.signal);}catch{rejected=true;}
   try{borrowed.summary(f.now);}catch{freed=true;}return {rejected,freed,counts,duration:performance.now()-started};
  },{...data,selected});expect(result.rejected).toBe(true);expect(result.freed).toBe(true);expect(result.counts).toEqual({created:1,freed:1});expect(result.duration).toBeLessThan(5000);
 }
});

test('Chrome backend verifies captured historical conflict paths before returning a read-only cancellation summary',async({page})=>{
 await page.goto('/');for(const uncertain of [false,true]){const f=await cancellationReviewFixture(),d=cancellationHistoryInputs(f),data=input(f);if(uncertain)d.history.observation_fault=true;
  const result=await page.evaluate(async({f,config,location,history})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let counts={created:0,freed:0},consumed=0,summary=null;const native={...w,BrowserCancellationReview:class extends w.BrowserCancellationReview{constructor(...a){super(...a);counts.created++;}free(){counts.freed++;super.free();}}};const reader=new BrowserChainBackend(config,native,undefined,()=>f.now),snapshot=await reader.getVerifiedSnapshot();let rejected=false;try{await reader.withCancellationReview(snapshot,JSON.stringify(f.request),location,f.policy,(_r,s)=>{consumed++;summary=s;},undefined,history);}catch{rejected=true;}return {rejected,consumed,counts,summary};},{...data,history:d.history});expect(result.counts).toEqual({created:1,freed:1});expect(result.rejected).toBe(uncertain);expect(result.consumed).toBe(uncertain?0:1);if(!uncertain){expect(result.summary.reorg_history).toBe('verified_supplied_recorded_paths');expect(result.summary.verified_reorg_floor).toBe('0');expect(result.summary.inventory_release_authorized).toBe(false);}}
});
test('cancellation cannot resolve inventory while a recorded tip is orphaned',async({page})=>{
 const f=await cancellationReviewFixture(),d=forkCancellationHistory(f,2);await page.goto('/');
 const result=await page.evaluate(async({f,d})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const outcomes=[];
  for(const allowance of ['0','2']){
   f.policy.recent_reorg_depth=allowance;
   f.policy.chain.max_recent_reorg_depth=allowance;
   const r=new w.BrowserCancellationReview(...[f.request,f.profile,f.evidence,f.inclusion,f.policy].map(JSON.stringify),f.now);
   let rejected=false;
   try{
    try{r.verify_recorded_history(JSON.stringify(d.history),JSON.stringify(d.proofs),f.now);}catch{rejected=true;}
    const summary=JSON.parse(r.summary(f.now));
    outcomes.push({rejected,history:summary.reorg_history,inventory:summary.inventory_release_authorized});
   }finally{r.free();}
  }
  return outcomes;
 },{f,d});
 expect(result).toEqual(Array.from({length:2},()=>({rejected:true,history:'caller_must_verify',inventory:false})));
});
