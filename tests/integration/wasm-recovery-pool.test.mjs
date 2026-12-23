import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation,fundingElectrumProof} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {matureRefund} from '../helpers/refund-review.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
import {hash} from '../helpers/browser-chain.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof w.BrowserRecoveryPoolScan,'function'));
function pool(f,leg,{type='frozen',proof=fundingElectrumProof(w,f,leg),actor=f.actor(leg)}={}){
 const {built,final,...request}=f.candidates[leg],binding=type==='frozen'?{type,request_json:JSON.stringify(request),frozen_at_utc:f.context.now_utc}:{type,leg,event:firstRevealInputs(f).risk[leg+'_notice']};
 return w.BrowserRecoveryPoolScan.from_electrum(JSON.stringify(f.context),actor,JSON.stringify(binding),JSON.stringify(proof),f.now);
}
function supply(p,t){p.observe_mempool(t.txid,hash(t.raw),t.raw);}
test('complete local pool classifies redeem/refund without raw, preimage or authority for all roles and assets',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])for(const branch of ['redeem','refund']){
  const f=fundingReviewFixture(side,party);if(branch==='refund')matureRefund(f,leg);else mineFundingObservation(f,leg);
  const t=htlcObservedSpend(w,f,leg,branch),p=pool(f,leg);try{
   supply(p,t);const r=JSON.parse(p.finish(f.now));assert.equal(r.format,'purity-browser-recovery-pool-v1');assert.equal(r.spend.branch,branch);assert.equal(r.spend.agreed_payment,true);assert.equal(r.spend.secret_publicly_observed,branch==='redeem');assert.equal(r.spend.txid,t.txid);assert.equal(r.spend.wtxid,hash(t.raw));assert.equal(r.pool_transactions_supplied,'1');assert.equal(r.pool_completeness,'caller_must_verify');assert.equal(r.mempool_admission,'unverified_node_hint');assert.equal(r.utxo_status,'unknown');assert.equal(r.funding,null);
   for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(r[flag],false);
   assert(!JSON.stringify(r).includes(t.raw));assert(!Object.hasOwn(r.spend,'secret_hex'));
  }finally{p.free();}
 }
});
test('strict verified tip MTP controls refund payment instead of later UTC',()=>{
 const f=fundingReviewFixture();matureRefund(f,'first',{mature:false});const p=pool(f,'first');try{ supply(p,htlcObservedSpend(w,f,'first','refund'));const r=JSON.parse(p.finish(f.now));assert.equal(r.tip_mtp,f.context.accept.payload.settlement.first.refund_locktime);assert.equal(r.spend.branch,'refund');assert.equal(r.spend.refund_mature,false);assert.equal(r.spend.agreed_payment,false);}finally{p.free();}
});
test('incorrect signed payment or witness stays unresolved and public preimage remains observable',()=>{
 for(const options of [{signatureCorrupt:true},{destination:'0014'+'ff'.repeat(20)},{output_count:2},{fee_sat:'1001'}]){
  const f=fundingReviewFixture();mineFundingObservation(f,'first');const p=pool(f,'first');try{ supply(p,htlcObservedSpend(w,f,'first','redeem',options));const r=JSON.parse(p.finish(f.now));assert.equal(r.spend.agreed_payment,false);assert.equal(r.spend.secret_publicly_observed,true);}finally{p.free();}
 }
});
test('pool funding and unconfirmed child are hints and absence never proves unspent',()=>{
 const f=fundingReviewFixture(),p=pool(f,'first');try{
  const empty=JSON.parse(p.finish(f.now));assert.equal(empty.funding,null);assert.equal(empty.spend,null);assert.equal(empty.utxo_status,'unknown');
  const v=f.candidates.first.final;supply(p,{txid:v.txid,raw:v.signed_tx_hex});supply(p,htlcObservedSpend(w,f,'first','redeem'));
  const r=JSON.parse(p.finish(f.now));assert.equal(r.funding.txid,v.txid);assert.equal(r.funding.wtxid,v.wtxid);assert.equal(r.spend.agreed_payment,true);assert.equal(r.pool_transactions_supplied,'2');assert.equal(r.recovery_reactivated,false);
 }finally{p.free();}
});
test('duplicate or conflicting spenders, wrong identities and confirmed/pool contradictions invalidate the whole scan',()=>{
 for(const mode of ['duplicate','conflict','txid','wtxid','trailing','confirmed-funding','confirmed-spend']){
  const f=fundingReviewFixture();mineFundingObservation(f,'first');const t=htlcObservedSpend(w,f,'first','redeem');if(mode==='confirmed-spend')mineFundingObservation(f,'first',{funding:false,spend:t});const p=pool(f,'first');try{
   if(mode==='duplicate'||mode==='conflict')supply(p,t);
   assert.throws(()=>{if(mode==='conflict')supply(p,htlcObservedSpend(w,f,'first','redeem',{fee_sat:'999'}));else if(mode==='txid')p.observe_mempool('00'.repeat(32),hash(t.raw),t.raw);else if(mode==='wtxid')p.observe_mempool(t.txid,'00'.repeat(32),t.raw);else if(mode==='trailing')supply(p,{...t,raw:t.raw+'00'});else if(mode==='confirmed-funding')supply(p,{txid:f.candidates.first.final.txid,raw:f.candidates.first.final.signed_tx_hex});else supply(p,t);});assert.throws(()=>p.finish(f.now));
  }finally{p.free();}
 }
});
test('wrong actor, incomplete or wrong profile and stale windows cannot produce a pool review',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'first');assert.throws(()=>pool(f,'first',{actor:f.actor('second')}));
 for(const proof of [fundingElectrumProof(w,f,'first',{complete:false}),fundingElectrumProof(w,f,'second')])assert.throws(()=>pool(f,'first',{proof}));
 const p=pool(f,'first');try{assert.throws(()=>p.finish(String(BigInt(f.now)-1n)));assert.throws(()=>p.finish(String(BigInt(f.now)+31n)));}finally{p.free();}
});
test('peer signed notice uses the same contract checks and membership boundary',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'second');const p=pool(f,'second',{type:'notice',actor:f.actor('first')});try{ supply(p,htlcObservedSpend(w,f,'second','redeem'));const r=JSON.parse(p.finish(f.now));assert.equal(r.binding_type,'notice');assert.equal(r.leg,'second');assert.equal(r.spend.agreed_payment,true);}finally{p.free();}
});

test('an additional exact-value contract at an unbound output cannot be silently accepted',()=>{
 const f=fundingReviewFixture();mineFundingObservation(f,'first');const agreement=JSON.parse(w.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));const p=pool(f,'first');try{
  assert.throws(()=>supply(p,htlcObservedSpend(w,f,'first','redeem',{destination:agreement.first.script_pubkey,fee_sat:'0'})));assert.throws(()=>p.finish(f.now));
 }finally{p.free();}
});
