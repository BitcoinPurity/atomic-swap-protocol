import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {terminalFixture} from '../helpers/terminal-controls.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {prepareTerminalControl,validateTerminalControlHistory} from '../../web/dist/terminal-controls.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function fixture(side='SELL',party='maker',leg='first'){
 const d=terminalFixture(side,party,leg),c=JSON.parse(d.context),own=c[c.order.author_pubkey===d.actor?'order':'take'],peer=own===c.order?2:1,hex=n=>n.toString(16).padStart(64,'0'),seal=n=>wasm.seal_event(d.peer_abort,JSON.stringify(own),hex(peer),JSON.stringify({nonce:hex(n),entropy:hex(n+1),aux:hex(n+2)}),d.now);
 return {...d,outer:seal(181),copy:seal(191),private_key:hex(peer===2?21:22)};
}
function initial(d){const c=new wasm.BrowserSwapState(d.context,d.actor);try{const m=JSON.parse(c.snapshot());return {trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]};}finally{c.free();}}
const options=d=>({outer_json:d.outer,private_key:d.private_key,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},now_utc:d.now});
test('pre-READY peer ABORT Native binding and local ACK preserve eight generic role mappings',()=>{
 assert.equal(typeof wasm.validate_browser_pre_ready_peer_abort,'function');assert.equal(typeof wasm.open_browser_pre_ready_peer_abort,'function');assert.equal(typeof wasm.validate_browser_pre_ready_local_abort_ack,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=fixture(side,party,leg),peer=JSON.parse(wasm.validate_browser_pre_ready_peer_abort(d.context,d.actor,d.peer_abort,d.now)),opened=JSON.parse(wasm.open_browser_pre_ready_peer_abort(d.context,d.actor,d.outer,d.private_key,d.now)),ack=JSON.parse(wasm.validate_browser_pre_ready_local_abort_ack(d.context,d.actor,d.peer_abort,d.ack,d.now));
  assert.equal(peer.format,'purity-browser-pre-ready-peer-abort-v1');assert.equal(peer.local_role,leg==='first'?'Initiator':'Participant');assert.equal(opened.outer_event_id,JSON.parse(d.outer).event_id);assert.equal(ack.abort_id,JSON.parse(d.peer_abort).event_id);assert.equal(ack.funds_authorized,false);assert.equal(ack.secret_exposure_authorized,false);
 }
});
test('pre-READY peer ABORT and ACK reject signed wrong context, chronology and claimed transactions or stopped actions',()=>{
 const d=fixture(),ctx=JSON.parse(d.context),peer=JSON.parse(d.peer_abort).author_pubkey===ctx.order.author_pubkey?1:2,own=peer===1?2:1;
 for(const change of [e=>e.payload.phase='FUNDED',e=>e.payload.known_transactions=[{leg:'first',txid:'ab'.repeat(32)}],e=>e.payload.agreement_id='ab'.repeat(32),e=>e.created_at=String(BigInt(ctx.accept.created_at)-1n),e=>e.expires_at=String(BigInt(e.created_at)+3601n)]){
  const raw=JSON.stringify(signRiskEvent(JSON.parse(d.peer_abort),change,peer));assert.throws(()=>wasm.validate_browser_pre_ready_peer_abort(d.context,d.actor,raw,d.now));
 }
 for(const change of [e=>e.payload.abort_id='ab'.repeat(32),e=>e.payload.stopped_actions=['BROADCAST_FUNDING'],e=>e.created_at=String(BigInt(d.now)-1n)]){const raw=JSON.stringify(signRiskEvent(JSON.parse(d.ack),change,own));assert.throws(()=>wasm.validate_browser_pre_ready_local_abort_ack(d.context,d.actor,d.peer_abort,raw,d.now));}
 assert.throws(()=>wasm.open_browser_pre_ready_peer_abort(d.context,d.actor,d.outer,'ab'.repeat(32),d.now));
});
test('protected pre-READY peer intake is immutable, bounded, idempotent and permits a genuine ACK without READY',async()=>{
 const {preparePreReadyPeerAbort,validatePreReadyPeerAbortHistory}=await import('../../web/dist/pre-ready-peer-abort.js'),d=fixture(),s=initial(d),before=structuredClone(s),p=preparePreReadyPeerAbort(s,wasm,'1','1',options(d));
 assert.deepEqual(s,before);assert.equal(p.changed,true);assert.deepEqual(p.next.state,{...s.state,recovery_only:true});assert.deepEqual(p.next.outbox,[]);assert.equal(p.next.runtime.watch,undefined);assert.equal(p.next.runtime.local_ready_json,undefined);validatePreReadyPeerAbortHistory(p.next,wasm,'2','1');
 const duplicate=preparePreReadyPeerAbort(p.next,wasm,'2','1',options(d));assert.equal(duplicate.next,null);assert.equal(duplicate.changed,false);
 const copied=preparePreReadyPeerAbort(p.next,wasm,'2','1',{...options(d),outer_json:d.copy,source:{...options(d).source,relay_url:'ws://127.0.0.1:18878/ws'}});assert.deepEqual(copied.next.private_material.pre_ready_peer_abort,p.next.private_material.pre_ready_peer_abort);validatePreReadyPeerAbortHistory(copied.next,wasm,'3','1');
 const staged=prepareTerminalControl(copied.next,wasm,'3','1',{inner_event_json:d.ack,now_utc:d.now});assert.equal(staged.next.private_material.terminal_controls.ABORT_ACK.format,'purity-browser-pre-ready-abort-ack-v1');validateTerminalControlHistory(staged.next,wasm,'4','1');validatePreReadyPeerAbortHistory(staged.next,wasm,'4','1');assert.deepEqual(staged.next.state,p.next.state);
 for(const change of [x=>x.state.ready_sent=true,x=>x.runtime.local_ready_json=d.ready,x=>x.private_material.pre_ready_peer_abort.inner_event_id='ab'.repeat(32),x=>x.private_material.pre_ready_peer_abort.source_revision='4',x=>delete x.runtime.pre_ready_abort_sources]){const x=structuredClone(staged.next);change(x);assert.throws(()=>validatePreReadyPeerAbortHistory(x,wasm,'4','1'));}
});
test('pre-READY simultaneous local and peer ABORT preserves both controls and never grants inventory release',async()=>{
 const {preparePreReadyPeerAbort,validatePreReadyPeerAbortHistory}=await import('../../web/dist/pre-ready-peer-abort.js'),d=fixture(),local=prepareTerminalControl(initial(d),wasm,'1','1',{inner_event_json:d.abort,now_utc:d.now}).next,p=preparePreReadyPeerAbort(local,wasm,'2','1',options(d)),ack=prepareTerminalControl(p.next,wasm,'3','1',{inner_event_json:d.ack,now_utc:d.now}).next;
 validateTerminalControlHistory(ack,wasm,'4','1');validatePreReadyPeerAbortHistory(ack,wasm,'4','1');assert.deepEqual(ack.private_material.terminal_controls.ABORT,local.private_material.terminal_controls.ABORT);assert.deepEqual(ack.outbox.map(a=>a.kind),['ABORT','ABORT_ACK']);assert.equal(ack.private_material.inventory_resolution,undefined);assert.equal(ack.state.funding_released,false);
});
