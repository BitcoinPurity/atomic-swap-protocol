import {test,expect} from '@playwright/test';
import {unreleasedFixture,postReadyUnreleasedFixture} from '../helpers/unreleased-inventory.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
async function setup(page,side='SELL',party='maker',post=false){
 const d=(post?postReadyUnreleasedFixture:unreleasedFixture)(side,party,Math.floor(Date.now()/1000)-2);await page.exposeFunction('unreleasedProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));await page.goto('/');
 await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapJournal:J}=await import('/dist/journal.js');
  const orderKey=new Uint8Array(32).fill(71),swapKey=new Uint8Array(32).fill(72),c=d.c,order=await O.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),d.actor,orderKey,w,{clock:()=>d.now});await order.accept(JSON.stringify(c.take),JSON.stringify(c.accept));
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),native=new w.BrowserSwapState(d.context,d.actor),m=JSON.parse(native.snapshot());native.free();const swap=await J.create(id,swapKey,d.post?{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:d.initial.private_material,runtime:{},outbox:[]}:d.initial,w);
  window.unreleased={d,w,order,swap,id,orderKey,swapKey,postInitial:d.post?d.initial:null,installPostReady:async writer=>{const f=window.unreleased;if(f.postInitial){const x=await writer.read();await writer.commit(x.revision,f.postInitial);f.postInitial=null;}},options:{mode:'UnreleasedAborted',clock:()=>d.now,proof_provider:window.unreleasedProof,approve:()=>true}};
 },{...d,post});
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`Chrome warm pre-READY UnreleasedAborted ${side}/${party} atomically releases only the accepted reservation`,async({page})=>{
 await setup(page,side,party);const r=await page.evaluate(async()=>{
  const f=window.unreleased,result=await f.swap.withWriter(async writer=>{
   await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});const before=await writer.read(),order=await f.order.read(),resolved=await f.order.resolveUnreleasedSwapInventory(writer,f.options),after=await writer.read();return {before,order,resolved,after};
  });f.swap.close();f.order.close();const {BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapJournal:J}=await import('/dist/journal.js'),order=await O.open(f.d.c.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await J.open(f.id,f.swapKey,f.w);
  try{const duplicate=await order.resolveRecoveredSwapInventory(swap,{...f.options,approve:()=>{throw Error('historical duplicate must not approve');}});return {...result,duplicate,coldOrder:await order.read(),coldSwap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.unreleased;}
 });expect(r.resolved.inventory_release_authorized).toBe(true);expect(r.resolved.funds_authorized).toBe(false);expect(r.duplicate.duplicate).toBe(true);expect(r.duplicate.inventory_release_authorized).toBe(false);const ledger=JSON.parse(r.coldOrder.ledger_json);expect(ledger.reserved_amount).toBe('0');expect(ledger.remaining_amount).toBe(JSON.parse(r.order.ledger_json).remaining_amount);expect(JSON.parse(ledger.entries.at(-1).record_json).body.resolution).toBe('UnreleasedAborted');expect(r.coldSwap.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.coldOrder.ledger_json);expect(r.after.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.after.snapshot.runtime.watch).toBeUndefined();expect(r.coldSwap.snapshot.state.recovery_only).toBe(true);expect(r.coldOrder.recovery_only).toBe(true);
});
test('Chrome busy maker lock cannot queue behind a swap writer and deadlock lock ordering',async({page})=>{
 await setup(page);const r=await page.evaluate(async()=>{
  const f=window.unreleased;let release,ready;const entered=new Promise(r=>ready=r),done=new Promise(r=>release=r),held=navigator.locks.request('purity-order-browser-v1:'+f.d.c.order.event_id,{mode:'exclusive'},async()=>{ready();await done;});await entered;
  try{return await f.swap.withWriter(async writer=>{await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});let denied=false,timedOut=false;const pending=f.order.resolveUnreleasedSwapInventory(writer,{...f.options,approve:()=>false}).catch(()=>{denied=true;});await Promise.race([pending,new Promise(r=>setTimeout(()=>{timedOut=true;release();r();},500))]);release();await pending;return {denied,timedOut,order:await f.order.read(),swap:await writer.read()};});}finally{release();await held;f.swap.close();f.order.close();delete window.unreleased;}
 });expect(r.denied).toBe(true);expect(r.timedOut).toBe(false);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});
for(const mode of ['new_session','cold','fake_writer'])test(`Chrome ${mode} cannot infer first UnreleasedAborted inventory authority from an old draft`,async({page})=>{
 await setup(page);const r=await page.evaluate(async mode=>{
  const f=window.unreleased;await f.swap.withWriter(async w=>{await f.installPostReady(w);return w.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});});let swap=f.swap;
  if(mode==='cold'){f.swap.close();const {BrowserSwapJournal:J}=await import('/dist/journal.js');swap=await J.open(f.id,f.swapKey,f.w);}
  let denied=false,called=false;try{
   if(mode==='fake_writer')await f.order.resolveUnreleasedSwapInventory({epoch:'1',check(){},commitInventoryResolution(){called=true;}},f.options);
   else await swap.withWriter(w=>f.order.resolveUnreleasedSwapInventory(w,{...f.options,proof_provider:r=>{called=true;return window.unreleasedProof(r);}}));
  }catch{denied=true;}
  try{return {denied,called,order:await f.order.read(),swap:await swap.withWriter(w=>w.read())};}finally{f.order.close();swap.close();delete window.unreleased;}
 },mode);expect(r.denied).toBe(true);expect(r.called).toBe(false);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});
for(const mode of ['first_put','second_put','quota','expiry','close_order','close_swap','scope_abort','deny','nonboolean','proof','after_order_close','after_swap_close'])test(`Chrome unreleased ${mode} retains the actual paired persistence boundary`,async({page})=>{
 await setup(page);const r=await page.evaluate(async mode=>{
  const f=window.unreleased,put=IDBObjectStore.prototype.put,encrypt=crypto.subtle.encrypt.bind(crypto.subtle),transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set,stop=new AbortController();let armed=false,count=0,denied=false,answer,injected=false,before;
  try{await f.swap.withWriter(async writer=>{
   await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});before=await writer.read();
   crypto.subtle.encrypt=async(...args)=>{const b=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('inventory_resolution'))armed=true;return b;};
   IDBObjectStore.prototype.put=function(...args){if(armed&&this.name==='journals'&&this.transaction.mode==='readwrite'){
    count++;if(mode==='quota'&&count===2){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}const r=put.apply(this,args);
    if(mode==='first_put'&&count===1||mode==='second_put'&&count===2){injected=true;this.transaction.abort();}
    if(count===2){if(mode==='expiry'){injected=true;f.d.now=String(BigInt(f.d.now)+31n);}if(mode==='close_order'){injected=true;f.order.close();}if(mode==='close_swap'){injected=true;f.swap.close();}if(mode==='scope_abort'){injected=true;stop.abort();}}
    return r;
   }return put.apply(this,args);};
   IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&mode.startsWith('after_')&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;if(mode==='after_order_close')f.order.close();else f.swap.close();callback.call(t,event);});}});return t;};
   try{answer=await f.order.resolveUnreleasedSwapInventory(writer,{...f.options,signal:stop.signal,proof_provider:r=>mode==='proof'?'{}':window.unreleasedProof(r),approve:()=>mode==='nonboolean'?'yes':mode!=='deny'});}catch{denied=true;}
  });}finally{IDBObjectStore.prototype.put=put;crypto.subtle.encrypt=encrypt;IDBDatabase.prototype.transaction=transaction;f.order.close();f.swap.close();}
  const {BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapJournal:J}=await import('/dist/journal.js'),order=await O.open(f.d.c.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await J.open(f.id,f.swapKey,f.w);
  try{return {denied,answer,injected,count,before,order:await order.read(),swap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.unreleased;}
 },mode);expect(r.denied).toBe(mode!=='deny');if(mode==='deny')expect(r.answer).toBeNull();if(!['deny','nonboolean','proof'].includes(mode))expect(r.injected).toBe(true);
 const ledger=JSON.parse(r.order.ledger_json);expect(ledger.remaining_amount).toBe('100000000');expect(r.swap.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.swap.snapshot.state.recovery_only).toBe(true);
 if(mode.startsWith('after_')){expect(ledger.reserved_amount).toBe('0');expect(r.swap.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.order.ledger_json);}else{expect(ledger.reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();}
});
test('Chrome same-owner same-epoch rollback cannot make an old warm draft a fresh terminal activity',async({page})=>{
 await setup(page);const r=await page.evaluate(async()=>{
  const f=window.unreleased;let old;
  await f.swap.withWriter(async writer=>{old=await new Promise((resolve,reject)=>{const t=f.swap.db.transaction('journals','readonly'),r=t.objectStore('journals').get(f.id);t.oncomplete=()=>resolve(r.result);t.onabort=()=>reject(Error('fixture read failed'));});await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});});
  await new Promise((resolve,reject)=>{const t=f.swap.db.transaction('journals','readwrite',{durability:'strict'});t.objectStore('journals').put(old,f.id);t.oncomplete=resolve;t.onabort=()=>reject(Error('fixture rollback write failed'));});
  let denied=false;try{await f.swap.withWriter(async writer=>{await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});await f.order.resolveUnreleasedSwapInventory(writer,f.options);});}catch{denied=true;}
  f.swap.close();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),cold=await J.open(f.id,f.swapKey,f.w);try{return {denied,order:await f.order.read(),swap:await cold.withWriter(w=>w.read())};}finally{f.order.close();cold.close();delete window.unreleased;}
 });expect(r.denied).toBe(true);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.state.recovery_only).toBe(true);expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`Chrome warm post-READY UnreleasedAborted ${side}/${party} atomically releases only the accepted reservation`,async({page})=>{
 await setup(page,side,party,true);const r=await page.evaluate(async()=>{
  const f=window.unreleased,result=await f.swap.withWriter(async writer=>{
   await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});const before=await writer.read(),order=await f.order.read(),resolved=await f.order.resolveUnreleasedSwapInventory(writer,f.options),after=await writer.read();return {before,order,resolved,after};
  });f.swap.close();f.order.close();const {BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapJournal:J}=await import('/dist/journal.js'),order=await O.open(f.d.c.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await J.open(f.id,f.swapKey,f.w);
  try{const duplicate=await order.resolveRecoveredSwapInventory(swap,{...f.options,approve:()=>{throw Error('historical duplicate must not approve');}});return {...result,duplicate,coldOrder:await order.read(),coldSwap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.unreleased;}
 });expect(r.resolved.inventory_release_authorized).toBe(true);expect(r.resolved.funds_authorized).toBe(false);expect(r.duplicate.duplicate).toBe(true);expect(r.duplicate.inventory_release_authorized).toBe(false);const ledger=JSON.parse(r.coldOrder.ledger_json);expect(ledger.reserved_amount).toBe('0');expect(ledger.remaining_amount).toBe(JSON.parse(r.order.ledger_json).remaining_amount);expect(JSON.parse(ledger.entries.at(-1).record_json).body.resolution).toBe('UnreleasedAborted');expect(r.coldSwap.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.coldOrder.ledger_json);expect(r.after.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.after.snapshot.runtime.watch).toEqual(r.before.snapshot.runtime.watch);expect(r.coldSwap.snapshot.state.ready_sent).toBe(true);expect(JSON.parse(ledger.entries.at(-1).record_json).body.review.ready_json).toBe(r.before.snapshot.runtime.local_ready_json);expect(r.coldSwap.snapshot.state.recovery_only).toBe(true);expect(r.coldOrder.recovery_only).toBe(true);
});
for(const mode of ['new_session','cold','fake_writer'])test(`Chrome post-READY ${mode} cannot infer first UnreleasedAborted inventory authority from an old draft`,async({page})=>{
 await setup(page,'SELL','maker',true);const r=await page.evaluate(async mode=>{
  const f=window.unreleased;await f.swap.withWriter(async w=>{await f.installPostReady(w);return w.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});});let swap=f.swap;
  if(mode==='cold'){f.swap.close();const {BrowserSwapJournal:J}=await import('/dist/journal.js');swap=await J.open(f.id,f.swapKey,f.w);}
  let denied=false,called=false;try{
   if(mode==='fake_writer')await f.order.resolveUnreleasedSwapInventory({epoch:'1',check(){},commitInventoryResolution(){called=true;}},f.options);
   else await swap.withWriter(w=>f.order.resolveUnreleasedSwapInventory(w,{...f.options,proof_provider:r=>{called=true;return window.unreleasedProof(r);}}));
  }catch{denied=true;}
  try{return {denied,called,order:await f.order.read(),swap:await swap.withWriter(w=>w.read())};}finally{f.order.close();swap.close();delete window.unreleased;}
 },mode);expect(r.denied).toBe(true);expect(r.called).toBe(false);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});
for(const mode of ['first_put','second_put','quota','expiry','close_order','close_swap','scope_abort','deny','nonboolean','proof','after_order_close','after_swap_close'])test(`Chrome post-READY unreleased ${mode} retains the actual paired persistence boundary`,async({page})=>{
 await setup(page,'SELL','maker',true);const r=await page.evaluate(async mode=>{
  const f=window.unreleased,put=IDBObjectStore.prototype.put,encrypt=crypto.subtle.encrypt.bind(crypto.subtle),transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set,stop=new AbortController();let armed=false,count=0,denied=false,answer,injected=false,before;
  try{await f.swap.withWriter(async writer=>{
   await f.installPostReady(writer);await writer.stageTerminalControl({inner_event_json:f.d.abort,now_utc:f.d.now});before=await writer.read();
   crypto.subtle.encrypt=async(...args)=>{const b=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('inventory_resolution'))armed=true;return b;};
   IDBObjectStore.prototype.put=function(...args){if(armed&&this.name==='journals'&&this.transaction.mode==='readwrite'){
    count++;if(mode==='quota'&&count===2){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}const r=put.apply(this,args);
    if(mode==='first_put'&&count===1||mode==='second_put'&&count===2){injected=true;this.transaction.abort();}
    if(count===2){if(mode==='expiry'){injected=true;f.d.now=String(BigInt(f.d.now)+31n);}if(mode==='close_order'){injected=true;f.order.close();}if(mode==='close_swap'){injected=true;f.swap.close();}if(mode==='scope_abort'){injected=true;stop.abort();}}
    return r;
   }return put.apply(this,args);};
   IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&mode.startsWith('after_')&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;if(mode==='after_order_close')f.order.close();else f.swap.close();callback.call(t,event);});}});return t;};
   try{answer=await f.order.resolveUnreleasedSwapInventory(writer,{...f.options,signal:stop.signal,proof_provider:r=>mode==='proof'?'{}':window.unreleasedProof(r),approve:()=>mode==='nonboolean'?'yes':mode!=='deny'});}catch{denied=true;}
  });}finally{IDBObjectStore.prototype.put=put;crypto.subtle.encrypt=encrypt;IDBDatabase.prototype.transaction=transaction;f.order.close();f.swap.close();}
  const {BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapJournal:J}=await import('/dist/journal.js'),order=await O.open(f.d.c.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await J.open(f.id,f.swapKey,f.w);
  try{return {denied,answer,injected,count,before,order:await order.read(),swap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.unreleased;}
 },mode);expect(r.denied).toBe(mode!=='deny');if(mode==='deny')expect(r.answer).toBeNull();if(!['deny','nonboolean','proof'].includes(mode))expect(r.injected).toBe(true);
 const ledger=JSON.parse(r.order.ledger_json);expect(ledger.remaining_amount).toBe('100000000');expect(r.swap.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.swap.snapshot.state.recovery_only).toBe(true);expect(r.swap.snapshot.state.ready_sent).toBe(true);expect(r.swap.snapshot.runtime.watch).toEqual(r.before.snapshot.runtime.watch);
 if(mode.startsWith('after_')){expect(ledger.reserved_amount).toBe('0');expect(r.swap.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.order.ledger_json);}else{expect(ledger.reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();}
});
