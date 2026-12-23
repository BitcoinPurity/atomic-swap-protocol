import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {setup} from '../helpers/browser-funding-fees.mjs';
import {fundingFeeState as state} from '../helpers/browser-funding-fee-dispatch.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),api=await import('../../web/dist/funding-fees.js');
test.beforeEach(()=>assert.equal(typeof api.dispatchFundingFee,'function'));

for(const kind of ['CANCEL','CPFP'])test(`live ${kind} releases only the saved and independently approved candidate to Electrum`,async()=>{
 const fixture=await state(kind),f=fixture.f.e,record=fixture.candidate.record;
 const op=kind==='CANCEL'?'electrum_cancel_broadcast':'electrum_cpfp_broadcast';
 let uploads=0;
 f.onQuery((query,leg)=>{
  if(query.op!==op)return kind==='CPFP'?fixture.f.query(query,leg):undefined;
  uploads++;
  assert.equal(leg,'first');assert.equal(fixture.approved(),1);
  assert.equal(fixture.snapshot.private_material.funding_fee_attempts.at(-1).review.candidate_context,fixture.candidate.context);
  assert.deepEqual(query,{op,raw:record.signed_tx_hex,txid:record.txid,wtxid:record.wtxid,
   ...(kind==='CPFP'?{parent_wtxid:record.frozen_funding_wtxid}:{}),
   fee_sat:record.fee_sat,expected_tip_hash:fixture.candidate.review.quote.tips.first.tip_hash});
  throw Error('fixture discarded the transport response');
 });
 const options={first_backend:f.readers.first,second_backend:f.readers.second};
 await assert.rejects(fixture.run({...options,approve:()=>false}));assert.equal(uploads,0);
 assert.deepEqual(await fixture.run(options),{state:'unknown',txid:record.txid});
 assert.equal(uploads,1);assert.equal(fixture.snapshot.private_material.funding_fee_deliveries.at(-1).result.state,'unknown');
 await api.validateFundingFeeHistory(fixture.snapshot,wasm,'10','1');
 const native=JSON.parse(wasm.validate_browser_funding_fee_history(JSON.stringify(fixture.snapshot),'10','1'));
 assert.equal(native.funds_authorized,false);assert.equal(native.broadcast_authorized,false);
});

test('historical fee deliveries bind all roles and assets to the fixed candidate and durable attempt',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])for(const kind of ['CPFP','CANCEL']){
  const e=await state(kind,side,party,leg),before=structuredClone(e.snapshot.outbox),r=await e.run();assert.deepEqual(r,{state:'accepted',txid:e.candidate.record.txid});assert.equal(e.approved(),1);assert.equal(e.f.signed(),1);assert.equal(e.snapshot.private_material.funding_fee_attempts.length,1);assert.equal(e.snapshot.private_material.funding_fee_deliveries.length,1);assert.deepEqual(e.snapshot.outbox,before);assert.equal(e.snapshot.state.settled,false);
  await api.validateFundingFeeHistory(e.snapshot,wasm,'10','1');
 }
});
test('denied consent, incorrect candidate/cap, expiry and failed write publish no raw transaction',async()=>{
 for(const change of ['deny','truthy','candidate','cap','expiry','save']){
  const e=await state(),o={};if(change==='deny')o.approve=()=>false;if(change==='truthy')o.approve=()=> 'yes';if(change==='candidate')o.candidate_context='00'.repeat(32);if(change==='cap')o.max_fee_sat='1';if(change==='expiry')o.approve=()=>{e.f.e.f.now=String(BigInt(e.f.e.f.now)+31n);return true;};if(change==='save')e.fail();
  await assert.rejects(e.run(o));assert.equal(e.snapshot.private_material.funding_fee_attempts,undefined);
 }
});
test('delivery states never acknowledge funding or consume inventory',async()=>{
 for(const mode of ['unknown','rejected']){const e=await state('CANCEL');e.mode(mode);const r=await e.run();assert.equal(r.state,mode);assert.equal(e.snapshot.state.recovery_only,true);assert.equal(e.snapshot.state.settled,false);assert.equal(e.snapshot.outbox.some(a=>a.kind==='BROADCAST_FUNDING'&&a.acknowledged),false);}
});
test('orphan attempts and deliveries without an authenticated candidate must fail historical decryption validation',async()=>{
 const f=await setup(),s=structuredClone(f.original);s.private_material.funding_fee_attempts=[{}];await assert.rejects(api.validateFundingFeeHistory(s,wasm,'8','1'));
});

test('each explicit retry grants a fresh context and retains previous attempts without signing again',async()=>{
 const e=await state('CANCEL');e.mode('unknown');await e.run();const first=structuredClone(e.snapshot.private_material.funding_fee_attempts[0]);await e.run();
 const attempts=e.snapshot.private_material.funding_fee_attempts;assert.equal(attempts.length,2);assert.deepEqual(attempts[0],first);assert.notEqual(attempts[0].context,attempts[1].context);assert.notEqual(attempts[0].review.nonce,attempts[1].review.nonce);assert.equal(e.approved(),2);assert.equal(e.f.signed(),1);await api.validateFundingFeeHistory(e.snapshot,wasm,'12','1');
});
test('rehashing a changed attempt cannot hide invalid quote arithmetic, binding, lineage or delivery history',async()=>{
 const e=await state('CANCEL');await e.run();
 const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
 for(const kind of ['candidate','profile','fee','cap','revision','increment','signature','duplicate-delivery','wrong-txid']){
  const s=structuredClone(e.snapshot),a=s.private_material.funding_fee_attempts[0],r=a.review;
  if(kind==='candidate')r.candidate_context='00'.repeat(32);if(kind==='profile')r.quote.tips.first.profile='00'.repeat(32);if(kind==='fee')r.quote.required_fee_sat='1';if(kind==='cap')r.max_fee_sat='1';if(kind==='revision')r.journal_revision='1';if(kind==='increment')r.min_fee_increment_sat='1';if(kind==='signature')s.private_material.funding_fee_candidates[0].signatures[0].signature_hex='00';if(kind==='duplicate-delivery')s.private_material.funding_fee_deliveries.push(s.private_material.funding_fee_deliveries[0]);if(kind==='wrong-txid')s.private_material.funding_fee_deliveries[0].result.txid='00'.repeat(32);
  const tag=createHash('sha256').update('Purity/BrowserFundingFeeDispatch/v1').digest();a.context=createHash('sha256').update(tag).update(tag).update(JSON.stringify(sorted(r))).digest('hex');for(const d of s.private_material.funding_fee_deliveries)d.attempt_context=a.context;
  await assert.rejects(api.validateFundingFeeHistory(s,wasm,'10','1'),kind);
 }
});
