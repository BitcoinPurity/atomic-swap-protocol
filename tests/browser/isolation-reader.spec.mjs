import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { recoveryIndex } from '../helpers/recovery-index.mjs';
import { createServer } from 'node:http';
import { opposite, now, branch } from '../helpers/isolation.mjs';
import { readerConfig, locatorFor } from '../helpers/isolation-reader.mjs';
import { hash, profileId } from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const branches=[branch('bitcoin',11,101,true),opposite],servers=[],endpoints=[],calls=[];
let broken=false;
test.beforeAll(async()=>{
  for(const [i,b] of branches.entries()) {
    const server=createServer(async(req,res)=>{
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      let raw='';for await(const chunk of req)raw+=chunk;
      const query=JSON.parse(raw),value=recoveryIndex(wasm,b,now,[],query);calls.push({i,query,cookie:req.headers.cookie,authorization:req.headers.authorization,referer:req.headers.referer,origin:req.headers.origin});
      if(broken&&i===1&&query.op==='electrum_coinbase')value.result.transaction.tx_hex=branches[0].transactions[0][0];
      res.setHeader('content-type','application/json');res.end(JSON.stringify(value));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints.push(`http://127.0.0.1:${server.address().port}/v1/query`);
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test('The browser combines two replaceable CORS Electrum gateways, exact ancestry and consumption and refuses bad opposite root',async({page})=>{
  await page.goto('/');
  const args={configs:branches.map((b,i)=>readerConfig(b,{endpoint:endpoints[i]})),locator:locatorFor(branches[0]),now};
  const result=await page.evaluate(async({configs,locator,now})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
    if(typeof BrowserChainBackend.prototype.getIsolatedInputEvidence!=='function')throw Error('combined reader missing');
    const [a,b]=configs.map(config=>new BrowserChainBackend(config,wasm,undefined,()=>now)),sa=await a.getVerifiedSnapshot(),sb=await b.getVerifiedSnapshot();
    const evidence=await a.getIsolatedInputEvidence(sa,b,sb,locator,{min_root_height:'0',min_root_depth:'2'});
    return {evidence,frozen:Object.isFrozen(evidence)&&Object.isFrozen(evidence.ancestry)&&Object.isFrozen(evidence.consumption)};
  },args);
  expect(result.evidence.ancestry.intended_profile).toBe(profileId(branches[0].profile));expect(result.evidence.ancestry.opposite_profile).toBe(profileId(branches[1].profile));
  expect(result.evidence.consumption.txid).toBe(args.locator.outpoint_txid);expect(result.evidence.consumption.creation_block_hash).toBe(hash(branches[0].headers[101]));
  expect(result.evidence.consumption.chain_status).toBe('no_confirmed_spend');expect(result.evidence.mempool_status).toBe('unknown');expect(result.evidence.funds_authorized).toBe(false);expect(result.frozen).toBe(true);
  expect(calls.every(c=>!c.cookie&&!c.authorization&&!c.referer&&c.origin==='http://127.0.0.1:18080')).toBe(true);
  expect(calls.some(c=>c.i===0&&c.query.op==='electrum_outpoint'&&c.query.txid===args.locator.outpoint_txid)).toBe(true);
  expect(calls.every(c=>['tip','electrum_positions','electrum_coinbase','electrum_outpoint'].includes(c.query.op))).toBe(true);
  broken=true;
  const refused=await page.evaluate(async({configs,locator,now})=>{
    const wasm=await import('/wasm/purity_wasm.js');const {BrowserChainBackend}=await import('/dist/chain-backend.js');
    const [a,b]=configs.map(config=>new BrowserChainBackend(config,wasm,undefined,()=>now)),sa=await a.getVerifiedSnapshot(),sb=await b.getVerifiedSnapshot();
    try{await a.getIsolatedInputEvidence(sa,b,sb,locator,{min_root_height:'0',min_root_depth:'2'});return false;}catch(error){return /invalid|isolat|ancestr/i.test(String(error));}
  },args);expect(refused).toBe(true);
});
