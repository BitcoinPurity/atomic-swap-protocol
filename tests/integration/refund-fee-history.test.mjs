import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRefundFeeAssessment} from '../../web/dist/refund-policy.js';
import {environment,feePolicy} from '../helpers/browser-refund-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';

async function assessment(){
 const e=environment();matureRefund(e.f,'first');const s=await e.readers.first.getVerifiedSnapshot(),{built,final,...frozen}=e.f.candidates.first,{request,expected}=refundRequest(e.f,'first');
 const value=await e.readers.first.withCheckedRefund(s,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),feePolicy,(_r,a)=>structuredClone(a));
 assert.equal(e.calls.some(({q})=>q.raw===expected.raw),false);return value;
}

test('new Electrum refund fee history has no preflight and legacy history remains readable',async()=>{
 const a=await assessment();assert.equal(a.node_hint.source,'electrum_fee_policy');assert.equal(a.node_hint.mempool_acceptance,'not_requested');validateRefundFeeAssessment(a);
 const old=structuredClone(a),r=old.record,h=old.node_hint;
 r.funding_observation.source='browser_header_proof';
 old.node_hint={source:'core_policy_hint',txid:r.txid,wtxid:r.wtxid,vsize:r.vsize,fee_sat:r.fee_sat,tip_hash:h.tip_hash,tip_height:h.tip_height,tip_chainwork:h.tip_chainwork,requested_blocks:h.requested_blocks,estimate:h.estimate,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};
 const before=structuredClone(old);validateRefundFeeAssessment(old);assert.deepEqual(old,before);
 for(const mutate of [a=>a.node_hint.txid='other',a=>a.node_hint.mempool_acceptance='not_checked',a=>a.node_hint.mempool_min_sat_per_kvb='1000']){const v=structuredClone(old);mutate(v);assert.throws(()=>validateRefundFeeAssessment(v));}
});

test('Electrum and historical Core refund fees are independently calculated with integer ceil',async()=>{
 const a=await assessment(),h=a.node_hint;
 h.estimate={blocks:'3',sat_per_kvb:'3333'};a.effective_sat_per_kvb='3333';a.required_fee_sat=String((3333n*BigInt(a.record.vsize)+999n)/1000n);validateRefundFeeAssessment(a);
 a.record.funding_observation.source='browser_header_proof';
 a.node_hint={source:'core_fee_policy_hint',requested_blocks:h.requested_blocks,tip_hash:h.tip_hash,tip_height:h.tip_height,
  tip_mtp:a.record.tip_mtp,tip_chainwork:h.tip_chainwork,estimate:h.estimate,mempool_min_sat_per_kvb:'3000',relay_min_sat_per_kvb:'3500',
  funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
 a.effective_sat_per_kvb='3500';a.required_fee_sat=String((3500n*BigInt(a.record.vsize)+999n)/1000n);validateRefundFeeAssessment(a);
 for(const field of ['effective_sat_per_kvb','required_fee_sat']){const wrong=structuredClone(a);wrong[field]='1000';assert.throws(()=>validateRefundFeeAssessment(wrong));}
});

test('mixed formats, false admission claims, stale tip, unbounded fees and permission claims fail historical validation',async()=>{
 const a=await assessment();
 for(const mutate of [a=>a.node_hint.mempool_acceptance='allowed',a=>a.node_hint.source='core_policy_hint',a=>delete a.node_hint.vsize,a=>a.node_hint.secret_exposure_authorized=true,a=>a.node_hint.tip_mtp='1',a=>a.node_hint.tip_hash='other',a=>a.node_hint.requested_blocks='3',a=>a.node_hint.mempool_min_sat_per_kvb='10001',a=>a.node_hint.relay_min_sat_per_kvb='01',a=>a.node_hint.estimate={blocks:'7',sat_per_kvb:'1000'},a=>a.node_hint.estimate={blocks:'6',sat_per_kvb:'10001'},a=>a.funds_authorized=true,a=>a.fee_policy.require_estimate=true,a=>a.record.vsize='0',a=>a.checked_at_utc='1']){const wrong=structuredClone(a);mutate(wrong);assert.throws(()=>validateRefundFeeAssessment(wrong));}
});
