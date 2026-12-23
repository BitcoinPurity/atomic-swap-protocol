import {test,expect} from '@playwright/test';
import {signetInventoryFixture} from '../helpers/signet-inventory.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

test('Signet inventory exposes live review methods and no arbitrary digest signer',async({page})=>{
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();
    return {methods:['inventory_resolution_request','sign_inventory_resolution','prepare_inventory_resolution'].map(n=>typeof w.BrowserSignetIsolatedSettlementReview.prototype[n]),
      signer:Object.getOwnPropertyNames(w.BrowserSignetInventorySigner.prototype).sort()};
  });
  expect(result.methods).toEqual(['function','function','function']);
  expect(result.signer).toEqual(['__destroy_into_raw','constructor','free']);
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet restricted signer verifies maker ownership ${side}/${initiator}`,async({page})=>{
  const f=signetInventoryFixture(side,initiator);
  await loadTradingPage(page);
  const result=await page.evaluate(async f=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();
    const signer=new w.BrowserSignetInventorySigner(f.context,f.walletId,f.orderNonce,f.fillNonce,new Uint8Array(f.maker));
    signer.free();let rejected=0;
    for(const [parent,fill,seed] of [[f.fillNonce,f.fillNonce,f.maker],[f.orderNonce,f.takeNonce,f.maker],[f.orderNonce,f.fillNonce,f.taker]]){
      try {const unexpected=new w.BrowserSignetInventorySigner(f.context,f.walletId,parent,fill,new Uint8Array(seed));unexpected.free();}
      catch {rejected++;}
    }
    return rejected;
  },f);
  expect(result).toBe(3);
});
