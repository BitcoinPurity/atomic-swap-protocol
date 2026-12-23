import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';

async function sourcePackets(page){
 await loadTradingPage(page);
 return page.evaluate(async()=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const m=await import('/dist/local-wallet.js'),settings={version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://bitcoin.example/api',purity_chain:'https://purity.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)},unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72);
  let wallet,archive,workspace;
  try{wallet=await m.BrowserLocalWallet.create(settings,unlock,w);archive=await m.BrowserWalletRecoveryArchive.import(settings,backup,unlock,await wallet.exportRecoveryArchive(backup),w);const packet=await archive.exportWorkspace();workspace=await m.BrowserWalletRecoveryWorkspace.import(settings,backup,unlock,packet,w);return {settings,workspace:packet,lineage:await workspace.exportBundle(w)};}
  finally{workspace?.close();archive?.close();wallet?.close();unlock.fill(0);backup.fill(0);}
 });
}

for(const family of ['workspace','lineage']){
 test(`${family} import authenticates once while later summary and cold open authenticate again`,async({page,browser})=>{
  const data=await sourcePackets(page),context=await browser.newContext();
  try{const target=await context.newPage();await loadTradingPage(target);const r=await target.evaluate(async({data,family})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),C=family==='workspace'?m.BrowserWalletRecoveryWorkspace:m.BrowserWalletRecoveryLineage,unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72);let calls=0,h,cold;
   const verifier={...w,derive_browser_wallet_public:(...args)=>{calls++;return w.derive_browser_wallet_public(...args);}};
   try{h=await C.import(data.settings,backup,unlock,data[family],verifier);const imported=calls;calls=0;const summary=await h.getSummary(),fresh=calls,id=h.id;calls=0;const untrusted=await h.getSummary({},family==='workspace'?{workspace:data.workspace,summary:{funds_authorized:true}}:{packet:data.lineage,decoded:{summary:{funds_authorized:true}}}),untrustedCalls=calls;h.close();h=undefined;calls=0;cold=await C.open(id,data.settings,backup,unlock,verifier);const reopened=calls;return {imported,fresh,reopened,untrustedCalls,untrustedDenied:untrusted.funds_authorized===false,sourceSame:cold.id===id,isolated:summary.recovery_only===true&&summary.funds_authorized===false};}
   finally{cold?.close();h?.close();unlock.fill(0);backup.fill(0);}
  },{data,family});expect(r.fresh).toBeGreaterThan(0);expect(r.imported).toBe(r.fresh);expect(r.reopened).toBe(r.fresh);expect(r.untrustedCalls).toBe(r.fresh);expect(r.untrustedDenied).toBe(true);expect(r.sourceSame).toBe(true);expect(r.isolated).toBe(true);
  }finally{await context.close();}
 });
 test(`${family} import checks stored source privately even if the public summary method is replaced`,async({page,browser})=>{
  const data=await sourcePackets(page),context=await browser.newContext();
  try{const target=await context.newPage();await loadTradingPage(target);const r=await target.evaluate(async({data,family})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),C=family==='workspace'?m.BrowserWalletRecoveryWorkspace:m.BrowserWalletRecoveryLineage,unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72),add=IDBObjectStore.prototype.add,summary=C.prototype.getSummary;let injected=false,publicCalls=0,rejected=false,h;
   C.prototype.getSummary=async()=>{publicCalls++;return {};};
   IDBObjectStore.prototype.add=function(value,key){if(!injected&&this.name==='workspaces'&&(family==='workspace'&&value?.format==='purity-wallet-recovery-workspace-quarantine-v1'||family==='lineage'&&typeof key==='string'&&key.startsWith('bundle-frame/'))){value=structuredClone(value);if(family==='workspace')value.workspace+='\n';else value.value={...value.value,tampered:true};injected=true;}return add.call(this,value,key);};
   try{try{h=await C.import(data.settings,backup,unlock,data[family],w);}catch{rejected=true;}return {injected,rejected,publicCalls};}
   finally{IDBObjectStore.prototype.add=add;C.prototype.getSummary=summary;h?.close();unlock.fill(0);backup.fill(0);}
  },{data,family});expect(r).toEqual({injected:true,rejected:true,publicCalls:0});
  }finally{await context.close();}
 });
 test(`${family} import cancellation at the post-write lock preserves a cold-openable quarantined source`,async({page,browser})=>{
  const data=await sourcePackets(page),context=await browser.newContext();
  try{const target=await context.newPage();await loadTradingPage(target);const r=await target.evaluate(async({data,family})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),C=family==='workspace'?m.BrowserWalletRecoveryWorkspace:m.BrowserWalletRecoveryLineage,unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72),locks=Object.getPrototypeOf(navigator.locks),request=locks.request,stop=new AbortController(),prefix=family==='workspace'?'Purity/WalletRecoveryWorkspace/':'Purity/WalletRecoveryLineage/';let lockRequests=0,rejected=false,h;
   locks.request=function(name,...args){if(name.startsWith(prefix)&&++lockRequests===2)stop.abort();return request.call(this,name,...args);};
   try{try{h=await C.import(data.settings,backup,unlock,data[family],w,{signal:stop.signal});}catch{rejected=true;}finally{locks.request=request;h?.close();h=undefined;}
    const id=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data[family])))].map(x=>x.toString(16).padStart(2,'0')).join('');h=await C.open(id,data.settings,backup,unlock,w);const summary=await h.getSummary();return {rejected,lockRequests,reopened:h.id===id,isolated:summary.recovery_only===true&&summary.funds_authorized===false};
   }finally{locks.request=request;h?.close();unlock.fill(0);backup.fill(0);}
  },{data,family});expect(r).toEqual({rejected:true,lockRequests:2,reopened:true,isolated:true});
  }finally{await context.close();}
 });
}
