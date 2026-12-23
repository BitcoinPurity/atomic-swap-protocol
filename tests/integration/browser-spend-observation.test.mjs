import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('watcher encrypts exact public secret and provenance before callback in every role and retains it on reorg and reopen',async()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,initiator,leg),base=structuredClone(e.f.legs[leg]),w=e.watcher(),stop=new AbortController();let rounds=0,record;
    await w.run(async()=>{
      rounds++;if(rounds===1){await e.stage(w);mineFundingObservation(e.f,leg);const spend=htlcObservedSpend(wasm,e.f,leg,'redeem');mineFundingObservation(e.f,leg,{funding:false,spend});}
      if(rounds===2){const s=e.saved();record=s.private_material.observed_secret;assert(record,'public secret must be durable before callback');assert.equal(record.secret_hex==='07'.repeat(32),true);assert.equal(s.private_material.funding_spend_1.secret_hex===record.secret_hex,true);assert.equal(s.state.secret_exposure_possible,leg==='first');assert.equal(s.state.settled,false);assert.equal(s.outbox[1].acknowledged,false);Object.assign(e.f.legs[leg],structuredClone(base));}
      if(rounds===3){const s=e.saved();assert.deepEqual(s.private_material.observed_secret,record);assert.equal(s.runtime.funding_observation.status,'not_observed');assert.equal(s.runtime.public_secret_observed,true);assert.equal(s.state.secret_exposure_possible,leg==='first');stop.abort();}
    },stop.signal);
    const reopened=e.watcher(),cancel=new AbortController();await reopened.run(status=>{assert.equal(status.recovery_only,true);assert.equal(status.paused,true);assert.deepEqual(e.saved().private_material.observed_secret,record);cancel.abort();},cancel.signal);assert.equal(e.broadcasts.length,1);
  }
});
test('non-template public preimage is retained but refund or mismatched preimage never invent a secret or settled trade',async()=>{
  for(const options of [{branch:'redeem',sequence:0xfffffffc},{branch:'redeem',destination:'0014'+'ff'.repeat(20)},{branch:'refund'},{branch:'redeem',secret:Buffer.alloc(32,8)}]){
    const e=environment(),w=e.watcher(),stop=new AbortController();let rounds=0;
    await w.run(async status=>{if(++rounds===1){await e.stage(w);mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'first',{funding:false,spend:htlcObservedSpend(wasm,e.f,'first',options.branch,options)});}else{const s=e.saved(),hasSecret=options.branch==='redeem'&&!options.secret;assert.equal(!!s.private_material.observed_secret,hasSecret);assert(s.private_material.funding_spend_1);assert.equal(s.state.settled,false);assert.equal(s.outbox[1].acknowledged,false);if(options.sequence||options.destination)assert.equal(s.private_material.funding_spend_1.agreed_payment,false);assert.equal(status.funds_authorized,false);stop.abort();}},stop.signal);
  }
});
test('secret observation commit failure fences before callback and leaves no partial secret or spend record',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let before,callbacks=0;
  await assert.rejects(()=>w.run(async()=>{if(++callbacks!==1){stop.abort();return;}await e.stage(w);before=e.saved();mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'first',{funding:false,spend:htlcObservedSpend(wasm,e.f,'first','redeem')});e.fail(s=>s.private_material.observed_secret!==undefined);},stop.signal),/storage revoked/);
  assert.equal(callbacks,1);assert.deepEqual(e.saved(),before);assert.equal(w.active,false);
});
test('restore revalidates raw witness secret and immutable source records before any chain read',async()=>{
  const e=environment(),w=e.watcher(),stop=new AbortController();let rounds=0;
  await w.run(async()=>{if(++rounds===1){await e.stage(w);mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'first',{funding:false,spend:htlcObservedSpend(wasm,e.f,'first','redeem')});}else stop.abort();},stop.signal);const original=e.saved();assert(original.private_material.observed_secret);
  for(const mutate of [s=>s.private_material.observed_secret.secret_hex='08'.repeat(32),s=>s.private_material.funding_spend_1.branch='refund',s=>s.private_material.funding_spend_1.spending_tx_hex='00',s=>delete s.private_material.funding_spend_1,s=>s.runtime.public_secret_observed=false,s=>s.state.secret_exposure_possible=false]){
    const bad=structuredClone(original);mutate(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
  }
});
