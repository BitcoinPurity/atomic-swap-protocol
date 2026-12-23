import {test,expect} from '@playwright/test';
import * as funding from '../helpers/wallet-two-leg-ui.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {observeOwnedQueryBodies} from '../helpers/owned-query-bodies.mjs';
let service;
test.beforeAll(async()=>{service=await walletWatchServers();});
test.afterAll(async()=>service.close());
const observe=async page=>{await page.evaluate(async()=>{
 const {BrowserSwapJournal}=await import('/dist/journal.js'),withWriter=BrowserSwapJournal.prototype.withWriter;
 BrowserSwapJournal.prototype.withWriter=function(fn){return withWriter.call(this,writer=>{window.boundaryRead=()=>writer.read();return fn(writer);});};
 const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch;
 BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:async(status,actions)=>{const saved=await window.boundaryRead();window.boundaryObservation={status,causes:saved.snapshot.runtime.watch_pause_causes??[],state:saved.snapshot.state};return options.observe(status,actions);}});};
});};
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`model block boundary ${side}/${initiator} holds both original writers and resumes without funding authority`,async({page,context})=>{
 test.setTimeout(240000);
 const f=await funding.provisionTwoWalletUI(page,context,service,side,initiator,observe),pages=[f.firstPage,f.secondPage];
 const rounds=await funding.withWalletWatchBoundaryUI(pages,async()=>{
  expect(await Promise.all(pages.map(p=>p.evaluate(()=>window.coreHeld===true)))).toEqual([true,true]);
  const before=await Promise.all(pages.map(p=>p.evaluate(()=>window.boundaryObservation.status.round)));
  for(const chain of ['bitcoin','purity'])service.mineEmpty(chain);
  await page.waitForTimeout(1100);
  expect(await Promise.all(pages.map(p=>p.evaluate(()=>window.boundaryObservation.status.round)))).toEqual(before);
  return before;
 });
 for(const [i,p] of pages.entries()){
  await expect.poll(()=>p.evaluate(()=>window.coreHeld===false),{timeout:15000}).toBe(true);
  await expect.poll(()=>p.evaluate(()=>window.boundaryObservation.status.round),{timeout:15000}).not.toBe(rounds[i]);
  expect(await p.evaluate(()=>window.boundaryObservation)).toMatchObject({status:{paused:false,recovery_only:false,ready_sent:true,peer_ready:true},state:{funding_released:false,secret_exposure_possible:false,settled:false},causes:[]});
 }
 await expect(funding.withWalletWatchBoundaryUI(pages,()=>{throw Error('fixture mutation stopped');})).rejects.toThrow('fixture mutation stopped');
 for(const p of pages)await expect.poll(()=>p.evaluate(()=>window.coreHeld===false&&window.coreHoldRequested===false),{timeout:15000}).toBe(true);
 expect(service.fundingCalls).toHaveLength(0);
});
test('a funding confirmation during participant Electrum history lookup preserves isolation and the first funding obligation',async({page,context})=>{
 test.setTimeout(240000);
 const observers=new WeakMap();
 const f=await funding.provisionTwoWalletUI(page,context,service,'BUY','taker',async page=>{
  const endpoints=await page.evaluate(()=>{const settings=JSON.parse(localStorage.getItem('purity-trading-public-v1'));return [settings.bitcoin_chain,settings.purity_chain];});
  observers.set(page,await observeOwnedQueryBodies(page,endpoints,{currentDocument:true}));await observe(page);
 }),pages=[f.firstPage,f.secondPage],queries=observers.get(f.secondPage);
 const txid=await funding.prepareAndBroadcastUI(f.firstPage,f.parties.taker,f.parties.context,service),raw=service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast').at(-1).raw;
 for(const p of pages)await p.evaluate(()=>{window.coreHoldRequested=true;});
 await Promise.all(pages.map(p=>expect.poll(()=>p.evaluate(()=>window.coreHeld===true),{timeout:15000}).toBe(true)));
 service.mineEmpty(f.firstChain);
 let injected=0;
 try{
  await f.secondPage.route(f.configs[f.firstChain].endpoint,async route=>{
   const request=route.request();if(request.method()==='OPTIONS'){await route.continue();return;}
   const q=queries.postDataJSON(request);
   if(q.op==='electrum_script_history'&&injected===0){const response=await route.fetch({postData:queries.rawBody(request)});service.mineFunding(f.firstChain,raw,txid);injected++;await route.fulfill({response});}else await route.continue();
  });
  await f.secondPage.evaluate(()=>{window.coreHoldRequested=false;window.releaseCoreHold();});
  await expect.poll(()=>f.secondPage.evaluate(()=>window.boundaryObservation.status.recovery_only),{timeout:15000}).toBe(true);
  expect(injected).toBe(1);
  expect(await f.secondPage.evaluate(()=>window.boundaryObservation)).toMatchObject({status:{paused:true,recovery_only:true},state:{funding_released:false,secret_exposure_possible:false,settled:false},causes:expect.arrayContaining([expect.objectContaining({reason:'CHAIN_READ_FAILED',leg:'first'})])});
  await expect(f.secondPage.locator('#funding-prepare')).toBeDisabled();
  expect(await f.firstPage.evaluate(async()=>(await window.boundaryRead()).snapshot.state)).toMatchObject({funding_released:true,secret_exposure_possible:false,settled:false});
  expect(service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast')).toHaveLength(1);
 }finally{for(const p of pages)await p.evaluate(()=>{window.coreHoldRequested=false;window.releaseCoreHold?.();});}
});
