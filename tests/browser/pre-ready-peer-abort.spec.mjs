import {test,expect} from '@playwright/test';
import {terminalFixture} from '../helpers/terminal-controls.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {randomBytes} from 'node:crypto';
function fixture(side='SELL',party='maker',leg='first'){
 const previous=process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;process.env.PURITY_REGTEST_MAILBOX_NAMESPACE='pre-ready-abort-cycle-'+randomBytes(16).toString('hex');
 try{const d=terminalFixture(side,party,leg,Math.floor(Date.now()/1000)-2),c=JSON.parse(d.context),a=c.order.author_pubkey===d.actor?1:2,b=a===1?2:1,peerActor=c[a===1?'take':'order'].author_pubkey;
  return {...d,peerActor,a,b,peerAck:JSON.stringify(signRiskEvent(JSON.parse(d.ack),e=>{e.author_pubkey=peerActor;e.payload.abort_id=JSON.parse(d.abort).event_id;},b))};
 }finally{if(previous===undefined)delete process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;else process.env.PURITY_REGTEST_MAILBOX_NAMESPACE=previous;}
}
async function cycle(page,d,mode='normal'){
 await page.goto('/');return page.evaluate(async({d,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserPrivatePublisher:P,BrowserPrivateReceiver:R}=await import('/dist/private-relay.js'),hex=n=>n.toString(16).padStart(64,'0'),key=new Uint8Array(32).fill(57),id=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),aid=id(),bid=id();
  const initial=actor=>{const c=new w.BrowserSwapState(d.context,actor);try{const m=JSON.parse(c.snapshot());return {trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:actor},runtime:{},outbox:[]};}finally{c.free();}};
  let a=await J.create(aid,key,initial(d.actor),w),b=await J.create(bid,key,initial(d.peerActor),w),result;
  if(mode==='cold-peer'){b.close();b=await J.open(bid,key,w);}
  try{result=await a.withWriter(aw=>b.withWriter(async bw=>{
   const aid=await aw.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now}),ap=new P(aw,w,{clock:()=>d.now,timeout_ms:2000}),receiver=new R(w,()=>d.now),br=[];
   for(const [i,url] of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'].entries()){
    await ap.publishTerminalControl(aid,hex(d.a),url,{republish:i!==0});
    br.push(await receiver.receiveReady(d.context,d.peerActor,hex(d.b===1?21:22),url,(outer,source,check)=>bw.acceptPreReadyPeerAbort({outer_json:outer,private_key:hex(d.b===1?21:22),source,now_utc:d.now,check}),{timeout_ms:2000,check:()=>bw.check()}));
   }
   const received=await bw.read(),receipt=received.snapshot.private_material.pre_ready_peer_abort;
   const duplicate=await bw.acceptPreReadyPeerAbort({outer_json:receipt.outer_event_json,private_key:hex(d.b===1?21:22),source:receipt.first_source,now_utc:d.now});const after=await bw.read();
   let forgedDenied=false;const forged=structuredClone(after.snapshot);delete forged.private_material.pre_ready_peer_abort;try{await bw.commit(after.revision,forged);}catch{forgedDenied=true;}
   let staged,denied=false;try{staged=await bw.stageTerminalControl({inner_event_json:d.peerAck,now_utc:d.now});}catch{denied=true;}
   if(mode==='cold-peer')return {br,duplicate,received:received.snapshot,after:after.snapshot,forgedDenied,denied};
   if(denied)throw Error('warm peer ACK staging rejected');
   const bp=new P(bw,w,{clock:()=>d.now,timeout_ms:2000}),ar=[];
   for(const [i,url] of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'].entries()){
    await bp.publishTerminalControl(staged,hex(d.b),url,{republish:i!==0});
    ar.push(await receiver.receiveReady(d.context,d.actor,hex(d.a===1?21:22),url,(outer,source,check)=>aw.acceptPeerAbortAck({outer_json:outer,private_key:hex(d.a===1?21:22),source,now_utc:d.now,check}),{timeout_ms:2000,check:()=>aw.check()}));
   }
   return {br,ar,duplicate,forgedDenied,a:(await aw.read()).snapshot,b:(await bw.read()).snapshot};
  }));}finally{a.close();b.close();}
  const cold=await J.open(bid,key,w);try{result.cold=await cold.withWriter(async bw=>{let denied=false;try{await bw.stageTerminalControl({inner_event_json:d.peerAck,now_utc:d.now});}catch{denied=true;}return {denied,snapshot:(await bw.read()).snapshot};});if(mode==='backup')result.bundle=await cold.exportRecovery(new Uint8Array(32).fill(58));}finally{cold.close();}
  return {...result,bid};
 },{d,mode});
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome pre-READY peer ABORT/ACK ${side}/${party}/${leg} completes a protected two-client two-relay control cycle`,async({page})=>{
 const r=await cycle(page,fixture(side,party,leg));expect(r.br.map(x=>x.changed)).toEqual([1,0]);expect(r.ar.map(x=>x.changed)).toEqual([1,0]);expect(r.duplicate.changed).toBe(false);expect(r.forgedDenied).toBe(true);expect(r.cold.denied).toBe(true);
 for(const s of [r.a,r.b,r.cold.snapshot]){expect(s.state).toMatchObject({ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:true});expect(s.runtime.watch).toBeUndefined();expect(s.runtime.local_ready_json).toBeUndefined();expect(s.private_material.inventory_resolution).toBeUndefined();}
 expect(r.a.outbox).toHaveLength(1);expect(r.b.outbox).toHaveLength(1);expect(r.a.outbox[0]).toMatchObject({kind:'ABORT',acknowledged:true});expect(r.b.outbox[0]).toMatchObject({kind:'ABORT_ACK',acknowledged:true});expect(r.b.private_material.pre_ready_peer_abort.inner_event_id).toBe(r.a.outbox[0].action_id.split(':')[0]);expect(r.a.private_material.private_peer_abort_ack.abort_id).toBe(r.b.private_material.pre_ready_peer_abort.inner_event_id);expect(r.cold.snapshot.private_material).toEqual(r.b.private_material);
});
test('Chrome cold pre-READY client can first receive peer ABORT but cannot produce or send a fresh ACK',async({page})=>{const r=await cycle(page,fixture(),'cold-peer');expect(r.denied).toBe(true);expect(r.br.map(x=>x.changed)).toEqual([1,0]);expect(r.after.outbox).toEqual([]);expect(r.cold.snapshot.private_material).toEqual(r.after.private_material);});
test('Chrome encrypted pre-READY peer ABORT and local ACK history imports without cooperation authority',async({page,browser})=>{
 const r=await cycle(page,fixture(),'backup'),ctx=await browser.newContext(),p=await ctx.newPage();
 try{await p.goto('/');const s=await p.evaluate(async r=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),j=await J.importRecovery(r.bid,new Uint8Array(32).fill(59),new Uint8Array(32).fill(58),r.bundle,w);try{return (await j.withWriter(x=>x.read())).snapshot;}finally{j.close();}},r);expect(s.private_material.pre_ready_peer_abort).toEqual(r.b.private_material.pre_ready_peer_abort);expect(s.private_material.terminal_controls).toEqual(r.b.private_material.terminal_controls);expect(s.state.recovery_only).toBe(true);expect(s.runtime.watch).toBeUndefined();}finally{await ctx.close();}
});
for(const mode of ['quota','owner_close','after_durability','scope_after_durability'])test(`Chrome pre-READY peer ABORT ${mode} preserves the exact durable boundary`,async({page})=>{
 const d=fixture();await page.goto('/');const r=await page.evaluate(async({d,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),hex=n=>n.toString(16).padStart(64,'0'),c=new w.BrowserSwapState(d.context,d.peerActor),m=JSON.parse(c.snapshot());c.free();
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(57),j=await J.create(id,key,{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.peerActor},runtime:{},outbox:[]},w),ctx=JSON.parse(d.context),contact=ctx[d.b===1?'order':'take'],outer=w.seal_event(d.abort,JSON.stringify(contact),hex(d.a),JSON.stringify({nonce:hex(211),entropy:hex(212),aux:hex(213)}),d.now);
  let denied=false,injected=false,withdrawn=false,armed=false,before;const encrypt=crypto.subtle.encrypt.bind(crypto.subtle),put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set;
  try{await j.withWriter(async writer=>{
   before=(await writer.read()).snapshot;
   crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('pre_ready_peer_abort')){armed=true;if(mode==='owner_close'){injected=true;j.close();}}return result;};
   IDBObjectStore.prototype.put=function(...args){if(armed&&mode==='quota'){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};
   IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&mode.includes('after_durability')&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;if(mode==='after_durability')j.close();else withdrawn=true;callback.call(t,event);});}});return t;};
   try{await writer.acceptPreReadyPeerAbort({outer_json:outer,private_key:hex(d.b===1?21:22),source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},now_utc:d.now,check:()=>{if(withdrawn)throw Error('fixture scope withdrawn');}});}catch{denied=true;}
  });}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;j.close();}
  const cold=await J.open(id,key,w);try{return {denied,injected,before,saved:(await cold.withWriter(x=>x.read())).snapshot};}finally{cold.close();}
 },{d,mode});expect(r.denied).toBe(true);expect(r.injected).toBe(true);expect(r.saved.outbox).toEqual([]);expect(r.saved.state.recovery_only).toBe(true);expect(r.saved.runtime.watch).toBeUndefined();
 if(mode.includes('after_durability'))expect(r.saved.private_material.pre_ready_peer_abort.format).toBe('purity-browser-pre-ready-peer-abort-v1');else{expect(r.saved.private_material.pre_ready_peer_abort).toBeUndefined();expect(r.saved.runtime.pre_ready_abort_sources).toBeUndefined();}
});
