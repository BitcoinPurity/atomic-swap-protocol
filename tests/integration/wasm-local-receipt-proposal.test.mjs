import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as w} from '../helpers/browser-settlement-source.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
const key=n=>n.toString(16).padStart(64,'0');
function api(){assert.equal(typeof w.BrowserSettlementReview.prototype.local_receipt_proposal_request,'function','Native current local proposal gate required');assert.equal(typeof w.BrowserSettlementReview.prototype.verify_local_receipt_proposal,'function');assert.equal(typeof w.validate_browser_local_receipt_history,'function');}
const sign=(e,b)=>w.sign_event(JSON.stringify(b),key(b.author_pubkey===e.f.context.order.author_pubkey?1:2),key(55),b.created_at);
test('Native current local receipt requests bind exact body tips source and identity in eight mappings, validating exact signer output without authority',async()=>{
 api();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await settledSourceEnvironment(side,party,leg),before=await e.writer.read();
  await e.watcher().withSettlementReview(e.parameters,r=>{
   const req=JSON.parse(r.local_receipt_proposal_request(JSON.stringify(before.snapshot),key(33),'300',e.f.now));assert.equal(req.format,'purity-browser-local-receipt-request-v1');assert.equal(req.unsigned_event.author_pubkey,before.snapshot.private_material.local_author_pubkey);assert.equal(req.unsigned_event.protocol,'purity-swap');assert.equal(req.unsigned_event.message_type,'RECEIPT_PROPOSE');assert.equal(req.unsigned_event.payload.receipt_id,recoveryDigest('Purity/Receipt/v1',req.proof.receipt_body));
   const record=JSON.parse(r.verify_local_receipt_proposal(JSON.stringify(before.snapshot),JSON.stringify(req),sign(e,req.unsigned_event),e.f.now));assert.equal(record.approved_at_utc,e.f.now);assert.equal(record.first_tip,req.proof.first_tip);assert.equal(record.source_revision,before.revision);assert.equal(record.source_epoch,e.writer.epoch);assert.equal(record.receipt_authorized,undefined);
  });assert.deepEqual(await e.writer.read(),before);
 }
});
test('Native local receipt rejects altered unsigned/signature output, cold or paused sources, bad lifetime, stale binding and refunds',async()=>{
 api();const e=await settledSourceEnvironment(),before=await e.writer.read();
 await e.watcher().withSettlementReview(e.parameters,r=>{
  const req=JSON.parse(r.local_receipt_proposal_request(JSON.stringify(before.snapshot),key(33),'300',e.f.now));
  for(const change of [v=>v.payload.receipt_body.quote_amount='999',v=>v.author_pubkey=e.f.context.take.author_pubkey,v=>v.nonce=key(44),v=>v.expires_at=String(BigInt(v.expires_at)+1n)]){const b=structuredClone(req.unsigned_event);change(b);let raw;try{raw=sign(e,b);}catch{continue;}assert.throws(()=>r.verify_local_receipt_proposal(JSON.stringify(before.snapshot),JSON.stringify(req),raw,e.f.now));}
  for(const life of ['0','3601','01'])assert.throws(()=>r.local_receipt_proposal_request(JSON.stringify(before.snapshot),key(33),life,e.f.now));
  for(const change of [v=>v.state.recovery_only=true,v=>v.runtime.watch.paused=true,v=>v.runtime.extra='changed']){const s=structuredClone(before.snapshot);change(s);assert.throws(()=>r.local_receipt_proposal_request(JSON.stringify(s),key(33),'300',e.f.now));}
  const bad=structuredClone(req);bad.proof.first_tip=key(44);assert.throws(()=>r.verify_local_receipt_proposal(JSON.stringify(before.snapshot),JSON.stringify(bad),sign(e,req.unsigned_event),e.f.now));
  assert.throws(()=>r.local_receipt_proposal_request(JSON.stringify(before.snapshot),key(33),'300',String(BigInt(e.f.now)+31n)));
 });const f=await settledSourceEnvironment('SELL','maker','first','refund'),s=await f.writer.read();await f.watcher().withSettlementReview(f.parameters,r=>assert.throws(()=>r.local_receipt_proposal_request(JSON.stringify(s.snapshot),key(33),'300',f.f.now)));
});
test('Native local receipt history validates issuance and exact outbox while rejecting forged order, counter, namespace and orphan history',async()=>{
 api();const e=await settledSourceEnvironment(),before=await e.writer.read();let record;
 await e.watcher().withSettlementReview(e.parameters,r=>{const req=JSON.parse(r.local_receipt_proposal_request(JSON.stringify(before.snapshot),key(33),'300',e.f.now));record=JSON.parse(r.verify_local_receipt_proposal(JSON.stringify(before.snapshot),JSON.stringify(req),sign(e,req.unsigned_event),e.f.now));});
 const next=structuredClone(before.snapshot),ev=JSON.parse(record.event_json);next.private_material.local_receipt_proposals=[record];next.outbox.push({action_id:ev.event_id+':RECEIPT_PROPOSE',kind:'RECEIPT_PROPOSE',payload:{inner_event_json:record.event_json},acknowledged:false});const rev=String(BigInt(before.revision)+1n);
 const h=JSON.parse(w.validate_browser_local_receipt_history(JSON.stringify(next),rev,'1'));assert.equal(h.proposal_count,'1');assert.equal(h.receipt_authorized,false);
 for(const change of [v=>v.private_material.local_receipt_proposals[0].source_revision=rev,v=>v.private_material.local_receipt_proposals[0].approved_at_utc=String(BigInt(e.f.now)+1n),v=>v.private_material.local_receipt_proposals.push(record),v=>v.outbox.at(-1).payload.inner_event_json='{}',v=>v.runtime.local_receipt_proposals=[],v=>delete v.private_material.local_receipt_proposals,v=>v.outbox.at(-1).acknowledged=true]){const bad=structuredClone(next);change(bad);assert.throws(()=>w.validate_browser_local_receipt_history(JSON.stringify(bad),rev,'1'));}
});
