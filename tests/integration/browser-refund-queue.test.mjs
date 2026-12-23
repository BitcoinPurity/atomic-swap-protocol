import test from 'node:test';
import assert from 'node:assert/strict';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
test('watcher atomically queues exactly owned mature refund after a bound grant in every role/leg',async()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,role,leg),w=e.watcher(),stop=new AbortController();let round=0,approvals=0,queued;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,leg);return;}
      const {request,expected}=refundRequest(e.f,leg),before=e.saved();
      assert.equal(before.runtime.funding_observation.status,'confirmed_no_confirmed_spend');
      queued=await w.queueRefund(JSON.stringify(request),approval=>{
        approvals++;assert.equal(approval.operation,'QUEUE_REFUND');assert.equal(approval.trade_id,before.trade_id);assert.equal(approval.writer_epoch,'1');assert.equal(approval.record.signed_tx_hex,expected.raw);assert.ok(Object.isFrozen(approval.record.funding_observation));assert.equal(e.saved().outbox.length,before.outbox.length);return true;
      });
      const saved=e.saved(),record=saved.private_material.queued_refund.record;
      assert.equal(queued,'refund:'+expected.txid);assert.equal(record.signed_tx_hex,expected.raw);assert.equal(saved.outbox.at(-1).kind,'BROADCAST_REFUND');assert.equal(saved.outbox.at(-1).payload.raw_hex,expected.raw);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(saved.state.settled,false);
      assert.equal(e.broadcasts.length,1);assert.equal(saved.state.secret_exposure_possible,false);
      assert.equal(await w.queueRefund(JSON.stringify(request),()=>{throw Error('idempotent retry must not renew grant');}),queued);assert.equal(approvals,1);stop.abort();
    },stop.signal);
    const saved=e.saved(),calls=e.calls.length,catalogue=await e.watcher().getRecoveryCandidateCatalogue();
    assert.equal(e.calls.length,calls);assert.deepEqual(catalogue[leg].candidates.map(c=>c.kind),['BROADCAST_FUNDING','BROADCAST_REFUND']);assert.equal(catalogue[leg].candidates[1].raw_hex,saved.private_material.queued_refund.record.signed_tx_hex);assert.deepEqual(e.saved(),saved);
    const reopen=e.watcher(),other=new AbortController();await reopen.run(async status=>{
      assert.equal(status.recovery_only,true);assert.deepEqual(e.saved().private_material,saved.private_material);assert.deepEqual(e.saved().outbox,saved.outbox);assert.equal(e.broadcasts.length,1);other.abort();
    },other.signal);
  }
});
test('refund grant denial, clock/tip changes and writer revision changes never queue or broadcast',async()=>{
  for(const mode of ['deny','notBoolean','tip','expired','rewind','revision']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      const {request}=refundRequest(e.f,'first'),before=e.saved();
      await assert.rejects(()=>w.queueRefund(JSON.stringify(request),async()=>{
        if(mode==='deny')return false;if(mode==='notBoolean')return 'yes';
        if(mode==='tip')e.f.legs.first.headers.pop();
        if(mode==='expired')e.f.now=String(BigInt(e.f.now)+31n);
        if(mode==='rewind')e.f.now=String(BigInt(e.f.now)-1n);
        if(mode==='revision'){const current=await e.writer.read();await e.writer.commit(current.revision,current.snapshot);}
        return true;
      }));
      assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,1);stop.abort();
    },stop.signal);
  }
});
test('refund committed before cancellation or final tip failure remains durable and the watcher is fenced',async()=>{
  for(const mode of ['cancel','tip']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      const {request,expected}=refundRequest(e.f,'first'),commit=e.writer.commit;
      e.writer.commit=async(revision,next)=>{const result=await commit(revision,next);if(next.private_material.queued_refund){if(mode==='cancel')stop.abort();else e.f.legs.first.headers.pop();}return result;};
      await assert.rejects(()=>w.queueRefund(JSON.stringify(request),()=>true));assert.equal(e.saved().private_material.queued_refund.record.txid,expected.txid);assert.equal(e.saved().outbox.at(-1).payload.raw_hex,expected.raw);assert.equal(w.active,false);assert.equal(e.broadcasts.length,1);stop.abort();
    },stop.signal);
  }
});
test('a returned watch callback cannot keep a refund preparation scope alive',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let round=0,pending,grants=0;
  await assert.rejects(()=>w.run(async()=>{
    if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
    const {request}=refundRequest(e.f,'first');pending=w.queueRefund(JSON.stringify(request),()=>{grants++;return true;});pending.catch(()=>{});throw Error('callback ended');
  },stop.signal),/callback ended/);
  await assert.rejects(()=>pending);assert.equal(grants,0);assert.equal(e.saved().private_material.queued_refund,undefined);assert.equal(e.broadcasts.length,1);
});
test('refund queue commit failure or cancellation during save fences and never leaves a partial action',async()=>{
  for(const mode of ['storage','cancel']){
    const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
    await w.run(async()=>{
      if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}
      const {request}=refundRequest(e.f,'first'),before=e.saved();
      e.fail(next=>{if(next.private_material.queued_refund){if(mode==='cancel')stop.abort();return true;}return false;});
      await assert.rejects(()=>w.queueRefund(JSON.stringify(request),()=>true));assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,1);assert.equal(w.active,false);stop.abort();
    },stop.signal);
  }
});
test('refund record or action corruption rejects recovery before chain I/O',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let round=0;
  await w.run(async()=>{if(++round===1){await e.stage(w);matureRefund(e.f,'first');return;}const {request}=refundRequest(e.f,'first');await w.queueRefund(JSON.stringify(request),()=>true);stop.abort();},stop.signal);
  const saved=e.saved();
  for(const change of [s=>s.private_material.queued_refund.record.signed_tx_hex='00',s=>s.private_material.queued_refund.record.tip_mtp=s.private_material.queued_refund.record.refund_locktime,s=>s.private_material.queued_refund.record.funding_observation.local_author_pubkey='aa'.repeat(32),s=>s.outbox.at(-1).payload.raw_hex='00',s=>s.outbox.at(-1).acknowledged=true,s=>delete s.private_material.queued_refund]){
    const bad=structuredClone(saved);change(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);assert.deepEqual(e.saved(),bad);
  }
});
test('fresh approval cannot queue a new refund from recovered-only history without separate recovery authority',async()=>{
  const e=environment(),w=e.watcher(),first=new AbortController();await w.run(async()=>{await e.stage(w);matureRefund(e.f,'first');first.abort();},first.signal);
  const reopened=e.watcher(),stop=new AbortController();await reopened.run(async()=>{const {request}=refundRequest(e.f,'first');let grants=0;await assert.rejects(()=>reopened.queueRefund(JSON.stringify(request),()=>{grants++;return true;}));assert.equal(grants,0);assert.equal(e.saved().private_material.queued_refund,undefined);stop.abort();},stop.signal);
});
