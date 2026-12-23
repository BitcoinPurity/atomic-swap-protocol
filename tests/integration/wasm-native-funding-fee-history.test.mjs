import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {fundingFeeState} from '../helpers/browser-funding-fee-dispatch.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){assert.equal(typeof wasm.validate_browser_funding_fee_history,'function','independent Native funding fee history ABI required');return wasm.validate_browser_funding_fee_history;}
function digest(tag,body){const h=createHash('sha256').update(tag).digest();return createHash('sha256').update(h).update(h).update(canonicalize(body)).digest('hex');}
function check(fn,e,s=e.snapshot){return JSON.parse(fn(JSON.stringify(s),e.revision(),e.epoch));}
function retainLegacyQuote(e){
 const p=e.snapshot.private_material,c=structuredClone(p.funding_fee_candidates[0]),r=c.review;
 p.funding_fee_candidates[0]=c;
 const original=p.frozen_funding.txid;
 const legacyQuote=review=>{
  const fact=op=>e.f.legacyQuery(op).result,q=review.quote,hint=fact({op:'fee_policy',blocks:review.fee_policy.target_blocks});
  q.pool=fact({op:'mempool_snapshot'});
  q.inputs=q.inputs.map(({txid,vout})=>fact({op:'outpoint_status',txid,vout}));
  if(r.kind==='CPFP'){
   q.ancestors=fact({op:'mempool_ancestors',txid:original});
   q.change=fact({op:'outpoint_status',txid:original,vout:'1'});
  }else q.package_hint=fact({op:'mempool_package',txid:original});
  q.fee_hint=hint;q.effective_sat_per_kvb=hint.mempool_min_sat_per_kvb;
 };
 legacyQuote(r);c.context=digest('Purity/BrowserFundingFeeCandidate/v1',r);
 if(r.kind==='CANCEL')p.funding_fee_termination.candidate_context=c.context;
 for(const a of p.funding_fee_attempts??[]){
  const old=a.context;legacyQuote(a.review);a.review.candidate_context=c.context;
  a.context=digest('Purity/BrowserFundingFeeDispatch/v1',a.review);
  for(const d of p.funding_fee_deliveries??[])if(d.attempt_context===old)d.attempt_context=a.context;
 }
}
test('Native revalidates funding fee candidates and dispatch for both kinds, assets, parties and legs',async()=>{
 const fn=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])for(const kind of ['CPFP','CANCEL']){
  const e=await fundingFeeState(kind,side,party,leg);await e.run();const before=JSON.stringify(e.snapshot),r=check(fn,e);
  assert.equal(r.format,'purity-browser-native-funding-fee-history-v1');assert.equal(r.role,e.snapshot.state.role);assert.equal(r.leg,leg);assert.equal(r.trade_id,e.snapshot.trade_id);assert.equal(r.agreement_id,e.snapshot.agreement_id);assert.equal(r.local_author_pubkey,e.snapshot.private_material.local_author_pubkey);assert.equal(r.journal_revision,e.revision());assert.equal(r.writer_epoch,e.epoch);
  for(const k of ['candidate_count','attempt_count','delivery_count'])assert.equal(r[k],'1');for(const k of flags)assert.equal(r[k],false);
  assert.equal(r.history_digest,digest('Purity/BrowserFundingFeeHistory/v1',{snapshot:e.snapshot,journal_revision:e.revision(),writer_epoch:e.epoch}));assert.equal(JSON.stringify(e.snapshot),before);assert(!JSON.stringify(r).includes('signed_tx_hex'));assert(!JSON.stringify(r).includes('signature_hex'));
 }
});
test('Native retains stage-only, unresolved durable dispatch, retries and all transport outcomes',async()=>{
 const fn=native(),staged=await fundingFeeState();assert.equal(check(fn,staged).attempt_count,'0');assert.equal(check(fn,staged).delivery_count,'0');
 const pending=await fundingFeeState('CANCEL');pending.mode('lost');await assert.rejects(pending.run());assert.equal(check(fn,pending).attempt_count,'1');assert.equal(check(fn,pending).delivery_count,'0');
 for(const state of ['accepted','rejected','unknown']){const e=await fundingFeeState('CANCEL');e.mode(state);await e.run();await e.run();const r=check(fn,e);assert.equal(r.attempt_count,'2');assert.equal(r.delivery_count,'2');assert.equal(e.f.signed(),1);for(const k of flags)assert.equal(r[k],false);}
});
test('Native rejects coherently rehashed quote, candidate, signature, predecessor and attempt mutations',async()=>{
 const fn=native(),e=await fundingFeeState('CANCEL');await e.run();
 for(const legacy of [false,true]){
 if(legacy)retainLegacyQuote(e);
 assert.equal(check(fn,e).candidate_count,'1');
 const sourceMutations=legacy?[r=>r.quote.pool.rbf='unknown',r=>r.quote.inputs[0].chain_utxo.amount_sat='1',r=>r.quote.package_hint.package_fee_sat='0']:
  [r=>r.quote.pool={},r=>r.quote.inputs[0].amount_sat='1',r=>r.quote.inputs[0].confirmations='2',r=>r.quote.package_hint={}];
 for(const mutate of [r=>r.quote.required_fee_sat='1',r=>r.quote.effective_sat_per_kvb='1',r=>r.quote.tips.first.profile='00'.repeat(32),...sourceMutations,r=>r.quote.funding_observation.status='confirmed',r=>r.quote.fee_hint.secret_exposure_authorized=true,r=>r.quote.parameters.return_script='00',r=>r.max_quote_age_seconds='31',r=>r.min_fee_increment_sat='0']){
  const s=structuredClone(e.snapshot),c=s.private_material.funding_fee_candidates[0];mutate(c.review);c.context=digest('Purity/BrowserFundingFeeCandidate/v1',c.review);s.private_material.funding_fee_termination.candidate_context=c.context;
  const a=s.private_material.funding_fee_attempts[0];a.review.candidate_context=c.context;a.context=digest('Purity/BrowserFundingFeeDispatch/v1',a.review);s.private_material.funding_fee_deliveries[0].attempt_context=a.context;assert.throws(()=>check(fn,e,s));
 }
 for(const mutate of [s=>s.private_material.funding_fee_candidates[0].signatures[0].signature_hex='00',s=>s.private_material.funding_fee_attempts[0].review.max_fee_sat='1',s=>s.private_material.funding_fee_attempts[0].review.journal_revision=e.revision(),s=>s.private_material.funding_fee_deliveries[0].result.txid='00'.repeat(32),s=>s.private_material.funding_fee_termination.reason='unknown']){const s=structuredClone(e.snapshot);mutate(s);assert.throws(()=>check(fn,e,s));}
 }
});
test('Native rejects orphan, duplicate, misplaced and noncanonical histories without changing the source',async()=>{
 const fn=native(),e=await fundingFeeState('CPFP');await e.run();
 for(const mutate of [s=>delete s.private_material.funding_fee_candidates,s=>s.private_material.funding_fee_candidates=[],s=>s.private_material.funding_fee_attempts=[],s=>s.private_material.funding_fee_candidates.push(s.private_material.funding_fee_candidates[0]),s=>s.private_material.funding_fee_deliveries.push(s.private_material.funding_fee_deliveries[0]),s=>s.private_material.funding_fee_deliveries[0].result.code=9007199254740992,s=>s.private_material.funding_fee_extra={},s=>s.runtime.funding_fee_candidates=[],s=>s.private_material.funding_fee_attempts[0].review.writer_epoch='01',s=>s.runtime.peer_ready_json=s.runtime.local_ready_json]){const s=structuredClone(e.snapshot);mutate(s);assert.throws(()=>check(fn,e,s));}
 for(const [r,x] of [['0','1'],['1048576','1'],[e.revision(),'0'],[e.revision(),'1048576']])assert.throws(()=>fn(JSON.stringify(e.snapshot),r,x));
 assert.throws(()=>fn(JSON.stringify(e.snapshot).replace('{','{"trade_id":"duplicate",'),e.revision(),e.epoch));
});
async function replacement(e,kind){
 const s=structuredClone(e.snapshot),p=s.private_material,old=p.funding_fee_candidates[0],r=structuredClone(old.review),q=r.quote;
 r.kind=kind;r.termination=kind==='CPFP'?null:'LOCAL_ABORT';r.journal_revision=e.revision();r.nonce='77'.repeat(32);
 const shared=Object.fromEntries(Object.entries(q.pool).filter(([k])=>!['source','txids','secret_exposure_authorized'].includes(k)));
 q.pool.txids=[p.frozen_funding.txid,old.record.txid].sort();
 q.package_hint={source:'core_mempool_package_hint',txid:old.record.txid,...shared,base_fee_sat:old.record.fee_sat,package_fee_sat:String(BigInt(old.record.fee_sat)+500n),package_count:'2'};
 if(kind==='CPFP'){q.change.mempool_utxo=null;q.change.spend={txid:old.record.txid,wtxid:old.record.wtxid,raw_hex:old.record.signed_tx_hex};}
 else {q.ancestors=null;q.change=null;for(const input of q.inputs){input.mempool_utxo=null;input.spend={txid:old.record.txid,wtxid:old.record.wtxid,raw_hex:old.record.signed_tx_hex};}}
 const fee=BigInt(q.package_hint.package_fee_sat)+BigInt(r.min_fee_increment_sat);
 q.required_fee_sat=String(fee);q.parameters=kind==='CPFP'?{...old.record.parameters,fee_sat:String(fee)}:{kind:'CANCEL',fee_sat:String(fee),fee_cap:'10000',min_fee_increment_sat:'1000',return_script:JSON.parse(p.frozen_funding.request_json).funding.inputs[0].script_pubkey};
 const built=JSON.parse(wasm.build_browser_funding_fee(p.signed_context_json,p.frozen_funding.request_json,p.local_author_pubkey,p.frozen_funding.frozen_at_utc,JSON.stringify(q.parameters)));
 q.max_vsize=built.max_vsize;
 const signatures=await e.f.options.signer(Object.freeze({template:built})),record=JSON.parse(wasm.finalize_browser_funding_fee(p.signed_context_json,p.frozen_funding.request_json,p.local_author_pubkey,p.frozen_funding.frozen_at_utc,JSON.stringify(q.parameters),built.unsigned_tx_hex,JSON.stringify(signatures)));
 const c={review:r,context:digest('Purity/BrowserFundingFeeCandidate/v1',r),record,signatures};p.funding_fee_candidates.push(c);
 return {s,c,revision:String(BigInt(e.revision())+1n)};
}
test('Native independently verifies previous CPFP children and CANCEL conflicts with descendant package fees',async()=>{
 const fn=native();for(const kind of ['CPFP','CANCEL']){
  const e=await fundingFeeState(kind);await e.run();retainLegacyQuote(e);
  assert.equal(check(fn,e).candidate_count,'1');
  const {s,c,revision}=await replacement(e,kind);
  assert.equal(JSON.parse(fn(JSON.stringify(s),revision,e.epoch)).candidate_count,'2');
  for(const mutate of [r=>r.quote.package_hint.base_fee_sat='1',r=>r.quote.package_hint.package_count='257',r=>r.quote.package_hint.txid='00'.repeat(32),r=>r.quote.pool.txids=[e.snapshot.private_material.frozen_funding.txid],r=>r.quote.required_fee_sat=String(BigInt(r.quote.required_fee_sat)-1n),r=>{const h=kind==='CPFP'?r.quote.change:r.quote.inputs[0];h.spend.raw_hex='00';}]){
   const bad=structuredClone(s),last=bad.private_material.funding_fee_candidates.at(-1);mutate(last.review);last.context=digest('Purity/BrowserFundingFeeCandidate/v1',last.review);assert.throws(()=>fn(JSON.stringify(bad),revision,e.epoch));
  }
  assert.equal(c.record.parameters.kind,kind);
 }
});
test('Native preserves partial and reordered unique transport outcomes without treating them as settlement',async()=>{
 const fn=native(),e=await fundingFeeState('CANCEL');await e.run();await e.run();
 for(const select of [d=>d.reverse(),d=>d.slice(1),()=>[]]){const s=structuredClone(e.snapshot);s.private_material.funding_fee_deliveries=select(s.private_material.funding_fee_deliveries);const r=check(fn,e,s);assert.equal(r.attempt_count,'2');assert.equal(r.delivery_count,String(s.private_material.funding_fee_deliveries.length));for(const k of flags)assert.equal(r[k],false);}
});
test('Native enforces UTC cutoff, bounded fee arithmetic, exact chain version and original signatures',async()=>{
 const fn=native();for(const [kind,legacy] of [['CPFP',false],['CPFP',true],['CANCEL',false],['CANCEL',true]]){
  const e=await fundingFeeState(kind);if(legacy)retainLegacyQuote(e);
  const original=e.snapshot,terms=JSON.parse(original.private_material.signed_context_json).accept.payload.settlement,cutoff=BigInt(terms.deadlines.first_funding_utc),uncertainty=BigInt(terms.risk.clock_uncertainty_seconds);
  const rehash=s=>{const c=s.private_material.funding_fee_candidates[0];c.context=digest('Purity/BrowserFundingFeeCandidate/v1',c.review);if(kind==='CANCEL'){s.private_material.funding_fee_termination.candidate_context=c.context;s.private_material.funding_fee_termination.reason=c.review.termination;s.private_material.funding_fee_termination.terminated_at_utc=c.review.reviewed_at_utc;}};
  if(kind==='CANCEL'){const s=structuredClone(original),r=s.private_material.funding_fee_candidates[0].review;r.termination='CUTOFF_PASSED';r.reviewed_at_utc=String(cutoff+uncertainty);r.expires_at_utc=r.reviewed_at_utc;rehash(s);assert.equal(check(fn,e,s).candidate_count,'1');r.reviewed_at_utc=String(cutoff+uncertainty-1n);r.expires_at_utc=r.reviewed_at_utc;rehash(s);assert.throws(()=>check(fn,e,s));}
  else{const s=structuredClone(original),r=s.private_material.funding_fee_candidates[0].review;r.reviewed_at_utc=String(cutoff-uncertainty-1n);r.expires_at_utc=r.reviewed_at_utc;rehash(s);assert.equal(check(fn,e,s).candidate_count,'1');r.reviewed_at_utc=String(cutoff-uncertainty);r.expires_at_utc=r.reviewed_at_utc;rehash(s);assert.throws(()=>check(fn,e,s));}
  const sourceMutations=legacy?[r=>r.quote.pool.node_version=r.quote.pool.node_version==='310100'?'290400':'310100',r=>r.quote.pool.txids.push(r.quote.pool.txids[0])]:[r=>r.quote.fee_hint.source='core_fee_policy_hint',r=>r.quote.inputs[0].is_coinbase=false];
  for(const mutate of [r=>r.fee_policy.max_sat_per_kvb='18446744073709551616',r=>r.quote.required_fee_sat='18446744073709551615',...sourceMutations,r=>r.fee_policy.require_estimate=true,r=>r.quote.fee_hint.estimate={blocks:'1009',sat_per_kvb:'10000'},r=>r.expires_at_utc=String(BigInt(r.reviewed_at_utc)-1n),r=>r.input_locators[0].root_vout='4294967296']){const s=structuredClone(original);mutate(s.private_material.funding_fee_candidates[0].review);rehash(s);assert.throws(()=>check(fn,e,s));}
  if(!legacy)continue;
  const s=structuredClone(original),r=s.private_material.funding_fee_candidates[0].review;r.quote.inputs.forEach(h=>{h.spend=null;h.mempool_utxo=h.chain_utxo;});r.quote.package_hint=null;
  if(kind==='CANCEL'){rehash(s);assert.equal(check(fn,e,s).candidate_count,'1');}else{rehash(s);assert.throws(()=>check(fn,e,s));}
 }
});
