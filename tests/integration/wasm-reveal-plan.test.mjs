import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { riskFixture,scans } from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
function actor(c) {return c.context.accept.payload.settlement.initiator_party==='maker'?c.context.order.author_pubkey:c.context.take.author_pubkey;}
function spend(c) {return {leg:'second',branch:'redeem',funding_txid:c.legs.second.request.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};}
function key(c) {
  const expected=c.context.accept.payload.settlement.second.redeem_pubkey;
  for(let n=1;n<=40;n++){const bytes=new Uint8Array(32);bytes[31]=n;if(Buffer.from(secp256k1.getPublicKey(bytes,true)).toString('hex')===expected)return Buffer.from(bytes).toString('hex');}
  throw Error('public fixture key unavailable');
}
function plan(c,request=spend(c),who=actor(c),risk=c.request,pair=scans(wasm,c)) {
  try{return new wasm.BrowserRevealPlan(JSON.stringify(c.context),who,JSON.stringify(risk),JSON.stringify(request),...pair);}
  finally{pair.forEach(scan=>scan.free());}
}
test.beforeEach(()=>assert.equal(typeof wasm.BrowserRevealPlan,'function','owned reveal plan export required'));
test('owned reveal plans bind all four Initiator configurations to exact second-leg secret-free signatures',()=>{
  for(const c of cases){const p=plan(c);try{
    const r=JSON.parse(p.finish(c.context.now_utc));assert.equal(r.format,'purity-browser-reveal-plan-v1');assert.equal(r.local_author_pubkey,actor(c));assert.equal(r.spend_request_json,JSON.stringify(spend(c)));assert.equal(r.template.branch,'redeem');assert.equal(r.template.leg,'second');assert.equal(r.template.trade_id,r.risk.trade_id);assert.equal(r.template.agreement_id,r.risk.agreement_id);assert.equal(r.risk.second.funding_txid,c.legs.second.request.txid);assert.equal(r.secret_exposure_authorized,false);
    assert.equal('secret_hex' in r,false);assert.equal('signed_tx_hex' in r,false);assert.equal(r.signed_context_json,JSON.stringify(c.context));
    const sig=JSON.parse(wasm.sign_swap_spend(JSON.stringify(c.context),r.spend_request_json,r.template.unsigned_tx_hex,key(c)));
    const v=JSON.parse(p.verify_signature(sig.signature_hex,c.context.now_utc));assert.equal(v.signature_hex,sig.signature_hex);assert.equal(v.template.unsigned_tx_hex,r.template.unsigned_tx_hex);assert.equal(v.fee_sat,'1000');assert.ok(BigInt(v.vsize)<=BigInt(r.max_vsize));assert.equal(v.funds_authorized,false);assert.equal(v.secret_exposure_authorized,false);assert.equal('signed_tx_hex' in v,false);assert.equal('secret_hex' in v,false);
  }finally{p.free();}}
});
test('owned reveal plans reject Participant, wrong leg/branch/outpoint and undersized declared fee budgets',()=>{
  const c=cases[0],peer=c.context.take.author_pubkey;assert.throws(()=>plan(c,spend(c),peer));assert.throws(()=>plan(c,spend(c),'ab'.repeat(32)));
  for(const mutate of [q=>q.leg='first',q=>q.branch='refund',q=>q.funding_txid=c.legs.first.request.txid,q=>q.funding_vout='1',q=>q.fee_sat='1001',q=>q.secret_hex='00'.repeat(32),q=>q.fee_sat=1000]){const q=spend(c);mutate(q);assert.throws(()=>plan(c,q));}
  const risk=structuredClone(c.request);risk.policy.second_fee_budget='999';assert.throws(()=>plan(c,spend(c),actor(c),risk));
});
test('owned reveal plan rejects forged, incomplete, spent or swapped Native scans and unsafe risk',()=>{
  assert.throws(()=>plan(cases[0],undefined,undefined,undefined,scans(wasm,cases[0],{complete:false})));
  assert.throws(()=>plan(riskFixture('SELL','maker',{spent:true})));
  assert.throws(()=>plan(cases[0],undefined,undefined,undefined,scans(wasm,cases[0]).reverse()));
  const q=structuredClone(cases[0].request);q.policy.first.require_mempool=true;assert.throws(()=>plan(cases[0],spend(cases[0]),actor(cases[0]),q));
  assert.throws(()=>new wasm.BrowserRevealPlan(JSON.stringify(cases[0].context),actor(cases[0]),JSON.stringify(cases[0].request),JSON.stringify(spend(cases[0])),{},{}));
});
test('owned reveal plan limits every inspection and signature to its UTC window and cannot accept a different template',()=>{
  const c=cases[0],p=plan(c);try{
    const r=JSON.parse(p.finish('1800000002'));assert.throws(()=>p.finish('1800000003'));assert.throws(()=>p.finish('1799999999'));assert.throws(()=>p.finish('01800000001'));
    assert.throws(()=>p.verify_signature('00','1800000001'));
    const different=spend(c);different.fee_sat='999';const built=JSON.parse(wasm.build_swap_spend(JSON.stringify(c.context),JSON.stringify(different))),sig=JSON.parse(wasm.sign_swap_spend(JSON.stringify(c.context),JSON.stringify(different),built.unsigned_tx_hex,key(c)));
    assert.throws(()=>p.verify_signature(sig.signature_hex,'1800000001'));
    const correct=JSON.parse(wasm.sign_swap_spend(JSON.stringify(c.context),JSON.stringify(spend(c)),r.template.unsigned_tx_hex,key(c)));
    assert.throws(()=>p.verify_signature(correct.signature_hex,'1800000003'));
  }finally{p.free();}
});
