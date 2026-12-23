import {createRequire} from 'node:module';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {fundingNotice} from '../helpers/funding-notice.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {independentlyOpen} from '../helpers/private-envelope.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixtureClock=Number(process.env.PURITY_FUNDING_NOTICE_CLOCK??Math.floor(Date.now()/1000))-2;
let selected,mode='accept',frames=[],socketServer,url;const servers=[],endpoints={};
test.beforeAll(async()=>{
 for(const name of ['first','second']){const server=createServer(async(req,res)=>{let raw='';for await(const p of req)raw+=p;res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify(recoveryIndex(wasm,selected.legs[name],selected.now,[],JSON.parse(raw))));});await new Promise(r=>server.listen(0,'127.0.0.1',r));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;}
 socketServer=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise(r=>socketServer.once('listening',r));url=`ws://127.0.0.1:${socketServer.address().port}`;
 socketServer.on('connection',ws=>ws.on('message',raw=>{const m=JSON.parse(raw);if(m[0]!=='EVENT')return;frames.push(m);if(mode==='drop'){ws.close();return;}ws.send(JSON.stringify(['OK',mode==='wrong'?'ab'.repeat(32):m[1].id,mode!=='reject',mode==='reject'?'rate-limited: fixture':'']));}));
});
test.afterAll(async()=>{for(const ws of socketServer.clients)ws.terminate();await new Promise(r=>socketServer.close(r));for(const server of servers)await new Promise(r=>server.close(r));});
function data(side,party,leg,namespace){const f=fundingReviewFixture(side,party,1,fixtureClock);if(leg==='second')mineFundingObservation(f,'first');selected=f;const {built,final,...request}=f.candidates[leg];return {context:JSON.stringify(f.context),actor:f.actor(leg),leg,raw:JSON.stringify(request),notice:JSON.stringify(fundingNotice(f,leg)),peer_notice:JSON.stringify(leg==='second'?f.candidates.second.first_notice:fundingNotice(f,'second')),now:f.now,namespace,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(f.legs[n],{endpoint:endpoints[n]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]},height:leg==='second'?'102':undefined};}
async function send(page,d,options={}){await page.goto('/');return page.evaluate(async({d,options,url})=>{
 const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserPrivatePublisher}=await import('/dist/private-relay.js');
 const initial=new wasm.BrowserSwapState(d.context,d.actor),meta=JSON.parse(initial.snapshot());initial.free();const key=new Uint8Array(32).fill(61),j=await BrowserSwapJournal.create(d.namespace,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]},wasm);let result;
 try{result=await j.withWriter(async writer=>{const readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>d.now)])),w=new BrowserSwapWatcher(writer,d.context,d.actor,wasm,readers,{clock:()=>d.now}),stop=new AbortController();let value;
  await w.run(async()=>{if(typeof w.queueLocalFundingNotice!=='function')throw Error('local FUNDING_NOTICE queue missing');const pair=JSON.parse(d.raw).funding;await w.queueLocalReady(JSON.stringify(pair.initiator_ready.author_pubkey===d.actor?pair.initiator_ready:pair.participant_ready));await w.recordPeerReady(JSON.stringify(pair.initiator_ready.author_pubkey===d.actor?pair.participant_ready:pair.initiator_ready));await w.freezeFunding(d.raw,[d.locator],d.height);const id=await w.queueLocalFundingNotice(d.notice),before=await writer.read();let committed=false,at=d.now;const aborted=new AbortController();
   const wrapped={...writer,commit:async(r,s)=>{if(!committed&&Object.keys(s.private_material).some(k=>k.startsWith('private_relay_attempt_'))){if(options.storage)throw Error('fixture storage failure');const next=await writer.commit(r,s);committed=true;if(options.cancel)aborted.abort();if(options.expire)at=JSON.parse(d.notice).expires_at;return next;}return writer.commit(r,s);}};
   const publisher=new BrowserPrivatePublisher(wrapped,wasm,{clock:()=>at,timeout_ms:2000});if(typeof publisher.publishFundingNotice!=='function')throw Error('FUNDING_NOTICE publisher missing');const scalar=d.actor===JSON.parse(d.context).order.author_pubkey?1:2;let a,b,automatic;
   try{a=await publisher.publishFundingNotice(id,scalar.toString(16).padStart(64,'0'),options.relay??url,{signal:aborted.signal});if(options.two){automatic=await publisher.publishFundingNotice(id,scalar.toString(16).padStart(64,'0'),'ws://127.0.0.1:18878/ws');b=await publisher.publishFundingNotice(id,scalar.toString(16).padStart(64,'0'),'ws://127.0.0.1:18878/ws',{republish:true});}}catch{a={status:'local_failure'};}
   const after=await writer.read();value={a,b,automatic,notice:after.snapshot.private_material.local_funding_notice,attempts:Object.entries(after.snapshot.private_material).filter(([k])=>k.startsWith('private_relay_attempt_')).map(([,v])=>v),acked:after.snapshot.outbox.at(-1).acknowledged,stateSame:JSON.stringify(before.snapshot.state)===JSON.stringify(after.snapshot.state),codes:Object.entries(after.snapshot.runtime).filter(([k])=>k.startsWith('private_relay_delivery_')).map(([,v])=>v.code),sourceRevision:before.revision,committed};stop.abort();
  },stop.signal);return value;
 });}finally{j.close();}
 const cold=await BrowserSwapJournal.open(d.namespace,key,wasm);try{result.cold=await cold.withWriter(async w=>{const v=(await w.read()).snapshot;return {isolated:v.state.recovery_only,notice:v.private_material.local_funding_notice,attempts:Object.keys(v.private_material).filter(k=>k.startsWith('private_relay_attempt_')).length};});}finally{cold.close();}return result;
},{d,options,url});}
test('Chrome publishes exact frozen notices through two replaceable Rust relays in all eight mappings and cold opens only observe',async({page})=>{
 let i=0;for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){const d=data(side,party,leg,(80+i++).toString(16).repeat(32)),v=await send(page,d,{relay:'ws://127.0.0.1:18877/ws',two:true});expect(v.a.status,JSON.stringify(v.codes)).toBe('accepted');expect(v.b.status).toBe('accepted');expect(v.automatic.status).toBe('already_acknowledged');expect(v.acked).toBe(true);expect(v.stateSame).toBe(true);expect(v.cold.isolated).toBe(true);expect(v.cold.notice).toEqual(v.notice);expect(v.attempts).toHaveLength(2);for(const a of v.attempts)expect(await independentlyOpen(JSON.parse(a.outer_json),(d.actor===JSON.parse(d.context).order.author_pubkey?22:21).toString(16).padStart(64,'0'))).toEqual(JSON.parse(d.notice));}
});
test('Chrome notice rejected/unknown ACK and cancelled/expired/failed storage preserve encrypted attempt without money authority',async({page})=>{
 for(const [i,kind] of ['reject','drop','wrong','storage','cancel','expire'].entries()){mode=kind;frames=[];const d=data('SELL','maker','first',(100+i).toString(16).repeat(32)),v=await send(page,d,{[kind]:true});expect(v.acked).toBe(false);expect(v.stateSame).toBe(true);expect(v.cold.isolated).toBe(true);expect(v.a.status,kind+JSON.stringify(v.codes)).toBe(kind==='reject'?'rejected':['drop','wrong','expire'].includes(kind)?'unknown':'local_failure');expect(frames).toHaveLength(['storage','cancel','expire'].includes(kind)?0:1);expect(v.attempts).toHaveLength(kind==='storage'?0:1);}
 mode='accept';
});

async function receive(page,d,namespace,settings={}){
 return page.evaluate(async({d,namespace,settings})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const context=JSON.parse(d.context),actor=[context.order.author_pubkey,context.take.author_pubkey].find(k=>k!==d.actor),control=new wasm.BrowserSwapState(d.context,actor),meta=JSON.parse(control.snapshot());control.free();
  const key=new Uint8Array(32).fill(62),j=await BrowserSwapJournal.create(namespace,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.context,local_author_pubkey:actor},runtime:{},outbox:[]},wasm);let value;
  try{value=await j.withWriter(async writer=>{
   const proxy={...writer,commit:async(r,s)=>{if(settings.storage&&s.private_material.private_peer_funding_notice!==undefined)throw Error('fixture notice storage failure');return writer.commit(r,s);}};
   const readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>d.now)])),w=new BrowserSwapWatcher(proxy,d.context,actor,wasm,readers,{clock:()=>d.now}),stop=new AbortController();let first,second,error,before,denied=false;
   await w.run(async()=>{
    const own=JSON.parse(d.notice).payload.ready_events.find(e=>e.author_pubkey===actor);await w.queueLocalReady(JSON.stringify(own));before=(await writer.read()).snapshot;
    const privateKey=(actor===context.order.author_pubkey?21:22).toString(16).padStart(64,'0');
    try{first=await w.pollPrivateControl(privateKey,'ws://127.0.0.1:18877/ws',{timeout_ms:1200});if(!settings.storage)second=await w.pollPrivateControl(privateKey,'ws://127.0.0.1:18878/ws',{timeout_ms:1200});}catch(e){error=String(e);}
    if(settings.storage)try{await w.recordPeerReady(JSON.stringify(JSON.parse(d.notice).payload.ready_events.find(e=>e.author_pubkey!==actor)));}catch{denied=true;}
    stop.abort();
   },stop.signal);
   const s=(await writer.read()).snapshot,disk=await new Promise((resolve,reject)=>{const request=indexedDB.open(BROWSER_JOURNAL_DB);request.onerror=reject;request.onsuccess=()=>{const db=request.result,tx=db.transaction('journals'),get=tx.objectStore('journals').get(namespace);tx.oncomplete=()=>{db.close();resolve(get.result);};};});
   return {first,second,error,denied,notice:s.private_material.private_peer_funding_notice,sources:s.runtime.private_funding_notice_sources,stateSame:JSON.stringify(before.state)===JSON.stringify(s.state),outboxSame:JSON.stringify(before.outbox)===JSON.stringify(s.outbox),encrypted:!JSON.stringify(disk).includes(JSON.parse(d.notice).event_id)&&!JSON.stringify(disk).includes('private_peer_funding_notice')};
  });}finally{j.close();}
  const cold=await BrowserSwapJournal.open(namespace,key,wasm);try{value.cold=await cold.withWriter(async writer=>{
   const now=String(BigInt(JSON.parse(d.notice).expires_at)+1n),readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>now)])),w=new BrowserSwapWatcher(writer,d.context,actor,wasm,readers,{clock:()=>now}),stop=new AbortController();let restored=false;
   await w.run(async()=>{restored=true;stop.abort();},stop.signal);const s=(await writer.read()).snapshot;return {restored,notice:s.private_material.private_peer_funding_notice,isolated:s.state.recovery_only,funding:s.state.funding_released,exposure:s.state.secret_exposure_possible};
  });}finally{cold.close();}return value;
 },{d,namespace,settings});
}
let mappingIndex=0;
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
 const mapping=mappingIndex++;
 test(`Chrome receives ${side}/${party}/${leg} through two Rust relays and cold restores expired immutable notice without money authority`,async({page})=>{
  const d=data(side,party,leg,(120+mapping).toString(16).repeat(32)),published=await send(page,d,{relay:'ws://127.0.0.1:18877/ws',two:true});expect(published.a.status,JSON.stringify(published.codes)).toBe('accepted');expect(published.b.status).toBe('accepted');
  const r=await receive(page,d,(140+mapping).toString(16).repeat(32));expect(r.error).toBeUndefined();expect(r.first.changed).toBe(1);expect(r.second.changed).toBe(0);expect(Object.keys(r.sources)).toHaveLength(2);expect(r.notice.inner_event_id).toBe(JSON.parse(d.notice).event_id);expect(await independentlyOpen(JSON.parse(r.notice.outer_event_json),(d.actor===JSON.parse(d.context).order.author_pubkey?22:21).toString(16).padStart(64,'0'))).toEqual(JSON.parse(d.notice));expect(r.stateSame).toBe(true);expect(r.outboxSame).toBe(true);expect(r.encrypted).toBe(true);expect(r.cold.notice).toEqual(r.notice);expect(r.cold.restored).toBe(true);expect(r.cold.isolated).toBe(true);expect(r.cold.funding).toBe(false);expect(r.cold.exposure).toBe(false);
 });
}
test('Chrome notice reception storage failure preserves READY obligation and fences later mutation',async({page})=>{
 const d=data('SELL','maker','first','a1'.repeat(32)),sent=await send(page,d,{relay:'ws://127.0.0.1:18877/ws'});expect(sent.a.status,JSON.stringify(sent.codes)).toBe('accepted');const r=await receive(page,d,'a2'.repeat(32),{storage:true});expect(r.error).toBeDefined();expect(r.denied).toBe(true);expect(r.notice).toBeUndefined();expect(r.sources).toBeUndefined();expect(r.stateSame).toBe(true);expect(r.outboxSame).toBe(true);expect(r.cold.isolated).toBe(true);expect(r.cold.funding).toBe(false);
});
