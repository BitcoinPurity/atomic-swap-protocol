import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { riskFixture,signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
const metadata=s=>JSON.parse(s.snapshot());
function control(c,party='maker'){return new wasm.BrowserSwapState(JSON.stringify(c.context),c.context[party==='maker'?'order':'take'].author_pubkey);}
function messages(c,s){const ready=c.request.first_notice.payload.ready_events,role=metadata(s).state.role;return {own:ready.find(e=>e.payload.sender_role===role),peer:ready.find(e=>e.payload.sender_role!==role)};}
test.beforeEach(()=>{for(const method of ['record_local_ready','record_peer_ready'])assert.equal(typeof wasm.BrowserSwapState.prototype[method],'function',method);});
test('local READY is recorded without receiving peer READY for both sides and initiator choices',()=>{
  for(const c of cases)for(const party of ['maker','taker']){const s=control(c,party),m=messages(c,s);try{
    const before=s.snapshot();assert.throws(()=>s.record_local_ready(JSON.stringify(m.own),false,c.context.now_utc));assert.equal(s.snapshot(),before);
    s.record_local_ready(JSON.stringify(m.own),true,c.context.now_utc);let r=metadata(s);assert(r.state.ready_sent&&r.state.watch_installed);assert.equal(r.state.peer_ready,false);assert.equal(r.state.funding_released,false);assert.equal(r.funds_authorized,false);
    s.halt('ABORT');r=metadata(s);assert(r.state.ready_sent&&r.state.watch_installed&&r.state.recovery_only);assert.equal(r.state.peer_ready,false);
  }finally{s.free();}}
});
test('peer READY can arrive first, own event cannot stand in for peer, and rejected events preserve state',()=>{
  const c=cases[0],s=control(c),m=messages(c,s);try{
    for(const raw of [m.own,signRiskEvent(m.peer,b=>b.payload.agreement_id='ab'.repeat(32),2),signRiskEvent(m.peer,b=>b.network_context='ab'.repeat(32),2),signRiskEvent(m.peer,b=>b.payload.capabilities.reverse(),2),signRiskEvent(m.peer,b=>b.payload.observation_start.reverse(),2)]){const before=s.snapshot();assert.throws(()=>s.record_peer_ready(JSON.stringify(raw),c.context.now_utc));assert.equal(s.snapshot(),before);}
    s.record_peer_ready(JSON.stringify(m.peer),c.context.now_utc);let r=metadata(s);assert.equal(r.state.peer_ready,true);assert.equal(r.state.ready_sent,false);assert.equal(r.state.watch_installed,false);
    s.record_local_ready(JSON.stringify(m.own),true,c.context.now_utc);r=metadata(s);assert(r.state.peer_ready&&r.state.ready_sent&&r.state.watch_installed);assert.equal(r.funds_authorized,false);
  }finally{s.free();}
});
test('single READY rejects expired/ambiguous messages and cannot reactivate paused or recovered controls',()=>{
  const c=cases[0],s=control(c),m=messages(c,s);try{
    for(const now of ['1800000300','01800000001','18446744073709551616']){const before=s.snapshot();assert.throws(()=>s.record_local_ready(JSON.stringify(m.own),true,now));assert.equal(s.snapshot(),before);}
    const duplicate=JSON.stringify(m.peer).replace('"sender_role":"Participant"','"sender_role":"Participant","sender_role":"Initiator"');assert.throws(()=>s.record_peer_ready(duplicate,c.context.now_utc));
    s.record_local_ready(JSON.stringify(m.own),true,c.context.now_utc);const checkpoint=s.snapshot();s.halt('CHAIN_REORG');assert.throws(()=>s.record_peer_ready(JSON.stringify(m.peer),c.context.now_utc));
    const r=wasm.BrowserSwapState.recover(JSON.stringify(c.context),metadata(s).local_author_pubkey,checkpoint);try{assert.throws(()=>r.record_local_ready(JSON.stringify(m.own),true,c.context.now_utc));assert.throws(()=>r.record_peer_ready(JSON.stringify(m.peer),c.context.now_utc));assert.equal(metadata(r).state.peer_ready,false);assert.equal(metadata(r).state.ready_sent,true);}finally{r.free();}
  }finally{s.free();}
});
