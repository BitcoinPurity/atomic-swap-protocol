import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installWalletInventory} from '../helpers/signet-wallet-inventory.mjs';
import {attachSpentInputAccess} from '../helpers/signet-spent-inputs.mjs';
import {installSignetFundingUI} from '../helpers/signet-funding-ui.mjs';
test('Signet wallet provides protected inventory resolution and historical reads',async({page})=>{
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{const {BrowserSignetWallet:W}=await import('/dist/signet-wallet-vault.js');return ['resolveSwapInventory','getSwapInventoryResolution'].map(n=>typeof W.prototype[n]);});
  expect(result).toEqual(['function','function']);
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`inventory ${side}/${initiator} retains strict intent ordering and cold final history`,async({page})=>{
 await installWalletInventory(page,{side,initiator});
 const r=await page.evaluate(async({side,initiator})=>{const h=window.settlementHarness,add=IDBObjectStore.prototype.add,transaction=IDBDatabase.prototype.transaction,tracked=new WeakSet();let committed=0,strict=false;h.mode.branch=side==='BUY'?'refund':'redeem';
 IDBDatabase.prototype.transaction=function(...args){const tx=transaction.apply(this,args);tx.addEventListener('complete',()=>{if(tracked.has(tx))committed++;});return tx;};
 IDBObjectStore.prototype.add=function(value,key){const q=add.call(this,value,key);if(typeof key==='string'&&key.startsWith('signet-inventory/')){strict=this.transaction.durability==='strict';tracked.add(this.transaction);}return q;};
 h.inventory.beforeSign=()=>{if(committed!==1)throw Error('signature occurred before durable intent');};
 try{const result=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true),id=h.wallet.id;
  h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.inventoryProvider);
  const history=await h.wallet.getSwapInventoryResolution(h.trade),ledger=await h.wallet.getMakerLedger('a1'.repeat(32)),pause=await h.wallet.getSwapTermination(h.trade),before=await h.inputAccess.digest();
  const duplicate=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true).then(()=>false,()=>true);
  return {result,history,ledger,pause,strict,duplicate,unchanged:before===await h.inputAccess.digest(),resources:h.isoResources,owners:h.inventory.owners};
 }finally{IDBObjectStore.prototype.add=add;IDBDatabase.prototype.transaction=transaction;h.inputAccess.close();}}, {side,initiator});
 expect(r.strict&&r.duplicate&&r.unchanged).toBe(true);expect(r.history).toEqual(r.result);expect(r.result.status).toBe('completed');
 const l=JSON.parse(r.ledger.ledger_json);expect(l.reserved_amount).toBe('0');expect(l.remaining_amount).toBe(side==='BUY'?'100000000':'0');
 expect(r.pause.paused).toBe(true);expect(r.pause.local_abort).toBeNull();expect(r.pause.peer_controls).toEqual([]);expect(r.result.receipt_authorized).toBe(false);
 for(const state of r.owners)expect(state.freed).toBe(1);
});
for(const phase of ['signature','commit'])test(`declining inventory ${phase} preserves exactly the pending decision and reservation`,async({page})=>{
 await installWalletInventory(page);const r=await page.evaluate(async phase=>{const h=window.settlementHarness,before=await h.inputAccess.digest();try{
  const rejected=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>phase!=='signature',()=>false).then(()=>false,()=>true);
  const row=await h.wallet.getSwapInventoryResolution(h.trade),ledger=await h.wallet.getMakerLedger('a1'.repeat(32));
  const blocked=phase==='commit'?await h.wallet.stageSwapReady(h.trade,h.readers,'300').then(()=>false,()=>true):null;
  return {rejected,row,ledger,blocked,unchanged:before===await h.inputAccess.digest(),signs:h.inventory.signs,owners:h.inventory.owners};
 }finally{h.inputAccess.close();}},phase);
 expect(r.rejected).toBe(true);expect(JSON.parse(r.ledger.ledger_json).reserved_amount).toBe('100000000');
 if(phase==='signature'){expect(r.row).toBeNull();expect(r.unchanged).toBe(true);expect(r.signs).toBe(0);}
 else {expect(r.row.status).toBe('signed');expect(r.blocked).toBe(true);expect(r.ledger.pending_resolution_trade_id).toBe(r.row.trade_id);expect(r.signs).toBe(1);}
 expect(r.owners).toEqual([{freed:1}]);
});
for(const phase of ['initial-intent','signer','final-transaction'])test(`inventory failure at ${phase} cannot release or lose its original reservation`,async({page})=>{
 await installWalletInventory(page);const r=await page.evaluate(async phase=>{const h=window.settlementHarness,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
 const hit={n:0};if(phase==='signer')h.inventory.beforeSign=()=>{hit.n++;throw Error('injected signer failure');};
 IDBObjectStore.prototype.add=function(value,key){if(phase==='initial-intent'&&String(key).startsWith('signet-inventory/')){hit.n++;throw Error('injected initial transaction');}return add.call(this,value,key);};
 IDBObjectStore.prototype.put=function(value,key){if(phase==='final-transaction'&&String(key).startsWith('signet-ledger/')){hit.n++;throw Error('injected final transaction');}return put.call(this,value,key);};
 let rejected;try{rejected=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true).then(()=>false,()=>true);}
 finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}
 try{return {rejected,hit:hit.n,row:await h.wallet.getSwapInventoryResolution(h.trade),ledger:await h.wallet.getMakerLedger('a1'.repeat(32)),owners:h.inventory.owners};}
 finally{h.inputAccess.close();}},phase);
 expect(r.rejected).toBe(true);expect(r.hit).toBe(1);expect(JSON.parse(r.ledger.ledger_json).reserved_amount).toBe('100000000');
 if(phase==='initial-intent')expect(r.row).toBeNull();else expect(r.row.status).toBe(phase==='signer'?'signing_prepared':'resolution_prepared');
 expect(r.owners).toEqual([{freed:1}]);
});
for(const phase of ['signature','commit'])test(`whole journal change during ${phase} approval invalidates inventory authorization`,async({page})=>{
 await installWalletInventory(page);const r=await page.evaluate(async phase=>{const h=window.settlementHarness,mutate=()=>h.inputAccess.write('private-note/'+h.wallet.id+'/'+'01'.repeat(32),{changed:true});try{
  const rejected=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',async()=>{if(phase==='signature')await mutate();return true;},async()=>{if(phase==='commit')await mutate();return true;}).then(()=>false,()=>true);
  return {rejected,row:await h.wallet.getSwapInventoryResolution(h.trade),ledger:await h.wallet.getMakerLedger('a1'.repeat(32)),signs:h.inventory.signs,owners:h.inventory.owners};
 }finally{h.inputAccess.close();}},phase);
 expect(r.rejected).toBe(true);expect(JSON.parse(r.ledger.ledger_json).reserved_amount).toBe('100000000');
 if(phase==='signature'){expect(r.row).toBeNull();expect(r.signs).toBe(0);}else{expect(r.row.status).toBe('signed');expect(r.signs).toBe(1);}
 expect(r.owners).toEqual([{freed:1}]);
});
test('inventory cancellation and wall-clock expiry after the first signature retain signed history',async({page})=>{
 await installWalletInventory(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness,now=Date.now;let rejected;try{
  rejected=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>{Date.now=()=>now()+30000;return true;}).then(()=>false,()=>true);
 }finally{Date.now=now;}
 try{return {rejected,row:await h.wallet.getSwapInventoryResolution(h.trade),ledger:await h.wallet.getMakerLedger('a1'.repeat(32))};}finally{h.inputAccess.close();}});
 expect(r.rejected).toBe(true);expect(r.row.status).toBe('signed');expect(JSON.parse(r.ledger.ledger_json).reserved_amount).toBe('100000000');
});
test('read-only isolated recovery retains completed inventory and refuses a new decision',async({page,browser})=>{
 await installWalletInventory(page);const source=await page.evaluate(async()=>{const h=window.settlementHarness;try{const result=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true);return {result,packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),trade:h.trade};}finally{h.inputAccess.close();}});
 const context=await browser.newContext();try{const target=await context.newPage();await installWalletInventory(target);await target.evaluate(async source=>{const h=window.settlementHarness;h.inputAccess.close();h.wallet.close();for(const wallet of Object.values(h.wallets))wallet.close();await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase('purity-signet-wallet-v1');q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('fixture DB still open'));});h.unlock=new Uint8Array(32).fill(63);h.wallet=await h.W.restoreRecoveryBackup(source.packet,new Uint8Array(32).fill(53),h.unlock,h.inventoryProvider);},source);await attachSpentInputAccess(target);
 const r=await target.evaluate(async source=>{const h=window.settlementHarness,before=await h.inputAccess.digest();try{return {history:await h.wallet.getSwapInventoryResolution(source.trade),rejected:await h.wallet.resolveSwapInventory(source.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true).then(()=>false,e=>/read-only recovery/.test(String(e))),unchanged:before===await h.inputAccess.digest()};}finally{h.inputAccess.close();h.wallet.close();}},source);
 expect(r.rejected&&r.unchanged).toBe(true);expect(r.history).toEqual(source.result);
 }finally{await context.close();}
});
for(const status of ['signing_prepared','signed','resolution_prepared'])test(`isolated recovery preserves ${status} without releasing or retrying`,async({page,browser})=>{
 await installWalletInventory(page);const source=await page.evaluate(async status=>{const h=window.settlementHarness,put=IDBObjectStore.prototype.put;
 if(status==='signing_prepared')h.inventory.beforeSign=()=>{throw Error('fixture signing outcome unknown');};
 IDBObjectStore.prototype.put=function(value,key){if(status==='resolution_prepared'&&String(key).startsWith('signet-ledger/'))throw Error('fixture final transaction');return put.call(this,value,key);};
 let rejected;try{rejected=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>status!=='signed').then(()=>false,()=>true);}
 finally{IDBObjectStore.prototype.put=put;}
 try{return {rejected,row:await h.wallet.getSwapInventoryResolution(h.trade),packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),trade:h.trade};}finally{h.inputAccess.close();}},status);
 expect(source.rejected).toBe(true);expect(source.row.status).toBe(status);
 const context=await browser.newContext();try{const target=await context.newPage();await installWalletInventory(target);await target.evaluate(async source=>{const h=window.settlementHarness;h.inputAccess.close();h.wallet.close();for(const wallet of Object.values(h.wallets))wallet.close();await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase('purity-signet-wallet-v1');q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('fixture DB still open'));});h.unlock=new Uint8Array(32).fill(63);h.wallet=await h.W.restoreRecoveryBackup(source.packet,new Uint8Array(32).fill(53),h.unlock,h.inventoryProvider);},source);await attachSpentInputAccess(target);
 const result=await target.evaluate(async source=>{const h=window.settlementHarness,before=await h.inputAccess.digest();try{return {row:await h.wallet.getSwapInventoryResolution(source.trade),ledger:await h.wallet.getMakerLedger('a1'.repeat(32)),pause:await h.wallet.getSwapTermination(source.trade),blocked:await h.wallet.resolveSwapInventory(source.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true,()=>true).then(()=>false,()=>true),unchanged:before===await h.inputAccess.digest(),signs:h.inventory.signs};}finally{h.inputAccess.close();h.wallet.close();}},source);
 expect(result.row).toEqual(source.row);expect(result.blocked&&result.unchanged).toBe(true);expect(result.pause.paused).toBe(true);expect(JSON.parse(result.ledger.ledger_json).reserved_amount).toBe('100000000');expect(result.signs).toBe(0);
 }finally{await context.close();}
});
test('protected Signet inventory independently approves signing and atomic completion',async({page})=>{
 await installWalletInventory(page);
 const r=await page.evaluate(async()=>{const h=window.settlementHarness,approvals=[];try{
  const result=await h.wallet.resolveSwapInventory(h.trade,h.readers,h.policy,h.isolationPolicy,'1',r=>{approvals.push(r.operation);return true;},r=>{approvals.push(r.operation);return true;});
  return {result,approvals,history:await h.wallet.getSwapInventoryResolution(h.trade),ledger:await h.wallet.getMakerLedger('a1'.repeat(32)),resources:h.isoResources,signer:h.inventory.owners};
 }finally{h.inputAccess.close();}});
 expect(r.approvals).toEqual(['SIGN_SIGNET_INVENTORY','RESOLVE_SIGNET_INVENTORY']);expect(r.result.status).toBe('completed');expect(r.history).toEqual(r.result);
 expect(JSON.parse(r.ledger.ledger_json).reserved_amount).toBe('0');expect(r.ledger.completed_resolutions).toBe(1);expect(r.signer).toEqual([{freed:1}]);
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`unfunded ${side}/${initiator} maker abort releases its reservation only after the local funding cutoff`,async({page})=>{
 await installSignetFundingUI(page,{side,initiator,party:'maker',ready:false});
 const r=await page.evaluate(async()=>{const h=window.fundingHarness,maker=h.wallets.maker,real=Date.now;
  const leg=h.watch.ownership.local_leg,cutoff=Number(h.contexts.maker.accept.payload.settlement.deadlines[leg+'_funding_utc']);
  await maker.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);
  const early=await maker.resolveUnfundedSwapInventory(h.trade,()=>true,()=>true).then(()=>null,e=>String(e));
  const offset=(cutoff+1)*1000-real();Date.now=()=>real()+offset;
  try{const operations=[],approve=r=>{operations.push([r.operation,Object.isFrozen(r),r.inventory_release_authorized]);return true;};
   const result=await maker.resolveUnfundedSwapInventory(h.trade,approve,approve),id=maker.id;maker.close();
   const cold=await h.W.open(id,h.unlock,h.w);
   try{return {early,result,operations,history:await cold.getSwapInventoryResolution(h.trade),ledger:await cold.getMakerLedger('a1'.repeat(32)),
    duplicate:await cold.resolveUnfundedSwapInventory(h.trade,()=>true,()=>true).then(()=>false,()=>true)};}finally{cold.close();}
  }finally{Date.now=real;}
 });
 expect(r.early).toBe('invalid Native Signet inventory resolution');
 expect(r.operations).toEqual([['SIGN_SIGNET_INVENTORY',true,false],['RESOLVE_SIGNET_INVENTORY',true,false]]);
 expect(r.result.status).toBe('completed');expect(r.history).toEqual(r.result);expect(r.duplicate).toBe(true);
 const record=JSON.parse(r.result.record_json);expect(record.body.resolution).toBe('UnreleasedAborted');expect(record.body.review.local_funding).toBe('never_signed');
 const l=JSON.parse(r.ledger.ledger_json);expect(l.reserved_amount).toBe('0');expect(l.remaining_amount).toBe('100000000');
});
test('a maker whose own leg was signed cannot release its reservation as unfunded',async({page})=>{
 await installSignetFundingUI(page,{side:'SELL',initiator:'maker',party:'taker',ready:true});
 const r=await page.evaluate(async()=>{const h=window.fundingHarness,maker=h.wallets.maker,real=Date.now;
  const cutoff=Number(h.contexts.maker.accept.payload.settlement.deadlines.first_funding_utc);
  await maker.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);
  const offset=(cutoff+1)*1000-real();Date.now=()=>real()+offset;let prompts=0;
  try{return {error:await maker.resolveUnfundedSwapInventory(h.trade,()=>{prompts++;return true;},()=>{prompts++;return true;}).then(()=>null,e=>String(e)),prompts,
   reserved:JSON.parse((await maker.getMakerLedger('a1'.repeat(32))).ledger_json).reserved_amount};}finally{Date.now=real;}
 });
 expect(r.error).toMatch(/never signed/);expect(r.prompts).toBe(0);expect(r.reserved).toBe('100000000');
});
