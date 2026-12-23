import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture,newReview,fundingInputProof,fundingTip} from '../helpers/funding-review.mjs';
import {firstFundingArguments,mineFundingObservation} from '../helpers/funding-observation.mjs';
import {indexedTransaction} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof wasm.BrowserFundingReview,'function','actual compiled review export required'));
const cases=[];for(const side of ['SELL','BUY'])for(const initiator of ['maker','taker'])cases.push(fundingReviewFixture(side,initiator));
const addInput=(review,f,leg,index)=>review.add_electrum_input(JSON.stringify(fundingInputProof(f,leg,index)),f.now);
const fundedFirst=base=>{
  const f=structuredClone({...base,actor:undefined});f.actor=base.actor;
  mineFundingObservation(f,'first');return f;
};
test('opaque funding review binds exact signatures, local role, both verified paths and every isolated input for all configurations',()=>{
  for(const f of cases){const review=newReview(wasm,f,'first');try{
    assert.throws(()=>review.finish(f.now));addInput(review,f,'first');
    const result=JSON.parse(review.finish(f.now));assert.equal(result.txid,f.candidates.first.final.txid);assert.equal(result.wtxid,f.candidates.first.final.wtxid);
    assert.equal(result.fee_sat,f.candidates.first.funding.fee_sat);assert.equal(result.vsize,String(f.candidates.first.final.vsize));assert.equal(result.inputs.length,1);assert.equal(result.first.tip_hash,JSON.parse(wasm.verify_browser_chain(JSON.stringify(f.legs.first.profile),JSON.stringify(fundingTip(f,'first')),f.now,'30')).tip_hash);
    assert.equal(result.funds_authorized,false);assert.equal(result.broadcast_authorized,false);assert.equal(result.utxo_status,'unknown');assert.equal(result.mempool_status,'unknown');
    assert.throws(()=>addInput(review,f,'first'));assert.throws(()=>review.finish(String(BigInt(f.now)+31n)));
  }finally{review.free();}}
});
test('multiple funding inputs require each ordered Electrum output and positive isolation proof before review completion',()=>{
  const f=fundingReviewFixture('SELL','maker',2),review=newReview(wasm,f,'first');
  try{
    assert.equal(f.candidates.first.funding.inputs.length,2);
    assert.throws(()=>addInput(review,f,'first',1));
    addInput(review,f,'first',0);assert.throws(()=>review.finish(f.now));
    assert.throws(()=>addInput(review,f,'first',0));
    addInput(review,f,'first',1);
    const result=JSON.parse(review.finish(f.now));assert.deepEqual(result.inputs.map(v=>v.outpoint_txid),f.candidates.first.funding.inputs.map(v=>v.txid));assert.equal(result.txid,f.candidates.first.final.txid);
  }finally{review.free();}
});
test('second funding requires its exact confirmed first HTLC and signed notice in addition to its own isolated input',()=>{
  for(const base of cases){
    const f=fundedFirst(base),review=newReview(wasm,f,'second');
    try{addInput(review,f,'second');assert.throws(()=>review.finish(f.now));
      review.add_electrum_first_funding(...firstFundingArguments(wasm,f));
      const result=JSON.parse(review.finish(f.now));
      assert.equal(result.first_funding.txid,f.candidates.first.final.txid);
      assert.equal(result.leg,'second');assert.equal(result.funds_authorized,false);
    }finally{review.free();}
  }
});
test('funding review refuses wrong actor, signed candidate substitution, unknown policy, zero limits and fee/value excess',()=>{
  const f=cases[0];
  for(const change of [r=>r.policy.max_own_amount='1',r=>r.policy.max_fee_sat='999',r=>r.policy.max_tip_age_seconds='0',r=>r.policy.min_root_depth='0',r=>r.policy.min_first_confirmations='0',r=>r.policy.min_first_chainwork_delta='0',r=>r.policy.min_refund_headroom_seconds='3600',r=>r.policy.extra=true,r=>r.candidate.signed_tx_hex='00',r=>r.candidate.change_pubkey='02'+'11'.repeat(32),r=>r.funding.fee_sat='999',r=>r.first_notice=f.candidates.second.first_notice])assert.throws(()=>newReview(wasm,f,'first',change));
  const {built,final,...request}=f.candidates.first;
  assert.throws(()=>new wasm.BrowserFundingReview(JSON.stringify(f.context),JSON.stringify(request),JSON.stringify(f.legs.first.profile),JSON.stringify(fundingTip(f,'first')),JSON.stringify(f.legs.second.profile),JSON.stringify(fundingTip(f,'second')),f.actor('second')));
});
test('incomplete, opposite-chain, spent or mismatched Electrum input evidence cannot finish funding review',()=>{
  const f=cases[0],review=newReview(wasm,f,'first');
  const submit=(r,fixture,proof)=>r.add_electrum_input(JSON.stringify(proof),fixture.now);
  try{
    for(const edit of [
      p=>delete p.terminal.funding,
      p=>p.opposite_coinbase=p.intended_coinbase,
      p=>p.root_height='0',
      p=>p.terminal.txid='ff'.repeat(32),
    ]){
      const proof=fundingInputProof(f,'first');edit(proof);
      assert.throws(()=>submit(review,f,proof));
    }
    assert.throws(()=>submit(review,f,fundingInputProof(f,'second')));
    assert.throws(()=>review.finish(f.now));
  }finally{review.free();}
  const spent=fundedFirst(f),blocked=newReview(wasm,spent,'first'),proof=fundingInputProof(spent,'first');
  const tip=fundingTip(spent,'first'),funding=spent.candidates.first.final;
  proof.terminal.available=false;
  proof.terminal.spender=indexedTransaction(tip,tip.electrum.tip.height,funding.signed_tx_hex,funding.txid);
  proof.terminal.spend_parent_mtp=fundingTip(f,'first').electrum.tip.mtp;
  try{assert.throws(()=>submit(blocked,spent,proof));assert.throws(()=>blocked.finish(spent.now));}
  finally{blocked.free();}
});
test('second funding enforces local confirmation and work floors and rejects a conflicting first-funding notice',()=>{
  const f=fundedFirst(cases[0]),args=firstFundingArguments(wasm,f);
  for(const change of [r=>r.policy.min_first_confirmations='2',r=>r.policy.min_first_chainwork_delta='3']){
    const review=newReview(wasm,f,'second',change);
    try{assert.throws(()=>review.add_electrum_first_funding(...args));assert.throws(()=>review.finish(f.now));}
    finally{review.free();}
  }
  const conflicting=newReview(wasm,f,'second',r=>r.first_notice.payload.txid='ff'.repeat(32));
  try{assert.throws(()=>conflicting.add_electrum_first_funding(...args));}
  finally{conflicting.free();}
});
test('funding review applies strict time domains, canonical policy widths, exact path ownership and bounded expiry',()=>{
  const f=cases[0],review=newReview(wasm,f,'first');
  try{addInput(review,f,'first');assert.throws(()=>review.finish(String(BigInt(f.now)-1n)));assert.throws(()=>review.finish(f.context.accept.payload.settlement.deadlines.first_funding_utc));
    const result=JSON.parse(review.finish(f.now));assert.equal(result.expires_at_utc,String(BigInt(f.now)+30n));
  }finally{review.free();}
  for(const value of ['01','18446744073709551616',1])assert.throws(()=>newReview(wasm,f,'first',r=>r.policy.max_tip_age_seconds=value));
  const {built,final,...request}=f.candidates.first,profile=JSON.stringify(f.legs.first.profile),evidence=JSON.stringify(fundingTip(f,'first'));
  assert.throws(()=>new wasm.BrowserFundingReview(JSON.stringify(f.context),JSON.stringify(request),profile,evidence,profile,evidence,f.actor('first')));
  assert.throws(()=>new wasm.BrowserFundingReview(JSON.stringify(f.context),JSON.stringify(request).replace('{','{"policy":{},'),profile,evidence,JSON.stringify(f.legs.second.profile),JSON.stringify(fundingTip(f,'second')),f.actor('first')));
});
