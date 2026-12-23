import test from 'node:test';
import assert from 'node:assert/strict';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {matureRefund} from '../helpers/refund-review.mjs';
const parameters=JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'});
function args(e,snapshot){
  const {built,final,...frozen}=e.f.candidates[e.leg];
  return [snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor(e.leg),e.f.context.now_utc,parameters];
}
test('reader produces scoped native unsigned refund plans in eight role/leg configurations without signer, wallet or broadcast',async()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,role,leg);matureRefund(e.f,leg);const snapshot=await e.readers[leg].getVerifiedSnapshot();let held;
    const result=await e.readers[leg].withReviewedRefundPlan(...args(e,snapshot),async(review,p)=>{
      held=review;assert.equal(p.format,'purity-browser-refund-plan-v1');assert.equal(p.frozen_funding_txid,e.f.candidates[leg].final.txid);
      assert.equal(p.funding_observation.profile,snapshot.tip.profile);assert.equal(p.template.branch,'refund');assert.equal(p.template.signing_pubkey,e.f.context.accept.payload.settlement[leg].refund_pubkey);
      assert.equal(p.parameters_json,parameters);assert.equal(p.funds_authorized,false);assert.equal(p.broadcast_authorized,false);
      assert.ok(Object.isFrozen(p));assert.ok(Object.isFrozen(p.template));assert.ok(Object.isFrozen(p.funding_observation));assert.ok(Object.isFrozen(p.funding_observation.funding));
      assert.throws(()=>{p.template.branch='redeem';});return p.template.txid;
    });
    assert.equal(typeof result,'string');assert.throws(()=>held.finish(e.f.now));assert.equal(e.broadcasts.length,0);
    assert.ok(e.calls.every(({q})=>!['broadcast','funding_preflight','outpoint_status'].includes(q.op)));
  }
});
test('unsigned reader rejects cancellation, changed tip, expiry, wrong actor and foreign snapshot before consumption',async()=>{
  for(const mode of ['cancel','tip','age','actor','foreign']){
    const e=environment();matureRefund(e.f,'first');const snapshot=await e.readers.first.getVerifiedSnapshot(),stop=new AbortController();let entered=0;
    e.onRead(q=>{if(q.op==='electrum_outpoint'){if(mode==='tip')e.f.legs.first.headers.pop();if(mode==='cancel')stop.abort();if(mode==='age')e.f.now=String(BigInt(e.f.now)+31n);}});
    const values=args(e,mode==='foreign'?{}:snapshot);if(mode==='actor')values[3]=e.f.actor('second');
    await assert.rejects(()=>e.readers.first.withReviewedRefundPlan(...values,()=>entered++,stop.signal));assert.equal(entered,0);assert.equal(e.broadcasts.length,0);
  }
});
test('callback cannot return a valid unsigned review after tip/time changes or retain native scope on error',async()=>{
  for(const mode of ['tip','age','rewind','error']){
    const e=environment();matureRefund(e.f,'first');const snapshot=await e.readers.first.getVerifiedSnapshot();let held,entered=0;
    await assert.rejects(()=>e.readers.first.withReviewedRefundPlan(...args(e,snapshot),async(review,p)=>{
      held=review;entered++;
      if(mode==='tip')e.f.legs.first.headers.pop();if(mode==='age')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rewind')e.f.now=String(BigInt(e.f.now)-1n);
      if(mode==='error')throw Error('fixture callback ended');return p;
    }));assert.equal(entered,1);assert.throws(()=>held.finish(e.f.now));assert.equal(e.broadcasts.length,0);
  }
});
