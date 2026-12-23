import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,feePolicy} from '../helpers/browser-refund-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
test('refund reader uses integer ceil fees, exact current native record and a single scoped sender',async()=>{
  const e=environment();matureRefund(e.f,'first');e.rate('3333');const snapshot=await e.readers.first.getVerifiedSnapshot(),{built,final,...frozen}=e.f.candidates.first,{request,expected}=refundRequest(e.f,'first');let held,retained,checks=0;
  const result=await e.readers.first.withCheckedRefund(snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),feePolicy,async(review,assessment,send)=>{
    held=review;retained=send;assert.equal(assessment.record.signed_tx_hex,expected.raw);assert.equal(assessment.effective_sat_per_kvb,'3333');assert.equal(assessment.required_fee_sat,String((BigInt(assessment.record.vsize)*3333n+999n)/1000n));assert.equal(assessment.broadcast_authorized,false);assert.equal(assessment.funds_authorized,false);assert.ok(Object.isFrozen(assessment.node_hint.estimate));assert.ok(Object.isFrozen(assessment.fee_policy));
    const value=await send(async()=>{checks++;assert.equal(e.sent.length,0);},()=>checks++);await assert.rejects(()=>send(async()=>{},()=>{}));return value;
  });assert.deepEqual(result,{state:'accepted',txid:expected.txid});assert.equal(checks,3);assert.equal(e.sent.length,1);await assert.rejects(()=>retained(async()=>{},()=>{}));assert.throws(()=>held.finish(e.f.now));
});
test('refund sender rejects cancellation, changed tip or expiry during the final boundary before fetch',async()=>{
  for(const mode of ['cancel','tip','age']){
    const e=environment();matureRefund(e.f,'first');const snapshot=await e.readers.first.getVerifiedSnapshot(),{built,final,...frozen}=e.f.candidates.first,{request}=refundRequest(e.f,'first'),stop=new AbortController();
    await assert.rejects(()=>e.readers.first.withCheckedRefund(snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),feePolicy,async(_review,_assessment,send)=>{
      e.onRead(q=>{if(q.op==='tip'){if(mode==='cancel')stop.abort();if(mode==='tip')e.f.legs.first.headers.pop();if(mode==='age')e.f.now=String(BigInt(e.f.now)+31n);}});await send(async()=>{},()=>{});
    },stop.signal));assert.equal(e.sent.length,0);
  }
});
test('a returned reader callback cannot leave an unawaited refund send authorized',async()=>{
  const e=environment();matureRefund(e.f,'first');const snapshot=await e.readers.first.getVerifiedSnapshot(),{built,final,...frozen}=e.f.candidates.first,{request}=refundRequest(e.f,'first');let pending;
  await assert.rejects(()=>e.readers.first.withCheckedRefund(snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),feePolicy,(_review,_assessment,send)=>{pending=send(async()=>{},()=>{});pending.catch(()=>{});}));await assert.rejects(()=>pending);assert.equal(e.sent.length,0);
});
