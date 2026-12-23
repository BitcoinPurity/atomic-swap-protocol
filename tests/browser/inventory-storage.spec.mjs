import {test,expect} from '@playwright/test';
import {riskFixture} from '../helpers/reveal-risk.mjs';
const c=riskFixture().context;
test('legacy encrypted maker reservations stay cold readable and cannot be silently replaced',async({page})=>{
 await page.goto('/');
 const r=await page.evaluate(async c=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserMakerOrderJournal:Maker,LEGACY_BROWSER_ORDER_JOURNAL_DB:old,BROWSER_ORDER_JOURNAL_DB:current,browserOrderStorageKey}=await import('/dist/order-journal.js'),{encodeNegotiationStorage}=await import('/dist/negotiation-transport.js');
  const ledger=JSON.parse(w.prepare_browser_order_accept(w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
  const bytes=new Uint8Array(32).fill(61),key=await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt']),iv=crypto.getRandomValues(new Uint8Array(12)),hex=b=>[...new Uint8Array(b)].map(n=>n.toString(16).padStart(2,'0')).join(''),revision='1',enc=new TextEncoder();
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['Purity/BrowserOrderJournal/v1',c.order.event_id,revision]))},key,enc.encode(encodeNegotiationStorage({document_json:ledger,attempts:[]})));
  const record={format:'purity-browser-order-journal-v1',id:c.order.event_id,revision,iv:hex(iv),ciphertext:hex(ciphertext)};
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(old,1);r.onupgradeneeded=()=>r.result.createObjectStore('orders');r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
  try{await new Promise((resolve,reject)=>{const t=db.transaction('orders','readwrite');t.objectStore('orders').put(record,c.order.event_id);t.oncomplete=resolve;t.onabort=reject;});
   const maker=await Maker.open(c.order.event_id,bytes,w,{clock:()=>c.now_utc});let recreate=false,accept=false,recovered=false,swapUnchanged=false,state;
   try{state=await maker.read();
    const {BrowserSwapJournal:Swap}=await import('/dist/journal.js'),control=new w.BrowserSwapState(JSON.stringify(c),c.order.author_pubkey),meta=JSON.parse(control.snapshot());control.free();const id='fe'.repeat(32),swap=await Swap.create(id,new Uint8Array(32).fill(19),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:JSON.stringify(c),local_author_pubkey:c.order.author_pubkey},runtime:{},outbox:[]},w);
    const swapDisk=()=>new Promise(resolve=>{const r=indexedDB.open(current);r.onsuccess=()=>{const d=r.result,t=d.transaction('journals'),q=t.objectStore('journals').get(id);t.oncomplete=()=>{d.close();resolve(JSON.stringify(q.result));};};});
    try{const before=await swapDisk();try{await maker.resolveRecoveredSwapInventory(swap,{});}catch{recovered=true;}swapUnchanged=await swapDisk()===before;}finally{swap.close();}
    try{await Maker.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,bytes,w,{clock:()=>c.now_utc});}catch{recreate=true;}try{await maker.accept(JSON.stringify(c.take),JSON.stringify(c.accept));}catch{accept=true;}}finally{maker.close();}
   const stored=await new Promise(resolve=>{const t=db.transaction('orders'),r=t.objectStore('orders').get(c.order.event_id);t.oncomplete=()=>resolve(r.result);});
   const shared=await new Promise((resolve,reject)=>{const r=indexedDB.open(current);r.onsuccess=()=>{const d=r.result,t=d.transaction('journals'),q=t.objectStore('journals').getKey(browserOrderStorageKey(c.order.event_id));t.oncomplete=()=>{d.close();resolve(q.result!==undefined);};};r.onerror=reject;});
   return {state,recreate,accept,recovered,swapUnchanged,unchanged:JSON.stringify(stored)===JSON.stringify(record),shared};
  }finally{db.close();}
 },c);
 expect(r.state.recovery_only).toBe(true);expect(JSON.parse(r.state.ledger_json).reserved_amount).toBe('100000000');expect(r).toMatchObject({recreate:true,accept:true,recovered:true,swapUnchanged:true,unchanged:true,shared:false});
});
test('new maker allocation fences the old namespace without modifying the signed wire order',async({page})=>{
 await page.goto('/');
 const r=await page.evaluate(async c=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker,LEGACY_BROWSER_ORDER_JOURNAL_DB:old,BROWSER_ORDER_JOURNAL_DB:target}=await import('/dist/order-journal.js');
  const maker=await Maker.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,new Uint8Array(32).fill(61),w,{clock:()=>c.now_utc});
  try{const db=await new Promise(resolve=>{const r=indexedDB.open(old);r.onsuccess=()=>resolve(r.result);});try{
   const fence=await new Promise(resolve=>{const t=db.transaction('orders'),r=t.objectStore('orders').get(c.order.event_id);t.oncomplete=()=>resolve(r.result);});
   const state=await maker.read();return {fence,target,order:JSON.parse(state.ledger_json).order_json};
  }finally{db.close();}}finally{maker.close();}
 },c);
 expect(r.fence).toEqual({format:'purity-browser-order-storage-fence-v1',id:c.order.event_id,target:r.target});expect(JSON.parse(r.order)).toEqual(c.order);
});
test('crash after the legacy fence but before shared allocation can retry without creating a reservation',async({page})=>{
 await page.goto('/');
 const r=await page.evaluate(async c=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),put=IDBObjectStore.prototype.put,key=new Uint8Array(32).fill(61);let denied=false;
  IDBObjectStore.prototype.put=function(...args){const r=put.apply(this,args);if(this.name==='journals'&&String(args[1]).startsWith('order:'))this.transaction.abort();return r;};
  try{await Maker.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,key,w,{clock:()=>c.now_utc});}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;}
  const maker=await Maker.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,key,w,{clock:()=>c.now_utc});try{return {denied,state:await maker.read()};}finally{maker.close();}
 },c);
 expect(r.denied).toBe(true);expect(r.state.recovery_only).toBe(false);expect(JSON.parse(r.state.ledger_json).reserved_amount).toBe('0');expect(r.state.outbox).toEqual([]);
});
