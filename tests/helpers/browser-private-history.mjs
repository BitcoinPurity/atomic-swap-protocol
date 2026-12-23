import {createRequire} from 'node:module';
import {fundingDispatchHistory} from './browser-funding-dispatch.mjs';
import {fundingNotice} from './funding-notice.mjs';
import {terminalFixture} from './terminal-controls.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
import {prepareTerminalControl,prepareTerminalAttempt,prepareTerminalDelivery} from '../../web/dist/terminal-controls.js';
import {preparePreReadyPeerAbort} from '../../web/dist/pre-ready-peer-abort.js';
import {preparePeerAbortAck} from '../../web/dist/peer-abort-ack.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),hex=n=>n.toString(16).padStart(64,'0');
export async function privateHistory(side='SELL',party='maker',leg='first',mode='funded'){
 let snapshot,revision='1',epoch='2',f,d;
 if(mode==='funded'||mode==='live'){const h=await fundingDispatchHistory(side,party,leg);snapshot=h.snapshot;revision=h.revision;epoch=h.epoch;f=h.e.f;d=terminalFixture(side,party,leg,f.now);}
 else {d=terminalFixture(side,party,leg);const n=new wasm.BrowserSwapState(d.context,d.actor);try{const m=JSON.parse(n.snapshot());snapshot={trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]};}finally{n.free();}}
 const c=JSON.parse(d.context),actor=d.actor,own=c[c.order.author_pubkey===actor?'order':'take'],peer=own===c.order?c.take:c.order,ownScalar=actor===c.order.author_pubkey?1:2,peerScalar=ownScalar===1?2:1,key=hex(ownScalar===1?21:22),peerKey=hex(peerScalar===1?21:22),now=d.now;
 snapshot.private_material.negotiation_keys={encryption_key_hex:key};let nonce=101;
 const seal=(inner,recipient,scalar)=>{const n=nonce;nonce+=10;return wasm.seal_event(inner,JSON.stringify(recipient),hex(scalar),JSON.stringify({nonce:hex(n),entropy:hex(n+1),aux:hex(n+2)}),now);};
 const source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'history',cursor:'42:1'};
 const addPeer=(kind,inner,open)=>{const outer=seal(inner,own,peerScalar),decoded=JSON.parse(open(d.context,actor,outer,key,now)),record={...decoded,outer_event_json:outer,first_source:source,received_at_utc:now};snapshot.private_material['private_peer_'+kind]=record;snapshot.runtime['private_'+kind+'_sources']={[source.relay_url]:{subscription_id:source.subscription_id,cursor:source.cursor,inner_event_id:decoded.inner_event_id,outer_event_id:decoded.outer_event_id,observed_at_utc:now}};const copy=JSON.parse(seal(inner,own,peerScalar));snapshot.runtime['private_'+kind+'_sources']['ws://127.0.0.1:18878/ws']={subscription_id:'copy',cursor:'43:1',inner_event_id:decoded.inner_event_id,outer_event_id:copy.event_id,observed_at_utc:now};};
 const addSend=(action,status)=>{const outer=seal(action.payload.inner_event_json,peer,ownScalar),request=JSON.parse(outer).nonce;snapshot.private_material['private_relay_attempt_'+request]={format:'purity-browser-private-send-v1',action_id:action.action_id,request_id:request,relay_url:source.relay_url,outer_json:outer,started_at_utc:now};if(status){snapshot.runtime['private_relay_delivery_'+request]={status,code:status==='accepted'?'Stored':status==='rejected'?'RateLimited':'TransportUnknown',observed_at_utc:now};if(status==='accepted')action.acknowledged=true;}};
 if(mode==='funded'||mode==='live'){
  const n=fundingNotice(f,leg),raw=JSON.stringify(n);snapshot.private_material.local_funding_notice={format:'purity-browser-local-funding-notice-v1',inner_event_json:raw,prepared_at_utc:now};snapshot.outbox.push({action_id:n.event_id+':FUNDING_NOTICE',kind:'FUNDING_NOTICE',payload:{inner_event_json:raw},acknowledged:false});
  addPeer('ready',snapshot.runtime.peer_ready_json,wasm.open_browser_peer_ready);addPeer('funding_notice',JSON.stringify(fundingNotice(f,leg==='first'?'second':'first')),wasm.open_browser_peer_funding_notice);if(mode!=='live')addPeer('abort',d.peer_abort,wasm.open_browser_peer_abort);
  const ready=snapshot.outbox.find(a=>a.kind==='READY'),notice=snapshot.outbox.find(a=>a.kind==='FUNDING_NOTICE');addSend(ready,'accepted');addSend(ready,'unknown');addSend(notice,'rejected');addSend(notice,null);
  if(mode==='live')return {snapshot,revision,epoch,now,key,peerKey,mode};
  snapshot.runtime.watch.paused=true;snapshot.runtime.watch_pause_causes=[{reason:'PEER_ABORT',leg:null,round:snapshot.runtime.watch.round,observed_at_utc:now,tip_hash:null}];
 }else if(mode==='pre-peer'){
  const outer=seal(d.peer_abort,own,peerScalar);snapshot=preparePreReadyPeerAbort(snapshot,wasm,revision,epoch,{outer_json:outer,private_key:key,source,now_utc:now}).next;revision=String(BigInt(revision)+1n);
 }
 for(const inner of (mode==='pre-peer'?[d.ack]:mode==='pre'?[d.abort]:[d.abort,d.ack])){snapshot=prepareTerminalControl(snapshot,wasm,revision,epoch,{inner_event_json:inner,now_utc:now}).next;revision=String(BigInt(revision)+1n);}
 const abort=snapshot.private_material.terminal_controls.ABORT;
 if(abort){const ack=signRiskEvent(JSON.parse(d.peer_abort),e=>{e.message_type='ABORT_ACK';e.payload={trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,abort_id:JSON.parse(abort.inner_event_json).event_id,stopped_actions:mode==='pre'?[]:['BROADCAST_FUNDING']};},peerScalar);snapshot=preparePeerAbortAck(snapshot,wasm,revision,epoch,{outer_json:seal(JSON.stringify(ack),own,peerScalar),private_key:key,source,now_utc:now}).next;revision=String(BigInt(revision)+1n);}
 for(const action of snapshot.outbox.filter(a=>a.kind==='ABORT'||a.kind==='ABORT_ACK')){const outer=seal(action.payload.inner_event_json,peer,ownScalar),request=JSON.parse(outer).nonce;snapshot=prepareTerminalAttempt(snapshot,wasm,revision,epoch,{action_id:action.action_id,request_id:request,relay_url:source.relay_url,outer_json:outer,started_at_utc:now,now_utc:now});revision=String(BigInt(revision)+1n);snapshot=prepareTerminalDelivery(snapshot,wasm,revision,epoch,{action_id:action.action_id,request_id:request,status:'accepted',code:'Stored',now_utc:now});revision=String(BigInt(revision)+1n);}
 return {snapshot,revision,epoch,now,key,peerKey,mode};
}
