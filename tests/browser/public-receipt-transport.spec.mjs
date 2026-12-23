import {test,expect} from '@playwright/test';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {unwrap} from '../helpers/nostr.mjs';
import {publicReceiptEnvironment} from '../helpers/browser-public-receipt.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
async function execute(page,side,party,leg,mode,index,secondRelay,withdrawn=false){
 const e=await publicReceiptEnvironment(side,party,leg,String(Math.floor(Date.now()/1000))),base=e.base;await page.exposeFunction('publicReceiptQuery',(q,n)=>e.chainQuery(q,n));await page.goto('/');
 return page.evaluate(async data=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),s=data.base.snapshot,n=new w.BrowserSwapState(s.private_material.signed_context_json,s.private_material.local_author_pubkey),meta=JSON.parse(n.snapshot());n.free();const key=new Uint8Array(32).fill(51),j=await J.create(data.namespace,key,{trade_id:s.trade_id,agreement_id:s.agreement_id,state:meta.state,private_material:{signed_context_json:s.private_material.signed_context_json,local_author_pubkey:s.private_material.local_author_pubkey,negotiation_keys:s.private_material.negotiation_keys},runtime:{},outbox:[]},w),readers=Object.fromEntries(Object.entries(data.configs).map(([name,c])=>[name,new B(c,w,async(_u,o)=>new Response(JSON.stringify(await window.publicReceiptQuery(JSON.parse(o.body),name)),{headers:{'content-type':'application/json'}}),()=>data.now)]));let result;
  try{result=await j.withWriter(async writer=>{
   while(BigInt((await writer.read()).revision)<BigInt(data.base.revision)-1n){const r=await writer.read();await writer.commit(r.revision,r.snapshot);}let r=await writer.read();await writer.commit(r.revision,s);
   await writer.acceptPeerReceiptProposal({outer_json:data.outer,private_key:s.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'public',cursor:'81:1'},now_utc:data.now});const prior=await writer.read();let signatureApprovals=0,signs=0;
   const opts={first_backend:readers.first,second_backend:readers.second,parameters:data.parameters,lifetime_seconds:'300',clock:()=>data.now,approve:q=>{if(q.operation!=='CONSENT_PUBLIC_RECEIPT_SIGNATURE'||q.peer_proposal_id!==data.peer_id)throw Error('wrong public consent');signatureApprovals++;return true;},signer:req=>{if(req.purpose!=='public-receipt-signature')throw Error('wrong signer purpose');signs++;return w.sign_event(JSON.stringify(req.unsigned_event),data.key_scalar,'03'.padStart(64,'0'),data.now);}};
   await writer.stagePublicReceiptSignature(opts);const before=await writer.read();let approvals=0;const publication={first_backend:readers.first,second_backend:readers.second,parameters:data.parameters,clock:()=>data.now,approve:q=>{if(q.operation!=='AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION'||q.event_json!==before.snapshot.private_material.local_public_receipts[0].event_json)throw Error('wrong publication consent');approvals++;return true;}};
   const queued=await writer.stagePublicReceiptPublication(publication),saved=await writer.read();
   for(const name of ['reviewPublicReceiptDispatch','stagePublicReceiptSendAttempt','stagePublicReceiptSendOutcome'])if(typeof writer[name]!=='function')throw Error('protected public sender writer API required');
   const {BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js'),pub=new P(writer,w,{first_backend:readers.first,second_backend:readers.second,parameters:data.parameters,clock:()=>data.now}),urls=['ws://127.0.0.1:18877/ws',data.secondRelay??'ws://127.0.0.1:18878/ws'];
   let denied=false,deliveries,again;
   if(data.mode==='off'){try{await pub.publish(queued.event_id,urls);}catch{denied=true;}}
   else if(data.mode==='quota'){const put=IDBObjectStore.prototype.put,encrypt=crypto.subtle.encrypt.bind(crypto.subtle);let fail=false;crypto.subtle.encrypt=async(...args)=>{const value=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('public_receipt_send_attempts'))fail=true;return value;};IDBObjectStore.prototype.put=function(...args){if(fail){fail=false;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};try{await pub.publish(queued.event_id,urls,{send_public_receipts:()=>true});}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;crypto.subtle.encrypt=encrypt;}}
   else{
    const started=performance.now(),sendPublicReceipts=()=>true,Socket=globalThis.WebSocket;
    if(data.withdrawn)globalThis.WebSocket=class extends Socket{
     constructor(url){
      super(url);
      if(url===data.secondRelay)this.addEventListener('open',()=>withdrawal.abort());
     }
    };
    const withdrawal=new AbortController();
    try{deliveries=await pub.publish(queued.event_id,urls,{send_public_receipts:sendPublicReceipts,signal:withdrawal.signal});}
    finally{globalThis.WebSocket=Socket;}
    const first=await writer.read();data.first_stats={completed:first.snapshot.private_material.public_receipt_send_outcomes.at(-1).completed,acknowledged:first.snapshot.outbox.at(-1).acknowledged,elapsed_ms:Math.round(performance.now()-started)};
    if(!data.withdrawn)again=await pub.publish(queued.event_id,urls,{send_public_receipts:sendPublicReceipts});
   }
   const after=await writer.read(),{NostrRelaySocket}=await import('/dist/nostr-relay.js');let fetched;
   if(deliveries?.every(v=>v.status==='accepted'))fetched=await Promise.all(urls.map(url=>new Promise((resolve,reject)=>{const ws=new NostrRelaySocket(url,w,()=>data.now);let found;const stop=(error)=>{clearTimeout(timer);ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;ws.close();if(error)reject(error);else resolve(found);},timer=setTimeout(()=>stop(Error('public snapshot timeout')),3000);ws.onopen=()=>ws.send(JSON.stringify({type:'HELLO',request_id:'fetch-hello',versions:['1']}));ws.onerror=()=>stop(Error('public snapshot network'));ws.onmessage=m=>{try{const f=JSON.parse(m.data);if(f.type==='WELCOME')ws.send(JSON.stringify({type:'SUBSCRIBE',request_id:'public-fetch',subscription_id:'public-fetch',filter:{message_types:['TRADE_RECEIPT'],authors:[JSON.parse(before.snapshot.private_material.local_public_receipts[0].event_json).author_pubkey]}}));else if(f.type==='SNAPSHOT_EVENT'&&f.event.event_id===queued.event_id)found=w.validate_event(JSON.stringify(f.event),data.now);else if(f.type==='SNAPSHOT_END'){if(found!==w.validate_event(before.snapshot.private_material.local_public_receipts[0].event_json,data.now))throw Error('public snapshot original missing');stop();}else if(f.type==='ERROR')throw Error('public snapshot rejected');}catch(error){stop(error);}}})));
   return {queued,deliveries,again,fetched,first_stats:data.first_stats,denied,unchanged:JSON.stringify(saved)===JSON.stringify(after),before:saved.snapshot,after:after.snapshot,approvals,signatureApprovals,signs};
  });if(data.mode==='backup')result.bundle=await j.exportRecovery(new Uint8Array(32).fill(52));}finally{j.close();}
  result.namespace=data.namespace;const cold=await J.open(data.namespace,key,w);try{result.cold=await cold.withWriter(async writer=>{const before=await writer.read();let denied=false;try{const {BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js');await new P(writer,w,{first_backend:readers.first,second_backend:readers.second,parameters:data.parameters,clock:()=>data.now}).publish(before.snapshot.outbox.at(-1).action_id,['ws://127.0.0.1:18877/ws'],{send_public_receipts:()=>true});}catch{denied=true;}return {denied,unchanged:JSON.stringify(before)===JSON.stringify(await writer.read()),snapshot:before.snapshot};});}finally{cold.close();}return result;
 },{base,outer:e.outer,peer_id:e.peer.event_id,key_scalar:e.hex(e.number),now:e.f.now,parameters:e.parameters,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n])])),mode,secondRelay,withdrawn,namespace:(400+index).toString(16).padStart(4,'0').repeat(16)});
}
let index=0;
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome public sender ${side}/${party}/${leg} publishes original event to both actual relays after protected attempt and records exact ACK`,async({page})=>{const r=await execute(page,side,party,leg,'normal',index++);expect(r.deliveries.map(v=>v.status)).toEqual(['accepted','accepted']);expect(r.first_stats,JSON.stringify(r.first_stats)).toMatchObject({completed:true,acknowledged:true});expect(r.again.map(v=>v.status)).toEqual(['already_acknowledged','already_acknowledged']);expect(r.fetched).toHaveLength(2);expect(r.fetched[0]).toBe(r.fetched[1]);expect(r.after.private_material.public_receipt_send_attempts).toHaveLength(1);expect(r.after.private_material.public_receipt_send_outcomes).toHaveLength(1);expect(r.after.outbox.at(-1).acknowledged).toBe(true);expect(r.after.private_material.local_public_receipts).toEqual(r.before.private_material.local_public_receipts);expect(r.after.private_material.public_receipt_publications).toEqual(r.before.private_material.public_receipt_publications);expect(r.after.state).toEqual(r.before.state);expect(r.after.runtime).toEqual(r.before.runtime);expect(r.cold.denied).toBe(true);expect(r.cold.unchanged).toBe(true);});
for(const mode of ['off','quota'])test(`Chrome public sender ${mode} preserves original protected queue without transmission`,async({page})=>{const r=await execute(page,'SELL','maker','first',mode,index++);expect(r.denied).toBe(true);expect(r.unchanged).toBe(true);expect(r.after.outbox.at(-1).acknowledged).toBe(false);expect(r.after.private_material.public_receipt_send_attempts).toBeUndefined();});

for(const scenario of ['complete','missing-ack','withdrawn'])test({
 complete:'Chrome public send histories restore into a fresh isolated context with original ACK and no publication activation',
 'missing-ack':'public send recovery preserves accepted and unknown relay outcomes through cold reopen',
 withdrawn:'public send recovery keeps a partially delivered withdrawn attempt pending through cold reopen',
}[scenario],async({page,browser},testInfo)=>{
 const partial=scenario!=='complete',withdrawn=scenario==='withdrawn';
 const deliveredWithoutAck=[];
 const relay=partial?new WebSocketServer({host:'127.0.0.1',port:0}):null;
 if(relay){
  await once(relay,'listening');
  relay.on('connection',socket=>socket.on('message',raw=>{
   const message=JSON.parse(raw.toString());
   if(message[0]==='EVENT'){
    deliveredWithoutAck.push({eventId:unwrap(message[1]).event_id});
    socket.close();
   }
  }));
 }
 try{
 const secondRelay=relay?`ws://127.0.0.1:${relay.address().port}/ws`:undefined;
 const result=await execute(page,'SELL','maker','first','backup',index++,secondRelay,withdrawn),ctx=await browser.newContext(),p=await ctx.newPage();try{await p.goto('/');const restored=await p.evaluate(async({bundle,namespace,partial})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),key=new Uint8Array(32).fill(53);
  let j=await J.importRecovery(namespace,key,new Uint8Array(32).fill(52),bundle,w);
  if(partial){j.close();j=await J.open(namespace,key,w);}
  try{return await j.withWriter(async writer=>{const before=await writer.read();let denied=false,connections=0;const Socket=globalThis.WebSocket;
   if(partial)globalThis.WebSocket=class extends Socket{constructor(...args){connections++;super(...args);}};
   try{const {BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js');await new P(writer,w,{first_backend:{},second_backend:{},parameters:{},clock:()=>JSON.parse(before.snapshot.private_material.local_public_receipts[0].event_json).created_at}).publish(before.snapshot.outbox.at(-1).action_id,['ws://127.0.0.1:18877/ws'],{send_public_receipts:()=>true});}catch{denied=true;}finally{globalThis.WebSocket=Socket;}
   return {denied,connections,unchanged:JSON.stringify(before)===JSON.stringify(await writer.read()),snapshot:before.snapshot};});}finally{j.close();}}, {bundle:result.bundle,namespace:result.namespace,partial});expect(restored.denied).toBe(true);expect(restored.unchanged).toBe(true);expect(restored.snapshot.state.recovery_only).toBe(true);for(const key of ['local_public_receipts','public_receipt_publications','public_receipt_send_attempts','public_receipt_send_outcomes'])expect(restored.snapshot.private_material[key]).toEqual(result.after.private_material[key]);expect(restored.snapshot.outbox).toEqual(result.after.outbox);
  if(partial){
   expect(result.deliveries.map(row=>row.status)).toEqual(['accepted','unknown']);
   expect(result.again?.map(row=>row.status)??null).toEqual(withdrawn?null:['already_acknowledged','unknown']);
   const [attempt]=restored.snapshot.private_material.public_receipt_send_attempts;
   const [outcome]=restored.snapshot.private_material.public_receipt_send_outcomes;
   expect(restored.snapshot.private_material.public_receipt_send_attempts).toHaveLength(1);
   expect(restored.snapshot.private_material.public_receipt_send_outcomes).toHaveLength(1);
   expect(outcome.request_id).toBe(attempt.request_id);
   expect(outcome.completed).toBe(!withdrawn);
   expect(outcome.proof===null).toBe(withdrawn);
   expect(restored.snapshot.outbox.at(-1).acknowledged).toBe(!withdrawn);
   expect(outcome.results).toEqual(result.deliveries);
   expect(outcome.results[0].ack_json).not.toBeNull();
   expect(outcome.results[1]).toMatchObject({status:'unknown',code:'TransportUnknown',ack_json:null});
   expect(deliveredWithoutAck).toEqual(withdrawn?[]:[{eventId:result.queued.event_id}]);
   expect(restored.connections).toBe(0);
   await testInfo.attach(withdrawn?'withdrawn-receipt-cold-recovery':'partial-receipt-cold-recovery',{
    body:JSON.stringify({outcomes:outcome.results.map(row=>row.status),sameRequest:outcome.request_id===attempt.request_id,
     acknowledged:restored.snapshot.outbox.at(-1).acknowledged,isolated:restored.snapshot.state.recovery_only,
     denied:restored.denied,unchanged:restored.unchanged,connections:restored.connections,publishedWithoutAck:deliveredWithoutAck.length}),
    contentType:'application/json',
   });
  }
 }finally{await ctx.close();}
 }finally{
  if(relay){
   for(const socket of relay.clients)socket.terminate();
   await new Promise((resolve,reject)=>relay.close(error=>error?reject(error):resolve()));
  }
 }
});
