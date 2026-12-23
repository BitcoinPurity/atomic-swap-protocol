import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import { test,expect } from '@playwright/test';
import { createServer } from 'node:http';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { riskBranch,riskFixture } from '../helpers/reveal-risk.mjs';
import { readerConfig } from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixtures=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
const servers=[],endpoints=[],calls=[];
let fault='';
test.beforeAll(async()=>{
  for(const [index,c] of fixtures.entries()){
    const pair=[];
    for(const [i,name] of ['first','second'].entries()){
      const b=riskBranch(c.legs[name]);
      const server=createServer(async(req,res)=>{
        res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');
        if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
        let raw='';for await(const chunk of req)raw+=chunk;const q=JSON.parse(raw),v=recoveryIndex(wasm,b,c.context.now_utc,[],q);calls.push(q);
        if(fault==='position'&&index===0&&i===1&&q.op==='electrum_outpoint')v.result.funding.location.block_hash='aa'.repeat(32);
        if(fault==='tip'&&index===0&&i===1&&q.op==='tip')v.result.bestblockhash='ab'.repeat(32);
        res.setHeader('content-type','application/json');res.end(JSON.stringify(v));
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);pair.push(readerConfig(b,{endpoint:`http://127.0.0.1:${server.address().port}/v1/query`}));
    }
    endpoints.push(pair);
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test.beforeEach(()=>{fault='';calls.length=0;});
function args(index=0,mode='ok'){
  const c=fixtures[index],terms=c.context.accept.payload.settlement,actor=terms.initiator_party==='maker'?c.context.order.author_pubkey:c.context.take.author_pubkey;
  let key;for(let n=1;n<=40;n++){const bytes=new Uint8Array(32);bytes[31]=n;if(Buffer.from(secp256k1.getPublicKey(bytes,true)).toString('hex')===terms.second.redeem_pubkey){key=Buffer.from(bytes).toString('hex');break;}}
  return {configs:endpoints[index],context:c.context,risk:c.request,actor,key,mode,spend:{leg:'second',branch:'redeem',funding_txid:c.legs.second.request.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'}};
}
async function run({configs,context,risk,actor,key,mode,spend}){
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
  let now=context.now_utc,signed=0;const controller=new AbortController();
  const [a,b]=configs.map(config=>new BrowserChainBackend(config,wasm,undefined,()=>now));
  const sa=await a.getVerifiedSnapshot(),sb=await b.getVerifiedSnapshot();
  try{
    const record=await a.prepareSwapReveal(sa,b,sb,JSON.stringify(context),actor,JSON.stringify(risk),JSON.stringify(spend),{first:'2',second:'2'},async plan=>{
      signed++;
      if('secret_hex' in plan||'signed_tx_hex' in plan||plan.secret_exposure_authorized!==false||![plan,plan.risk,plan.risk.first,plan.risk.policy.second,plan.template].every(Object.isFrozen))throw Error('signer received unsafe preparation');
      if(mode==='expire')now='1800000003';if(mode==='rewind')now='1800000000';if(mode==='cancel')controller.abort();
      if(mode==='tip')await fetch('/test-reveal-tip');
      if(mode==='pending-cancel'){setTimeout(()=>controller.abort(),20);return new Promise(()=>{});}
      if(mode==='bad-signature')return '00';
      const q=mode==='changed-template'?{...spend,fee_sat:'999'}:spend;
      const built=mode==='changed-template'?JSON.parse(wasm.build_swap_spend(JSON.stringify(context),JSON.stringify(q))):plan.template;
      return JSON.parse(wasm.sign_swap_spend(JSON.stringify(context),JSON.stringify(q),built.unsigned_tx_hex,key)).signature_hex;
    },controller.signal);
    return {record,signed,frozen:[record,record.template,record.risk,record.risk.second,record.risk.policy.first].every(Object.isFrozen)};
  }catch(e){return {error:String(e),signed};}
}
test('Chrome cancellation interrupts a signer that never resolves',async({page})=>{
  await page.goto('/');const started=Date.now(),r=await page.evaluate(run,args(0,'pending-cancel'));expect(r.error).toMatch(/cancel|timed out/);expect(r.signed).toBe(1);expect(Date.now()-started).toBeLessThan(5000);
});
for(const [i,c] of fixtures.entries())test(`Chrome prepares secret-free second-leg redeem with owned dual scans ${c.context.order.payload.side}/${c.context.accept.payload.settlement.initiator_party}`,async({page})=>{
  await page.goto('/');const r=await page.evaluate(run,args(i));expect(r.error).toBeUndefined();expect(r.signed).toBe(1);expect(r.frozen).toBe(true);expect(r.record.format).toBe('purity-browser-reveal-signature-v1');expect(r.record.secret_exposure_authorized).toBe(false);expect(r.record.funds_authorized).toBe(false);expect(r.record.template.branch).toBe('redeem');expect(r.record.template.leg).toBe('second');expect(r.record).not.toHaveProperty('signed_tx_hex');expect(r.record).not.toHaveProperty('secret_hex');expect(calls.every(q=>['tip','electrum_positions','electrum_outpoint'].includes(q.op))).toBe(true);
});
for(const mode of ['expire','rewind','cancel','bad-signature','changed-template'])test(`Chrome refuses reveal preparation after ${mode}`,async({page})=>{
  await page.goto('/');const r=await page.evaluate(run,args(0,mode));expect(r.error).toBeTruthy();expect(r.signed).toBe(1);expect(r.record).toBeUndefined();expect(calls.every(q=>!('raw' in q))).toBe(true);
});
test('Chrome refuses a tip change while the external signer is pending',async({page})=>{
  await page.route('**/test-reveal-tip',async route=>{fault='tip';await route.fulfill({status:200,body:'ok'});});
  await page.goto('/');const r=await page.evaluate(run,args(0,'tip'));expect(r.error).toMatch(/tip|snapshot/);expect(r.signed).toBe(1);expect(r.record).toBeUndefined();
});
test('Chrome refuses an inconsistent Electrum confirmation before invoking the signer',async({page})=>{
  fault='position';await page.goto('/');const r=await page.evaluate(run,args());expect(r.error).toMatch(/invalid Electrum regtest position/);expect(r.signed).toBe(0);
});
test('Chrome refuses Participant and a first-leg redeem before invoking the signer',async({page})=>{
  await page.goto('/');for(const change of [q=>q.actor=fixtures[0].context.take.author_pubkey,q=>q.spend.leg='first']){const q=args();change(q);const r=await page.evaluate(run,q);expect(r.error).toBeTruthy();expect(r.signed).toBe(0);}
});
