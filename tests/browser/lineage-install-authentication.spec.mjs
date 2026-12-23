import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {workspaceOrderSource} from '../helpers/workspace-order-migration.mjs';
import {workspaceTakerSource} from '../helpers/workspace-taker.mjs';

for(const kind of ['maker','taker'])for(const boundary of ['normal','changed-frame'])test(boundary==='normal'?`${kind} installation review authenticates the current lineage once per operation`:`${kind} installation review rejects a frame changed after authentication`,async({page,browser})=>{
 test.setTimeout(360000);
 const source=kind==='maker'?await workspaceOrderSource(page,false,'SELL','maker'):await workspaceTakerSource(page,'maker'),first=await browser.newContext(),second=await browser.newContext();
 try{
  const p=await first.newPage();await loadTradingPage(p);
  const data=await p.evaluate(async({source,kind})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),unlock=new Uint8Array(32).fill(kind==='maker'?71:72),backup=new Uint8Array(32).fill(kind==='maker'?86:87),h=await m.BrowserWalletRecoveryWorkspace.import(source.settings,backup,unlock,source.packet,w);
   try{const options={clock:()=>source.now,approve:()=>true};if(kind==='maker')await h.migrateOrderGroup(source.parent,source.order,w,options);else await h.migrateTakerSession(source.id,w,options);return {...source,bundle:await h.exportBundle(w),file:h.id};}
   finally{h.close();unlock.fill(0);backup.fill(0);}
  },{source,kind});
  const q=await second.newPage();await loadTradingPage(q);
  const result=await q.evaluate(async({data,kind,boundary})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),unlock=new Uint8Array(32).fill(kind==='maker'?71:72),backup=new Uint8Array(32).fill(kind==='maker'?86:87),h=await m.BrowserWalletRecoveryLineage.import(data.settings,backup,unlock,data.bundle,w),options={clock:()=>data.now,approve:()=>true},open=RecoveryBundle.open;let opens=0;
   try{
    if(kind==='maker')await h.migrateOrderGroup(data.file,data.parent,data.order,options);else await h.migrateTakerSession(data.file,data.id,options);
    if(boundary==='changed-frame'){
     let injected=false,rejected=false;
     RecoveryBundle.open=async function(...args){opens++;const result=await open.apply(this,args);const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-wallet-recovery-workspaces-v1');q.onsuccess=()=>resolve(q.result);q.onerror=reject;});try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite',{durability:'strict'}),store=tx.objectStore('workspaces'),key='bundle-frame/'+JSON.parse(data.bundle).root_frame_id,q=store.get(key);q.onsuccess=()=>{store.put({...q.result,value:{...q.result.value,tampered:true}},key);};tx.oncomplete=resolve;tx.onabort=tx.onerror=reject;});injected=true;}finally{db.close();}return result;};
     try{await h.reviewWalletInstallation({clock:options.clock});}catch{rejected=true;}
     return {injected,rejected,opens};
    }
    RecoveryBundle.open=function(...args){opens++;return open.apply(this,args);};
    const review=await h.reviewWalletInstallation({clock:options.clock}),first=opens;opens=0;
    const next=await h.reviewWalletInstallation({clock:options.clock}),second=opens;opens=0;await h.getSummary();
    return {first,second,summary:opens,isolated:review.funds_authorized===false&&next.funds_authorized===false,idSame:h.id===review.source_id&&review.source_id===next.source_id};
   }finally{RecoveryBundle.open=open;h.close();unlock.fill(0);backup.fill(0);}
  },{data,kind,boundary});
  expect(result).toEqual(boundary==='normal'?{first:1,second:1,summary:1,isolated:true,idSame:true}:{injected:true,rejected:true,opens:1});
 }finally{await first.close();await second.close();}
});
