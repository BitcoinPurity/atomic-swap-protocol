import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {environment,feePolicy} from '../helpers/browser-refund-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
beforeEach(()=>{assert.equal(typeof BrowserChainBackend.prototype.withCheckedRefund,'function');assert.equal(typeof BrowserSwapWatcher.prototype.dispatchRefund,'function');});
test('every role dispatches only an exactly queued refund after separate grant and durable attempt',async()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,role,leg),w=e.watcher(),stop=new AbortController();let round=0,grants=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,leg);return;}
      const {request,expected}=refundRequest(e.f,leg);await w.queueRefund(JSON.stringify(request),()=>true);
      const result=await w.dispatchRefund(feePolicy,approval=>{grants++;assert.equal(approval.operation,'BROADCAST_REFUND');assert.equal(approval.action_id,'refund:'+expected.txid);assert.equal(approval.assessment.record.signed_tx_hex,expected.raw);assert.equal(approval.writer_epoch,'1');assert.ok(Object.isFrozen(approval.assessment));return true;});
      assert.deepEqual(result,{state:'accepted',txid:expected.txid});assert.equal(e.sent.length,2);const sent=e.sent[1];assert.equal(sent.name,leg);assert.equal(sent.q.raw,expected.raw);assert.equal(sent.snapshot.private_material.refund_attempt_1.action_id,'refund:'+expected.txid);assert.equal(sent.snapshot.outbox.at(-1).acknowledged,false);
      const saved=e.saved();assert.equal(saved.runtime.refund_deliveries[0].result.state,'accepted');assert.equal(saved.state.settled,false);assert.equal(saved.state.secret_exposure_possible,false);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(grants,1);stop.abort();
    },stop.signal);
    await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>true));
  }
});
test('refund dispatch rejects missing queue, nonboolean consent, stale tip/time, changed revision and mutated policy',async()=>{
  for(const mode of ['missing','deny','notBoolean','tip','expired','rewind','revision','policy']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      if(mode!=='missing')await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);const before=e.saved(),policy={...feePolicy,max_sat_per_kvb:'1000'};
      await assert.rejects(()=>w.dispatchRefund(policy,async()=>{
        if(mode==='deny')return false;if(mode==='notBoolean')return 'true';if(mode==='tip')e.f.legs.first.headers.pop();if(mode==='expired')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rewind')e.f.now=String(BigInt(e.f.now)-1n);
        if(mode==='revision'){const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}if(mode==='policy'){policy.max_sat_per_kvb='10000';e.rate('5000');}return true;
      }));assert.deepEqual(e.saved(),before);assert.equal(e.sent.length,1);stop.abort();
    },stop.signal);
  }
});
test('refund fee constraints are checked locally before approval or raw transaction submission',async()=>{
  for(const mode of ['no-estimate','rate']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);
      const before=e.saved();if(mode==='rate')e.rate('10001');
      await assert.rejects(()=>w.dispatchRefund({...feePolicy,require_estimate:mode==='no-estimate'},()=>assert.fail('unexpected approval')));
      assert.deepEqual(e.saved(),before);
      assert.equal(e.sent.length,1);stop.abort();
    },stop.signal);
  }
});
test('a final refund fee spike or writer revocation retains the durable attempt without sending',async()=>{
  for(const mode of ['fee','writer','revision']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);const commit=e.writer.commit;
      e.writer.commit=async(revision,next)=>{const r=await commit(revision,next);if(next.private_material.refund_attempt_1&&mode==='fee')e.rate('10000');return r;};
      e.onRead(async q=>{if(q.op==='tip'&&e.saved().private_material.refund_attempt_1){if(mode==='writer')e.writer.check=()=>{throw Error('writer revoked');};if(mode==='revision'){e.onRead(()=>{});const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}}});
      await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>true));assert.equal(e.sent.length,1);assert.equal(e.saved().private_material.refund_attempt_1.index,'1');assert.equal(w.active,false);stop.abort();
    },stop.signal);
  }
});
test('refund attempt storage failure or cancellation stops before network, and delivery storage failure preserves uncertainty',async()=>{
  for(const mode of ['attempt','cancel','delivery']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);const before=e.saved();
      e.fail(next=>{if(mode==='delivery')return next.runtime.refund_deliveries!==undefined;if(next.private_material.refund_attempt_1){if(mode==='cancel')stop.abort();return true;}return false;});
      await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>true));assert.equal(w.active,false);
      if(mode==='delivery'){assert.equal(e.sent.length,2);assert.equal(e.saved().private_material.refund_attempt_1.index,'1');assert.equal(e.saved().runtime.refund_deliveries,undefined);}else{assert.equal(e.sent.length,1);assert.deepEqual(e.saved(),before);}stop.abort();
    },stop.signal);
  }
});
test('refund accepted, rejected and uncertain responses remain outcomes, with the same candidate available for reconciliation',async()=>{
  for(const [reply,state] of [[{state:'accepted'},'accepted'],[{state:'rejected',code:-26},'rejected'],[{state:'unknown'},'unknown'],[Error('response lost'),'unknown'],[{state:'accepted',txid:'ff'.repeat(32)},'unknown'],[{state:'rejected',code:'-26'},'unknown']]){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0,grants=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);e.reply(reply);
      assert.equal((await w.dispatchRefund(feePolicy,()=>{grants++;return true;})).state,state);await assert.rejects(()=>w.dispatchRefund(feePolicy,()=>assert.fail('duplicate approval')),/already attempted/);assert.equal(grants,1);assert.equal(e.saved().runtime.refund_deliveries.length,1);assert.equal(e.saved().outbox.at(-1).acknowledged,false);assert.equal(e.saved().state.settled,false);stop.abort();
    },stop.signal);
  }
});
test('refund reopen retains attempts and cannot reuse the live grant; malformed history rejects before chain I/O',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
  await w.run(async()=>{if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);await w.dispatchRefund(feePolicy,()=>true);stop.abort();},stop.signal);
  const before=e.saved(),reopen=e.watcher(),s=new AbortController();await reopen.run(async()=>{let grants=0;await assert.rejects(()=>reopen.dispatchRefund(feePolicy,()=>{grants++;return true;}));assert.equal(grants,0);assert.deepEqual(e.saved().private_material,before.private_material);assert.deepEqual(e.saved().outbox,before.outbox);s.abort();},s.signal);
  for(const mutate of [v=>v.private_material.refund_attempt_1.action_id='wrong',v=>v.private_material.refund_attempt_1.assessment.record.signed_tx_hex='00',v=>v.private_material.refund_attempt_1.assessment.node_hint.tip_hash='ff'.repeat(32),v=>v.private_material.refund_attempt_1.assessment.required_fee_sat='0',v=>v.runtime.refund_deliveries[0].result.txid='ff'.repeat(32),v=>delete v.private_material.queued_refund]){
    const bad=structuredClone(before);mutate(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);assert.deepEqual(e.saved(),bad);
  }
});
test('ending the watch callback cannot leave a refund sender alive after its scope',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let round=0,pending;
  await assert.rejects(()=>w.run(async()=>{if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}await w.queueRefund(JSON.stringify(refundRequest(e.f,'first').request),()=>true);pending=w.dispatchRefund(feePolicy,()=>true);pending.catch(()=>{});throw Error('callback ended');},stop.signal),/callback ended/);await assert.rejects(()=>pending);assert.equal(e.sent.length,1);assert.equal(e.saved().private_material.refund_attempt_1,undefined);
});
