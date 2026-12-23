import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture,signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
const initial={ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};
function state(c,party='maker') {return new wasm.BrowserSwapState(JSON.stringify(c.context),c.context[party==='maker'?'order':'take'].author_pubkey);}
function ready(s,c,watch=true,now=c.context.now_utc){return s.record_ready_pair(...c.request.first_notice.payload.ready_events.map(JSON.stringify),watch,now);}
function saved(s){return JSON.parse(s.snapshot());}
test.beforeEach(()=>assert.equal(typeof wasm.BrowserSwapState,'function','compiled Rust control state required'));
test('Rust control state derives role from signed identity in both sides and initiator assignments',()=>{
  for(const c of cases)for(const party of ['maker','taker']){
    const s=state(c,party);try{const r=saved(s),expected=c.context.accept.payload.settlement.initiator_party===party?'Initiator':'Participant';
      assert.deepEqual(r.state,{role:expected,...initial});assert.equal(r.trade_id,c.context.accept.payload.settlement.trade_id);assert.equal(r.agreement_id,c.context.accept.payload.agreement_id);assert.equal(r.accept_event_id,c.context.accept.event_id);assert.equal(r.local_author_pubkey,c.context[party==='maker'?'order':'take'].author_pubkey);assert.equal(r.funds_authorized,false);assert.equal(r.secret_exposure_authorized,false);
    }finally{s.free();}
  }
  assert.throws(()=>new wasm.BrowserSwapState(JSON.stringify(cases[0].context),'ab'.repeat(32)));
});
test('native READY requires installed watch and exact signed pair without releasing funds',()=>{
  const c=cases[0],s=state(c);try{
    const before=s.snapshot();assert.throws(()=>ready(s,c,false));assert.equal(s.snapshot(),before);
    const bad=structuredClone(c);bad.request.first_notice.payload.ready_events.reverse();assert.throws(()=>ready(s,bad));assert.equal(s.snapshot(),before);
    const forged=structuredClone(c);forged.request.first_notice.payload.ready_events[0]=signRiskEvent(forged.request.first_notice.payload.ready_events[0],b=>b.payload.agreement_id='ab'.repeat(32));assert.throws(()=>ready(s,forged));assert.equal(s.snapshot(),before);
    assert.throws(()=>ready(s,c,true,'1800001000'));assert.equal(s.snapshot(),before);
    ready(s,c);const r=saved(s);assert(r.state.ready_sent&&r.state.peer_ready&&r.state.watch_installed);assert.equal(r.state.funding_released,false);assert.equal(r.state.secret_exposure_possible,false);assert.equal(r.funds_authorized,false);
  }finally{s.free();}
});
test('ABORT and CHAIN_REORG pause native state and cannot reactivate READY',()=>{
  for(const reason of ['ABORT','CHAIN_REORG']){const c=cases[0],s=state(c);try{ready(s,c);s.halt(reason);const r=saved(s);assert.equal(r.state.recovery_only,true);assert.throws(()=>ready(s,c));assert.equal(s.snapshot(),JSON.stringify(r));assert.equal(r.secret_exposure_authorized,false);}finally{s.free();}}
  const s=state(cases[0]);try{assert.throws(()=>s.halt('IGNORE'));assert.equal(saved(s).state.recovery_only,false);}finally{s.free();}
});
test('restoring native control state always isolates recovery and preserves historical exposure',()=>{
  const c=cases[0],s=state(c);ready(s,c);const checkpoint=saved(s);s.free();checkpoint.state.funding_released=true;checkpoint.state.secret_exposure_possible=true;
  const r=wasm.BrowserSwapState.recover(JSON.stringify(c.context),checkpoint.local_author_pubkey,JSON.stringify(checkpoint));try{const restored=saved(r);assert.equal(restored.state.recovery_only,true);assert.equal(restored.state.funding_released,true);assert.equal(restored.state.secret_exposure_possible,true);r.halt('CHAIN_REORG');assert.equal(saved(r).state.secret_exposure_possible,true);assert.throws(()=>ready(r,c));assert.equal(restored.funds_authorized,false);}finally{r.free();}
});
test('control restore rejects incompatible IDs, actors, flags, unknown versions and ambiguous state',()=>{
  const c=cases[0],s=state(c),checkpoint=saved(s);s.free();
  for(const change of [r=>r.trade_id='ab'.repeat(32),r=>r.agreement_id='ab'.repeat(32),r=>r.accept_event_id='ab'.repeat(32),r=>r.local_author_pubkey=c.context.take.author_pubkey,r=>r.state.role='Participant',r=>r.state.ready_sent=true,r=>r.state.funding_released=true,r=>r.state.secret_exposure_possible=true,r=>r.state.recovery_only=1,r=>r.state.extra=true,r=>r.funds_authorized=true,r=>r.secret_exposure_authorized=true,r=>r.format='unknown',r=>r.extra=true]){const bad=structuredClone(checkpoint);change(bad);assert.throws(()=>wasm.BrowserSwapState.recover(JSON.stringify(c.context),checkpoint.local_author_pubkey,JSON.stringify(bad)));}
  const raw=JSON.stringify(checkpoint).replace('"ready_sent":false','"ready_sent":false,"ready_sent":true');assert.throws(()=>wasm.BrowserSwapState.recover(JSON.stringify(c.context),checkpoint.local_author_pubkey,raw));
});
