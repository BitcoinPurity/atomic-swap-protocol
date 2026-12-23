import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {createServer} from 'node:http';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=[fundingReviewFixture(),fundingReviewFixture()];appendFundingModel(cases[1]);
let selected=cases[0];const servers=[],endpoints={};
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      res.setHeader('content-type','application/json');res.end(JSON.stringify(recoveryIndex(wasm,selected.legs[name],selected.now,[],JSON.parse(raw))));
    });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test('Browser native funding review verifies both local roles and isolated inputs, adding exact first HTLC proof for the second leg',async({page})=>{
  await page.goto('/');
  for(const [index,f] of cases.entries()){
    selected=f;const leg=index?'second':'first',{built,final,...request}=f.candidates[leg];
    const result=await page.evaluate(async({context,request,actor,configs,locator,height})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const a=await readers.first.getVerifiedSnapshot(),b=await readers.second.getVerifiedSnapshot();
      return await readers.first.assessSwapFunding(a,readers.second,b,JSON.stringify(context),JSON.stringify(request),actor,[locator],height);
    },{context:f.context,request,actor:f.actor(leg),configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(f.legs[name],{endpoint:endpoints[name]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]},height:index?'102':undefined});
    expect(result.txid).toBe(final.txid);expect(result.wtxid).toBe(final.wtxid);expect(result.leg).toBe(leg);expect(result.funds_authorized).toBe(false);expect(result.broadcast_authorized).toBe(false);expect(result.inputs).toHaveLength(1);
    if(index)expect(result.first_funding.txid).toBe(f.candidates.first.final.txid);else expect(result.first_funding).toBeNull();
  }
});
