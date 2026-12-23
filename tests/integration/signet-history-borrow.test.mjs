import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as reader from '../../web/dist/signet-reader.js';
import {historyBorrowFixture,countedHistoryVerifier,borrowNow as now} from '../helpers/signet-history-borrow-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const invoke=(f,v,clock,consume,signal)=>reader.withSignetEvidenceHistory(f.current,f.point,f.history,v,clock,consume,signal);
function released(counts){assert.equal(counts.paths,counts.pathFree);assert.equal(counts.reviews,1);assert.equal(counts.reviewFree,1);}

test('async Signet history borrows a live Native proof across await and preserves the synchronous summary',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');
 for(const chain of ['bitcoin','purity']){
  const f=await historyBorrowFixture(w,chain),{verifier,counts}=countedHistoryVerifier(w),expected=reader.reviewSignetEvidenceHistory(f.current,f.point,f.history,w,now);let borrowed,signal;
  const value=await invoke(f,verifier,()=>now,async(proof,summary,stop)=>{
   borrowed=proof;signal=stop;assert(proof instanceof w.BrowserSignetHistoryReview);assert.deepEqual(summary,expected);assert(Object.isFrozen(summary)&&Object.isFrozen(summary.anchors));assert.equal(counts.reviewFree,0);
   await new Promise(resolve=>setTimeout(resolve,0));assert.equal(stop.aborted,false);assert.deepEqual(JSON.parse(proof.finish(now)),summary);return 'checked';
  });
  assert.equal(value,'checked');assert.equal(signal.aborted,true);released(counts);assert.throws(()=>borrowed.finish(now));
 }
});
test('two independent Native Signet histories remain live for nested asynchronous combination',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');
 const first=await historyBorrowFixture(w,'bitcoin'),second=await historyBorrowFixture(w,'purity'),a=countedHistoryVerifier(w),b=countedHistoryVerifier(w);let pa,pb;
 await invoke(first,a.verifier,()=>now,async(proof,s,signal)=>{
  pa=proof;
  await invoke(second,b.verifier,()=>now,async(other,t)=>{
   pb=other;await Promise.resolve();assert.equal(JSON.parse(proof.finish(now)).chain,'bitcoin');assert.equal(JSON.parse(other.finish(now)).chain,'purity');assert.equal(s.chain,'bitcoin');assert.equal(t.chain,'purity');assert.equal(a.counts.reviewFree+b.counts.reviewFree,0);
  },signal);
  assert.throws(()=>pb.finish(now));assert.equal(JSON.parse(proof.finish(now)).chain,'bitcoin');
 });
 released(a.counts);released(b.counts);assert.throws(()=>pa.finish(now));
});
test('async history releases Native resources when the consumer or final clock fails',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');const f=await historyBorrowFixture(w);
 for(const mode of ['throw','rollback','deadline','expired']){
  const {verifier,counts}=countedHistoryVerifier(w);let clock=mode==='expired'?String(BigInt(JSON.parse(f.current).header.tip.mtp)+7199n):now,proof;
  await assert.rejects(invoke(f,verifier,()=>clock,async p=>{proof=p;await Promise.resolve();if(mode==='throw')throw Error('consumer stopped');clock=mode==='rollback'?String(BigInt(clock)-1n):String(BigInt(clock)+(mode==='deadline'?30n:2n));return 'must not escape';}),mode==='throw'?/consumer stopped/:undefined);
  released(counts);assert.throws(()=>proof.finish(now));
 }
});
test('cancellation frees a pending history and rejects its late callback result without waiting for it',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');const f=await historyBorrowFixture(w),{verifier,counts}=countedHistoryVerifier(w),stop=new AbortController();let proof,enter,resume,done;
 const entered=new Promise(r=>enter=r),pending=new Promise(r=>resume=r),finished=new Promise(r=>done=r);
 const result=invoke(f,verifier,()=>now,async p=>{proof=p;enter();await pending;try{assert.throws(()=>p.finish(now));return 'late';}finally{done();}},stop.signal);
 await entered;stop.abort();await assert.rejects(result,/cancelled|timed out/);released(counts);assert.throws(()=>proof.finish(now));resume();await finished;released(counts);
});
test('pre-cancellation never constructs or lends a Native history',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');const f=await historyBorrowFixture(w),{verifier,counts}=countedHistoryVerifier(w),stop=new AbortController();stop.abort();let called=false;
 await assert.rejects(invoke(f,verifier,()=>now,()=>{called=true;},stop.signal),/cancelled|timed out/);assert.equal(called,false);assert.deepEqual(counts,{paths:0,reviews:0,pathFree:0,reviewFree:0});
});
test('invalid evidence summaries free their Native review before asynchronous lending',async()=>{
 assert.equal(typeof reader.withSignetEvidenceHistory,'function');const f=await historyBorrowFixture(w),{verifier,counts}=countedHistoryVerifier(w,{badSummary:true});let called=false;
 await assert.rejects(invoke(f,verifier,()=>now,()=>{called=true;}),/summary binding mismatch/);assert.equal(called,false);released(counts);
});
