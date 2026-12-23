import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {workspaceOrderSource,openWorkspaceOrderTarget} from '../helpers/workspace-order-migration.mjs';

test('maker all-source proof retains an independently signed CANCEL with unchanged SDK even below the target order revision',async({page,browser})=>{
 test.setTimeout(300000);
 const data=await workspaceOrderSource(page,false,'SELL','maker',{includeArchive:true});
 let firstContext,middleContext,rootContext,probe,primary;
 try{
  firstContext=await browser.newContext();const first=await firstContext.newPage();await openWorkspaceOrderTarget(first,data);
  let generation=await first.evaluate(async()=>{const t=workspaceOrder;await t.h.migrateOrderGroup(t.data.parent,t.data.order,t.w,t.opts);return {packet:await t.h.exportBundle(t.w),source:t.h.id};});
  await firstContext.close();firstContext=undefined;
  middleContext=await browser.newContext();const middle=await middleContext.newPage();await loadTradingPage(middle);
  generation=await middle.evaluate(async({data,generation})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),h=await L.import(data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),generation.packet,w);try{await h.migrateOrderGroup(generation.source,data.parent,data.order,{clock:()=>data.now,approve:()=>true});return {packet:await h.exportBundle(),source:h.id};}finally{h.close();}},{data,generation});
  await middleContext.close();middleContext=undefined;
  rootContext=await browser.newContext();const root=await rootContext.newPage();await loadTradingPage(root);
  const base=await root.evaluate(async({data,generation})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js');
   const h=await m.BrowserWalletRecoveryLineage.import(data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),generation.packet,w),r=await h.migrateOrderGroup(generation.source,data.parent,data.order,{clock:()=>data.now,approve:()=>true});
   const db=await new Promise((res,rej)=>{const q=indexedDB.open('purity-swap-browser-v1',1);q.onsuccess=()=>res(q.result);q.onerror=rej;});let revision;try{revision=await new Promise((res,rej)=>{const q=db.transaction('journals').objectStore('journals').get('wallet-order:'+JSON.parse(data.packet).wallet_id+'/'+data.parent+'/'+data.order);q.onsuccess=()=>res(q.result.revision);q.onerror=rej;});}finally{db.close();}
   window.orderForkRoot={w,m,h,data,source:h.id};return {packet:await h.exportBundle(),source:h.id,status:r.report.status,revision};
  },{data,generation});
  expect(base.status).toBe('completed');expect(base.revision).toBe('2');
  probe=await browser.newContext();let p=await probe.newPage();await loadTradingPage(p);
  const positive=await p.evaluate(async({data,base})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),h=await L.import(data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),base.packet,w);try{return (await h.reviewOrderGroup(base.source,data.parent,data.order,{clock:()=>data.now})).status;}finally{h.close();}},{data,base});
  expect(positive).toBe('completed');await probe.close();probe=undefined;
  const control=await page.evaluate(async data=>{
   const t=makerAccept,m=await import('/dist/local-wallet.js'),{BrowserMakerOrderJournal:M}=await import('/dist/order-journal.js'),backup=new Uint8Array(32).fill(86),unlock=new Uint8Array(32).fill(71),wallet=await m.BrowserLocalWallet.open(t.maker.id,data.settings,unlock,t.w);
   const db=await new Promise((res,rej)=>{const q=indexedDB.open('purity-swap-browser-v1',1);q.onsuccess=()=>res(q.result);q.onerror=rej;}),read=()=>new Promise((res,rej)=>{const tx=db.transaction('journals'),k=tx.objectStore('journals').getAllKeys(),v=tx.objectStore('journals').getAll();tx.oncomplete=()=>res(k.result.map((key,i)=>({key,value:v.result[i]})));tx.onabort=rej;});
   let archive,workspace;try{
    const before=(await read()).filter(r=>/^[0-9a-f]{64}$/.test(r.key)),cancel=await wallet.createOrderControl(data.parent,'CANCEL','USER_CANCEL','120',{approve:()=>true,clock:()=>data.now,monotonic:()=>1}),state=await wallet.getMakerState(data.parent),key=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']),order=await M.openWalletProjection(wallet.id,data.parent,state.ledger_json,key,t.w,{clock:()=>data.now,check:()=>{}});order.close();
    const rows=await read(),after=rows.filter(r=>/^[0-9a-f]{64}$/.test(r.key)),projection=rows.find(r=>r.key.startsWith('wallet-order:')).value,archiveId=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data.archive)))].map(n=>n.toString(16).padStart(2,'0')).join('');
    archive=await m.BrowserWalletRecoveryArchive.open(archiveId,data.settings,backup,unlock,t.w);workspace=await m.BrowserWalletRecoveryWorkspace.import(data.settings,backup,unlock,data.packet,t.w);
    return {workspace:await archive.exportWorkspace(),prior:await workspace.exportBundle(t.w),sdkSame:JSON.stringify(before)===JSON.stringify(after),type:JSON.parse(cancel.event_json).message_type,closed:JSON.parse(state.ledger_json).closed,native:t.w.validate_browser_order_ledger(state.ledger_json,data.now)===state.ledger_json,revision:projection.revision};
   }finally{archive?.close();workspace?.close();wallet.close();db.close();backup.fill(0);unlock.fill(0);}
  },data);
  expect(control).toMatchObject({sdkSame:true,type:'CANCEL',closed:true,native:true,revision:'1'});
  expect(BigInt(base.revision)).toBeGreaterThan(BigInt(control.revision));
  const results=[];
  for(const mode of ['workspace','prior']){
   const mixed=await root.evaluate(async({mode,control})=>{
    const t=orderForkRoot;if(mode==='workspace'){const h=await t.m.BrowserWalletRecoveryWorkspace.import(t.data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),control.workspace,t.w);t.extra=h.id;h.close();}
    else{const db=await new Promise((res,rej)=>{const q=indexedDB.open('purity-wallet-recovery-workspaces-v1',1);q.onsuccess=()=>res(q.result);q.onerror=rej;});try{await new Promise((res,rej)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete(t.extra);tx.oncomplete=res;tx.onabort=rej;});}finally{db.close();}const h=await t.m.BrowserWalletRecoveryLineage.import(t.data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),control.prior,t.w);h.close();}
    return t.h.exportBundle();
   },{mode,control});
   probe=await browser.newContext();p=await probe.newPage();await loadTradingPage(p);
   const result=await p.evaluate(async({data,base,mixed})=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),h=await L.import(data.settings,new Uint8Array(32).fill(86),new Uint8Array(32).fill(71),mixed,w);let review=false,install=false,calls=0;
    try{try{await h.reviewOrderGroup(base.source,data.parent,data.order,{clock:()=>data.now});}catch{review=true;}try{await h.migrateOrderGroup(base.source,data.parent,data.order,{clock:()=>data.now,approve:()=>{calls++;return true;}});}catch{install=true;}
     const {openBrowserJournalDatabase}=await import('/dist/browser-storage.js'),db=await openBrowserJournalDatabase();let targets;try{targets=await new Promise((res,rej)=>{const q=db.transaction('journals').objectStore('journals').count();q.onsuccess=()=>res(q.result);q.onerror=rej;});}finally{db.close();}return {review,install,calls,targets};
    }finally{h.close();}
   },{data,base,mixed});
   results.push({mode,...result});await probe.close();probe=undefined;
  }
  await test.info().attach('public-order-only-outcomes',{body:JSON.stringify({sdk_same:control.sdkSame,source_revision:control.revision,target_revision:base.revision,results}),contentType:'application/json'});
  expect(results).toEqual(['workspace','prior'].map(mode=>({mode,review:true,install:true,calls:0,targets:0})));
 }catch(error){primary=error;throw error;}finally{try{await probe?.close();await firstContext?.close();await middleContext?.close();await rootContext?.close();}catch(error){if(!primary)throw error;}}
});
