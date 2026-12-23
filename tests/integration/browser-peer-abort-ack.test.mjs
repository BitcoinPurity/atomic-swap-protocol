import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {peerAckFixture} from '../helpers/peer-abort-ack.mjs';
import {prepareTerminalControl} from '../../web/dist/terminal-controls.js';
import {preparePeerAbortAck,validatePeerAbortAckHistory} from '../../web/dist/peer-abort-ack.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function source(d){const c=new wasm.BrowserSwapState(d.context,d.actor);try{c.record_local_ready(d.ready,true,d.now);const meta=JSON.parse(c.snapshot()),s={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{local_ready_json:d.ready,control:meta,watch_pause_causes:[],watch:{paused:false,round:'1',legs:{first:{known_outputs:[]},second:{known_spends:[]}}}},outbox:[]};return prepareTerminalControl(s,wasm,'4','2',{inner_event_json:d.abort,now_utc:d.now}).next;}finally{c.free();}}
const options=(d,outer=d.outer,url='ws://127.0.0.1:18877/ws',cursor='42:1')=>({outer_json:outer,private_key:d.private_key,source:{relay_url:url,subscription_id:'s',cursor},now_utc:d.now});
test('protected peer ACK preparation preserves all local controls, state, watch and outbox in every mapping',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=peerAckFixture(side,party,leg),s=source(d),before=structuredClone(s),p=preparePeerAbortAck(s,wasm,'5','2',options(d));assert.equal(p.changed,true);assert.deepEqual(s,before);assert.deepEqual(p.next.state,s.state);assert.deepEqual(p.next.runtime.watch,s.runtime.watch);assert.deepEqual(p.next.outbox,s.outbox);assert.deepEqual(p.next.private_material.terminal_controls,s.private_material.terminal_controls);assert.deepEqual(JSON.parse(p.next.private_material.private_peer_abort_ack.inner_event_json).payload.stopped_actions,['BROADCAST_FUNDING']);validatePeerAbortAckHistory(p.next,wasm,'6','2');assert.equal('private_key' in p.next.private_material.private_peer_abort_ack,false);
 }
});
test('peer ACK copies preserve first evidence, update only source progress and duplicate UTC changes are side-effect-free',()=>{
 const d=peerAckFixture(),a=preparePeerAbortAck(source(d),wasm,'5','2',options(d)),b=preparePeerAbortAck(a.next,wasm,'6','2',options(d,d.copy,'ws://127.0.0.1:18878/ws'));assert.equal(b.changed,false);assert.deepEqual(b.next.private_material.private_peer_abort_ack,a.next.private_material.private_peer_abort_ack);assert.equal(Object.keys(b.next.runtime.private_abort_ack_sources).length,2);validatePeerAbortAckHistory(b.next,wasm,'7','2');
 const again=preparePeerAbortAck(b.next,wasm,'7','2',{...options(d,d.copy,'ws://127.0.0.1:18878/ws'),now_utc:String(BigInt(d.now)+1n)});assert.equal(again.next,null);assert.equal(again.changed,false);
});
test('historical peer ACK requires exact original, immutable metadata, outer header, receipt time and source counters',()=>{
 const d=peerAckFixture(),s=preparePeerAbortAck(source(d),wasm,'5','2',options(d)).next;
 for(const change of [s=>s.private_material.private_peer_abort_ack.abort_id='ab'.repeat(32),s=>s.private_material.private_peer_abort_ack.source_revision='6',s=>s.private_material.private_peer_abort_ack.source_epoch='3',s=>s.private_material.private_peer_abort_ack.received_at_utc=JSON.parse(d.peer_ack).expires_at,s=>s.runtime.local_ready_json=d.peer_ready,s=>delete s.private_material.terminal_controls,s=>s.runtime.private_abort_ack_sources['ws://127.0.0.1:18877/ws'].inner_event_id='ab'.repeat(32)]){const copy=structuredClone(s);change(copy);assert.throws(()=>validatePeerAbortAckHistory(copy,wasm,'6','2'));}
 validatePeerAbortAckHistory(s,wasm,'6','2');
});
