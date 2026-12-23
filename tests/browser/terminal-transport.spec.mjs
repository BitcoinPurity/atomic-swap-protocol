import {test,expect} from '@playwright/test';
import {terminalFixture} from '../helpers/terminal-controls.mjs';
import {WebSocketServer} from 'ws';
import {independentlyOpen} from '../helpers/private-envelope.mjs';
const at=Number(process.env.PURITY_TERMINAL_CLOCK??Math.floor(Date.now()/1000))-2;
let server,url,mode,frames=[];
test.beforeAll(async()=>{
 server=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise(r=>server.once('listening',r));url=`ws://127.0.0.1:${server.address().port}`;
 server.on('connection',ws=>ws.on('message',raw=>{const m=JSON.parse(raw);if(m[0]!=='EVENT')return;frames.push(m);if(mode==='drop'){ws.close();return;}ws.send(JSON.stringify(['OK',mode==='wrong'?'ab'.repeat(32):m[1].id,mode!=='reject',mode==='reject'?'rate-limited: fixture':'']));}));
});
test.afterAll(async()=>{for(const ws of server.clients)ws.terminate();await new Promise(r=>server.close(r));});
async function setup(page,data,namespace,run){
 await page.goto('/');return page.evaluate(async({data,namespace,run,url})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');
  const native=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(native.snapshot()),key=new Uint8Array(32).fill(79),j=await BrowserSwapJournal.create(namespace,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]},wasm);
  let result;
  try{result=await j.withWriter(async w=>{
   let x=await w.read();native.record_local_ready(data.ready,true,data.now);const checkpoint=JSON.parse(native.snapshot()),agreement=JSON.parse(wasm.validate_swap_agreement(...['order','take','accept'].map(k=>JSON.stringify(JSON.parse(data.context)[k])),JSON.stringify(JSON.parse(data.context).asset_limits),data.now));
   x.snapshot.state=checkpoint.state;x.snapshot.runtime={control:checkpoint,local_ready_json:data.ready,watch_pause_causes:[],watch:{format:'purity-browser-watch-v1',local_author_pubkey:data.actor,round:'0',paused:false,checked_at_utc:data.now,legs:Object.fromEntries(['first','second'].map(n=>[n,{chain_profile:agreement[n].chain_profile,script_pubkey:agreement[n].script_pubkey,birthday_height:'1',birthday_block_hash:null,last:null,known_outputs:[],known_spends:[],error:null,reorg_seen:false}]))}};
   x.snapshot.outbox.push({action_id:JSON.parse(data.ready).event_id+':READY',kind:'READY',payload:{inner_event_json:data.ready},acknowledged:false});await w.commit(x.revision,x.snapshot);
   const publish=async(id,before,first)=>{
    let now=data.now;const {BrowserPrivatePublisher}=await import('/dist/private-relay.js'),publisher=new BrowserPrivatePublisher(w,wasm,{clock:()=>now,timeout_ms:2000}),context=JSON.parse(data.context),key=(context.order.author_pubkey===data.actor?1:2).toString(16).padStart(64,'0');
    if(typeof publisher.publishTerminalControl!=='function')throw Error('protected terminal publication missing');
    if(run.startsWith('fault_')){
     const kind=run.split('_')[2],cancel=new AbortController();let clock=data.now,committed=false;
     const proxy={...w,stageTerminalAttempt:async(options)=>{if(kind==='storage')throw Error('fixture attempt storage failure');await w.stageTerminalAttempt(options);committed=true;if(kind==='cancel')cancel.abort();if(kind==='expire')clock=JSON.parse(first.outbox.at(-1).payload.inner_event_json).expires_at;},stageTerminalDelivery:async(options)=>{
      if(kind==='delivery')throw Error('fixture delivery storage failure');
      const encrypt=crypto.subtle.encrypt.bind(crypto.subtle);if(kind==='deliveryexpire'||kind==='deliverycancel')crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('terminal_deliveries')){if(kind==='deliverycancel')cancel.abort();else clock=JSON.parse(first.outbox.at(-1).payload.inner_event_json).expires_at;}return result;};
      try{return await w.stageTerminalDelivery(options);}finally{crypto.subtle.encrypt=encrypt;}
     }};
     let result;try{result=await new BrowserPrivatePublisher(proxy,wasm,{clock:()=>clock,timeout_ms:1000}).publishTerminalControl(id,kind==='signer'?'03'.padStart(64,'0'):key,url,{signal:cancel.signal});}catch{result={status:'local_failure'};}
     const after=await w.read();return {id,before,first,result,committed,after:after.snapshot};
    }
    const a=await publisher.publishTerminalControl(id,key,'ws://127.0.0.1:18877/ws');now=String(BigInt(now)+2n);
    const automatic=await publisher.publishTerminalControl(id,key,'ws://127.0.0.1:18878/ws'),b=await publisher.publishTerminalControl(id,key,'ws://127.0.0.1:18878/ws',{republish:true}),after=await w.read();
    return {id,before,first,a,b,automatic,after:after.snapshot};
   };
   if(run==='ordinary'){
    x=await w.read();const before=x.revision;x.snapshot.outbox.push({action_id:JSON.parse(data.abort).event_id+':ABORT',kind:'ABORT',payload:{inner_event_json:data.abort},acknowledged:false});let rejected=false;try{await w.commit(x.revision,x.snapshot);}catch{rejected=true;}return {rejected,unchanged:(await w.read()).revision===before};
   }
   if(typeof w.stageTerminalControl!=='function')throw Error('protected terminal staging missing');
   if(run==='ack'||run==='publish_ack'||run.startsWith('fault_ack_')){
    x=await w.read();const context=JSON.parse(data.context),own=context[context.order.author_pubkey===data.actor?'order':'take'],sender=context.order.author_pubkey===data.actor?2:1,hex=n=>n.toString(16).padStart(64,'0');
    const outer=wasm.seal_event(data.peer_abort,JSON.stringify(own),hex(sender),JSON.stringify({nonce:hex(81),entropy:hex(82),aux:hex(83)}),data.now),decoded=JSON.parse(wasm.open_browser_peer_abort(data.context,data.actor,outer,hex(context.order.author_pubkey===data.actor?21:22),data.now));
    native.halt('ABORT');const saved=JSON.parse(native.snapshot());x.snapshot.state=saved.state;x.snapshot.runtime.control=saved;x.snapshot.runtime.watch.paused=true;x.snapshot.runtime.watch_pause_causes=[{reason:'PEER_ABORT',leg:null,round:'0',observed_at_utc:data.now,tip_hash:null}];
    x.snapshot.private_material.private_peer_abort={...decoded,outer_event_json:outer,first_source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'terminal',cursor:'42:1'},received_at_utc:data.now};await w.commit(x.revision,x.snapshot);
    const before=await w.read(),id=await w.stageTerminalControl({inner_event_json:data.ack,now_utc:data.now}),after=await w.read();return run==='publish_ack'||run.startsWith('fault_ack_')?publish(id,before.snapshot,after.snapshot):{id,before:before.snapshot,first:after.snapshot};
   }
   if(run==='storage'){
    const before=await w.read(),encrypt=crypto.subtle.encrypt.bind(crypto.subtle),put=IDBObjectStore.prototype.put;let fail=false,rejected=false;
    crypto.subtle.encrypt=async(...args)=>{const bytes=new TextDecoder().decode(args[2]);const value=await encrypt(...args);if(bytes.includes('terminal_controls'))fail=true;return value;};
    IDBObjectStore.prototype.put=function(...args){if(fail){fail=false;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};
    try{await w.stageTerminalControl({inner_event_json:data.abort,now_utc:data.now});}catch{rejected=true;}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;}
    const after=await w.read();return {rejected,unchanged:after.revision===before.revision&&JSON.stringify(after.snapshot)===JSON.stringify(before.snapshot)};
   }
   if(run==='callback'){
    const before=await w.read();let calls=0,rejected=false;const options={inner_event_json:data.abort,now_utc:data.now};
    options.check=()=>{calls++;options.check=()=>{};if(calls>1)throw Error('fixture withdrawal');};
    try{await w.stageTerminalControl(options);}catch{rejected=true;}return {rejected,calls,unchanged:(await w.read()).revision===before.revision};
   }
   const before=await w.read(),id=await w.stageTerminalControl({inner_event_json:data.abort,now_utc:data.now}),first=await w.read(),again=await w.stageTerminalControl({inner_event_json:data.abort,now_utc:data.now}),last=await w.read();
   if(run==='publish_abort'||run.startsWith('fault_abort_'))return publish(id,before.snapshot,first.snapshot);
   let ordinaryAckDenied=false;const copy=structuredClone(last.snapshot);copy.outbox.at(-1).acknowledged=true;try{await w.commit(last.revision,copy);}catch{ordinaryAckDenied=true;}
   return {id,again,duplicateRevision:first.revision===last.revision,ordinaryAckDenied,first:first.snapshot,before:before.snapshot};
  });}finally{j.close();native.free();}
  const cold=await BrowserSwapJournal.open(namespace,key,wasm);try{result.cold=await cold.withWriter(async w=>{const before=await w.read();let denied=false,publishDenied;
   try{await w.stageTerminalControl({inner_event_json:data.abort,now_utc:data.now});}catch{denied=true;}
   if(run.startsWith('publish')||run.startsWith('fault')){const {BrowserPrivatePublisher}=await import('/dist/private-relay.js');try{await new BrowserPrivatePublisher(w,wasm,{clock:()=>data.now}).publishTerminalControl(result.id,'01'.padStart(64,'0'),'ws://127.0.0.1:18877/ws');publishDenied=false;}catch{publishDenied=true;}}
   return {denied,publishDenied,unchanged:(await w.read()).revision===before.revision,snapshot:(await w.read()).snapshot};});}finally{cold.close();}return result;
 },{data,namespace,run,url});
}
test('ordinary Chrome journal commits cannot inject signed terminal outbox actions',async({page})=>{
 const r=await setup(page,terminalFixture('SELL','maker','first',at),'d0'.repeat(32),'ordinary');expect(r.rejected).toBe(true);expect(r.unchanged).toBe(true);
});
test('Chrome staging retains the originally captured withdrawal check if that callback mutates its options',async({page})=>{
 const r=await setup(page,terminalFixture('SELL','maker','first',at),'cf'.repeat(32),'callback');expect(r.rejected).toBe(true);expect(r.calls).toBeGreaterThan(1);expect(r.unchanged).toBe(true);
});
test('Chrome protected staging storage failure preserves the exact original checkpoint and READY duty',async({page})=>{
 const r=await setup(page,terminalFixture('SELL','maker','first',at),'ce'.repeat(32),'storage');expect(r.rejected).toBe(true);expect(r.unchanged).toBe(true);expect(r.cold.snapshot.state.ready_sent).toBe(true);expect(r.cold.snapshot.private_material.terminal_controls).toBeUndefined();
});
let ackIndex=0;for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
 const namespace=(180+ackIndex++).toString(16).repeat(32);
 test(`protected Chrome ACK stages ${side}/${party}/${leg} only for exact already persisted peer ABORT`,async({page})=>{
  const d=terminalFixture(side,party,leg,at),r=await setup(page,d,namespace,'ack');expect(r.id).toBe(JSON.parse(d.ack).event_id+':ABORT_ACK');expect(r.first.state).toEqual(r.before.state);expect(r.first.runtime.watch).toEqual(r.before.runtime.watch);expect(r.first.private_material.private_peer_abort).toEqual(r.before.private_material.private_peer_abort);expect(r.first.outbox.slice(0,-1)).toEqual(r.before.outbox);expect(r.first.private_material.terminal_controls.ABORT_ACK.inner_event_json).toBe(d.ack);expect(r.cold.denied).toBe(true);expect(r.cold.snapshot.private_material.terminal_controls).toEqual(r.first.private_material.terminal_controls);
 });
}
let i=0;for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
 const namespace=(210+i++).toString(16).repeat(32);
 test(`protected Chrome ABORT stages ${side}/${party}/${leg} atomically, preserves duties and cold reopen cannot restage`,async({page})=>{
  const d=terminalFixture(side,party,leg,at),r=await setup(page,d,namespace,'stage');expect(r.id).toBe(JSON.parse(d.abort).event_id+':ABORT');expect(r.again).toBe(r.id);expect(r.duplicateRevision).toBe(true);expect(r.ordinaryAckDenied).toBe(true);expect(r.first.state).toEqual({...r.before.state,recovery_only:true});expect(r.first.runtime.watch.paused).toBe(true);expect(r.first.runtime.watch.legs).toEqual(r.before.runtime.watch.legs);expect(r.first.runtime.watch_pause_causes.map(x=>x.reason)).toContain('LOCAL_ABORT');expect(r.first.outbox.slice(0,-1)).toEqual(r.before.outbox);expect(r.first.private_material.terminal_controls.ABORT.inner_event_json).toBe(d.abort);expect(r.cold.denied).toBe(true);expect(r.cold.unchanged).toBe(true);expect(r.cold.snapshot.private_material.terminal_controls).toEqual(r.first.private_material.terminal_controls);
 });
}
let publishIndex=0;for(const kind of ['abort','ack'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
 const namespace=(110+publishIndex++).toString(16).repeat(32);
 test(`Chrome publishes protected ${kind} ${side}/${party}/${leg} to two Rust relays with exact ACK and no cold resend`,async({page})=>{
  const d=terminalFixture(side,party,leg,at),r=await setup(page,d,namespace,'publish_'+kind);expect(r.a.status).toBe('accepted');expect(r.b.status).toBe('accepted');expect(r.automatic.status).toBe('already_acknowledged');expect(r.after.state).toEqual(r.first.state);expect(r.after.runtime.watch).toEqual(r.first.runtime.watch);expect(r.after.private_material.terminal_controls).toEqual(r.first.private_material.terminal_controls);expect(r.after.private_material.terminal_attempts).toHaveLength(2);expect(r.after.private_material.terminal_deliveries).toHaveLength(2);expect(r.after.outbox.at(-1).acknowledged).toBe(true);expect(r.cold.publishDenied).toBe(true);expect(r.cold.unchanged).toBe(true);
  for(const attempt of r.after.private_material.terminal_attempts)expect(await independentlyOpen(JSON.parse(attempt.outer_json),(d.actor===JSON.parse(d.context).order.author_pubkey?22:21).toString(16).padStart(64,'0'))).toEqual(JSON.parse(kind==='abort'?d.abort:d.ack));
 });
}
let faultIndex=0;for(const kind of ['abort','ack'])for(const failure of ['reject','drop','wrong','storage','cancel','expire','delivery','signer','deliveryexpire','deliverycancel']){
 test(`Chrome protected ${kind} ${failure} retains exact attempts, isolation and recovery duties`,async({page})=>{
  mode=failure;frames=[];const d=terminalFixture('SELL','maker','first',at),r=await setup(page,d,(40+faultIndex++).toString(16).repeat(32),'fault_'+kind+'_'+failure),attempts=r.after.private_material.terminal_attempts??[],deliveries=r.after.private_material.terminal_deliveries??[];
  expect(r.result.status).toBe(failure==='reject'?'rejected':['drop','wrong','expire'].includes(failure)?'unknown':'local_failure');expect(r.after.state).toEqual(r.first.state);expect(r.after.runtime.watch).toEqual(r.first.runtime.watch);expect(r.after.private_material.terminal_controls).toEqual(r.first.private_material.terminal_controls);expect(r.after.outbox.at(-1).acknowledged).toBe(false);
  expect(attempts).toHaveLength(['storage','signer'].includes(failure)?0:1);expect(deliveries).toHaveLength(['storage','signer','cancel','delivery','deliveryexpire','deliverycancel'].includes(failure)?0:1);expect(frames).toHaveLength(['storage','signer','cancel','expire'].includes(failure)?0:1);expect(r.cold.publishDenied).toBe(true);expect(r.cold.unchanged).toBe(true);expect(r.cold.snapshot.private_material.terminal_attempts??[]).toEqual(attempts);
  if(attempts.length)expect(await independentlyOpen(JSON.parse(attempts[0].outer_json),'16'.padStart(64,'0'))).toEqual(JSON.parse(kind==='abort'?d.abort:d.ack));
 });
}
