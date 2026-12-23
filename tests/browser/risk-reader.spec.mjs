import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import { test,expect } from '@playwright/test';
import { createServer } from 'node:http';
import { riskBranch,riskFixture } from '../helpers/reveal-risk.mjs';
import { readerConfig } from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture=riskFixture(),servers=[],endpoints=[],calls=[];
const branches=['first','second'].map(name=>riskBranch(fixture.legs[name]));
let broken=false;
test.beforeAll(async()=>{
  for(const [i,b] of branches.entries()){
    const server=createServer(async(req,res)=>{
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      let raw='';for await(const chunk of req)raw+=chunk;
      const q=JSON.parse(raw),value=recoveryIndex(wasm,b,fixture.context.now_utc,[],q);calls.push({i,q,cookie:req.headers.cookie,authorization:req.headers.authorization,referer:req.headers.referer,origin:req.headers.origin});
      if(broken&&i===1&&q.op==='electrum_outpoint')value.result.funding.location.block_hash='aa'.repeat(32);
      res.setHeader('content-type','application/json');res.end(JSON.stringify(value));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints.push(`http://127.0.0.1:${server.address().port}/v1/query`);
  }
});
test.afterAll(async()=>{for(const s of servers)await new Promise(resolve=>s.close(resolve));});
test('Chrome binds two CORS funding scans to declared risk without authorizing funds and rejects inconsistent positions',async({page})=>{
  await page.goto('/');
  const args={configs:branches.map((b,i)=>readerConfig(b,{endpoint:endpoints[i]})),context:fixture.context,request:fixture.request};
  const read=async({configs,context,request})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
    const [a,b]=configs.map(config=>new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc));
    const sa=await a.getVerifiedSnapshot(),sb=await b.getVerifiedSnapshot();
    const result=await a.assessSwapReveal(sa,b,sb,JSON.stringify(context),JSON.stringify(request),{first:'2',second:'2'});
    return {result,frozen:[result,result.first,result.second,result.policy,result.policy.first,result.policy.second].every(Object.isFrozen)};
  };
  const r=await page.evaluate(read,args);
  expect(r.result.trade_id).toBe(fixture.context.accept.payload.settlement.trade_id);expect(r.result.first.funding_txid).toBe(fixture.legs.first.request.txid);expect(r.result.second.funding_txid).toBe(fixture.legs.second.request.txid);
  expect(r.result.funds_authorized).toBe(false);expect(r.result.secret_exposure_authorized).toBe(false);expect(r.result.utxo_status).toBe('unknown');expect(r.frozen).toBe(true);
  expect(calls.every(c=>!c.cookie&&!c.authorization&&!c.referer&&c.origin==='http://127.0.0.1:18080')).toBe(true);
  broken=true;await expect(page.evaluate(read,args)).rejects.toThrow(/invalid Electrum regtest position/);
});
