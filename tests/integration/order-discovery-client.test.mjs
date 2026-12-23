import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {signerCase} from '../helpers/wallet-signer.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function retainedSource(t,f,now,events){
 const sockets=[];
 class Socket{extensions='permessage-deflate; client_no_context_takeover';send(){}close(){this.closed=true;}receive(frame){this.onmessage?.({data:JSON.stringify(frame)});}}
 return import('../../web/dist/order-discovery.js').then(({BrowserOrderDiscovery})=>{
  const d=new BrowserOrderDiscovery(['ws://127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],JSON.stringify(f.profiles),JSON.stringify(f.context.asset_limits),w,{clock:()=>now,socket:()=>{const s=new Socket();sockets.push(s);return s;}});t.after(()=>d.close());d.start();const s=sockets[0];s.onopen();s.receive({type:'WELCOME',request_id:'hello',version:'1',limits:{frame_bytes:'32768',subscriptions:'16',events:'10000'},capabilities:['snapshot']});
  const boundary=`42:${events.length}`;s.receive({type:'SNAPSHOT_BEGIN',request_id:'subscribe',subscription_id:'orders',boundary_cursor:boundary});
  events.forEach((event,i)=>s.receive({type:'SNAPSHOT_EVENT',request_id:'subscribe',subscription_id:'orders',cursor:`42:${i+1}`,event}));s.receive({type:'SNAPSHOT_END',request_id:'subscribe',subscription_id:'orders',boundary_cursor:boundary});return d;
 });
}

test('retained expired CANCEL authenticates historically and suppresses selection without losing the relay',async t=>{
 const f=signerCase(),order=f.context.order,created=f.context.now_utc,now=String(BigInt(created)+2n),body=structuredClone(order);delete body.event_id;delete body.signature;Object.assign(body,{message_type:'CANCEL',created_at:created,expires_at:String(BigInt(created)+1n),nonce:'eb'.repeat(32),payload:{order_id:order.event_id,revision:'1',previous_update_id:order.event_id,reason_code:'USER_CANCEL'}});
 const cancel=JSON.parse(w.sign_event(JSON.stringify(body),'00'.repeat(31)+'01','22'.repeat(32),created));
 assert.equal(JSON.parse(w.project_browser_order(JSON.stringify(f.profiles),JSON.stringify(f.context.asset_limits),JSON.stringify(order),JSON.stringify([cancel]),now)).status,'CANCELLED');
 const d=await retainedSource(t,f,now,[order,cancel]);assert.equal(d.sources()[0].state,'ready');assert.equal(d.orders()[0].status,'CANCELLED');assert.throws(()=>d.select(order.event_id));
});

test('an order expired before snapshot receipt remains a nonselectable expired view on a ready source',async t=>{
 const f=signerCase(),order=f.context.order,d=await retainedSource(t,f,order.expires_at,[order]);assert.equal(d.sources()[0].state,'ready');assert.equal(d.orders()[0].status,'EXPIRED');assert.throws(()=>d.select(order.event_id));
});

test('a future-dated event is skipped without failing the source, and a forged expired signature still fails it',async t=>{
 const f=signerCase(),order=f.context.order,created=String(BigInt(f.context.now_utc)+1n),body=structuredClone(order);delete body.event_id;delete body.signature;body.created_at=created;const future=JSON.parse(w.sign_event(JSON.stringify(body),'00'.repeat(31)+'01','22'.repeat(32),created));
 for(const [now,event,state]of [[f.context.now_utc,future,'ready'],[order.expires_at,{...order,signature:'00'.repeat(64)},'error']]){const d=await retainedSource(t,f,now,[event]);assert.equal(d.sources()[0].state,state);assert.equal(d.orders().length,0);assert.throws(()=>d.select(event.event_id));}
});
test('discovery requires strict subscription-bound snapshot completion, deduplicates sources and closes on invalid sequence',async()=>{
 const {BrowserOrderDiscovery}=await import('../../web/dist/order-discovery.js');const f=signerCase(),o=f.context.order,sockets=[],clock=()=>f.context.now_utc;let changes=0;
 class Socket{extensions='permessage-deflate; client_no_context_takeover';send(raw){this.sent??=[];this.sent.push(JSON.parse(raw));}close(){this.closed=true;}receive(frame){this.onmessage({data:JSON.stringify(frame)});}}
 const d=new BrowserOrderDiscovery(['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],JSON.stringify(f.profiles),JSON.stringify(f.context.asset_limits),w,{clock,changed:()=>changes++,socket:()=>{const s=new Socket();sockets.push(s);return s;}});d.start();assert.equal(sockets.length,2);
 for(const [i,s] of sockets.entries()){s.onopen();assert.equal(s.sent[0].type,'HELLO');s.receive({type:'WELCOME',request_id:'hello',version:'1',limits:{frame_bytes:'32768',subscriptions:'16',events:'10000'},capabilities:['snapshot']});const sub=s.sent[1];s.receive({type:'SNAPSHOT_BEGIN',request_id:sub.request_id,subscription_id:sub.subscription_id,boundary_cursor:`${i}:1`});const beforeSnapshotEvent=changes;s.receive({type:'SNAPSHOT_EVENT',request_id:sub.request_id,subscription_id:sub.subscription_id,cursor:`${i}:1`,event:o});assert.equal(changes,beforeSnapshotEvent);assert.equal(d.orders()[0].selectable,i===1);s.receive({type:'SNAPSHOT_END',request_id:sub.request_id,subscription_id:sub.subscription_id,boundary_cursor:`${i}:1`});}
 assert.equal(d.orders().length,1);assert.equal(d.orders()[0].sources.length,2);assert.equal(d.select(o.event_id).funds_authorized,false);
 const s=sockets[0];s.receive({type:'EVENT',request_id:'live',subscription_id:s.sent[1].subscription_id,cursor:'0:2',event:o});assert.equal(d.orders().length,1);s.receive({type:'EVENT',request_id:'live',subscription_id:s.sent[1].subscription_id,cursor:'0:2',event:o});assert.equal(d.sources()[0].state,'ready');const forged=structuredClone(o);delete forged.event_id;delete forged.signature;forged.author_pubkey=f.cases.taker.pub.identity_pubkey;forged.message_type='CANCEL';forged.nonce='fe'.repeat(32);forged.payload={order_id:o.event_id,revision:'1',previous_update_id:o.event_id,reason_code:'USER_CANCEL'};const outsider=JSON.parse(w.sign_event(JSON.stringify(forged),'00'.repeat(31)+'02','22'.repeat(32),f.context.now_utc));s.receive({type:'EVENT',request_id:'live',subscription_id:s.sent[1].subscription_id,cursor:'0:3',event:outsider});assert.equal(d.select(o.event_id).status,'OPEN');s.receive({type:'EVENT',request_id:'live',subscription_id:'other',cursor:'0:4',event:o});assert.equal(s.closed,true);assert.equal(d.sources()[0].state,'error');d.close();assert.throws(()=>d.select(o.event_id));
});
test('discovery refuses wrong pins, encoded credentials, expired cached orders and premature live events',async()=>{
 const {BrowserOrderDiscovery}=await import('../../web/dist/order-discovery.js');const f=signerCase(),limits=JSON.stringify(f.context.asset_limits),profiles=JSON.stringify(f.profiles);assert.throws(()=>new BrowserOrderDiscovery(['ws://user@127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],profiles,limits,w));
 let now=f.context.now_utc,s;const sockets=[];class Socket{extensions='permessage-deflate; client_no_context_takeover';send(raw){this.sent??=[];this.sent.push(JSON.parse(raw));}close(){this.closed=true;}}
 const d=new BrowserOrderDiscovery(['ws://127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],profiles,limits,w,{clock:()=>now,socket:()=>{s=new Socket();sockets.push(s);return s;}});d.start();s.onopen();s.onmessage({data:JSON.stringify({type:'EVENT',request_id:'live',subscription_id:'orders',cursor:'e:1',event:f.context.order})});assert.equal(s.closed,true);
 const live=sockets[0];live.onopen();const receive=frame=>live.onmessage({data:JSON.stringify(frame)});receive({type:'WELCOME',request_id:'hello',version:'1',limits:{frame_bytes:'32768',subscriptions:'16',events:'10000'},capabilities:['snapshot']});receive({type:'SNAPSHOT_BEGIN',request_id:'subscribe',subscription_id:'orders',boundary_cursor:'42:1'});receive({type:'SNAPSHOT_EVENT',request_id:'subscribe',subscription_id:'orders',cursor:'42:1',event:f.context.order});receive({type:'SNAPSHOT_END',request_id:'subscribe',subscription_id:'orders',boundary_cursor:'42:1'});assert.equal(d.select(f.context.order.event_id).selectable,true);now=f.context.order.expires_at;assert.equal(d.orders()[0].status,'EXPIRED');assert.throws(()=>d.select(f.context.order.event_id));d.close();
 assert.throws(()=>new BrowserOrderDiscovery(['ws://127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],profiles,JSON.stringify({...f.context.asset_limits,base_chain_profile:'00'.repeat(32)}),w));
});
test('a relay with more retained orders than the local budgets stays usable and keeps the newest',async t=>{
 const f=signerCase(),order=f.context.order,base=BigInt(f.context.now_utc),now=String(base+5000n);
 const sign=(i,network)=>{const body=structuredClone(order);delete body.event_id;delete body.signature;
  Object.assign(body,{created_at:String(base+BigInt(i)),expires_at:String(base+BigInt(i)+600n),nonce:i.toString(16).padStart(64,'0')});
  if(network){body.payload.context.base_asset_profile='ee'.repeat(32);const tag=createHash('sha256').update('Purity/NetworkContext/v1').digest(),c=body.payload.context;body.network_context=createHash('sha256').update(tag).update(tag).update(JSON.stringify(Object.fromEntries(Object.keys(c).sort().map(k=>[k,c[k]])))).digest('hex');}
  return JSON.parse(w.sign_event(JSON.stringify(body),'00'.repeat(31)+'01','22'.repeat(32),body.created_at));};
 const orders=Array.from({length:1030},(_,i)=>sign(i+1,false));
 const d=await retainedSource(t,f,now,orders);
 assert.equal(d.sources()[0].state,'ready');
 const ids=new Set(d.orders().map(row=>row.order_id));
 assert.equal(ids.size,1024);
 assert(orders.slice(0,6).every(o=>!ids.has(o.event_id)),'the oldest orders are dropped');
 assert(orders.slice(6).every(o=>ids.has(o.event_id)),'the newest orders are kept');
 const foreign=Array.from({length:4100},(_,i)=>sign(i+1,true));
 const e=await retainedSource(t,f,now,foreign);
 assert.equal(e.sources()[0].state,'ready');
 assert.equal(e.orders().length,0);
});
