import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installSpentInputs} from '../helpers/signet-spent-inputs.mjs';
import {readFileSync} from 'node:fs';
test('Reader exposes a scoped Native input ownership transfer',async({page})=>{
 await loadTradingPage(page);expect(await page.evaluate(async()=>typeof (await import('/dist/signet-reader.js')).BrowserSignetReader.prototype.withInputIsolation)).toBe('function');
});
test('wallet input isolation requires Native ownership and never falls back to legacy JSON',async({page})=>{
 await installSpentInputs(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,{...h.w,BrowserSignetFundingIsolationReview:undefined});try{return await h.wallet.reviewSwapFundingIsolation(h.trade,h.readers,h.spentPolicy).then(()=>false,()=>true);}finally{h.inputAccess.close();}});expect(r).toBe(true);
});
test('Reader Native ownership lifecycle runs in the browser without exposing a raw handle',async({page})=>{
 await page.route('**/test-input-transfer.mjs',route=>route.fulfill({contentType:'application/javascript',body:readFileSync('tests/helpers/signet-input-transfer.mjs','utf8')}));
 await loadTradingPage(page);
 const result=await page.evaluate(async()=>{
  const {BrowserSignetReader}=await import('/dist/signet-reader.js'),{inputTransferFixture}=await import('/test-input-transfer.mjs'),f=inputTransferFixture(BrowserSignetReader);
  try{
   const a=await f.readers.purity.getVerifiedSnapshot(),b=await f.readers.bitcoin.getVerifiedSnapshot(),run=consume=>f.readers.purity.withInputIsolation(a,f.readers.bitcoin,b,f.locator,f.policy,consume);
   let late;const receiver=new f.Review();await run((transfer,summary)=>{late=transfer;if(!Object.isFrozen(summary.proof))throw Error('unfrozen proof');transfer(receiver);});
   let denied=false;try{late(receiver);}catch{denied=true;}
   await run(()=>{});receiver.free();return {moved:f.owners[0].moved,freed:f.owners.map(o=>o.freed),denied};
  }finally{f.readers.bitcoin.close();f.readers.purity.close();}
 });expect(result).toEqual({moved:true,freed:[0,1],denied:true});
});
test('wallet rejects altered Native results and frees each scoped receiver',async({page})=>{
 await installSpentInputs(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,before=await h.inputAccess.digest(),out=[];try{for(const bad of ['id','binding','coverage','expiry','flags','policy','extra']){h.inputMode.nativeBad=bad;out.push(await h.wallet.reviewSwapFundingIsolation(h.trade,h.readers,h.spentPolicy).then(()=>false,()=>true));}return {out,unchanged:before===await h.inputAccess.digest(),freed:h.inputOwners.map(o=>o.freed)};}finally{h.inputAccess.close();}});expect(r).toEqual({out:Array(7).fill(true),unchanged:true,freed:Array(7).fill(1)});
});
test('actual Native receiver rejects modeled chain provenance without releasing wallet permissions',async({page})=>{
 await installSpentInputs(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.w);const before=await h.inputAccess.digest();try{return {rejected:await h.wallet.reviewSwapFundingIsolation(h.trade,h.readers,h.spentPolicy).then(()=>false,()=>true),unchanged:before===await h.inputAccess.digest()};}finally{h.inputAccess.close();}});expect(r).toEqual({rejected:true,unchanged:true});
});
test('wallet never substitutes legacy input JSON for a missing ownership Reader',async({page})=>{
 await installSpentInputs(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,chain=h.watch.ownership[h.watch.ownership.local_leg].chain;delete h.readers[chain].withInputIsolation;try{return {rejected:await h.wallet.reviewSwapFundingIsolation(h.trade,h.readers,h.spentPolicy).then(()=>false,()=>true),legacyCalls:h.inputCalls.length,receivers:h.inputOwners.length};}finally{h.inputAccess.close();}});expect(r).toEqual({rejected:true,legacyCalls:0,receivers:0});
});
