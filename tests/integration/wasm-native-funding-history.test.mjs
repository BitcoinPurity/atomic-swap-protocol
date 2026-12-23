import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {fundingDispatchHistory as fundingHistory} from '../helpers/browser-funding-dispatch.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){assert.equal(typeof wasm.validate_browser_funding_history,'function','independent Native ordinary funding history ABI required');return wasm.validate_browser_funding_history;}
function check(fn,h,s=h.snapshot){return JSON.parse(fn(JSON.stringify(s),h.revision,h.epoch));}
test('Native independently verifies original funding queue and attempts for both roles, assets and parties',async()=>{
 const fn=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const h=await fundingHistory(side,party,leg),before=JSON.stringify(h.snapshot),r=check(fn,h),body={snapshot:h.snapshot,journal_revision:h.revision,writer_epoch:h.epoch},tag=createHash('sha256').update('Purity/BrowserFundingHistory/v1').digest();
  assert.equal(r.format,'purity-browser-native-funding-history-v1');assert.equal(r.role,h.snapshot.state.role);assert.equal(r.leg,leg);assert.equal(r.trade_id,h.snapshot.trade_id);assert.equal(r.agreement_id,h.snapshot.agreement_id);assert.equal(r.local_author_pubkey,h.snapshot.private_material.local_author_pubkey);assert.equal(r.journal_revision,h.revision);assert.equal(r.writer_epoch,h.epoch);
  assert.equal(r.frozen_count,'1');assert.equal(r.queue_count,'1');assert.equal(r.attempt_count,'1');assert.equal(r.delivery_count,'1');for(const k of flags)assert.equal(r[k],false);
  assert.equal(r.history_digest,createHash('sha256').update(tag).update(tag).update(canonicalize(body)).digest('hex'));assert.equal(JSON.stringify(h.snapshot),before);assert(!JSON.stringify(r).includes('raw_hex'));assert(!JSON.stringify(r).includes('signed_tx_hex'));
 }
});
test('Native preserves frozen-only, queued-only and durable unresolved ordinary funding histories',async()=>{
 const fn=native();for(const mode of ['frozen','queue','pending']){
  const h=await fundingHistory('SELL','maker','first',mode),r=check(fn,h);assert.equal(r.frozen_count,'1');assert.equal(r.queue_count,mode==='frozen'?'0':'1');assert.equal(r.attempt_count,mode==='pending'?'1':'0');assert.equal(r.delivery_count,'0');for(const k of flags)assert.equal(r[k],false);
 }
});
test('Native rejects rewritten historical fee, chain, risk and input assumptions independently of TypeScript',async()=>{
 const fn=native(),h=await fundingHistory();
 for(const field of ['queued_funding','funding_attempt_1'])for(const mutate of [a=>a.required_fee_sat='1',a=>a.effective_sat_per_kvb='1',a=>{a.fee_policy.require_estimate=true;a.node_hint.estimate=null;},a=>a.node_hint.tip_hash='00'.repeat(32),a=>a.node_hint.vsize='1',a=>a.review.policy.min_root_depth='0',a=>a.review.inputs[0].funds_authorized=true,a=>a.review.first.profile='00'.repeat(32),a=>a.review.first.mtp='18446744073709551615',a=>a.review.expires_at_utc='18446744073709551615',a=>a.review.decision='approved']){
  const s=structuredClone(h.snapshot);mutate(s.private_material[field].assessment);assert.throws(()=>check(fn,h,s));
 }
});
test('Native rejects changed exact outbox, original READY, orphan attempts and delivery lineage without grants',async()=>{
 const fn=native(),h=await fundingHistory();
 for(const mutate of [s=>s.outbox.find(a=>a.kind==='BROADCAST_FUNDING').payload.raw_hex='00',s=>s.outbox.find(a=>a.kind==='BROADCAST_FUNDING').acknowledged=true,s=>delete s.private_material.queued_funding,s=>delete s.private_material.funding_attempt_1,s=>s.private_material.funding_attempt_01=s.private_material.funding_attempt_1,s=>s.private_material.funding_attempt_3={...s.private_material.funding_attempt_1,index:'3'},s=>s.private_material.queued_funding.writer_epoch='0',s=>s.private_material.funding_attempt_1.writer_epoch='3',s=>s.runtime.funding_deliveries.push(s.runtime.funding_deliveries[0]),s=>s.runtime.funding_deliveries[0].result.txid='00'.repeat(32),s=>s.runtime.local_ready_json=s.runtime.peer_ready_json,s=>s.private_material.frozen_funding.request_json='{}']){
  const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));
 }
 for(const [r,e] of [['0','1'],['1048576','1'],[h.revision,'0'],[h.revision,'1048576']])assert.throws(()=>fn(JSON.stringify(h.snapshot),r,e));
});
test('Native binds original frozen review, every isolated input, exact depth and UTC expiry',async()=>{
 const fn=native(),h=await fundingHistory('BUY','taker','first','full',2);assert.equal(check(fn,h).attempt_count,'1');
 for(const select of [s=>s.private_material.frozen_funding.review,s=>s.private_material.queued_funding.assessment.review,s=>s.private_material.funding_attempt_1.assessment.review])for(const mutate of [r=>r.inputs.reverse(),r=>r.inputs.pop(),r=>r.inputs[0].root_height='0',r=>r.inputs[0].intended_root_depth='1',r=>r.inputs[0].opposite_root_block=r.inputs[0].intended_root_block,r=>r.inputs[0].intended_tip='00'.repeat(32),r=>r.inputs[0].expires_at_utc=String(BigInt(r.inputs[0].expires_at_utc)+1n),r=>r.inputs[0].checked_at_utc=String(BigInt(r.checked_at_utc)+1n),r=>r.first.observed_at_utc=String(BigInt(r.checked_at_utc)+1n),r=>r.vsize='1',r=>r.fee_sat='1']){const s=structuredClone(h.snapshot);mutate(select(s));assert.throws(()=>check(fn,h,s));}
});
test('Native independently rechecks second-leg first funding notice, confirmations and u256 work floor',async()=>{
 const fn=native(),h=await fundingHistory('SELL','taker','second');assert.equal(check(fn,h).leg,'second');
 for(const select of [s=>s.private_material.frozen_funding.review,s=>s.private_material.queued_funding.assessment.review])for(const mutate of [r=>r.first_funding.confirmations='0',r=>r.first_funding.height='0',r=>r.first_funding.block_hash='00'.repeat(32),r=>r.first_funding.txid='00'.repeat(32),r=>r.first_funding.notice_id='00'.repeat(32),r=>r.first_funding.chainwork_delta='00'.repeat(32),r=>r.first_funding.chainwork_delta='ff'.repeat(32),r=>r.first_funding.vout='1',r=>r.first_funding=null]){const s=structuredClone(h.snapshot);mutate(select(s));assert.throws(()=>check(fn,h,s));}
});
test('Native retains all safe delivery outcomes and proper delivery prefixes but rejects future counters and unsafe codes',async()=>{
 const fn=native(),h=await fundingHistory();
 for(const state of ['accepted','rejected','unknown']){const s=structuredClone(h.snapshot);s.runtime.funding_deliveries[0].result={state,txid:s.private_material.frozen_funding.txid,...(state==='rejected'?{code:-26}:{})};assert.equal(check(fn,h,s).delivery_count,'1');}
 for(const count of [0,1]){const s=structuredClone(h.snapshot);s.runtime.funding_deliveries=s.runtime.funding_deliveries.slice(0,count);assert.equal(check(fn,h,s).delivery_count,String(count));}
 for(const mutate of [s=>s.runtime.funding_deliveries[0].result={state:'rejected',txid:s.private_material.frozen_funding.txid,code:9007199254740992},s=>s.private_material.funding_deliveries=[],s=>s.runtime.queued_funding=s.private_material.queued_funding,s=>s.private_material.frozen_funding.extra=true,s=>s.private_material.queued_funding.assessment.checked_at_utc=String(BigInt(s.private_material.queued_funding.queued_at_utc)+1n),s=>s.private_material.funding_attempt_65=s.private_material.funding_attempt_1]){const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));}
 assert.throws(()=>fn(JSON.stringify(h.snapshot).replace('{','{"trade_id":"duplicate",'),h.revision,h.epoch));
});
