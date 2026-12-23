import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as w} from '../helpers/browser-settlement-source.mjs';
import {projectSettlementSourceHistory} from '../../web/dist/settlement-source-history.js';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){assert.equal(typeof w.BrowserSettlementReview.prototype.verify_journal_source,'function','independent Native settlement source binding required');}
function rebound(source){const body=structuredClone(source);delete body.source_digest;return {...body,source_digest:recoveryDigest('Purity/BrowserSettlementSourceCatalogue/v1',body)};}
async function withReview(e,source,consume,history=projectSettlementSourceHistory(source)){
 const [first,second]=await Promise.all([e.readers.first.getVerifiedSnapshot(),e.readers.second.getVerifiedSnapshot()]);
 return e.readers.first.withSettlementReview(first,e.readers.second,second,e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,source.bindings,{first:'1',second:'1'},e.parameters,consume,undefined,history);
}
test('Native binds whole settlement snapshots and independently derives complete historical projection for both outcomes and all eight local mappings',async()=>{
 native();for(const branch of ['redeem','refund'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await settledSourceEnvironment(side,party,leg,branch),s=await e.watcher().getSettlementSourceCatalogue(),snapshot=e.saved();
  await withReview(e,s,r=>{const checked=JSON.parse(r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(s),e.f.now));assert.equal(checked.format,'purity-browser-native-settlement-source-v1');assert.equal(checked.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',snapshot));assert.equal(checked.source_digest,s.source_digest);assert.deepEqual(checked.history,projectSettlementSourceHistory(s));for(const k of flags)assert.equal(checked[k],false);});
 }
});
test('Native rejects consistently rehashed changed journal semantics and malformed orphan families rather than accepting the JS projection',async()=>{
 native();const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue();
 for(const mutate of [v=>v.private_material.frozen_funding.review.required_fee_sat='0',v=>v.runtime.local_ready_json=v.runtime.peer_ready_json,v=>v.private_material.funding_fee_candidates=[],v=>v.private_material.queued_refund={},v=>v.private_material.initiator_redeems=[],v=>v.private_material.managed_refunds={},v=>v.private_material.inventory_resolution={},v=>v.private_material.negotiation_binding={},v=>v.private_material.queued_cancel={},v=>v.runtime.watch.legs.first.script_pubkey='0014'+'ab'.repeat(20)]){
  const snapshot=e.saved();mutate(snapshot);const changed=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(changed),e.f.now)));
 }
});
test('Native rejects reduced authenticated histories and rehashed omitted or altered exported sources',async()=>{
 native();const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue(),snapshot=e.saved();
 const empty={anchors:[],prior_tip:null,prior_tips:[],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(s),e.f.now)),{first:empty,second:empty});
 for(const mutate of [v=>v.current_watch.legs.first.known_spends=[],v=>v.funding_spends=[],v=>v.contracts.first.outpoint_txid='ab'.repeat(32),v=>v.bindings.first=v.bindings.second,v=>v.preserved_state.funding_released=false,v=>v.funds_authorized=true,v=>v.extra=true]){
  const changed=structuredClone(s);mutate(changed);await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(rebound(changed)),e.f.now)));
 }
});
test('bound settlement inventory request fixes full source counters and does not extend the original source deadline',async()=>{
 native();const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue(),snapshot=e.saved(),c=JSON.parse(snapshot.private_material.signed_context_json),ledger=JSON.parse(w.prepare_browser_order_accept(w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
 await withReview(e,s,r=>{const bound=JSON.parse(r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(s),e.f.now)),binding={order_revision:'1',swap_revision:s.journal_revision,writer_epoch:s.writer_epoch,state_digest:s.state_digest,source_digest:s.source_digest,nonce:'cd'.repeat(32)};
  const request=JSON.parse(r.inventory_resolution_request(ledger,JSON.stringify(binding),e.f.now));assert.equal(request.body.binding.source_digest,bound.source_digest);
  for(const field of ['swap_revision','writer_epoch','state_digest','source_digest'])assert.throws(()=>r.inventory_resolution_request(ledger,JSON.stringify({...binding,[field]:field.endsWith('digest')?'ab'.repeat(32):String(BigInt(binding[field])+1n)}),e.f.now));
  const changed=structuredClone(snapshot);changed.runtime.opaque='new';const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',changed)});assert.throws(()=>r.verify_journal_source(JSON.stringify(changed),JSON.stringify(source),e.f.now));
  assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(s),String(BigInt(e.f.now)+31n)));
 });
});
test('actual watcher settlement boundary requires Native journal binding before invoking its consumer',async()=>{
 native();const e=await settledSourceEnvironment(),original=w.BrowserSettlementReview.prototype.verify_journal_source;let called=0,consumed=0;
 w.BrowserSettlementReview.prototype.verify_journal_source=function(){called++;throw Error('Native settlement source sentinel');};
 try{await assert.rejects(e.watcher().withSettlementReview(e.parameters,()=>consumed++),/Native settlement source sentinel/);assert.equal(called,1);assert.equal(consumed,0);}
 finally{w.BrowserSettlementReview.prototype.verify_journal_source=original;}
});
test('Native settlement source cannot treat receipt history namespace aliases as opaque metadata',async()=>{
 native();const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue();
 for(const mutate of [v=>v.runtime.peer_receipt_proposals=[],v=>v.private_material.receipt_proposal_sources={}]){
  const snapshot=e.saved();mutate(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});
  await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.f.now)));
 }
});
test('complete Native settlement source independently verifies a genuine appended advisory proposal family without trusting it as settlement',async()=>{
 native();const e=await settledSourceEnvironment(),before=await e.writer.read();let proof;
 await e.watcher().withSettlementReview(e.parameters,r=>{proof=JSON.parse(r.prepare_receipt_body(e.f.now));});
 const {signRiskEvent}=await import('../helpers/reveal-risk.mjs'),proposal=signRiskEvent(e.f.context.take,v=>{v.protocol='purity-swap';v.message_type='RECEIPT_PROPOSE';v.created_at=e.f.now;v.expires_at=String(BigInt(e.f.now)+300n);v.nonce='ef'.repeat(32);v.payload={trade_id:proof.receipt_body.trade_id,agreement_id:proof.receipt_body.agreement_id,receipt_id:proof.receipt_id,receipt_body:proof.receipt_body};},2),hex=n=>n.toString(16).padStart(64,'0');
 const outer=w.seal_event(JSON.stringify(proposal),JSON.stringify(e.f.context.order),hex(2),JSON.stringify({nonce:hex(401),entropy:hex(402),aux:hex(403)}),e.f.now),{preparePeerReceiptProposal}=await import('../../web/dist/peer-receipt-proposal.js');
 const prepared=preparePeerReceiptProposal(before.snapshot,w,before.revision,e.writer.epoch,{outer_json:outer,private_key:before.snapshot.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'receipt',cursor:'42:1'},now_utc:e.f.now}),revision=String(BigInt(before.revision)+1n),writer={...e.writer,read:async()=>({revision,snapshot:structuredClone(prepared.next)})}, {BrowserSwapWatcher}=await import('../../web/dist/watcher.js'),watcher=()=>new BrowserSwapWatcher(writer,prepared.next.private_material.signed_context_json,prepared.next.private_material.local_author_pubkey,w,e.readers,{clock:()=>e.f.now});
 const source=await watcher().getSettlementSourceCatalogue();await watcher().withSettlementReview(e.parameters,(r,s)=>{assert.equal(s.state_digest,source.state_digest);assert(r.verify_journal_source(JSON.stringify(prepared.next),JSON.stringify(source),e.f.now));});
 const altered=structuredClone(prepared.next);altered.private_material.peer_receipt_proposals[0].receipt_id='ab'.repeat(32);const reboundSource=rebound({...source,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',altered)});
 await withReview(e,source,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(altered),JSON.stringify(reboundSource),e.f.now)));
});
test('Native complete settlement sources reject orphan and wrong-section local receipt proposal families',async()=>{
 const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue();
 for(const mutate of [v=>v.runtime.local_receipt_proposals=[],v=>v.private_material.local_receipt_proposals=[],v=>v.outbox.push({action_id:'ab'.repeat(32)+':RECEIPT_PROPOSE',kind:'RECEIPT_PROPOSE',payload:{inner_event_json:'{}'},acknowledged:false})]){
  const snapshot=e.saved();mutate(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.f.now)));
 }
});
test('Native complete settlement source accepts a protected local proposal history without promoting its chain claims',async()=>{
 const e=await settledSourceEnvironment(),{prepareLocalReceiptProposalSession}=await import('../../web/dist/local-receipt-proposal.js'),hex=n=>n.toString(16).padStart(64,'0');
 const session=await prepareLocalReceiptProposalSession(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:req=>w.sign_event(JSON.stringify(req.unsigned_event),hex(1),hex(7),e.f.now)});
 try{await session.revalidate();await e.writer.commit(session.original.revision,session.next);}finally{session.close();}
 await e.watcher().withSettlementReview(e.parameters,(r,s)=>{const p=JSON.parse(r.prepare_receipt_body(e.f.now));assert.equal(p.receipt_id,JSON.parse(e.saved().private_material.local_receipt_proposals[0].event_json).payload.receipt_id);assert.equal(s.receipt_authorized,false);});
});
test('complete Native settlement source verifies retained receipt transport and accepted ACK without treating it as chain evidence',async()=>{
 const {localReceiptTransport}=await import('../helpers/local-receipt-transport.mjs'),d=await localReceiptTransport(),e=d.e;
 let next=JSON.parse(w.prepare_browser_receipt_send_attempt(JSON.stringify(d.saved.snapshot),d.saved.revision,'1',JSON.stringify(d.attempt),e.f.now));let rev=await e.writer.commit(d.saved.revision,next);
 next=JSON.parse(w.prepare_browser_receipt_send_delivery(JSON.stringify(next),rev,'1',JSON.stringify(d.ack(d.attempt.relay_urls[0])),e.f.now));await e.writer.commit(rev,next);
 await e.watcher().withSettlementReview(e.parameters,(r,s)=>{assert.equal(s.receipt_authorized,false);const p=JSON.parse(r.prepare_receipt_body(e.f.now));assert.equal(p.receipt_id,d.event.payload.receipt_id);for(const k of flags)assert.equal(p[k],false);});
});
test('complete Native settlement source rejects rehashed receipt transport aliases and orphan delivery families',async()=>{
 const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue();
 for(const mutate of [v=>v.runtime.receipt_send_attempts=[],v=>v.runtime.receipt_send_deliveries=[],v=>v.private_material.receipt_send_deliveries=[]]){const snapshot=e.saved();mutate(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.f.now)));}
});
test('complete Native settlement source verifies protected public signature history and current dual-signature proof without permitting publication',async()=>{
 const {publicReceiptEnvironment}=await import('../helpers/browser-public-receipt.mjs'),{preparePublicReceiptSignatureSession}=await import('../../web/dist/public-receipt-signature.js'),e=await publicReceiptEnvironment(),s=await preparePublicReceiptSignatureSession(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:r=>w.sign_event(JSON.stringify(r.unsigned_event),e.hex(e.number),e.hex(80),r.unsigned_event.created_at)});
 try{await s.revalidate();await e.writer.commit(s.original.revision,s.next);}finally{s.close();}
 await e.watcher().withSettlementReview(e.parameters,(r,summary)=>{const own=JSON.parse(e.saved().private_material.local_public_receipts[0].event_json),body=own.payload.receipt_body;const peerBody={...own};delete peerBody.event_id;delete peerBody.signature;peerBody.author_pubkey=e.peer.author_pubkey;peerBody.nonce=e.hex(101);const peer=w.sign_event(JSON.stringify(peerBody),e.hex(e.peerNumber),e.hex(82),e.f.now),pair=JSON.parse(r.verify_receipt_pair(JSON.stringify(own),peer,e.f.now));assert.equal(pair.receipt_id,own.payload.receipt_id);assert.deepEqual(pair.receipt_body,body);assert.equal(summary.receipt_authorized,false);});
});
test('complete Native settlement source rejects rehashed public signature namespace aliases and unprotected public outbox injection',async()=>{
 const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue();
 for(const change of [v=>v.runtime.local_public_receipts=[],v=>v.private_material.local_public_receipts=[],v=>v.outbox.push({action_id:'ab'.repeat(32),kind:'TRADE_RECEIPT',payload:{event_json:'{}'},acknowledged:false})]){const snapshot=e.saved();change(snapshot);const source=rebound({...s,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',snapshot)});await withReview(e,s,r=>assert.throws(()=>r.verify_journal_source(JSON.stringify(snapshot),JSON.stringify(source),e.f.now)));}
});
