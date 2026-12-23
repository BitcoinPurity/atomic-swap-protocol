import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {runSettledInventoryUI} from '../helpers/wallet-inventory-ui.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
test('inventory signing reuse waits for the actual resolution request after six-second post-signing work',async({page,context},testInfo)=>{
 test.setTimeout(360000);let pair,lastProbe;
 await context.exposeBinding('inventoryDelayProgress',({page},probe)=>{if(pair&&page===pair.pages.maker)lastProbe=structuredClone(probe);});
 const onLoaded=async p=>p.evaluate(async()=>{
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch;window.inventoryDialogDelay={calls:0,started:false,completed:false,delay_ms:null};
  BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,resolveInventory:async request=>{
   const at=performance.now();const result=await actions.resolveInventory({...request,approveResolution:async(...args)=>{const probe=window.inventoryDialogDelay;probe.calls++;if(probe.calls===2){probe.started=true;await window.inventoryDelayProgress({...probe});const begin=performance.now();await new Promise(resolve=>setTimeout(resolve,6500));probe.completed=true;probe.delay_ms=Math.round(performance.now()-begin);await window.inventoryDelayProgress({...probe});}return request.approveResolution(...args);}});
   if(window.inventoryDialogDelay.calls===2)await window.inventoryDelayProgress({...window.inventoryDialogDelay,operation_returned:true,operation_ms:Math.round(performance.now()-at)});return result;
  }})});};
 });
 try{
  await runSettledInventoryUI(page,context,service,'SELL','maker',{onLoaded,prepared:f=>{pair=f;}});
  expect(lastProbe).toMatchObject({calls:2,started:true,completed:true,operation_returned:true});expect(lastProbe.delay_ms).toBeGreaterThanOrEqual(6500);expect(lastProbe.operation_ms).toBeLessThan(30000);
 }finally{
  if(pair){const publicResult=await pair.pages.maker.evaluate(()=>({inventory_remaining:document.getElementById('inventory-remaining').textContent,inventory_reserved:document.getElementById('inventory-reserved').textContent}));await testInfo.attach('inventory-approval-completion',{body:Buffer.from(JSON.stringify({delay:lastProbe??null,...publicResult})),contentType:'application/json'});}
 }
});

test('inventory negative review and later signing dialog wait for their actual request results',async({page,context},testInfo)=>{
 test.setTimeout(360000);let pair,lastProbe;
 await context.exposeBinding('inventoryNegativeProgress',({page},probe)=>{if(pair&&page===pair.pages.maker)lastProbe=structuredClone(probe);});
 const onLoaded=async p=>p.evaluate(async()=>{
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch;window.inventoryNegativeDelay={calls:0,started:false,completed:false,delay_ms:null,first_valid_started:false,first_valid_completed:false,first_valid_delay_ms:null};
  BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,resolveInventory:async request=>{
   const wrong=document.getElementById('inventory-resolution').value==='RefundConfirmed',at=performance.now();let firstValid=false;
   try{return await actions.resolveInventory({...request,approveSigning:async(...args)=>{const probe=window.inventoryNegativeDelay;if(wrong){probe.calls++;probe.started=true;await window.inventoryNegativeProgress({...probe});const begin=performance.now();await new Promise(resolve=>setTimeout(resolve,6500));probe.completed=true;probe.delay_ms=Math.round(performance.now()-begin);await window.inventoryNegativeProgress({...probe});}else if(!probe.first_valid_started){firstValid=true;probe.first_valid_started=true;await window.inventoryNegativeProgress({...probe});const begin=performance.now();await new Promise(resolve=>setTimeout(resolve,6500));probe.first_valid_completed=true;probe.first_valid_delay_ms=Math.round(performance.now()-begin);await window.inventoryNegativeProgress({...probe});}return request.approveSigning(...args);}});}
   finally{const probe=window.inventoryNegativeDelay;if(wrong)Object.assign(probe,{operation_returned:true,operation_ms:Math.round(performance.now()-at)});if(firstValid)Object.assign(probe,{first_valid_operation_returned:true,first_valid_operation_ms:Math.round(performance.now()-at)});if(wrong||firstValid)await window.inventoryNegativeProgress({...probe});}
  }})});};
 });
 try{
  await runSettledInventoryUI(page,context,service,'SELL','maker',{onLoaded,prepared:f=>{pair=f;}});
  expect(lastProbe).toMatchObject({calls:1,started:true,completed:true,operation_returned:true,first_valid_started:true,first_valid_completed:true,first_valid_operation_returned:true});expect(lastProbe.delay_ms).toBeGreaterThanOrEqual(6500);expect(lastProbe.first_valid_delay_ms).toBeGreaterThanOrEqual(6500);expect(lastProbe.operation_ms).toBeLessThan(30000);expect(lastProbe.first_valid_operation_ms).toBeLessThan(30000);
 }finally{
  if(pair){const publicResult=await pair.pages.maker.evaluate(()=>({inventory_remaining:document.getElementById('inventory-remaining').textContent,inventory_reserved:document.getElementById('inventory-reserved').textContent}));await testInfo.attach('inventory-negative-completion',{body:Buffer.from(JSON.stringify({delay:lastProbe??null,...publicResult})),contentType:'application/json'});}
 }
});
