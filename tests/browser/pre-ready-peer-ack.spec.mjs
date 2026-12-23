import {test,expect} from '@playwright/test';
import {peerAckFixture} from '../helpers/peer-abort-ack.mjs';
import {randomBytes} from 'node:crypto';
function fixture(side='SELL',party='maker',leg='first'){
 const previous=process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;process.env.PURITY_REGTEST_MAILBOX_NAMESPACE='pre-ready-ack-'+randomBytes(16).toString('hex');
 try{return peerAckFixture(side,party,leg,Math.floor(Date.now()/1000)-2);}finally{if(previous===undefined)delete process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;else process.env.PURITY_REGTEST_MAILBOX_NAMESPACE=previous;}
}
async function receive(page,d,mode='network'){
 await page.goto('/');return page.evaluate(async({d,mode})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal:Journal}=await import('/dist/journal.js'),{BrowserPrivateReceiver:Receiver}=await import('/dist/private-relay.js');
  const native=new wasm.BrowserSwapState(d.context,d.actor),m=JSON.parse(native.snapshot());native.free();const key=new Uint8Array(32).fill(67),id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
  let j=await Journal.create(id,key,{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]},wasm),result;
  if(mode==='cold-first'){await j.withWriter(w=>w.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now}));j.close();j=await Journal.open(id,key,wasm);}
  try{result=await j.withWriter(async writer=>{
   if(mode!=='cold-first')await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now});const before=await writer.read(),options={outer_json:d.outer,private_key:d.private_key,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},now_utc:d.now};
   if(['quota','owner_close','after_durability','scope_after_durability'].includes(mode)){
    const encrypt=crypto.subtle.encrypt.bind(crypto.subtle),put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set;let armed=false,injected=false,withdrawn=false,denied=false;
    options.check=()=>{if(withdrawn)throw Error('fixture captured scope withdrawn');};
    crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('private_peer_abort_ack')){armed=true;if(mode==='owner_close'){injected=true;j.close();}}return result;};
    IDBObjectStore.prototype.put=function(...args){if(armed&&mode==='quota'){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};
    IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&['after_durability','scope_after_durability'].includes(mode)&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;if(mode==='after_durability')j.close();else withdrawn=true;callback.call(t,event);});}});return t;};
    try{await writer.acceptPeerAbortAck(options);}catch{denied=true;}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;}
    return {before:before.snapshot,injected,denied};
   }
   const {NostrRelaySocket}=await import('/dist/nostr-relay.js'),publish=(url,raw)=>new Promise((resolve,reject)=>{
    const socket=new NostrRelaySocket(url,wasm),event=JSON.parse(raw),timer=setTimeout(()=>{socket.close();reject(Error('fixture publication timeout'));},2000);
    const finish=(error)=>{clearTimeout(timer);socket.close();error?reject(error):resolve();};
    socket.onopen=()=>socket.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));socket.onerror=()=>finish(Error('fixture relay unavailable'));
    socket.onmessage=msg=>{const f=JSON.parse(msg.data);if(f.type==='WELCOME')socket.send(JSON.stringify({type:'PUBLISH',request_id:'publish-ack',event}));else if(f.type==='ACK')finish(f.request_id==='publish-ack'&&f.event_id===event.event_id&&f.accepted===true?undefined:Error('fixture ACK rejected'));};
   });
   const receiver=new Receiver(wasm,()=>d.now),received=[];
   for(const [url,raw] of [['ws://127.0.0.1:18877/ws',d.outer],['ws://127.0.0.1:18878/ws',d.copy]]){
    await publish(url,raw);received.push(await receiver.receiveReady(d.context,d.actor,d.private_key,url,(outer,source,check)=>writer.acceptPeerAbortAck({outer_json:outer,private_key:d.private_key,source,now_utc:d.now,check}),{timeout_ms:2000,check:()=>writer.check()}));
   }
   const saved=await writer.read(),receipt=saved.snapshot.private_material.private_peer_abort_ack,again=await writer.acceptPeerAbortAck({...options,source:{...options.source,...receipt.first_source},now_utc:String(BigInt(d.now)+1n)}),duplicate=await writer.read();
   const forged=structuredClone(saved.snapshot);forged.private_material.private_peer_abort_ack.abort_id='ab'.repeat(32);let forgedDenied=false;try{await writer.commit(saved.revision,forged);}catch{forgedDenied=true;}
   let expiredDenied=false;try{await writer.acceptPeerAbortAck({...options,now_utc:JSON.parse(d.peer_ack).expires_at});}catch{expiredDenied=true;}
   return {before:before.snapshot,saved:saved.snapshot,received,again,duplicateRevision:saved.revision===duplicate.revision,forgedDenied,expiredDenied};
  });}finally{j.close();}
  const cold=await Journal.open(id,key,wasm);try{result.cold=await cold.withWriter(async writer=>{let outboundDenied=false;try{await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now});}catch{outboundDenied=true;}return {outboundDenied,snapshot:(await writer.read()).snapshot};});
   if(mode==='backup')result.bundle=await cold.exportRecovery(new Uint8Array(32).fill(68));
  }finally{cold.close();}return {...result,id};
 },{d,mode});
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome pre-READY peer ACK ${side}/${party}/${leg} crosses two relays without inventing READY or spending authority`,async({page})=>{
 const d=fixture(side,party,leg),r=await receive(page,d);expect(r.received.map(x=>x.changed)).toEqual([1,0]);expect(r.received.every(x=>x.snapshot_complete&&x.received>=1)).toBe(true);expect(r.again.changed).toBe(false);expect(r.duplicateRevision).toBe(true);expect(r.forgedDenied).toBe(true);expect(r.expiredDenied).toBe(true);
 expect(r.saved.state).toEqual(r.before.state);expect(r.saved.outbox).toEqual(r.before.outbox);expect(r.saved.runtime.watch).toBeUndefined();expect(r.saved.runtime.local_ready_json).toBeUndefined();expect(r.saved.private_material.terminal_controls).toEqual(r.before.private_material.terminal_controls);expect(r.saved.private_material.private_peer_abort_ack.format).toBe('purity-browser-pre-ready-peer-abort-ack-v1');expect(Object.keys(r.saved.runtime.private_abort_ack_sources)).toHaveLength(2);expect(r.cold.snapshot.private_material).toEqual(r.saved.private_material);expect(r.cold.outboundDenied).toBe(true);
});
test('Chrome cold pre-READY journal may first receive ACK while retaining all original quarantine',async({page})=>{const d=fixture(),r=await receive(page,d,'cold-first');expect(r.received.map(x=>x.changed)).toEqual([1,0]);expect(r.saved.state).toEqual(r.before.state);expect(r.saved.outbox).toEqual(r.before.outbox);expect(r.cold.outboundDenied).toBe(true);expect(r.cold.snapshot.state.recovery_only).toBe(true);});
for(const mode of ['quota','owner_close','after_durability','scope_after_durability'])test(`Chrome pre-READY peer ACK ${mode} preserves the actual durable boundary`,async({page})=>{
 const d=fixture(),r=await receive(page,d,mode);expect(r.injected).toBe(true);expect(r.denied,JSON.stringify({injected:r.injected,saved:!!r.cold.snapshot.private_material.private_peer_abort_ack})).toBe(true);expect(r.cold.outboundDenied).toBe(true);expect(r.cold.snapshot.state).toEqual(r.before.state);expect(r.cold.snapshot.outbox).toEqual(r.before.outbox);
 if(mode.includes('after_durability'))expect(r.cold.snapshot.private_material.private_peer_abort_ack.format).toBe('purity-browser-pre-ready-peer-abort-ack-v1');else{expect(r.cold.snapshot.private_material.private_peer_abort_ack).toBeUndefined();expect(r.cold.snapshot.runtime.private_abort_ack_sources).toBeUndefined();}
});
test('Chrome encrypted pre-READY ACK backup imports without READY, watch or new sending permission',async({page,browser})=>{
 const d=fixture(),r=await receive(page,d,'backup');expect(r.bundle).not.toContain(JSON.parse(d.peer_ack).event_id);const ctx=await browser.newContext(),p=await ctx.newPage();
 try{await p.goto('/');const restored=await p.evaluate(async({d,r})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:Journal}=await import('/dist/journal.js'),j=await Journal.importRecovery(r.id,new Uint8Array(32).fill(69),new Uint8Array(32).fill(68),r.bundle,w);try{return await j.withWriter(async writer=>{let denied=false;try{await writer.stageTerminalControl({inner_event_json:d.abort,now_utc:d.now});}catch{denied=true;}return {denied,snapshot:(await writer.read()).snapshot};});}finally{j.close();}},{d,r});expect(restored.denied).toBe(true);expect(restored.snapshot.private_material.private_peer_abort_ack).toEqual(r.saved.private_material.private_peer_abort_ack);expect(restored.snapshot.runtime.private_abort_ack_sources).toEqual(r.saved.runtime.private_abort_ack_sources);expect(restored.snapshot.runtime.watch).toBeUndefined();expect(restored.snapshot.runtime.local_ready_json).toBeUndefined();expect(restored.snapshot.state.recovery_only).toBe(true);
 }finally{await ctx.close();}
});
