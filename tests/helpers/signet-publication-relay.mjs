import {WebSocketServer} from 'ws';import {createRequire} from 'node:module';import {evidenceNow} from './signet-evidence-fixture.mjs';import {nostrMatches,unwrap,wrap} from './nostr.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
// Independent local compatible relay fixture: its declared UTC matches the immutable chain model, not public-chain time.
export async function publicationRelay({mailbox=false}={}){
 const server=new WebSocketServer({host:'127.0.0.1',port:0}),events=[],stored=new Map(),subscriptions=new Map();
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 const publish=event=>{const checked=JSON.parse(w.validate_event(JSON.stringify(event),evidenceNow));if(!['TRADE_RECEIPT',...(mailbox?['PRIVATE']:[])].includes(checked.message_type))throw Error('wrong fixture event');if(stored.has(checked.event_id))return;stored.set(checked.event_id,checked);for(const [socket,list] of subscriptions)for(const [id,filter] of list)if(nostrMatches(filter,checked))socket.send(JSON.stringify(['EVENT',id,wrap(checked)]));};
 server.on('connection',socket=>{subscriptions.set(socket,new Map());socket.on('close',()=>subscriptions.delete(socket));socket.on('message',raw=>{const m=JSON.parse(String(raw));if(m[0]==='EVENT'){let accepted=false;try{const event=unwrap(m[1]);publish(event);events.push(event);accepted=true;}catch{}socket.send(JSON.stringify(['OK',m[1].id,accepted,accepted?'':'invalid: fixture rejection']));return;}
 if(mailbox&&m[0]==='REQ'){const [,id,filter]=m;subscriptions.get(socket).set(id,filter);for(const event of stored.values())if(nostrMatches(filter,event))socket.send(JSON.stringify(['EVENT',id,wrap(event)]));socket.send(JSON.stringify(['EOSE',id]));}
 if(mailbox&&m[0]==='CLOSE')subscriptions.get(socket).delete(m[1]);
 });});
 return {url:'ws://127.0.0.1:'+server.address().port+'/ws',events,publish,close:()=>new Promise((resolve,reject)=>{for(const socket of server.clients)socket.terminate();server.close(e=>e?reject(e):resolve());})};
}
import {installPublicTransfer} from './signet-public-transfer.mjs';
export async function installPublication(page,options={}){
 await installPublicTransfer(page,options);await page.evaluate(async()=>{const h=window.settlementHarness,peer=await h.makePeerPublic(),stored=await h.wallet.recordSwapPeerPublicReceipt(h.trade,peer.outer_event_json);h.publicationPeer=JSON.parse(stored.receipt.claim_json).event_id;h.publishReceipt=(urls,approve=()=>true,signal)=>h.wallet.publishSwapPublicReceiptPair(h.trade,h.publicRow.operation_nonce,h.publicationPeer,h.readers,h.policy,h.isolationPolicy,'1',urls,approve,signal);});
}
