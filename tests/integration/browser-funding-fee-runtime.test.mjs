import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setup} from '../helpers/browser-funding-fees.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
const api=await import('../../web/dist/funding-fees.js');
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const feePolicy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'100000',require_estimate:false};
test('live Electrum-only readers stop CPFP when the original is missing from the selected service',async()=>{
 const e=await setup();
 const before=e.e.calls.length;
 await assert.rejects(e.run({first_backend:e.e.readers.first,second_backend:e.e.readers.second}));
 assert.equal(e.approved(),0);
 assert.equal(e.signed(),0);
 assert(e.e.calls.slice(before).every(({q})=>q.op==='tip'||q.op.startsWith('electrum_')&&!q.op.endsWith('broadcast')));
});
test('live Electrum CPFP reviews one exact pending parent and prices its package',async()=>{
 const env=await setup(),{e}=env,parent=e.f.candidates.first.final;
 const pending=[{txid:parent.txid,wtxid:parent.wtxid,tx_hex:parent.signed_tx_hex}],rate=20000n;
 e.onQuery((q,name)=>{
  const reply=recoveryIndex(wasm,e.f.legs[name],e.f.now,name==='first'?pending:[],q);
  if(q.op==='electrum_fee')reply.result.estimate={blocks:q.blocks,sat_per_kvb:String(rate)};
  return reply;
 });
 const before=e.calls.length,{candidate}=await env.run({first_backend:e.readers.first,second_backend:e.readers.second});
 const quote=candidate.review.quote,child=BigInt(quote.max_vsize);
 assert.equal(quote.pool,null);
 assert.deepEqual(quote.change,{txid:parent.txid,wtxid:parent.wtxid,vout:'1',amount_sat:parent.change_amount,script_pubkey:e.f.candidates.first.funding.change_script});
 assert.equal(BigInt(quote.required_fee_sat),(rate*(BigInt(parent.vsize)+child)+999n)/1000n-BigInt(parent.fee_sat));
 assert.equal(env.approved(),1);assert.equal(env.signed(),1);
 assert(e.calls.slice(before).every(({q})=>q.op==='tip'||q.op.startsWith('electrum_')&&!q.op.endsWith('broadcast')));
 const saved=structuredClone(env.original);saved.private_material.funding_fee_candidates=[candidate];
 await api.validateFundingFeeHistory(saved,wasm,'8','1');
 const childRecord=candidate.record;
 pending.push({txid:childRecord.txid,wtxid:childRecord.wtxid,tx_hex:childRecord.signed_tx_hex});
 await assert.rejects(env.run({first_backend:e.readers.first,second_backend:e.readers.second}));
 assert.equal(env.approved(),1);assert.equal(env.signed(),1);
});
test('live Electrum cancellation signs against the confirmed available original inputs',async()=>{
 const e=await setup('CANCEL'),before=e.e.calls.length;
 const {candidate}=await e.run({first_backend:e.e.readers.first,second_backend:e.e.readers.second});
 assert.equal(e.approved(),1);assert.equal(e.signed(),1);
 assert.equal(candidate.review.quote.fee_hint.source,'electrum_fee_quote');
 assert.equal(candidate.review.quote.pool,null);
 assert.deepEqual(candidate.review.quote.inputs.map(i=>i.txid),e.options.input_locators.map(i=>i.outpoint_txid));
 const reads=e.e.calls.slice(before).map(({q})=>q.op);
 assert(reads.includes('electrum_outpoint')&&reads.includes('electrum_coinbase'));
 assert(reads.every(op=>op==='tip'||op.startsWith('electrum_')&&!op.endsWith('broadcast')));
});
test('live ordinary cancellation refuses an Electrum-indexed pending original before approval',async()=>{
 const env=await setup('CANCEL'),{e}=env,parent=e.f.candidates.first.final;
 const pending=[{txid:parent.txid,wtxid:parent.wtxid,tx_hex:parent.signed_tx_hex}];
 e.onQuery((q,name)=>recoveryIndex(wasm,e.f.legs[name],e.f.now,name==='first'?pending:[],q));
 await assert.rejects(env.run({first_backend:e.readers.first,second_backend:e.readers.second}));
 assert.equal(env.approved(),0);assert.equal(env.signed(),0);
 assert.equal(e.broadcasts.length,1);
});
test('Electrum isolates a confirmed input occupied by exactly the authenticated pending parent',async()=>{
 const env=await setup(),{e}=env,parent=e.f.candidates.first.final;
 let pending=[{txid:parent.txid,wtxid:parent.wtxid,tx_hex:parent.signed_tx_hex}];
 e.onQuery((q,name)=>recoveryIndex(wasm,e.f.legs[name],e.f.now,name==='first'?pending:[],q));
 const own=e.readers.first,other=e.readers.second,snapshot=await own.getVerifiedSnapshot(),opposite=await other.getVerifiedSnapshot();
 const args=[snapshot,other,opposite,env.options.input_locators[0],{min_root_height:'0',min_root_depth:'100'}];
 await assert.rejects(own.getIsolatedInputEvidence(...args));
 const proof=await own.getIsolatedInputEvidence(...args,undefined,parent.signed_tx_hex);
 assert.deepEqual(proof.pending_spender,{txid:parent.txid,wtxid:parent.wtxid});
 assert.equal(proof.consumption.chain_status,'no_confirmed_spend');
 assert.equal(proof.funds_authorized,false);
 const differentWitness=Buffer.from(parent.signed_tx_hex,'hex');differentWitness[differentWitness.length-5]^=1;
 const raw=differentWitness.toString('hex');pending=[{txid:parent.txid,wtxid:hash(raw),tx_hex:raw}];
 await assert.rejects(own.getIsolatedInputEvidence(...args,undefined,parent.signed_tx_hex));
 pending=[];
 await assert.rejects(own.getIsolatedInputEvidence(...args,undefined,parent.signed_tx_hex));
 const available=await own.getIsolatedInputEvidence(...args);
 assert.equal(available.pending_spender,undefined);
});
test('historical fee fixtures rebuild exact templates and verify signatures for both legs and fee operations',async()=>{
 for(const kind of ['CPFP','CANCEL'])for(const leg of ['first','second']){
  const e=await setup(kind,'SELL','maker',leg),r=await e.run(),candidate=r.candidate.record;
  assert.equal(candidate.parameters.kind,kind);assert.equal(candidate.frozen_funding_txid,e.e.f.candidates[leg].final.txid);assert.equal(candidate.leg,leg);
  assert(BigInt(candidate.fee_sat)>=BigInt(r.candidate.review.quote.required_fee_sat));assert.equal(e.signed(),1);assert.equal(e.approved(),1);
  assert.equal(e.e.broadcasts.length,1);assert(!Object.hasOwn(r.candidate.review,'secret_hex'));await r.revalidate();
 }
});
test('failed approval, cap/fee policy, cutoff and foreign reader stop before signing',async()=>{
 const e=await setup();await assert.rejects(e.run({approve:()=>false}));assert.equal(e.signed(),0);
 await assert.rejects(e.run({fee_cap:'1'}));assert.equal(e.signed(),0);
 await assert.rejects(e.run({fee_policy:{...feePolicy,require_estimate:true}}));assert.equal(e.signed(),0);
 await assert.rejects(e.run({second_backend:e.options.first_backend}));assert.equal(e.signed(),0);
 e.e.f.now=e.e.f.context.accept.payload.settlement.deadlines.first_funding_utc;
 await assert.rejects(e.run());assert.equal(e.signed(),0);
});
test('post-sign Electrum parent or fee changes discard the stale candidate',async()=>{
 const e=await setup();const signer=e.options.signer;await assert.rejects(e.run({signer:async r=>{const s=await signer(r);e.rate('100000');return s;}}));assert.equal(e.signed(),1);
 const changed=await setup();const s=changed.options.signer;await assert.rejects(changed.run({signer:async r=>{const records=await s(r);changed.dropParent();return records;}}));assert.equal(changed.signed(),1);
});
test('public secret, confirmation history and CPFP recovery/termination are never silent money permits',async()=>{
 for(const edit of [s=>s.state.secret_exposure_possible=true,s=>s.private_material.funding_confirmation_1={},s=>s.state.recovery_only=true,s=>s.private_material.funding_fee_termination={}]){
  const e=await setup();edit(e.original);await assert.rejects(e.run());assert.equal(e.signed(),0);
 }
 const abort=await setup('CANCEL');await assert.rejects(abort.run({local_abort:false}));assert.equal(abort.signed(),0);
});
test('bad external signatures and cancellation during approval fail without new broadcast',async()=>{
 const e=await setup();await assert.rejects(e.run({signer:()=>[]}));assert.equal(e.e.broadcasts.length,1);
 const stop=new AbortController(),cancelled=await setup();await assert.rejects(cancelled.run({signal:stop.signal,approve:()=>{stop.abort();return true;}}));assert.equal(cancelled.signed(),0);
});

test('approval must be boolean true and authenticated fee history stays readable after confirmation or public secret',async()=>{
 const e=await setup();await assert.rejects(e.run({approve:()=> 'yes'}));assert.equal(e.signed(),0);
 const prepared=await e.run(),history=structuredClone(e.original);history.private_material.funding_fee_candidates=[prepared.candidate];
 for(const edit of [s=>{},s=>s.private_material.funding_confirmation_1={},s=>s.state.secret_exposure_possible=true,s=>s.state.recovery_only=true]){
  const s=structuredClone(history);edit(s);if(s.state.secret_exposure_possible)s.runtime.control.state.secret_exposure_possible=true;
  await api.validateFundingFeeHistory(s,wasm,'8','1');
 }
});
test('fee history independently rejects rehashed malformed quotes, policy and lineage',async()=>{
 const e=await setup(),prepared=await e.run();
 const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
 const hash=async v=>{const enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserFundingFeeCandidate/v1'))),p=enc.encode(JSON.stringify(sorted(v))),b=new Uint8Array(64+p.length);b.set(tag);b.set(tag,32);b.set(p,64);return Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('hex');};
 for(const mutate of [r=>r.quote.pool={},r=>r.quote.change.extra='x',r=>r.quote.change.wtxid='00'.repeat(32),r=>r.quote.ancestors={},r=>r.quote.inputs[0].spend=null,r=>r.quote.change.amount_sat='1',r=>r.quote.required_fee_sat='1',r=>r.quote.effective_sat_per_kvb='1',r=>r.quote.fee_hint.estimate={blocks:'0',sat_per_kvb:'10000'},r=>r.input_locators=[]]){
  const history=structuredClone(e.original),candidate=structuredClone(prepared.candidate);mutate(candidate.review);candidate.context=await hash(candidate.review);history.private_material.funding_fee_candidates=[candidate];
  await assert.rejects(api.validateFundingFeeHistory(history,wasm,'8','1'));
 }
});
test('approval cannot rewrite the captured funding fee parameters or original input locators',async()=>{
 const e=await setup(),options={...e.options},signer=options.signer;
 options.approve=()=>{options.fee_cap='1';options.input_locators[0].outpoint_txid='00'.repeat(32);return true;};
 options.signer=r=>{assert.equal(JSON.parse(r.parameters_json).fee_cap,'10000');return signer(r);};
 const result=await api.prepareFundingFee(e.original,'7','1',wasm,options,async()=>{});
 assert.equal(result.candidate.record.fee_cap,'10000');assert.notEqual(result.candidate.review.input_locators[0].outpoint_txid,'00'.repeat(32));
});

import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';

test('already accepted funding retains fee actions and history when frozen at or after ACCEPT expiry',async()=>{
 for(const kind of ['CANCEL','CPFP'])for(const leg of ['second','first'])for(const offset of [0n,1n]){
  const fixture=fundingReviewFixture();fixture.context.accept=signRiskEvent(fixture.context.accept,b=>{b.expires_at=String(BigInt(fixture.now)+120n);});
  const at=String(BigInt(fixture.context.accept.expires_at)+offset),e=await setup(kind,'SELL','maker',leg,{fixture,frozen_at_utc:at}),m=e.original.private_material,frozen=m.frozen_funding;
  assert.equal(frozen.frozen_at_utc,at);
  const native=JSON.parse(wasm.validate_frozen_browser_funding(m.signed_context_json,frozen.request_json,m.local_author_pubkey,at));assert.equal(native.txid,frozen.txid);
  const recovered=wasm.BrowserSwapState.recover(m.signed_context_json,m.local_author_pubkey,JSON.stringify(e.original.runtime.control));try{assert.equal(JSON.parse(recovered.snapshot()).agreement_id,e.original.agreement_id);}finally{recovered.free();}
  const c=JSON.parse(m.signed_context_json);assert.throws(()=>wasm.validate_swap_agreement(JSON.stringify(c.order),JSON.stringify(c.take),JSON.stringify(c.accept),JSON.stringify(c.asset_limits),at),error=>String(error)==='expired or future message');
  let result;await assert.doesNotReject(async()=>{result=await e.run();},'an authenticated already-frozen funding must retain fee actions after negotiation expiry');assert.equal(result.candidate.record.parameters.kind,kind);assert.equal(result.candidate.record.leg,leg);assert.equal(result.candidate.record.frozen_funding_txid,frozen.txid);assert.equal(e.approved(),1);assert.equal(e.signed(),1);assert.equal(e.e.broadcasts.length,1);await result.revalidate();
  const history=structuredClone(e.original);history.private_material.funding_fee_candidates=[result.candidate];
  if(kind==='CANCEL'){
   history.private_material.funding_fee_termination={format:'purity-browser-funding-fee-termination-v1',candidate_context:result.candidate.context,reason:result.candidate.review.termination,terminated_at_utc:result.candidate.review.reviewed_at_utc};
   const control=wasm.BrowserSwapState.recover(m.signed_context_json,m.local_author_pubkey,JSON.stringify(history.runtime.control));try{history.runtime.control=JSON.parse(control.snapshot());history.state=history.runtime.control.state;}finally{control.free();}history.runtime.watch.paused=true;
  }
  await api.validateFundingFeeHistory(history,wasm,'8','1');
 }
});

test('historical funding fees keep live negotiation expiry, signed binding and READY funding cutoff checks',async()=>{
 for(const leg of ['first','second']){
  const fixture=fundingReviewFixture();fixture.context.accept=signRiskEvent(fixture.context.accept,b=>{b.expires_at=String(BigInt(fixture.now)+120n);});
  const e=await setup('CANCEL','SELL','maker',leg,{fixture,frozen_at_utc:fixture.context.accept.expires_at}),bad=structuredClone(e.original),c=JSON.parse(bad.private_material.signed_context_json);c.accept.payload.settlement.first.amount='1';bad.private_material.signed_context_json=JSON.stringify(c);
  await assert.rejects(api.prepareFundingFee(bad,'7','1',wasm,e.options,async()=>{}));assert.equal(e.approved(),0);assert.equal(e.signed(),0);
  const expiredReady=fundingReviewFixture();expiredReady.context.accept=signRiskEvent(expiredReady.context.accept,b=>{b.expires_at=String(BigInt(expiredReady.now)+120n);});
  await assert.rejects(setup('CANCEL','SELL','maker',leg,{fixture:expiredReady,frozen_at_utc:expiredReady.candidates[leg].funding.initiator_ready.expires_at}));
 }
});
