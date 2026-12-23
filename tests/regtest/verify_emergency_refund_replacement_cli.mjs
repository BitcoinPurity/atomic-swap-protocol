import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const isolated=s=>{assert.equal(s.recovery_only,true);assert.equal(s.pending_count,0);};
let events=0,refunds=0,rejections=0,timeouts=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path));const terms=p.accept.payload.settlement;
 assert.equal(p.user_replacement_cli,true);assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.records.length,3);
 for(const [i,record] of p.records.entries()) {
  assert.equal(record.body.trade_id,terms.trade_id);assert.equal(record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(record.body.leg,p.leg);
  assert.equal(record.body.fee_sat,['300','800','900'][i]);
  verifyRefund(record,terms[p.leg],terms.secret_hash);refunds++;
  assert.throws(()=>verifyRefund(record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);
  if(i) { assert.equal(record.body.replacement.previous_txid,p.records[i-1].txid);assert.equal(record.body.replacement.previous_fee_sat,p.records[i-1].body.fee_sat); }
 }
 assert.equal(p.records[1].body.replacement.package_count,'2');assert.equal(p.records[1].body.replacement.package_fee_sat,'450');
 assert.equal(p.records[2].body.replacement.rbf,'not_checked');
 const initial=p.first_sent.review.review;
 assert.equal(initial.operation,'emergency_refund_dispatch');assert.equal(initial.max_fee_sat,'1000');
 assert.match(initial.approval_nonce,/^[0-9a-f]{64}$/);assert.equal(Object.keys(initial).length,4);
 assert.equal(p.first_sent.review.context,digest('Purity/LocalEmergencyDispatch/v1',initial));
 assert.equal(initial.candidate.txid,p.records[0].txid);assert.equal(initial.candidate.candidate_context,p.records[0].context);
 const expected=['immature','initial_cannot_replace','zero_minimum','fractional_minimum','over_cap','insufficient_increment','descendant_budget',
  'dispatch_cap','dispatch_increment','evicted_initial_dispatch','evicted_initial_prepare','evicted_dispatch_increment','unspent_initial_dispatch','unspent_dispatch_increment'];
 if(terms[p.leg].chain_profile===terms.context.base_chain_profile)expected.splice(7,0,'rbf_not_reliable');
 // Bitcoin Purity chain identity is committed by the base asset's chain in this v1 market.
 assert.deepEqual(p.refusals.map(r=>r.mode),expected);
 for(const r of p.refusals){assert.equal(r.exit_code,1);rejections++;}
 assert.equal(p.review_only.context,digest('Purity/LocalEmergencyRefundReplacement/v1',p.review_only.review));
 assert.equal(p.review_only.reusable_after_restart,false);
 const modes=['deny','wrong_context','eof','stale_review','wrong_key','approval_tip','approval_writer','approval_package'];
 if(p.leg==='first'&&!p.reverse)modes.push('timeout');
 assert.deepEqual(p.prepare_rejections.map(r=>r.mode),modes);
 for(const r of p.prepare_rejections) {
  isolated(r.observed);assert.equal(r.observed.emergency_refund_count,1);
  assert.equal(r.review.context,digest('Purity/LocalEmergencyRefundReplacement/v1',r.review.review));
  assert.equal(r.exit_code,['wrong_key','approval_tip','approval_writer','approval_package'].includes(r.mode)?1:0);
  if(r.exit_code===0)assert.equal(r.result.status,'not_approved');
  if(r.mode==='stale_review')assert.notEqual(r.review.context,p.review_only.context);
  if(r.mode==='timeout')timeouts++;
  rejections++;
 }
 for(const [result,record] of [[p.initial,p.records[0]],[p.prepared,p.records[1]],[p.reprice,p.records[2]]]) {
  assert.equal(result.exit_code,0);assert.equal(result.result.status,'staged');isolated(result.result);
  assert.equal(result.result.txid,record.txid);assert.deepEqual(result.review.review,record.body);assert.equal(result.review.context,record.context);
 }
 assert.equal(p.imports.length,2);
 for(const [i,result] of p.imports.entries()){isolated(result.imported);assert.equal(result.imported.emergency_refund_count,i+2);}
 assert.deepEqual(p.dispatch_rejections.map(r=>r.mode),['deny','wrong_context','eof','initial_context','stale_context','approval_tip','approval_writer','approval_package']);
 const contexts=new Set();
 for(const r of [...p.dispatch_rejections,p.sent,p.evicted_dispatch]) {
  const v=r.review.review;assert.equal(v.operation,'emergency_refund_replacement_dispatch');
  assert.match(v.approval_nonce,/^[0-9a-f]{64}$/);assert.equal(v.max_fee_sat,'1000');assert.equal(v.min_fee_increment_sat,'100');
  assert.equal(r.review.context,digest('Purity/LocalEmergencyRefundReplacementDispatch/v1',v));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  const record=r===p.evicted_dispatch?p.records[2]:p.records[1];
  assert.equal(v.candidate.txid,record.txid);assert.equal(v.candidate.candidate_context,record.context);
  assert.equal(v.candidate.other_chain_checked,false);assert.equal(v.candidate.new_trades_allowed,false);
  if(r.mode){isolated(r.observed);assert.equal(r.exit_code,['approval_tip','approval_writer','approval_package'].includes(r.mode)?1:0);
   if(r.exit_code===0)assert.equal(r.result.dispatch.state,'not_approved');rejections++;}
 }
 assert.equal(p.sent.review.review.candidate.replacement.current_conflict.package_fee_sat,'450');
 assert.equal(p.evicted_dispatch.review.review.candidate.replacement.current_conflict,null);
 assert.deepEqual(p.sent.result.dispatch.outcome,{state:'accepted',txid:p.records[1].txid});
 assert.deepEqual(p.evicted_dispatch.result.dispatch.outcome,{state:'accepted',txid:p.records[2].txid});
 assert.equal(p.repeated.dispatch.state,'observed');assert.equal(p.repeated.dispatch.status.txid,p.records[1].txid);
 assert.equal(p.initial_observation.dispatch.state,'observed');assert.equal(p.initial_observation.dispatch.status.txid,p.records[0].txid);
 assert.equal(p.confirmed.dispatch.state,'observed');assert.equal(p.confirmed.dispatch.status.state,'confirmed_spend');
 assert.equal(p.confirmed.dispatch.status.txid,p.records[2].txid);assert.equal(p.confirmed.dispatch.status.refund,true);
 isolated(p.final);assert.equal(p.final.emergency_refund_count,3);
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,refund_signatures:refunds,tampered_amount_rejections:refunds,explicit_rejections:rejections,approval_timeouts:timeouts}));
