import {fundingDispatchEnvironment as environment} from '../helpers/browser-funding-dispatch.mjs';
import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
beforeEach(()=>{assert.equal(typeof BrowserSwapWatcher.prototype.queueFunding,'function');assert.equal(typeof BrowserSwapWatcher.prototype.dispatchFunding,'function');});
test('every local role queues exact native funding once and persists a conservative attempt before its own-chain broadcast',async()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,initiator,leg),w=e.watcher(),stop=new AbortController(),approvals=[];
    await w.run(async()=>{
      await e.setup(w);const id=await e.queue(w,r=>{approvals.push(r);assert(Object.isFrozen(r));assert.equal(r.operation,'QUEUE_FUNDING');return true;}),count=e.commits.length;
      assert.equal(id,'funding:'+e.f.candidates[leg].final.txid);assert.equal(e.saved().outbox.length,2);assert.equal(e.broadcasts.length,0);
      assert.equal(await e.queue(w),id);assert.equal(e.commits.length,count);
      const result=await e.dispatch(w,r=>{approvals.push(r);assert.equal(r.operation,'BROADCAST_FUNDING');assert.equal(r.writer_epoch,'2');assert.equal(r.action_id,id);return true;});
      assert.deepEqual(result,{state:'accepted',txid:e.f.candidates[leg].final.txid});assert.equal(e.broadcasts.length,1);assert.equal(e.broadcasts[0].name,leg);
      assert.equal(e.broadcasts[0].q.raw,e.f.candidates[leg].final.signed_tx_hex);
      const at=e.broadcasts[0].snapshot;assert.equal(at.outbox[1].kind,'BROADCAST_FUNDING');assert.equal(at.outbox[1].acknowledged,false);assert.equal(at.private_material.funding_attempt_1.action_id,id);
      assert.equal(e.saved().runtime.funding_deliveries[0].result.state,'accepted');assert.equal(e.saved().outbox[1].acknowledged,false);assert.equal(e.saved().state.settled,false);assert.equal(e.saved().state.secret_exposure_possible,false);assert.equal(approvals.length,2);stop.abort();
    },stop.signal);
    await assert.rejects(()=>e.dispatch(w));
  }
});
test('queue and broadcast require independent strict explicit approval and cannot operate without a frozen queued action',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();
  await w.run(async()=>{
    await assert.rejects(()=>e.queue(w));await e.setup(w);await assert.rejects(()=>e.dispatch(w));
    for(const approve of [()=>false,()=>undefined,()=>({approved:true})]){const before=e.saved();await assert.rejects(()=>e.queue(w,approve));assert.deepEqual(e.saved(),before);}
    await e.queue(w);const before=e.saved();await assert.rejects(()=>e.dispatch(w,()=>false));assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,0);stop.abort();
  },stop.signal);
});
test('queue write failure and attempt write failure fence before any network send and preserve the original frozen history',async()=>{
  for(const queued of [false,true]){
    const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{
      await e.setup(w);if(queued)await e.queue(w);const before=e.saved();e.fail(()=>true);
      await assert.rejects(()=>queued?e.dispatch(w):e.queue(w),/storage revoked/);assert.equal(w.active,false);assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,0);stop.abort();
    },stop.signal);
  }
});
test('approval expiry or cancellation cannot produce a new queue or money attempt',async()=>{
  for(const stage of ['queue','dispatch'])for(const cancelled of [false,true]){
    const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{
      await e.setup(w);if(stage==='dispatch')await e.queue(w);const before=e.saved();
      await assert.rejects(()=>e[stage](w,()=>{if(cancelled)stop.abort();else e.now.value=String(BigInt(e.f.now)+31n);return true;}));assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,0);stop.abort();
    },stop.signal);
  }
});
test('the final policy check after the durable attempt refuses fee spikes without sending and retains the attempt as uncertain history',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{
    await e.setup(w);await e.queue(w);e.onCommit(next=>{if(next.private_material.funding_attempt_1)e.rate('10000');});
    await assert.rejects(()=>e.dispatch(w));assert.equal(e.broadcasts.length,0);assert.equal(e.saved().private_material.funding_attempt_1.index,'1');assert.equal(w.active,false);stop.abort();
  },stop.signal);
});
test('accepted, explicit rejected, uncertain transport and malformed responses remain delivery outcomes rather than confirmation or settlement',async()=>{
  for(const [reply,expected] of [[{state:'accepted'},'accepted'],[{state:'rejected',code:-26},'rejected'],[{state:'unknown'},'unknown'],[Error('response lost after send'),'unknown'],[{state:'accepted',txid:'ff'.repeat(32)},'unknown'],[{state:'rejected',code:'-26'},'unknown']]){
    const e=environment(),w=e.watcher(),stop=new AbortController();e.reply(reply instanceof Error?reply:{txid:e.f.candidates.first.final.txid,...reply});await w.run(async()=>{
      await e.setup(w);await e.queue(w);const result=await e.dispatch(w);assert.equal(result.state,expected);assert.equal(result.txid,e.f.candidates.first.final.txid);assert.equal(e.broadcasts.length,1);assert.equal(e.saved().outbox[1].acknowledged,false);assert.equal(e.saved().state.settled,false);assert.equal(e.saved().state.funding_released,true);stop.abort();
    },stop.signal);
  }
});
test('delivery commit failure after a real send fences without deleting the durable pending attempt or exact outbox',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{
    await e.setup(w);await e.queue(w);e.onRead(q=>{if(q.op==='electrum_funding_broadcast')e.fail(()=>true);});await assert.rejects(()=>e.dispatch(w),/storage revoked/);
    assert.equal(e.broadcasts.length,1);assert.equal(e.saved().private_material.funding_attempt_1.index,'1');assert.equal(e.saved().runtime.funding_deliveries,undefined);assert.equal(e.saved().outbox[1].acknowledged,false);assert.equal(w.active,false);stop.abort();
  },stop.signal);
});
test('reopening encrypted-control history cannot reuse a queue grant to broadcast and retains all pending attempts',async()=>{
  const e=environment(),w=e.watcher(),a=new AbortController();await w.run(async()=>{await e.setup(w);await e.queue(w);e.reply(Error('unknown'));await e.dispatch(w);a.abort();},a.signal);
  const before=e.saved(),reopened=e.watcher(),b=new AbortController();await reopened.run(async status=>{
    assert.equal(status.recovery_only,true);assert.equal(status.paused,true);await assert.rejects(()=>e.queue(reopened));await assert.rejects(()=>e.dispatch(reopened));assert.equal(e.broadcasts.length,1);assert.deepEqual(e.saved().private_material,before.private_material);assert.deepEqual(e.saved().outbox,before.outbox);b.abort();
  },b.signal);
});
test('corrupted queue, exact outbox or delivery lineage refuses restoration before chain I/O',async()=>{
  const e=environment(),w=e.watcher(),a=new AbortController();await w.run(async()=>{await e.setup(w);await e.queue(w);await e.dispatch(w);a.abort();},a.signal);const saved=e.saved();
  for(const mutate of [s=>s.outbox[1].payload.raw_hex='00',s=>s.private_material.queued_funding.action_id='wrong',s=>s.private_material.funding_attempt_1.action_id='wrong',s=>s.runtime.funding_deliveries[0].result.txid='ff'.repeat(32),s=>s.outbox[1].acknowledged=true]){
    const bad=structuredClone(saved);mutate(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);assert.deepEqual(e.saved(),bad);
  }
});

test('approval cannot loosen the captured local fee policy between preview and fresh preparation',async()=>{
  for(const stage of ['queue','dispatch']){
    const e=environment(),w=e.watcher(),stop=new AbortController(),local={...policy,max_sat_per_kvb:'1000'};
    await w.run(async()=>{
      await e.setup(w);if(stage==='dispatch')await e.queue(w);const before=e.saved();
      await assert.rejects(()=>w[stage==='queue'?'queueFunding':'dispatchFunding'](e.locators,local,()=>{local.max_sat_per_kvb='10000';e.rate('5000');return true;},e.height));
      assert.deepEqual(e.saved(),before);assert.equal(e.broadcasts.length,0);stop.abort();
    },stop.signal);
  }
});
test('final synchronous writer check refuses revocation during the last dual-tip query before fetch',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{
    await e.setup(w);await e.queue(w);e.onRead(q=>{if(q.op==='tip'&&e.saved().private_material.funding_attempt_1)e.revoke();});
    await assert.rejects(()=>e.dispatch(w),/writer revoked/);assert.equal(e.broadcasts.length,0);assert.equal(e.saved().private_material.funding_attempt_1.index,'1');assert.equal(w.active,false);stop.abort();
  },stop.signal);
});

test('an ended outer watch callback cannot start an unawaited money send after its scope has been released',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let pending;
  await assert.rejects(()=>w.run(async()=>{await e.setup(w);await e.queue(w);pending=e.dispatch(w);pending.catch(()=>{});throw Error('callback ended');},stop.signal),/callback ended/);
  await assert.rejects(()=>pending);assert.equal(e.broadcasts.length,0);assert.equal(e.saved().private_material.funding_attempt_1,undefined);
});
