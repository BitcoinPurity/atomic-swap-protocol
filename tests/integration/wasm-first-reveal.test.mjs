import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {firstRevealFixture} from '../helpers/first-reveal.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>{
  assert.equal(typeof wasm.BrowserSwapState.prototype.mark_reveal_exposure,'function','owned exposure transition required');
  assert.equal(typeof wasm.BrowserRevealPlan.prototype.assemble_exposed,'function','post-exposure assembly required');
});
function env(side='SELL',role='maker'){
  const e=firstRevealFixture(side,role),pair=e.scans();let plan;
  try{plan=new wasm.BrowserRevealPlan(e.context,e.actor,JSON.stringify(e.risk),JSON.stringify(e.spend),...pair);}finally{pair.forEach(s=>s.free());}
  const signature=e.sign(JSON.parse(plan.finish(e.now)));
  return {...e,plan,signature,free:()=>{plan.free();e.control.free();}};
}
test('all Initiator configurations mark exact first funding before assembling the second redeem',()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker']){
    const e=env(side,role);try{
      assert.equal(JSON.parse(e.control.snapshot()).state.secret_exposure_possible,false);
      const record=JSON.parse(e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));
      assert.equal(JSON.parse(e.control.snapshot()).state.secret_exposure_possible,true);assert.equal(record.format,'purity-browser-secret-exposure-v1');assert.equal(record.frozen_first_txid,e.frozen.txid);assert.equal(record.signature_record.signature_hex,e.signature);assert.equal('secret_hex' in record,false);assert.equal('signed_tx_hex' in record,false);
      const redeem=JSON.parse(e.plan.assemble_exposed(e.signature,'07'.repeat(32),JSON.stringify(record),e.now));
      assert.equal(redeem.format,'purity-browser-first-redeem-v1');assert.equal(redeem.txid,record.signature_record.template.txid);assert.notEqual(redeem.txid,redeem.wtxid);assert(redeem.signed_tx_hex.includes('07'.repeat(32)));assert.equal(redeem.fee_sat,'1000');assert.equal(redeem.broadcast_authorized,false);
      assert.deepEqual(JSON.parse(wasm.validate_browser_reveal_exposure(e.context,e.request,e.actor,e.now,JSON.stringify(record))),record);
      assert.deepEqual(JSON.parse(wasm.validate_browser_first_redeem(e.context,e.request,e.actor,e.now,JSON.stringify(record),JSON.stringify(redeem))),redeem);
    }finally{e.free();}
  }
});
test('exposure cannot accept unready/recovered/Participant state, another funding or a bad signature',()=>{
  const e=env();try{
    const fresh=new wasm.BrowserSwapState(e.context,e.actor);try{assert.throws(()=>fresh.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));}finally{fresh.free();}
    assert.throws(()=>e.control.mark_reveal_exposure(e.plan,e.request,e.now,'00',e.now));assert.equal(JSON.parse(e.control.snapshot()).state.secret_exposure_possible,false);
    const changed=JSON.parse(e.request);changed.candidate.signed_tx_hex='00';assert.throws(()=>e.control.mark_reveal_exposure(e.plan,JSON.stringify(changed),e.now,e.signature,e.now));
    const recovered=wasm.BrowserSwapState.recover(e.context,e.actor,e.control.snapshot());try{assert.throws(()=>recovered.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));}finally{recovered.free();}
    const peer=new wasm.BrowserSwapState(e.context,e.f.actor('second'));try{assert.throws(()=>peer.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));}finally{peer.free();}
    assert.throws(()=>e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,String(BigInt(e.now)+3n)));
  }finally{e.free();}
});
test('historical exposure rejects altered sizing and preparation clock without granting fresh risk authority',()=>{
  const e=env();try{
    const marker=JSON.parse(e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));
    for(const change of [s=>s.max_vsize='1',s=>s.first_max_vsize='1',s=>s.prepared_at_utc=String(BigInt(e.now)-1n)]){
      const bad=structuredClone(marker);change(bad.signature_record);
      assert.throws(()=>wasm.validate_browser_reveal_exposure(e.context,e.request,e.actor,e.now,JSON.stringify(bad)));
    }
  }finally{e.free();}
});
test('assembly rejects wrong secret, missing/altered exposure, changed signature and expired window',()=>{
  const e=env();try{
    const marker=e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now),m=JSON.parse(marker);
    assert.throws(()=>e.plan.assemble_exposed(e.signature,'00'.repeat(32),marker,e.now));assert.throws(()=>e.plan.assemble_exposed(e.signature,'07'.repeat(31),marker,e.now));assert.throws(()=>e.plan.assemble_exposed(e.signature,'07'.repeat(32),'{}',e.now));assert.throws(()=>e.plan.assemble_exposed('00','07'.repeat(32),marker,e.now));
    for(const change of [r=>r.frozen_first_txid='00'.repeat(32),r=>r.signature_record.template.txid='00'.repeat(32),r=>r.marked_at_utc=String(BigInt(e.now)+3n),r=>r.extra=true,r=>r.secret_hex='07'.repeat(32)]){const r=structuredClone(m);change(r);assert.throws(()=>e.plan.assemble_exposed(e.signature,'07'.repeat(32),JSON.stringify(r),e.now));}
    assert.throws(()=>e.plan.assemble_exposed(e.signature,'07'.repeat(32),marker,String(BigInt(e.now)+3n)));
    assert.throws(()=>e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));
  }finally{e.free();}
});

test('historical exposure independently rejects rewritten risk assumptions and original notice bindings',()=>{
 const e=env();try{
  const marker=JSON.parse(e.control.mark_reveal_exposure(e.plan,e.request,e.now,e.signature,e.now));
  const mutations=[m=>m.signature_record.risk.decision='unchecked',m=>m.signature_record.risk.second.tip_hash='bad',m=>m.signature_record.risk.second.confirmations='0',m=>m.signature_record.risk.second.refund_locktime='0',m=>m.signature_record.risk.second.notice_event_id='00'.repeat(32),m=>{const r=JSON.parse(m.signature_record.risk_request_json);r.second_notice.signature='00';m.signature_record.risk_request_json=JSON.stringify(r);},m=>{const r=JSON.parse(m.signature_record.risk_request_json);r.policy.second.min_confirmations='2';m.signature_record.risk_request_json=JSON.stringify(r);m.signature_record.risk.policy=r.policy;},m=>{const r=JSON.parse(m.signature_record.risk_request_json);r.policy.second_fee_budget='0';m.signature_record.risk_request_json=JSON.stringify(r);m.signature_record.risk.policy=r.policy;m.signature_record.risk.second.declared_fee_budget='0';}];
  for(const [i,mutate] of mutations.entries()){const m=structuredClone(marker);mutate(m);assert.throws(()=>wasm.validate_browser_reveal_exposure(e.context,e.request,e.actor,e.now,JSON.stringify(m)),`historical risk mutation ${i} must fail`);}
 }finally{e.free();}
});
