import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {peerAckFixture} from '../helpers/peer-abort-ack.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {prepareTerminalControl} from '../../web/dist/terminal-controls.js';
import {preparePeerAbortAck,validatePeerAbortAckHistory} from '../../web/dist/peer-abort-ack.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function source(d){const c=new wasm.BrowserSwapState(d.context,d.actor);try{const m=JSON.parse(c.snapshot()),s={trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]};return prepareTerminalControl(s,wasm,'1','1',{inner_event_json:d.abort,now_utc:d.now}).next;}finally{c.free();}}
const options=d=>({outer_json:d.outer,private_key:d.private_key,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},now_utc:d.now});
test('pre-READY Native and protected peer ACK bindings preserve the unready draft in eight mappings',()=>{
 assert.equal(typeof wasm.validate_browser_pre_ready_peer_abort_ack,'function');assert.equal(typeof wasm.open_browser_pre_ready_peer_abort_ack,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=peerAckFixture(side,party,leg),s=source(d),before=structuredClone(s),v=JSON.parse(wasm.validate_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,d.peer_ack,d.now));
  assert.equal(v.format,'purity-browser-pre-ready-peer-abort-ack-v1');assert.equal(v.abort_id,JSON.parse(d.abort).event_id);assert.equal(v.local_author_pubkey,d.actor);assert.equal(v.local_role,leg==='first'?'Initiator':'Participant');assert.equal(v.funds_authorized,false);assert.equal(v.secret_exposure_authorized,false);
  const opened=JSON.parse(wasm.open_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,d.outer,d.private_key,d.now));assert.equal(opened.outer_event_id,JSON.parse(d.outer).event_id);
  const p=preparePeerAbortAck(s,wasm,'2','1',options(d));assert.equal(p.changed,true);assert.deepEqual(s,before);assert.deepEqual(p.next.state,s.state);assert.deepEqual(p.next.outbox,s.outbox);assert.equal(p.next.runtime.watch,undefined);assert.equal(p.next.runtime.local_ready_json,undefined);assert.deepEqual(p.next.private_material.terminal_controls,s.private_material.terminal_controls);assert.equal('private_key' in p.next.private_material.private_peer_abort_ack,false);validatePeerAbortAckHistory(p.next,wasm,'3','1');
 }
});
test('pre-READY peer ACK rejects valid signatures with wrong authors and bindings without changing the original',()=>{
 const d=peerAckFixture(),s=source(d),before=structuredClone(s),peer=JSON.parse(d.peer_ack).author_pubkey===JSON.parse(d.context).order.author_pubkey?1:2;
 for(const change of [e=>e.payload.abort_id='ab'.repeat(32),e=>e.payload.trade_id='ab'.repeat(32),e=>e.network_context='ab'.repeat(32),e=>e.created_at=String(BigInt(d.now)-1n)]){
  const e=JSON.stringify(signRiskEvent(JSON.parse(d.peer_ack),change,peer));assert.doesNotThrow(()=>wasm.validate_event(e,d.now));assert.throws(()=>wasm.validate_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,e,d.now));
 }
 const own=JSON.stringify(signRiskEvent(JSON.parse(d.peer_ack),e=>e.author_pubkey=d.actor,peer===1?2:1));assert.doesNotThrow(()=>wasm.validate_event(own,d.now));assert.throws(()=>wasm.validate_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,own,d.now));
 assert.throws(()=>wasm.open_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,d.outer,'ab'.repeat(32),d.now));assert.throws(()=>preparePeerAbortAck(s,wasm,'2','1',{...options(d),now_utc:JSON.parse(d.peer_ack).expires_at}));assert.deepEqual(s,before);
});
test('shared ACK mailbox ignores an authenticated ABORT for a different trade but retains partial mismatches',()=>{
 const d=peerAckFixture(),ctx=JSON.parse(d.context),own=ctx[ctx.order.author_pubkey===d.actor?'order':'take'],peer=JSON.parse(d.peer_ack).author_pubkey===ctx.order.author_pubkey?1:2,hex=n=>n.toString(16).padStart(64,'0');
 const classify=change=>{const inner=JSON.stringify(signRiskEvent(JSON.parse(d.peer_abort),change,peer)),outer=wasm.seal_event(inner,JSON.stringify(own),hex(peer),JSON.stringify({nonce:hex(171),entropy:hex(172),aux:hex(173)}),d.now);return JSON.parse(wasm.browser_swap_private_disposition(d.context,d.actor,outer,d.private_key,d.now));};
 assert.equal(classify(e=>{e.payload.trade_id='ab'.repeat(32);e.payload.agreement_id='cd'.repeat(32);}).disposition,'unrelated');assert.equal(classify(e=>e.payload.agreement_id='cd'.repeat(32)).disposition,'candidate');assert.equal(classify(()=>{}).disposition,'candidate');
});
test('a current pre-READY ACK can reference an expired local ABORT without renewing original validity',()=>{
 const d=peerAckFixture(),now=String(BigInt(JSON.parse(d.abort).expires_at)+1n),peer=JSON.parse(d.peer_ack).author_pubkey===JSON.parse(d.context).order.author_pubkey?1:2,ack=JSON.stringify(signRiskEvent(JSON.parse(d.peer_ack),e=>{e.created_at=now;e.expires_at=String(BigInt(now)+300n);},peer));
 assert.equal(JSON.parse(wasm.validate_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,ack,now)).abort_id,JSON.parse(d.abort).event_id);assert.throws(()=>wasm.validate_browser_pre_ready_peer_abort_ack(d.context,d.actor,d.abort,ack,JSON.parse(ack).expires_at));
});
test('pre-READY ACK history cannot become READY or alter original, format, source and accounting; copies preserve first evidence',()=>{
 const d=peerAckFixture(),s=preparePeerAbortAck(source(d),wasm,'2','1',options(d)).next,before=structuredClone(s),copy=preparePeerAbortAck(s,wasm,'3','1',{...options(d),outer_json:d.copy,source:{...options(d).source,relay_url:'ws://127.0.0.1:18878/ws'}});
 assert.equal(copy.changed,false);assert.deepEqual(copy.next.private_material.private_peer_abort_ack,s.private_material.private_peer_abort_ack);assert.deepEqual(copy.next.outbox,s.outbox);validatePeerAbortAckHistory(copy.next,wasm,'4','1');
 assert.equal(preparePeerAbortAck(s,wasm,'3','1',{...options(d),now_utc:String(BigInt(d.now)+1n)}).next,null);
 for(const mutate of [x=>x.state.ready_sent=true,x=>x.state.funding_released=true,x=>x.runtime.local_ready_json=d.ready,x=>x.runtime.watch={paused:true},x=>x.private_material.private_peer_abort_ack.format='purity-browser-peer-abort-ack-v1',x=>x.private_material.private_peer_abort_ack.abort_id='ab'.repeat(32),x=>x.private_material.private_peer_abort_ack.source_revision='3',x=>delete x.private_material.terminal_controls,x=>x.runtime.private_abort_ack_sources['ws://127.0.0.1:18877/ws'].inner_event_id='ab'.repeat(32)]){const x=structuredClone(s);mutate(x);assert.throws(()=>validatePeerAbortAckHistory(x,wasm,'3','1'));}
 assert.deepEqual(s,before);
});
