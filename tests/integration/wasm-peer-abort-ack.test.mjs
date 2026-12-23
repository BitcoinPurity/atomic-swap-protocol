import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {terminalFixture} from '../helpers/terminal-controls.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const hex=n=>n.toString(16).padStart(64,'0');
function fixture(side='SELL',party='maker',leg='first'){
 const d=terminalFixture(side,party,leg),c=JSON.parse(d.context),own=c[c.order.author_pubkey===d.actor?'order':'take'],scalar=own===c.order?2:1;
 const ack=signRiskEvent(JSON.parse(d.peer_abort),e=>{e.message_type='ABORT_ACK';e.payload={trade_id:c.accept.payload.trade_id,agreement_id:c.accept.payload.agreement_id,abort_id:JSON.parse(d.abort).event_id,stopped_actions:[]};},scalar);
 return {...d,own,scalar,ack,args:[d.context,d.actor,d.ready,d.abort],key:hex(scalar===2?21:22)};
}
test('Native peer ACK strictly binds all eight author/role/market mappings to original own ABORT and READY without permission',()=>{
 assert.equal(typeof wasm.validate_browser_peer_abort_ack,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=fixture(side,party,leg),before=JSON.stringify(d),v=JSON.parse(wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(d.ack),d.now));
  assert.equal(v.format,'purity-browser-peer-abort-ack-v1');assert.equal(v.local_author_pubkey,d.actor);assert.equal(v.peer_pubkey,d.ack.author_pubkey);assert.equal(v.local_role,leg==='first'?'Initiator':'Participant');assert.equal(v.abort_id,JSON.parse(d.abort).event_id);assert.equal(v.inner_event_id,d.ack.event_id);assert.deepEqual(JSON.parse(v.inner_event_json),d.ack);assert.equal(v.funds_authorized,false);assert.equal(v.secret_exposure_authorized,false);assert.equal(JSON.stringify(d),before);
 }
});
test('Native peer ACK rejects valid signatures with wrong original, own READY, author, agreement, network or chronology',()=>{
 assert.equal(typeof wasm.validate_browser_peer_abort_ack,'function');const d=fixture();
 for(const change of [e=>e.payload.abort_id='ab'.repeat(32),e=>e.payload.trade_id='ab'.repeat(32),e=>e.payload.agreement_id='ab'.repeat(32),e=>e.network_context='ab'.repeat(32),e=>e.created_at=String(BigInt(JSON.parse(d.abort).created_at)-1n)])assert.throws(()=>wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(signRiskEvent(d.ack,change,d.scalar)),d.now));
 assert.throws(()=>wasm.validate_browser_peer_abort_ack(d.context,d.actor,d.peer_ready,d.abort,JSON.stringify(d.ack),d.now));assert.throws(()=>wasm.validate_browser_peer_abort_ack(d.context,d.actor,d.ready,d.peer_abort,JSON.stringify(d.ack),d.now));assert.throws(()=>wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(signRiskEvent(d.ack,()=>{},d.scalar===2?1:2)),d.now));assert.throws(()=>wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(d.ack),d.ack.expires_at));
});
test('Native PRIVATE peer ACK authenticates exact mailbox/key/outer before opening and retains advisory stopped_actions',()=>{
 assert.equal(typeof wasm.open_browser_peer_abort_ack,'function');const d=fixture(),ack=signRiskEvent(d.ack,e=>e.payload.stopped_actions=['BROADCAST_FUNDING'],d.scalar),outer=wasm.seal_event(JSON.stringify(ack),JSON.stringify(d.own),hex(d.scalar),JSON.stringify({nonce:hex(81),entropy:hex(82),aux:hex(83)}),d.now);
 const value=JSON.parse(wasm.open_browser_peer_abort_ack(...d.args,outer,d.key,d.now));assert.equal(value.abort_id,JSON.parse(d.abort).event_id);assert.equal(value.outer_event_id,JSON.parse(outer).event_id);assert.deepEqual(JSON.parse(value.inner_event_json).payload.stopped_actions,['BROADCAST_FUNDING']);assert.equal(value.funds_authorized,false);
 assert.throws(()=>wasm.open_browser_peer_abort_ack(...d.args,outer,hex(d.scalar===2?22:21),d.now));assert.throws(()=>wasm.open_browser_peer_abort_ack(...d.args,JSON.stringify(signRiskEvent(JSON.parse(outer),e=>e.nonce=hex(91),d.scalar)),d.key,d.now));
});
test('Native current peer ACK may reference expired original control without renewing it or accepting expired incoming ACK',()=>{
 assert.equal(typeof wasm.validate_browser_peer_abort_ack,'function');const d=fixture(),now=String(BigInt(JSON.parse(d.abort).expires_at)+1n),ack=signRiskEvent(d.ack,e=>{e.created_at=now;e.expires_at=String(BigInt(now)+300n);},d.scalar);
 assert.equal(JSON.parse(wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(ack),now)).abort_id,JSON.parse(d.abort).event_id);assert.throws(()=>wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(ack),String(BigInt(now)-1n)));assert.throws(()=>wasm.validate_browser_peer_abort_ack(...d.args,JSON.stringify(ack),ack.expires_at));
});
test('Native mailbox ignores an authenticated ACK for another trade but retains partial mismatches as invalid candidates',()=>{
 const d=fixture(),classify=ack=>JSON.parse(wasm.browser_swap_private_disposition(d.context,d.actor,wasm.seal_event(JSON.stringify(ack),JSON.stringify(d.own),hex(d.scalar),JSON.stringify({nonce:hex(91),entropy:hex(92),aux:hex(93)}),d.now),d.key,d.now));
 const foreign=signRiskEvent(d.ack,e=>{e.payload.trade_id='ab'.repeat(32);e.payload.agreement_id='cd'.repeat(32);},d.scalar);assert.equal(classify(foreign).disposition,'unrelated');
 assert.equal(classify(signRiskEvent(d.ack,e=>e.payload.agreement_id='cd'.repeat(32),d.scalar)).disposition,'candidate');assert.equal(classify(d.ack).disposition,'candidate');
});
