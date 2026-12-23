import {expect} from '@playwright/test';
export async function observeCoreReceiptActions(page){
 await page.evaluate(async()=>{
  const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),run=W.prototype.runSwapWatch;window.coreReceiptErrors=[];
  const show=HTMLDialogElement.prototype.showModal;HTMLDialogElement.prototype.showModal=function(...args){const value=show.apply(this,args);window.coreReceiptAwait?.dialogResolve({dialog:true});return value;};
  W.prototype.runSwapWatch=function(id,cfg,o){return run.call(this,id,cfg,{...o,observe:async(status,actions)=>o.observe(status,Object.fromEntries(Object.entries(actions).map(([name,fn])=>[name,async(...args)=>{try{return await fn(...args);}catch(error){coreReceiptErrors.push({name,message:String(error?.message??error)});throw error;}finally{if(window.coreReceiptAwait?.name===name)coreReceiptAwait.resolve();}}])))});};
 });
}
async function receiptStep(page,op,title,expected){
 const actions={'sign-private':'stageReceiptProposal','send-private':'sendReceiptProposal','receive-private':'receiveReceiptProposals','sign-public':'stagePublicReceiptSignature',publish:'stagePublicReceiptPublication','send-public':'sendPublicReceipt','receive-public':'receivePublicReceipts',pair:'reviewPublicReceiptPair'};
 await expect(page.locator('#receipt-'+op)).toBeEnabled();await page.evaluate(name=>{let resolve,dialogResolve;const promise=new Promise(r=>resolve=r),dialogPromise=new Promise(r=>dialogResolve=r);window.coreReceiptAwait={name,promise,resolve,dialogPromise,dialogResolve};},actions[op]);await page.locator('#receipt-'+op).click();if(title){expect(await page.evaluate(()=>Promise.race([coreReceiptAwait.dialogPromise,coreReceiptAwait.promise.then(()=>({dialog:false,errors:coreReceiptErrors}))]))).toMatchObject({dialog:true});await expect.poll(()=>page.evaluate(()=>({dialog:!!document.querySelector('dialog'),errors:coreReceiptErrors,status:document.getElementById('receipt-status').textContent}))).toMatchObject({dialog:true,errors:[]});await page.getByRole('button',{name:'Approve '+title,exact:true}).click();}await page.evaluate(()=>coreReceiptAwait.promise);expect(await page.evaluate(()=>coreReceiptErrors)).toEqual([]);await expect(page.locator('#receipt-status')).toContainText(expected);
}
export async function runCoreReceiptUI(pages,parties){
 const terms=parties.context.accept.payload.settlement;
 for(const p of Object.values(pages)){
  for(const leg of ['first','second'])for(const [key,value] of Object.entries({min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'}))await p.locator('#receipt-'+leg+'-'+key).fill(value);
  for(const [key,value] of Object.entries({max_clock_uncertainty:'30',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_recent_reorg_depth:'0',second_recent_reorg_depth:'0',lifetime_seconds:'300'}))await p.locator('#receipt-'+key).fill(value);
 }
 for(const p of Object.values(pages))await receiptStep(p,'sign-private','Sign private receipt proposal','Signed and saved');for(const p of Object.values(pages))await receiptStep(p,'send-private','Send private receipt proposal','reported receipt: 2 / 2');for(const p of Object.values(pages))await receiptStep(p,'receive-private',null,'Read counterparty receipt');
 for(const p of Object.values(pages))await receiptStep(p,'sign-public','Sign public receipt','Signed and saved');for(const p of Object.values(pages))await receiptStep(p,'publish','Authorize public receipt publication','Queueing independently authorized');for(const p of Object.values(pages))await receiptStep(p,'send-public','Send public receipt','reported receipt: 2 / 2');for(const p of Object.values(pages))await receiptStep(p,'receive-public',null,'Read counterparty receipt');
 const actors={};for(const [name,p] of Object.entries(pages)){
  await receiptStep(p,'pair',null,'Current dual-signature pair verified');const pair=JSON.parse(await p.locator('#receipt-pair-proof').textContent());const events=await p.evaluate(async party=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);try{const rows=await wallet.getReceiptSigningHistory(party.session.session_id);if(rows.length!==2||rows.some(r=>r.status!=='signed'))throw Error('exact owned receipt signatures missing');return {private_event:JSON.parse(rows.find(r=>r.kind==='private').event_json),public_event:JSON.parse(rows.find(r=>r.kind==='public').event_json)};}finally{wallet.close();}},parties[name]);actors[name]={...events,pair};
 }
 return {actors};
}
