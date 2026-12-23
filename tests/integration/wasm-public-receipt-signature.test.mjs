import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReceiptEnvironment,w} from '../helpers/browser-public-receipt.mjs';
function api(){for(const n of ['public_receipt_signature_request','verify_public_receipt_signature'])assert.equal(typeof w.BrowserSettlementReview.prototype[n],'function','Native public privacy signature gate required');assert.equal(typeof w.validate_browser_public_receipt_signature_history,'function');}
const sign=(e,body)=>w.sign_event(JSON.stringify(body),e.hex(e.number),e.hex(77),body.created_at);
test('Native public signature requires latest verified peer claim and current double-chain body, derives purity-order envelope in all eight mappings without publication',async()=>{
 api();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await publicReceiptEnvironment(side,party,leg),before=await e.writer.read();
  await e.watcher().withSettlementReview(e.parameters,r=>{const req=JSON.parse(r.public_receipt_signature_request(JSON.stringify(before.snapshot),e.hex(70),'300',e.f.now));assert.equal(req.format,'purity-browser-public-receipt-signature-request-v1');assert.equal(req.reused,false);assert.equal(req.peer_proposal_id,e.peer.event_id);assert.equal(req.unsigned_event.protocol,'purity-order');assert.equal(req.unsigned_event.message_type,'TRADE_RECEIPT');assert.deepEqual(req.unsigned_event.payload,{receipt_id:e.proof.receipt_id,receipt_body:e.proof.receipt_body});const row=JSON.parse(r.verify_public_receipt_signature(JSON.stringify(before.snapshot),JSON.stringify(req),sign(e,req.unsigned_event),e.f.now));assert.equal(row.consented_at_utc,e.f.now);assert.equal(row.peer_proposal_id,e.peer.event_id);assert.equal(row.source_revision,before.revision);assert.equal(row.receipt_authorized,undefined);});assert.deepEqual(await e.writer.read(),before);
 }
});
test('Native public signature rejects missing peer, altered signed output and cold or paused original sources',async()=>{
 api();const e=await publicReceiptEnvironment(),before=await e.writer.read();
 await e.watcher().withSettlementReview(e.parameters,r=>{const req=JSON.parse(r.public_receipt_signature_request(JSON.stringify(before.snapshot),e.hex(70),'300',e.f.now));
  for(const change of [v=>v.state.recovery_only=true,v=>v.runtime.watch.paused=true,v=>delete v.private_material.peer_receipt_proposals]){const bad=structuredClone(before.snapshot);change(bad);assert.throws(()=>r.public_receipt_signature_request(JSON.stringify(bad),e.hex(70),'300',e.f.now));}
  const bad=structuredClone(req.unsigned_event);bad.nonce=e.hex(79);assert.throws(()=>r.verify_public_receipt_signature(JSON.stringify(before.snapshot),JSON.stringify(req),sign(e,bad),e.f.now));
  assert.throws(()=>r.public_receipt_signature_request(JSON.stringify(before.snapshot),e.hex(70),'3601',e.f.now));
 });
});
test('Native public signature history revalidates own signature and retained peer validity at consent with no public outbox or action authority',async()=>{
 api();const e=await publicReceiptEnvironment(),before=await e.writer.read();let row;
 await e.watcher().withSettlementReview(e.parameters,r=>{const req=JSON.parse(r.public_receipt_signature_request(JSON.stringify(before.snapshot),e.hex(70),'300',e.f.now));row=JSON.parse(r.verify_public_receipt_signature(JSON.stringify(before.snapshot),JSON.stringify(req),sign(e,req.unsigned_event),e.f.now));});
 const next=structuredClone(before.snapshot);next.private_material.local_public_receipts=[row];const rev=String(BigInt(before.revision)+1n),h=JSON.parse(w.validate_browser_public_receipt_signature_history(JSON.stringify(next),rev,'1'));assert.equal(h.signature_count,'1');assert.equal(h.receipt_authorized,false);
 for(const change of [v=>v.private_material.local_public_receipts[0].peer_proposal_id='ab'.repeat(32),v=>v.private_material.local_public_receipts[0].source_revision=rev,v=>v.private_material.local_public_receipts[0].consented_at_utc=String(BigInt(e.f.now)+1n),v=>v.private_material.local_public_receipts.push(row),v=>v.runtime.local_public_receipts=[],v=>delete v.private_material.peer_receipt_proposals]){const bad=structuredClone(next);change(bad);assert.throws(()=>w.validate_browser_public_receipt_signature_history(JSON.stringify(bad),rev,'1'));}
});
