import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,feePolicy} from '../helpers/browser-refund-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';

test('declined approval and failed attempt persistence never upload a signed refund',async()=>{
 for(const mode of ['deny','storage']){
  const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
  await w.run(async()=>{
   if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
   const {request,expected}=refundRequest(e.f,'first');await w.queueRefund(JSON.stringify(request),()=>true);
   const before=e.saved();e.calls.length=0;if(mode==='storage')e.fail(next=>next.private_material.refund_attempt_1!==undefined);
   await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>mode!=='deny'));
   assert.equal(e.calls.some(({q})=>q.raw===expected.raw),false);assert.deepEqual(e.saved(),before);stop.abort();
  },stop.signal);
 }
});

test('the Electrum refund submission has new approval and a durably committed exact attempt',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController();let round=0,approved=false,uploads=0;
 await w.run(async()=>{
  if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
  const {request,expected}=refundRequest(e.f,'first');await w.queueRefund(JSON.stringify(request),()=>true);
  e.onRead(q=>{if(q.raw===expected.raw){uploads++;assert.equal(approved,true);const a=e.saved().private_material.refund_attempt_1;assert.ok(a);assert.equal(a.assessment.record.txid,expected.txid);}});
  const result=await w.dispatchRefund(feePolicy,()=>{approved=true;return true;});assert.equal(result.state,'accepted');assert.equal(uploads,1);stop.abort();
 },stop.signal);
});

test('a lost Electrum response retains the original durable uncertain attempt',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController();let round=0,uploads=0;
 await w.run(async()=>{
  if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
  const {request,expected}=refundRequest(e.f,'first');await w.queueRefund(JSON.stringify(request),()=>true);
  e.onRead(q=>{if(q.op==='electrum_refund_broadcast'&&q.raw===expected.raw){uploads++;throw Error('controlled submission response lost');}});
  const result=await w.dispatchRefund(feePolicy,()=>true);assert.equal(result.state,'unknown');assert.equal(uploads,1);assert.equal(e.sent.length,1);assert.ok(e.saved().private_material.refund_attempt_1);assert.equal(e.saved().runtime.refund_deliveries[0].result.state,'unknown');stop.abort();
 },stop.signal);
});

test('a fee increase after the durable approval prevents Electrum submission',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
 await w.run(async()=>{
  if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
  const {request,expected}=refundRequest(e.f,'first');await w.queueRefund(JSON.stringify(request),()=>true);
  e.onRead(q=>{if(q.op==='electrum_fee'&&e.saved().private_material.refund_attempt_1)e.rate('10000');});
  await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>true));
  assert.ok(e.saved().private_material.refund_attempt_1);assert.equal(e.sent.length,1);
  assert(!e.calls.some(({q})=>q.raw===expected.raw));stop.abort();
 },stop.signal);
});
