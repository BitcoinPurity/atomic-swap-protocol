import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as w} from '../helpers/browser-settlement-source.mjs';
import {publicReceiptEnvironment} from '../helpers/browser-public-receipt.mjs';
import {prepareLocalReceiptProposalSession} from '../../web/dist/local-receipt-proposal.js';
import {preparePublicReceiptSignatureSession} from '../../web/dist/public-receipt-signature.js';
const hex=n=>n.toString(16).padStart(64,'0');
for(const publicReceipt of [false,true])test(`${publicReceipt?'public':'private'} receipt async signer uses exact live source review and review is released on return`,async()=>{
 const e=publicReceipt?await publicReceiptEnvironment():await settledSourceEnvironment(),before=await e.writer.read(),prepare=publicReceipt?preparePublicReceiptSignatureSession:prepareLocalReceiptProposalSession;let retained;
 const session=await prepare(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:async request=>{
  retained=request.review;assert(Object.isFrozen(request));assert(Object.isFrozen(request.unsigned_event.payload));assert.deepEqual(JSON.parse(request.snapshot_json),before.snapshot);assert.deepEqual(JSON.parse(request.request_json).unsigned_event,request.unsigned_event);
  await Promise.resolve();request.review.finish(e.f.now);
  const event=w.sign_event(JSON.stringify(request.unsigned_event),hex(publicReceipt?e.number:1),hex(99),e.f.now),verified=publicReceipt?request.review.verify_public_receipt_signature(request.snapshot_json,request.request_json,event,e.f.now):request.review.verify_local_receipt_proposal(request.snapshot_json,request.request_json,event,e.f.now);assert.equal(JSON.parse(verified).event_json,event);return event;
 }});
 try{assert.throws(()=>retained.finish(e.f.now));await session.revalidate();assert.equal(session.reused,false);assert.deepEqual(await e.writer.read(),before);}finally{session.close();}
});
for(const publicReceipt of [false,true])test(`${publicReceipt?'public':'private'} receipt rejects source changes and cancellation during async signing`,async()=>{
 for(const mode of ['revision','abort']){
  const e=publicReceipt?await publicReceiptEnvironment():await settledSourceEnvironment(),before=await e.writer.read(),prepare=publicReceipt?preparePublicReceiptSignatureSession:prepareLocalReceiptProposalSession,signal=new AbortController();
  await assert.rejects(prepare(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,signal:signal.signal,approve:()=>true,signer:async request=>{
   await Promise.resolve();const event=w.sign_event(JSON.stringify(request.unsigned_event),hex(publicReceipt?e.number:1),hex(98),e.f.now);
   if(mode==='revision')await e.writer.commit(before.revision,before.snapshot);else signal.abort();return event;
  }}));assert.deepEqual(e.saved(),before.snapshot);
 }
});
