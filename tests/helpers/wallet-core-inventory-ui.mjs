import {expect} from '@playwright/test';

export async function waitCoreInventoryDialog(page,title){
 const ready=await page.evaluate(()=>Promise.race([coreReceiptAwait.dialogPromise,coreReceiptAwait.promise.then(()=>({dialog:false,errors:coreReceiptErrors}))]));
 expect(ready).toMatchObject({dialog:true});await expect(page.getByRole('dialog')).toContainText(title);
}

async function readInventory(page,party){
 return page.evaluate(async party=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);
  try{const ledger=JSON.parse((await wallet.getMakerState(party.parent_session_id)).ledger_json);return {ledger:{remaining_amount:ledger.remaining_amount,reserved_amount:ledger.reserved_amount,revision:ledger.revision},history:await wallet.getInventoryResolutionHistory(party.session.session_id),signatures:await wallet.getInventorySigningHistory(party.session.session_id),accept_id:JSON.parse((await wallet.getAccept(party.session.session_id)).accept_json).event_id};}finally{wallet.close();}
 },party);
}
export async function runCoreInventoryUI(page,party,terms,resolution='Settled',expectedOrderAmount='100000000',settingsRevocation=false){
 expect(['Settled','RefundConfirmed']).toContain(resolution);expect(typeof settingsRevocation).toBe('boolean');
 const expectedErrors=resolution==='RefundConfirmed'?[{name:'prepareRefund',message:'invalid browser refund review'}]:[];
 if(settingsRevocation){expect(resolution).toBe('RefundConfirmed');const cancelled={name:'prepareRefund',message:'Could not unlock the local wallet or the record has changed'},proof=await page.evaluate(()=>window.coreSettingsCancellation);expect(proof).toEqual({wallet_id:party.id,session_id:party.session.session_id,field:proof?.field,before:expectedErrors,after:[...expectedErrors,cancelled],completed:true});expect(['trading-relays','bitcoin-chain','purity-chain','bitcoin-profile','purity-profile']).toContain(proof.field);expectedErrors.push(cancelled);}
 expect(await page.evaluate(()=>coreReceiptErrors)).toEqual(expectedErrors);
 const before=await readInventory(page,party),remaining=resolution==='RefundConfirmed'?expectedOrderAmount:String(BigInt(expectedOrderAmount)-100000000n);expect(before.ledger.remaining_amount).toBe(expectedOrderAmount);expect(before.history).toHaveLength(0);expect(before.signatures).toHaveLength(0);await page.locator('#inventory-history-read').click();await expect(page.locator('#inventory-reserved')).toHaveText('100000000');
 await page.locator('#inventory-resolution').selectOption(resolution);for(const leg of ['first','second'])for(const [key,value] of Object.entries({min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'}))await page.locator('#inventory-'+leg+'-'+key).fill(value);
 for(const [key,value] of Object.entries({max_clock_uncertainty:'30',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'}))await page.locator('#inventory-'+key).fill(value);
 await page.evaluate(()=>{let resolve,dialogResolve;const promise=new Promise(r=>resolve=r),dialogPromise=new Promise(r=>dialogResolve=r);window.coreReceiptAwait={name:'resolveInventory',promise,resolve,dialogPromise,dialogResolve};});await page.locator('#inventory-resolve').click();await waitCoreInventoryDialog(page,'Signature of ownership of inventory');await page.evaluate(()=>{coreReceiptAwait.dialogPromise=new Promise(resolve=>coreReceiptAwait.dialogResolve=resolve);});await page.getByRole('button',{name:'Approve Signature of ownership of inventory',exact:true}).click();await waitCoreInventoryDialog(page,'Submission to stock terminal');await page.getByRole('button',{name:'Approve Submission to stock terminal',exact:true}).click();await page.evaluate(()=>coreReceiptAwait.promise);expect(await page.evaluate(()=>coreReceiptErrors)).toEqual(expectedErrors);await expect(page.locator('#inventory-status')).toContainText('has been submitted');await expect(page.locator('#inventory-reserved')).toHaveText('0');await expect(page.locator('#inventory-remaining')).toHaveText(remaining);await expect(page.locator('#inventory-history')).toContainText('completed');await expect(page.locator('#inventory-resolve')).toBeDisabled();
 const after=await readInventory(page,party);expect(after.history).toHaveLength(1);expect(after.history[0].body.resolution).toBe(resolution);expect(after.signatures).toHaveLength(1);expect(after.accept_id).toBe(before.accept_id);await expect(page.locator('#wallet-watch-status')).toContainText('isolated monitoring of the original contracts');
 return {before:before.ledger,after:after.ledger,history:after.history,signatures:after.signatures,accept_id_before:before.accept_id,accept_id_after:after.accept_id,watch_continued_in_isolation:true,cold_equal:false};
}
export async function verifyCoreInventoryColdUI(page,party,proof){
 const refundClockOffset=await page.evaluate(()=>globalThis.refundClockOffset??null);
 await page.addInitScript(()=>{window.inventoryColdQueries=[];window.inventoryColdPublishes=0;const fetcher=fetch,send=WebSocket.prototype.send;globalThis.fetch=function(url,init){if(typeof init?.body==='string'){const q=JSON.parse(init.body);if(q.op)inventoryColdQueries.push(q.op);}return fetcher.call(this,url,init);};WebSocket.prototype.send=function(raw){if(JSON.parse(raw)[0]==='EVENT')inventoryColdPublishes++;return send.call(this,raw);};});
 await page.reload();if(refundClockOffset!==null)await page.evaluate(offset=>{window.refundClockOffset=offset;},refundClockOffset);
 await page.evaluate(async({walletId,sessionId,parentId})=>{
  await import('/dist/local-wallet.js').then(({BrowserLocalWallet:W})=>{
   let active;
   const methods={getInventoryResolutionHistory:['history',sessionId],getInventorySigningHistory:['signatures',sessionId],getMakerState:['maker_state',parentId]};
   for(const [name,[field,id]]of Object.entries(methods)){
    const original=W.prototype[name];
    W.prototype[name]=async function(...args){
     const round=active;
     if(round){round.counts[field]++;if(this.id!==walletId||args.length!==1||args[0]!==id||(round.owner&&round.owner!==this))round.invalid=true;round.owner??=this;}
     try{const value=await original.apply(this,args);if(round&&active===round)round.values[field]=structuredClone(value);return value;}catch(error){if(round)round.invalid=true;throw error;}
    };
   }
   window.coreColdInventoryReads={
    arm(){active={counts:{history:0,signatures:0,maker_state:0},values:{},owner:null,invalid:false};},
    async finish(){
     const round=active;active=undefined;
     if(!round||round.invalid||!round.owner||Object.values(round.counts).some(n=>n!==1)||Object.keys(round.values).length!==3)throw new Error('cold inventory UI read incomplete or changed '+JSON.stringify({counts:round?.counts,completed_fields:Object.keys(round?.values??{}),invalid:round?.invalid,owner_present:!!round?.owner}));
     const {owner,values,counts}=round;round.owner=null;
     const accept=await owner.getAccept(sessionId),ledger=JSON.parse(values.maker_state.ledger_json);
     return {cold:{ledger:{remaining_amount:ledger.remaining_amount,reserved_amount:ledger.reserved_amount,revision:ledger.revision},history:values.history,signatures:values.signatures,accept_id:JSON.parse(accept.accept_json).event_id},counts:{...counts,accept:1}};
    }
   };
  });
 },{walletId:party.id,sessionId:party.session.session_id,parentId:party.parent_session_id});
 await page.locator('#wallet-id').selectOption(party.id);await page.getByLabel('Wallet unlock key').fill(party.unlock);await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await page.getByLabel('Local trade key record').selectOption(party.session.session_id);await page.evaluate(()=>coreColdInventoryReads.arm());await page.locator('#inventory-history-read').click();await expect(page.locator('#inventory-status')).toContainText('Authenticated');await expect(page.locator('#inventory-remaining')).toHaveText(proof.after.remaining_amount);await expect(page.locator('#inventory-reserved')).toHaveText('0');await expect(page.locator('#inventory-resolve')).toBeDisabled();await expect(page.locator('#wallet-watch-stop')).toBeDisabled();
 const {cold,counts}=await page.evaluate(()=>coreColdInventoryReads.finish());expect(cold).toEqual({ledger:proof.after,history:proof.history,signatures:proof.signatures,accept_id:proof.accept_id_after});const io=await page.evaluate(()=>({queries:inventoryColdQueries,publishes:inventoryColdPublishes}));expect(io).toEqual({queries:[],publishes:0});await page.getByRole('button',{name:'Lock wallet',exact:true}).click();return {...proof,cold_equal:true,cold_io:io,cold_ui_reads:counts};
}
