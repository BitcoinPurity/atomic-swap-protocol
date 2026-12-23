import {test,expect} from '@playwright/test';
import {terminalFixture} from '../helpers/terminal-controls.mjs';

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome pre-READY ${side}/${party}/${leg} ABORT is durable, private and permanently isolated`,async({page})=>{
 const d=terminalFixture(side,party,leg,Math.floor(Date.now()/1000)-2);await page.goto('/');
 const r=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:Journal}=await import('/dist/journal.js'),{BrowserPrivatePublisher:Publisher}=await import('/dist/private-relay.js');
  const native=new w.BrowserSwapState(d.context,d.actor),meta=JSON.parse(native.snapshot());native.free();const key=new Uint8Array(32).fill(91),id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
  const j=await Journal.create(id,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]},w);
  let result;
  try{result=await j.withWriter(async writer=>{
   const before=await writer.read(),action=await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now}),first=await writer.read();
   const again=await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now}),duplicate=await writer.read();
   const scalar=(JSON.parse(d.context).order.author_pubkey===d.actor?1:2).toString(16).padStart(64,'0'),p=new Publisher(writer,w,{clock:()=>d.now,timeout_ms:2000});
   const deliveries=[];for(const [i,url] of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'].entries())deliveries.push((await p.publishTerminalControl(action,scalar,url,{republish:i!==0})).status);
   const saved=await writer.read();let deletion_rejected=false;const edited=structuredClone(saved.snapshot);delete edited.private_material.terminal_controls;
   try{await writer.commit(saved.revision,edited);}catch{deletion_rejected=true;}
   return {before,first,duplicate_same:again===action&&duplicate.revision===first.revision,deliveries,saved,deletion_rejected};
  });}finally{j.close();}
  const cold=await Journal.open(id,key,w);
  try{const restored=await cold.withWriter(async writer=>{const s=await writer.read();let new_abort_rejected=false;try{await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now});}catch{new_abort_rejected=true;}return {snapshot:s.snapshot,new_abort_rejected};});return {...result,restored};}finally{cold.close();}
 },d);
 expect(r.first.snapshot.state).toEqual({...r.before.snapshot.state,recovery_only:true});expect(r.duplicate_same).toBe(true);expect(r.deliveries).toEqual(['accepted','accepted']);expect(r.deletion_rejected).toBe(true);
 expect(r.saved.snapshot.runtime.watch).toBeUndefined();expect(r.saved.snapshot.runtime.local_ready_json).toBeUndefined();expect(r.saved.snapshot.outbox).toHaveLength(1);expect(r.saved.snapshot.outbox[0]).toMatchObject({kind:'ABORT',acknowledged:true});
 expect(r.saved.snapshot.private_material.terminal_attempts).toHaveLength(2);expect(r.saved.snapshot.private_material.terminal_deliveries).toHaveLength(2);
 expect(r.restored.snapshot.private_material).toEqual(r.saved.snapshot.private_material);expect(r.restored.snapshot.outbox).toEqual(r.saved.snapshot.outbox);expect(r.restored.snapshot.state.recovery_only).toBe(true);expect(r.restored.new_abort_rejected).toBe(true);
});

for(const fault of ['quota','owner_close','after_durability'])test(`Chrome pre-READY ${fault} does not fabricate rollback or transport permission`,async({page})=>{
 const d=terminalFixture();await page.goto('/');
 const r=await page.evaluate(async({d,fault})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:Journal}=await import('/dist/journal.js'),native=new w.BrowserSwapState(d.context,d.actor),meta=JSON.parse(native.snapshot());native.free();
  const key=new Uint8Array(32).fill(91),id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),j=await Journal.create(id,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]},w);
  let denied=false,injected=false,before;
  const encrypt=crypto.subtle.encrypt.bind(crypto.subtle),put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set;let armed=false;
  try{await j.withWriter(async writer=>{
   before=await writer.read();
   crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('terminal_controls')){armed=true;if(fault==='owner_close'){injected=true;j.close();}}return result;};
   IDBObjectStore.prototype.put=function(...args){if(armed&&fault==='quota'){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};
   IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&fault==='after_durability'&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;j.close();callback.call(t,event);});}});return t;};
   try{await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now});}catch{denied=true;}
  });}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;j.close();}
  const cold=await Journal.open(id,key,w);try{return {denied,injected,before,saved:await cold.withWriter(w=>w.read())};}finally{cold.close();}
 },{d,fault});
 expect(r.denied,JSON.stringify({injected:r.injected,has_saved_abort:!!r.saved.snapshot.private_material.terminal_controls})).toBe(true);expect(r.injected).toBe(true);expect(r.saved.snapshot.state.recovery_only).toBe(true);
 if(fault==='after_durability'){expect(r.saved.snapshot.outbox).toHaveLength(1);expect(r.saved.snapshot.outbox[0]).toMatchObject({kind:'ABORT',acknowledged:false});expect(r.saved.snapshot.private_material.terminal_controls.ABORT.format).toBe('purity-browser-pre-ready-abort-v1');}
 else{expect(r.saved.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.saved.snapshot.private_material.terminal_controls).toBeUndefined();}
});
