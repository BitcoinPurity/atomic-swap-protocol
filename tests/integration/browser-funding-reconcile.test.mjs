import test from 'node:test';
import assert from 'node:assert/strict';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {environment} from '../helpers/browser-funding-runtime.mjs';
test('every role observes unconfirmed delivery then exact inclusion while retaining outbox and no settlement or reveal authority',async()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,initiator,leg),w=e.watcher(),stop=new AbortController();let rounds=0;
    await w.run(async()=>{rounds++;if(rounds===1){await e.stage(w);assert.equal(e.saved().runtime.funding_observation,undefined);}
      if(rounds===2){assert.equal(e.saved().runtime.funding_observation.status,'not_observed');assert.equal(e.saved().private_material.funding_confirmation_1,undefined);mineFundingObservation(e.f,leg);}
      if(rounds===3){const s=e.saved();assert.equal(s.runtime.funding_observation.status,'confirmed_no_confirmed_spend');assert.equal(s.private_material.funding_confirmation_1.observation.txid,e.f.candidates[leg].final.txid);assert.equal(s.outbox[1].acknowledged,false);assert.equal(s.state.settled,false);assert.equal(s.state.secret_exposure_possible,false);assert.equal(s.runtime.funding_confirmation_lost,false);stop.abort();}
    },stop.signal);assert.equal(rounds,3);assert.equal(e.broadcasts.length,1);
  }
});
test('confirmation rollback and reinclusion preserve immutable block history and a sticky risk pause across reload',async()=>{
  const e=environment(),base=structuredClone(e.f.legs.first),w=e.watcher(),stop=new AbortController();let rounds=0,original;
  await w.run(async status=>{rounds++;if(rounds===1){await e.stage(w);mineFundingObservation(e.f,'first');}
    if(rounds===2){original=e.saved().private_material.funding_confirmation_1;assert(original);Object.assign(e.f.legs.first,structuredClone(base));}
    if(rounds===3){const s=e.saved();assert.equal(s.runtime.funding_observation.status,'not_observed');assert.equal(s.runtime.funding_confirmation_lost,true);assert.equal(status.paused,true);assert.deepEqual(s.private_material.funding_confirmation_1,original);mineFundingObservation(e.f,'first',{funding:false});mineFundingObservation(e.f,'first');}
    if(rounds===4){const s=e.saved();assert.equal(s.runtime.funding_observation.status,'confirmed_no_confirmed_spend');assert.equal(s.runtime.funding_confirmation_lost,true);assert.equal(status.paused,true);assert.deepEqual(s.private_material.funding_confirmation_1,original);assert(s.private_material.funding_confirmation_2);stop.abort();}
  },stop.signal);
  const saved=e.saved(),reopened=e.watcher(),s=new AbortController();await reopened.run(status=>{assert.equal(status.recovery_only,true);assert.equal(status.paused,true);assert.deepEqual(e.saved().private_material,saved.private_material);s.abort();},s.signal);assert.equal(e.broadcasts.length,1);
  const corrupt=structuredClone(saved);corrupt.runtime.funding_confirmation_lost=false;e.replace(corrupt);e.calls.length=0;const cancelled=new AbortController();
  await assert.rejects(()=>e.watcher().run(()=>cancelled.abort(),cancelled.signal),/funding confirmation history/);assert.equal(e.calls.length,0);
});
test('a confirmed HTLC spend is observed without inventing redeem refund settlement or secret state',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let rounds=0;
  await w.run(async()=>{if(++rounds===1){await e.stage(w);mineFundingObservation(e.f,'first',{spend:true});}else{const s=e.saved();assert.equal(s.runtime.funding_observation.status,'confirmed_spent');assert(s.runtime.funding_observation.funding.spend);assert.equal(s.state.settled,false);assert.equal(s.state.secret_exposure_possible,false);assert.equal(s.outbox[1].acknowledged,false);stop.abort();}},stop.signal);
});
test('failed reconciliation commit fences while preserving the exact pending delivery and prior funding history',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let before;
  await assert.rejects(()=>w.run(async()=>{await e.stage(w);before=e.saved();mineFundingObservation(e.f,'first');e.fail(next=>next.runtime.funding_observation!==undefined);},stop.signal),/storage revoked/);
  assert.deepEqual(e.saved(),before);assert.equal(w.active,false);assert.equal(e.broadcasts.length,1);
});
test('corrupt authenticated confirmation and current observation records are rejected before chain reads',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let rounds=0;
  await w.run(async()=>{if(++rounds===1){await e.stage(w);mineFundingObservation(e.f,'first');}else stop.abort();},stop.signal);const saved=e.saved();
  assert(saved.private_material.funding_confirmation_1);
  for(const mutate of [s=>s.private_material.funding_confirmation_1.observation.txid='ff'.repeat(32),s=>s.private_material.funding_confirmation_1.observation.funds_authorized=true,s=>s.runtime.funding_observation.funding.amount_sat='1',s=>s.runtime.funding_observation.status='not_observed',s=>delete s.private_material.funding_confirmation_1]){
    const bad=structuredClone(saved);mutate(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
  }
});
test('funding-only read failure preserves positive evidence and remains paused after reads recover',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController(),read=e.readers.first.getFundingLifecycle.bind(e.readers.first);let rounds=0,fault=false,original;
  e.readers.first.getFundingLifecycle=async(...args)=>{if(fault)throw Error('funding source unavailable');return read(...args);};
  await w.run(async status=>{
    rounds++;if(rounds===1){await e.stage(w);mineFundingObservation(e.f,'first');}
    if(rounds===2){original=e.saved().runtime.funding_observation;fault=true;}
    if(rounds===3){const s=e.saved();assert.equal(status.funding_status,'unavailable');assert.equal(status.paused,true);assert.equal(s.runtime.funding_observation_error,'CHAIN_READ_FAILED');assert.deepEqual(s.runtime.funding_observation,original);assert.deepEqual(s.private_material.funding_confirmation_1.observation,original);fault=false;}
    if(rounds===4){const s=e.saved();assert.equal(status.funding_status,'confirmed_no_confirmed_spend');assert.equal(status.paused,true);assert.equal(s.runtime.funding_observation_error,null);assert.deepEqual(s.private_material.funding_confirmation_1.observation,original);assert.equal(s.state.settled,false);assert.equal(s.outbox[1].acknowledged,false);stop.abort();}
  },stop.signal);assert.equal(rounds,4);assert.equal(e.broadcasts.length,1);
});
test('cancellation after funding proof returns never commits a partial confirmation or grants authority',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController(),read=e.readers.first.getFundingLifecycle.bind(e.readers.first);let before,callbacks=0;
  e.readers.first.getFundingLifecycle=async(...args)=>{const result=await read(...args);stop.abort();return result;};
  await w.run(async()=>{callbacks++;await e.stage(w);before=e.saved();mineFundingObservation(e.f,'first');},stop.signal);
  assert.equal(callbacks,1);assert.deepEqual(e.saved(),before);assert.equal(e.saved().private_material.funding_confirmation_1,undefined);assert.equal(w.active,false);assert.equal(e.broadcasts.length,1);
});
