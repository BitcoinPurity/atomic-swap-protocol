import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as w} from '../helpers/browser-settlement-source.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {expectedReceiptBody as expectedBody,receiptEvent as event} from '../helpers/receipt-proof.mjs';
import {projectSettlementSourceHistory} from '../../web/dist/settlement-source-history.js';

test('indexed receipt uses the median time of each spend block after the chains advance',async()=>{
 const e=await settledSourceEnvironment(),expected={};
 for(const name of ['first','second']){
  const times=e.f.legs[name].headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
  expected[name]=String(times[Math.floor(times.length/2)]);
  mineFundingObservation(e.f,name,{funding:false});
 }
 const proof=await e.watcher().withSettlementReview(e.parameters,review=>JSON.parse(review.prepare_receipt_body(e.f.now)));
 for(const name of ['first','second'])assert.equal(proof.receipt_body[name].block_mtp,expected[name]);
});
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){for(const k of ['prepare_receipt_body','verify_receipt_pair'])assert.equal(typeof w.BrowserSettlementReview.prototype[k],'function','Native current receipt proof required');}
test('Native derives exact frozen receipt body and independent MTP/hash in all eight local party and chain mappings without journal or funds effects',async()=>{
 native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await settledSourceEnvironment(side,party,leg),before=await e.writer.read();
  await e.watcher().withSettlementReview(e.parameters,(r,s)=>{const p=JSON.parse(r.prepare_receipt_body(e.f.now));assert.equal(p.format,'purity-browser-current-receipt-proof-v1');assert.deepEqual(p.receipt_body,expectedBody(e,s));assert.equal(p.receipt_id,recoveryDigest('Purity/Receipt/v1',p.receipt_body));assert.equal(p.state_digest,s.state_digest);assert.equal(p.source_digest,s.source_digest);for(const k of flags)assert.equal(p[k],false);assert(!JSON.stringify(p).includes('signed_tx_hex'));});
  assert.deepEqual(await e.writer.read(),before);
 }
});
test('Native independently verifies both current signatures over the exact chain-derived body and accepts either signature order',async()=>{
 native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const e=await settledSourceEnvironment(side,party);
  await e.watcher().withSettlementReview(e.parameters,r=>{const p=JSON.parse(r.prepare_receipt_body(e.f.now)),maker=event(e,p.receipt_body,1),taker=event(e,p.receipt_body,2);
   for(const pair of [[maker,taker],[taker,maker]]){const result=JSON.parse(r.verify_receipt_pair(...pair.map(JSON.stringify),e.f.now));assert.equal(result.format,'purity-browser-current-receipt-pair-v1');assert.equal(result.receipt_id,p.receipt_id);assert.deepEqual(result.receipt_body,p.receipt_body);for(const k of flags)assert.equal(result[k],false);}
  });
 }
});
test('Native rejects authentic signatures for rewritten settlement bodies, duplicate authors, wrong context and expired claims while preserving current proof',async()=>{
 native();const e=await settledSourceEnvironment();
 await e.watcher().withSettlementReview(e.parameters,r=>{const p=JSON.parse(r.prepare_receipt_body(e.f.now)),maker=event(e,p.receipt_body,1),taker=event(e,p.receipt_body,2);
  assert.throws(()=>r.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(maker),e.f.now));
  for(const change of [v=>v.first.redeem_txid='ab'.repeat(32),v=>v.first.block_hash='ab'.repeat(32),v=>v.quote_amount=String(BigInt(v.quote_amount)+1n),v=>v.settled_time_mtp=String(BigInt(v.settled_time_mtp)+1n)]){const body=structuredClone(p.receipt_body);change(body);const bad=event(e,body,2);assert.throws(()=>r.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(bad),e.f.now));}
  const bad=structuredClone(taker);bad.network_context='ab'.repeat(32);assert.throws(()=>r.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(bad),e.f.now));
  const expired=event(e,p.receipt_body,2,String(BigInt(e.f.now)+1n));assert(r.prepare_receipt_body(String(BigInt(e.f.now)+2n)));assert.throws(()=>r.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(expired),String(BigInt(e.f.now)+2n)));
  assert.equal(JSON.parse(r.prepare_receipt_body(e.f.now)).receipt_id,p.receipt_id);
 });
});
test('Native rejects refund outcomes and a source-free confirmed review as receipt authority',async()=>{
 native();const refunded=await settledSourceEnvironment('SELL','maker','first','refund');await refunded.watcher().withSettlementReview(refunded.parameters,r=>assert.throws(()=>r.prepare_receipt_body(refunded.f.now)));
 const e=await settledSourceEnvironment(),s=await e.watcher().getSettlementSourceCatalogue(),first=await e.readers.first.getVerifiedSnapshot(),second=await e.readers.second.getVerifiedSnapshot(),snapshot=e.saved();
 await e.readers.first.withSettlementReview(first,e.readers.second,second,snapshot.private_material.signed_context_json,snapshot.private_material.local_author_pubkey,s.bindings,{first:'1',second:'1'},e.parameters,r=>assert.throws(()=>r.prepare_receipt_body(e.f.now)),undefined,projectSettlementSourceHistory(s));
});
