import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const actorKey=(f,actor)=>actor===f.context.order.author_pubkey?1:2;
function abort(f,author){
 const ready=[f.candidates.first.funding.initiator_ready,f.candidates.first.funding.participant_ready].find(e=>e.author_pubkey===author);
 return signRiskEvent(ready,e=>{e.message_type='ABORT';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},actorKey(f,author));
}
test('local ABORT Native binding requires the exact own READY and author across both roles and market sides without money authority',()=>{
 assert.equal(typeof wasm.validate_browser_local_abort,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const f=fundingReviewFixture(side,party),author=f.actor(leg),ready=f.candidates[leg].funding[leg==='first'?'initiator_ready':'participant_ready'],event=abort(f,author);
  const value=JSON.parse(wasm.validate_browser_local_abort(JSON.stringify(f.context),author,JSON.stringify(ready),JSON.stringify(event),f.now));
  assert.equal(value.local_author_pubkey,author);assert.equal(value.inner_event_id,event.event_id);assert.equal(value.trade_id,f.context.accept.payload.trade_id);assert.equal(value.agreement_id,f.context.accept.payload.agreement_id);assert.equal(value.funds_authorized,false);assert.equal(value.secret_exposure_authorized,false);
 }
});
test('local ABORT valid signatures cannot bypass actor, agreement, original READY, time or bounded lifetime checks',()=>{
 assert.equal(typeof wasm.validate_browser_local_abort,'function');const f=fundingReviewFixture(),own=f.actor('first'),ready=f.candidates.first.funding.initiator_ready,event=abort(f,own),context=JSON.stringify(f.context),raw=JSON.stringify(ready);
 assert.equal(JSON.parse(wasm.validate_browser_local_abort(context,own,raw,JSON.stringify(event),f.now)).inner_event_id,event.event_id);
 for(const mutate of [e=>e.payload.trade_id='ab'.repeat(32),e=>e.payload.agreement_id='cd'.repeat(32),e=>e.network_context='de'.repeat(32),e=>e.created_at=String(BigInt(ready.created_at)-1n),e=>e.expires_at=String(BigInt(e.created_at)+3601n)]){
  const altered=signRiskEvent(event,mutate,actorKey(f,own));assert.throws(()=>wasm.validate_browser_local_abort(context,own,raw,JSON.stringify(altered),f.now));
 }
 assert.throws(()=>wasm.validate_browser_local_abort(context,own,JSON.stringify(f.candidates.first.funding.participant_ready),JSON.stringify(event),f.now));
 assert.throws(()=>wasm.validate_browser_local_abort(context,f.actor('second'),raw,JSON.stringify(event),f.now));assert.throws(()=>wasm.validate_browser_local_abort(context,own,raw,JSON.stringify(event),event.expires_at));
});
test('local ABORT_ACK binds historical peer ABORT and exact abort_id, makes no stopped-action claim or funds permission',()=>{
 assert.equal(typeof wasm.validate_browser_local_abort_ack,'function');const f=fundingReviewFixture(),own=f.actor('first'),ready=f.candidates.first.funding.initiator_ready,peer=abort(f,f.actor('second'));
 const ack=signRiskEvent(ready,e=>{e.message_type='ABORT_ACK';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,abort_id:peer.event_id,stopped_actions:[]};},actorKey(f,own)),args=[JSON.stringify(f.context),own,JSON.stringify(ready),JSON.stringify(peer)];
 const value=JSON.parse(wasm.validate_browser_local_abort_ack(...args,JSON.stringify(ack),f.now));assert.equal(value.inner_event_id,ack.event_id);assert.equal(value.abort_id,peer.event_id);assert.equal(value.funds_authorized,false);assert.equal(value.secret_exposure_authorized,false);
 for(const mutate of [e=>e.payload.abort_id='ab'.repeat(32),e=>e.payload.agreement_id='cd'.repeat(32),e=>e.network_context='de'.repeat(32),e=>e.payload.stopped_actions=['FUNDING']]){const altered=signRiskEvent(ack,mutate,actorKey(f,own));assert.throws(()=>wasm.validate_browser_local_abort_ack(...args,JSON.stringify(altered),f.now));}
});
test('local terminal controls retain expired READY and peer ABORT history without renewing either event',()=>{
 const f=fundingReviewFixture(),own=f.actor('first'),ready=f.candidates.first.funding.initiator_ready,peer=abort(f,f.actor('second')),at=String(BigInt(ready.expires_at)+1n);
 const local=signRiskEvent(abort(f,own),e=>{e.created_at=at;e.expires_at=String(BigInt(at)+300n);},actorKey(f,own));
 const ack=signRiskEvent(local,e=>{e.message_type='ABORT_ACK';e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,abort_id:peer.event_id,stopped_actions:[]};},actorKey(f,own));
 const before=JSON.stringify({ready,peer,local,ack}),context=JSON.stringify(f.context);
 assert.equal(JSON.parse(wasm.validate_browser_local_abort(context,own,JSON.stringify(ready),JSON.stringify(local),at)).inner_event_id,local.event_id);
 assert.equal(JSON.parse(wasm.validate_browser_local_abort_ack(context,own,JSON.stringify(ready),JSON.stringify(peer),JSON.stringify(ack),at)).abort_id,peer.event_id);
 assert.equal(JSON.stringify({ready,peer,local,ack}),before);
 assert.throws(()=>wasm.validate_browser_local_abort(context,own,JSON.stringify(ready),JSON.stringify(local),String(BigInt(at)-1n)));
 assert.throws(()=>wasm.validate_browser_local_abort_ack(context,own,JSON.stringify(ready),JSON.stringify(peer),JSON.stringify(ack),ack.expires_at));
});
test('local ACK rejects a signed peer ABORT retrodated before ACCEPT and rejects self-authored peer evidence',()=>{
 const f=fundingReviewFixture(),own=f.actor('first'),ready=f.candidates.first.funding.initiator_ready,context=JSON.stringify(f.context);
 for(const peer of [signRiskEvent(abort(f,f.actor('second')),e=>e.created_at=String(BigInt(f.context.accept.created_at)-1n),actorKey(f,f.actor('second'))),abort(f,own)]){
  const ack=signRiskEvent(ready,e=>{e.message_type='ABORT_ACK';e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,abort_id:peer.event_id,stopped_actions:[]};},actorKey(f,own));
  assert.throws(()=>wasm.validate_browser_local_abort_ack(context,own,JSON.stringify(ready),JSON.stringify(peer),JSON.stringify(ack),f.now));
 }
});
