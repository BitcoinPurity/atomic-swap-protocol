import {test,expect} from '@playwright/test';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {installLegacyOrder} from '../helpers/browser-legacy-order.mjs';
const c=riskFixture().context;
test('Chrome explicit legacy migration preserves exact ciphertext, reservation and transport in a cold owner',async({page})=>{
 await installLegacyOrder(page,c,{transport:true});
 const r=await page.evaluate(async()=>{
  const f=window.legacy;let request,calls=0;
  const owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:q=>{request=q;calls++;return true;}});
  try{const state=await owner.read(),old=await f.read(f.old,'orders',f.id),shared=await f.read(f.shared,'journals',f.storageKey);let sender=false,called=false;try{await owner.withPrivateSender(f.c.accept.event_id+':ACCEPT',()=>{called=true;});}catch{sender=true;}
   const retry=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{throw Error('complete migration asks again');}});try{return {state,old,shared,original:f.original,ledger:f.ledger,attempts:f.attempts,request,calls,sender,called,retry:await retry.read()};}finally{retry.close();}
  }finally{owner.close();delete window.legacy;}
 });
 expect(r.shared.value).toEqual(r.original);expect(r.old.value.source_record).toEqual(r.original);expect(r.old.value.format).toBe('purity-browser-order-migrated-v1');expect(r.state.ledger_json).toBe(r.ledger);expect(r.state.transport).toEqual(r.attempts);expect(r.state.recovery_only).toBe(true);expect(r.retry.recovery_only).toBe(true);expect(r.calls).toBe(1);expect(r.sender).toBe(true);expect(r.called).toBe(false);expect(JSON.parse(r.state.ledger_json).reserved_amount).toBe('100000000');expect(r.request.operation).toBe('MIGRATE_LEGACY_ORDER_STORAGE');expect(r.request.inventory_release_authorized).toBe(false);
});
test('Chrome stored undefined in the legacy namespace cannot be overwritten by a new-order fence',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{const f=window.legacy;await f.write(f.old,'orders',f.id,undefined);let denied=false;try{await f.Maker.create(JSON.stringify(f.c.order),JSON.stringify(f.c.asset_limits),f.c.order.author_pubkey,f.keyBytes,f.w,{clock:f.clock});}catch{denied=true;}return {denied,old:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey)};});
 expect(r.denied).toBe(true);expect(r.old.present).toBe(true);expect(r.old.value).toBeUndefined();expect(r.shared.present).toBe(false);
});
for(const fault of ['deny','nonboolean','wrong_key','expired','rewind','cancel','source_changed','target_changed','undefined_target','ahead_target'])test(`Chrome migration ${fault} does not overwrite the observed predecessors`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await installLegacyOrder(page,c);
 const r=await page.evaluate(async fault=>{
  const f=window.legacy,stop=new AbortController();let calls=0,denied=false,answer;
  if(fault==='undefined_target')await f.write(f.shared,'journals',f.storageKey,undefined);
  if(fault==='ahead_target')await f.write(f.shared,'journals',f.storageKey,await f.seal(f.ledger,[],'2'));
  const targetBefore=await f.read(f.shared,'journals',f.storageKey);let sourceExpected=f.original,targetExpected=targetBefore;
  try{answer=await f.Maker.migrateLegacy(f.id,fault==='wrong_key'?new Uint8Array(32).fill(62):f.keyBytes,f.w,{clock:f.clock,signal:stop.signal,approve:async()=>{calls++;
   if(fault==='expired')f.advance(31);if(fault==='rewind')f.advance(-1);if(fault==='cancel')stop.abort();
   if(fault==='source_changed'){sourceExpected=await f.seal(f.ledger,[],'2');await f.write(f.old,'orders',f.id,sourceExpected);}
   if(fault==='target_changed'){targetExpected={present:true,value:await f.seal(f.ledger,[],'1')};await f.write(f.shared,'journals',f.storageKey,targetExpected.value);}
   return fault==='deny'?false:fault==='nonboolean'?'yes':true;
  }});}catch{denied=true;}finally{answer?.close();}
  return {denied,nullAnswer:answer===null,calls,old:await f.read(f.old,'orders',f.id),target:await f.read(f.shared,'journals',f.storageKey),sourceExpected,targetExpected};
 },fault);
 expect(r.denied).toBe(fault!=='deny');expect(r.nullAnswer).toBe(fault==='deny');expect(r.old.value).toEqual(r.sourceExpected);expect(r.target).toEqual(r.targetExpected);expect(r.calls).toBe(['wrong_key','undefined_target','ahead_target'].includes(fault)?0:1);expect(errors).toEqual([]);
});
for(const fault of ['shared_abort','legacy_abort','shared_relaxed','legacy_relaxed','cancel_after_fence'])test(`Chrome migration ${fault} retains durable history and retries without warm authority`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await installLegacyOrder(page,c,{transport:true});
 const r=await page.evaluate(async fault=>{
  const f=window.legacy,stop=new AbortController(),put=IDBObjectStore.prototype.put,descriptor=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'durability'),transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set;let armed=false,injected=false,denied=false;
  IDBObjectStore.prototype.put=function(...args){const result=put.apply(this,args);if(armed&&((fault==='shared_abort'&&this.name==='journals')||(fault==='legacy_abort'&&this.name==='orders'))){injected=true;this.transaction.abort();}return result;};
  Object.defineProperty(IDBTransaction.prototype,'durability',{configurable:true,get(){if(armed&&((fault==='shared_relaxed'&&this.objectStoreNames.contains('journals'))||(fault==='legacy_relaxed'&&this.objectStoreNames.contains('orders')))){injected=true;return 'relaxed';}return descriptor.get.call(this);}});
  IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&fault==='cancel_after_fence'&&this.name===f.old&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;stop.abort();callback.call(t,event);});}});return t;};
  try{const owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,signal:stop.signal,approve:()=>{armed=true;return true;}});owner?.close();}catch{denied=true;}finally{armed=false;IDBObjectStore.prototype.put=put;Object.defineProperty(IDBTransaction.prototype,'durability',descriptor);IDBDatabase.prototype.transaction=transaction;}
  const old=await f.read(f.old,'orders',f.id),shared=await f.read(f.shared,'journals',f.storageKey),interrupted=await f.Maker.open(f.id,f.keyBytes,f.w,{clock:f.clock});let inventoryDenied=false,swapTouched=false;
  const {BrowserSwapJournal}=await import('/dist/journal.js'),fake=Object.create(BrowserSwapJournal.prototype);fake.withWriter=()=>{swapTouched=true;throw Error('legacy must not take swap writer');};
  try{if(old.value.format!=='purity-browser-order-migrated-v1')try{await interrupted.resolveRecoveredSwapInventory(fake,{});}catch{inventoryDenied=true;}const state=await interrupted.read();let approvals=0;const retry=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{approvals++;return true;}});try{return {denied,injected,old,shared,original:f.original,state,inventoryDenied,swapTouched,approvals,after:await retry.read(),finalOld:await f.read(f.old,'orders',f.id),finalShared:await f.read(f.shared,'journals',f.storageKey)};}finally{retry.close();}}finally{interrupted.close();}
 },fault);
 expect(r.denied).toBe(true);expect(r.injected).toBe(true);expect(r.state.recovery_only).toBe(true);expect(JSON.parse(r.state.ledger_json).reserved_amount).toBe('100000000');expect(r.finalShared.value).toEqual(r.original);expect(r.finalOld.value.source_record).toEqual(r.original);expect(r.after.recovery_only).toBe(true);expect(r.swapTouched).toBe(false);
 if(fault==='cancel_after_fence'){expect(r.old.value.source_record).toEqual(r.original);expect(r.approvals).toBe(0);}else{expect(r.old.value).toEqual(r.original);expect(r.approvals).toBe(1);expect(r.inventoryDenied).toBe(true);}
 expect(r.shared.present).toBe(!['shared_abort','shared_relaxed'].includes(fault));if(r.shared.present)expect(r.shared.value).toEqual(r.original);expect(errors).toEqual([]);
});
test('Chrome pending migration consent aborts promptly and late consent cannot write',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{const f=window.legacy,stop=new AbortController();let release,called;const ready=new Promise(resolve=>called=resolve),pending=f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,signal:stop.signal,approve:()=>{called();return new Promise(resolve=>release=resolve);}}).then(()=>false,()=>true);await ready;stop.abort();const denied=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve('timeout'),300))]);release(true);await new Promise(resolve=>setTimeout(resolve,50));return {denied,old:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey),original:f.original};});
 expect(r.denied).toBe(true);expect(r.old.value).toEqual(r.original);expect(r.shared.present).toBe(false);
});
test('Chrome concurrent migration has one approval and both returned owners stay cold',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{const f=window.legacy;let calls=0;const options={clock:f.clock,approve:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,20));return true;}},owners=await Promise.all([f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,options),f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,options)]);try{return {calls,states:await Promise.all(owners.map(o=>o.read()))};}finally{owners.forEach(o=>o.close());}});
 expect(r.calls).toBe(1);expect(r.states.every(s=>s.recovery_only&&JSON.parse(s.ledger_json).reserved_amount==='100000000')).toBe(true);
});
test('Chrome migrated original reservation rejects authenticated prefix rollback',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{const f=window.legacy,owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>true});owner.close();const marker=await f.read(f.old,'orders',f.id),older=await f.seal(f.initial,[],'1');await f.write(f.shared,'journals',f.storageKey,older);let readDenied=false,retryDenied=false,calls=0;const cold=await f.Maker.open(f.id,f.keyBytes,f.w,{clock:f.clock});try{await cold.read();}catch{readDenied=true;}finally{cold.close();}try{const retry=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{calls++;return true;}});retry?.close();}catch{retryDenied=true;}return {readDenied,retryDenied,calls,marker,after:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey),older};});
 expect(r.readDenied).toBe(true);expect(r.retryDenied).toBe(true);expect(r.calls).toBe(0);expect(r.after).toEqual(r.marker);expect(r.shared.value).toEqual(r.older);
});
test('Chrome interrupted staged copy accepts later authentic legacy transport without losing history',async({page})=>{
 await installLegacyOrder(page,c);
 await page.evaluate(async()=>{const f=window.legacy;await f.write(f.shared,'journals',f.storageKey,f.original);});
 await installLegacyOrder(page,c,{transport:true});
 const r=await page.evaluate(async()=>{const f=window.legacy;let request;const owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:q=>{request=q;return true;}});try{return {request,state:await owner.read(),original:f.original,shared:await f.read(f.shared,'journals',f.storageKey),old:await f.read(f.old,'orders',f.id),attempts:f.attempts};}finally{owner.close();}});
 expect(r.request.source_revision).toBe('2');expect(r.request.target_digest).toMatch(/^[0-9a-f]{64}$/);expect(r.state.transport).toEqual(r.attempts);expect(r.shared.value).toEqual(r.original);expect(r.old.value.source_record).toEqual(r.original);
});
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund'])test(`Chrome migrated ${side}/${party}/${branch} obligation completes only through fresh protected inventory approval`,async({page})=>{
 const {settledSourceEnvironment}=await import('../helpers/browser-settlement-source.mjs'),{readerConfig}=await import('../helpers/isolation-reader.mjs'),{recoveryProof}=await import('../helpers/recovery-keys.mjs');
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),source=(await e.writer.read()).snapshot;
 await page.exposeFunction('migrationQuery',(q,n)=>e.chainQuery(q,n));await page.exposeFunction('migrationProof',q=>JSON.stringify(recoveryProof(q.keys,q.context)));
 await installLegacyOrder(page,e.f.context,{transport:true});
 const r=await page.evaluate(async d=>{
  const f=window.legacy,{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend:Backend}=await import('/dist/chain-backend.js');f.advance(BigInt(d.now)-BigInt(f.clock()));
  const id=[...crypto.getRandomValues(new Uint8Array(32))].map(n=>n.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(19),initial=structuredClone(d.source);
  initial.state={role:initial.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.runtime={};initial.outbox=[];initial.private_material={signed_context_json:initial.private_material.signed_context_json,local_author_pubkey:initial.private_material.local_author_pubkey};
  const swap=await Swap.create(id,key,initial,f.w);await swap.withWriter(async writer=>{const s=await writer.read();await writer.commit(s.revision,d.source);});
  let migrationCalls=0,proofs=0,approvals=0;const owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{migrationCalls++;return true;}}),before=await owner.read();
  const backends=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new Backend(c,f.w,async(_u,o)=>new Response(JSON.stringify(await window.migrationQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),f.clock)]));
  try{const result=await owner.resolveRecoveredSwapInventory(swap,{first_backend:backends.first,second_backend:backends.second,parameters:d.parameters,clock:f.clock,proof_provider:q=>{proofs++;return window.migrationProof(q);},approve:()=>{approvals++;return true;}}),after=await owner.read(),saved=await swap.withWriter(w=>w.read()),marker=await f.read(f.old,'orders',f.id);owner.close();const retry=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{throw Error('migration retry cannot grant inventory');}});try{return {migrationCalls,proofs,approvals,before,after,result,saved,marker,original:f.original,attempts:f.attempts,retry:await retry.read()};}finally{retry.close();}}finally{owner.close();swap.close();}
 },{source,now:e.f.now,parameters:e.parameters,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n])]))});
 expect(r.migrationCalls).toBe(1);expect(r.proofs).toBe(1);expect(r.approvals).toBe(1);expect(JSON.parse(r.before.ledger_json).reserved_amount).toBe('100000000');expect(r.after.recovery_only).toBe(true);expect(r.after.transport).toEqual(r.attempts);expect(r.marker.value.source_record).toEqual(r.original);expect(r.retry.ledger_json).toBe(r.after.ledger_json);expect(r.retry.recovery_only).toBe(true);expect(r.result.inventory_release_authorized).toBe(true);expect(r.result.funds_authorized).toBe(false);expect(r.saved.snapshot.state.recovery_only).toBe(true);expect(r.saved.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.after.ledger_json);expect(JSON.parse(r.after.ledger_json).reserved_amount).toBe('0');expect(JSON.parse(r.after.ledger_json).remaining_amount).toBe(branch==='redeem'?'0':'100000000');
});
test('Chrome migrated backup marker cannot authorize a fresh empty order if the shared record is missing',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{const f=window.legacy,owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>true});owner.close();const marker=await f.read(f.old,'orders',f.id);await new Promise((resolve,reject)=>{const q=indexedDB.open(f.shared,1);q.onsuccess=()=>{const d=q.result,t=d.transaction('journals','readwrite');t.objectStore('journals').delete(f.storageKey);t.oncomplete=()=>{d.close();resolve();};t.onabort=reject;};});let denied=false;try{const fresh=await f.Maker.create(JSON.stringify(f.c.order),JSON.stringify(f.c.asset_limits),f.c.order.author_pubkey,f.keyBytes,f.w,{clock:f.clock});fresh.close();}catch{denied=true;}return {denied,marker,old:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey)};});
 expect(r.denied).toBe(true);expect(r.old).toEqual(r.marker);expect(r.shared.present).toBe(false);
});
test('Chrome migration pending approval uses the remaining original monotonic window',async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async()=>{
  const f=window.legacy,stop=new AbortController(),now=performance.now.bind(performance),decrypt=crypto.subtle.decrypt.bind(crypto.subtle);let offset=0,called=false;
  Object.defineProperty(performance,'now',{configurable:true,value:()=>now()+offset});crypto.subtle.decrypt=async(...args)=>{const value=await decrypt(...args);offset=29800;return value;};
  try{const pending=f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,signal:stop.signal,approve:()=>{called=true;return new Promise(()=>{});}}).then(()=>false,()=>true),answer=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve('timeout'),1000))]);stop.abort();await pending;return {answer,called,old:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey),original:f.original};}finally{crypto.subtle.decrypt=decrypt;delete performance.now;}
 });
 expect(r.called).toBe(true);expect(r.answer).toBe(true);expect(r.old.value).toEqual(r.original);expect(r.shared.present).toBe(false);
});
for(const fault of ['unknown_field','wrong_id','wrong_target','corrupt_backup'])test(`Chrome migration ${fault} marker cannot authorize a shared owner`,async({page})=>{
 await installLegacyOrder(page,c);
 const r=await page.evaluate(async fault=>{const f=window.legacy,owner=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>true});owner.close();const row=await f.read(f.old,'orders',f.id),marker=structuredClone(row.value);if(fault==='unknown_field')marker.extra=true;if(fault==='wrong_id')marker.id='ff'.repeat(32);if(fault==='wrong_target')marker.target='unknown';if(fault==='corrupt_backup')marker.source_record.ciphertext=marker.source_record.ciphertext.slice(0,-2)+(marker.source_record.ciphertext.endsWith('aa')?'bb':'aa');await f.write(f.old,'orders',f.id,marker);let readDenied=false,retryDenied=false,calls=0;try{const cold=await f.Maker.open(f.id,f.keyBytes,f.w,{clock:f.clock});try{await cold.read();}finally{cold.close();}}catch{readDenied=true;}try{const retry=await f.Maker.migrateLegacy(f.id,f.keyBytes,f.w,{clock:f.clock,approve:()=>{calls++;return true;}});retry?.close();}catch{retryDenied=true;}return {readDenied,retryDenied,calls,marker,old:await f.read(f.old,'orders',f.id),shared:await f.read(f.shared,'journals',f.storageKey),original:f.original};},fault);
 expect(r.readDenied).toBe(true);expect(r.retryDenied).toBe(true);expect(r.calls).toBe(0);expect(r.old.value).toEqual(r.marker);expect(r.shared.value).toEqual(r.original);
});
