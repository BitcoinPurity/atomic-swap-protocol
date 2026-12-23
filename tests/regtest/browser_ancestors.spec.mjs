import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
test('Chrome reads the exact Core ancestor package at one owned tip without authority',async({page})=>{
 const input=JSON.parse(readFileSync(process.env.PURITY_LIVE_ANCESTOR_FIXTURE));
 await page.goto('/');
 const result=await page.evaluate(async input=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
  const reader=new BrowserChainBackend(input.config,w),snapshot=await reader.getVerifiedSnapshot(),hints=[];
  for(const txid of input.txids){const h=await reader.getMempoolAncestorHint(snapshot,txid);if(!Object.isFrozen(h))throw Error('mutable hint');hints.push(h);}
  return hints;
 },input);
 expect(result).toEqual(input.expected);expect(result.map(r=>r.ancestor_count)).toEqual(['1','2']);
 for(const hint of result){expect(hint.funds_authorized).toBe(false);expect(hint.broadcast_authorized).toBe(false);}
 await test.info().attach('ancestor-data-summary',{body:JSON.stringify({observations:result.map(h=>({chain:input.chain,txid:h.txid,count:h.ancestor_count,base_fee:h.base_fee_sat,total_fee:h.ancestor_fee_sat,base_size:h.base_vsize,total_size:h.ancestor_vsize,funds_authorized:false,broadcast_authorized:false}))}),contentType:'application/json'});
});
