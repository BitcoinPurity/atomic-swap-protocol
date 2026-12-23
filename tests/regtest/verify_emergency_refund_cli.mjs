import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,value)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(value))])).toString('hex');};
const isolated=s=>{assert.equal(s.recovery_only,true);assert.equal(s.pending_count,0);};
let signatures=0,refunds=0,rejections=0,timeouts=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path));const terms=p.accept.payload.settlement;
 assert.equal(p.user_cli,true);assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(p.record.body.trade_id,terms.trade_id);assert.equal(p.record.body.leg,p.leg);
 verifyRefund(p.record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);
 assert.equal(p.immature.exit_code,1);assert.equal(p.fee_rejections.length,2);for(const r of p.fee_rejections)assert.equal(r.exit_code,1);
 assert.equal(p.dispatch_fee_rejection.exit_code,1);rejections+=4;
 assert.equal(p.review_only.context,digest('Purity/LocalEmergencyRefund/v1',p.review_only.review));
 const modes=['deny','wrong_context','eof','stale_review','wrong_key','approval_tip','approval_writer'];
 if(p.leg==='first'&&!p.reverse)modes.push('timeout');
 assert.deepEqual(p.prepare_rejections.map(r=>r.mode),modes);
 for(const r of p.prepare_rejections) {
  isolated(r.observed);assert.equal(r.observed.emergency_refund_count,0);
  assert.equal(r.review.context,digest('Purity/LocalEmergencyRefund/v1',r.review.review));
  assert.equal(r.exit_code,['wrong_key','approval_tip','approval_writer'].includes(r.mode)?1:0);
  if(r.exit_code===0)assert.equal(r.result.status,'not_approved');
  if(r.mode==='stale_review')assert.notEqual(r.review.context,p.review_only.context);
  if(r.mode==='timeout')timeouts++;
  rejections++;
 }
 assert.equal(p.prepared.exit_code,0);assert.equal(p.prepared.result.status,'staged');isolated(p.prepared.result);
 assert.equal(p.prepared.result.txid,p.record.txid);assert.deepEqual(p.prepared.review.review,p.record.body);assert.equal(p.prepared.review.context,p.record.context);
 isolated(p.imported);assert.equal(p.imported.emergency_refund_count,1);
 assert.deepEqual(p.dispatch_rejections.map(r=>r.mode),['deny','wrong_context','eof','stale_context','approval_tip','approval_writer']);
 const contexts=new Set();
 for(const r of [...p.dispatch_rejections,p.sent]) {
  const review=r.review.review;assert.equal(review.operation,'emergency_refund_dispatch');
  assert.match(review.approval_nonce,/^[0-9a-f]{64}$/);assert.equal(review.max_fee_sat,'1000');
  assert.equal(r.review.context,digest('Purity/LocalEmergencyDispatch/v1',review));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  assert.equal(review.candidate.txid,p.record.txid);assert.equal(review.candidate.candidate_context,p.record.context);
  assert.equal(review.candidate.other_chain_checked,false);assert.equal(review.candidate.new_trades_allowed,false);
  if(r.mode) {
   isolated(r.observed);assert.equal(r.observed.emergency_refund_count,1);
   assert.equal(r.exit_code,['approval_tip','approval_writer'].includes(r.mode)?1:0);
   if(r.exit_code===0)assert.equal(r.result.dispatch.state,'not_approved');
   rejections++;
  }
 }
 assert.equal(p.sent.exit_code,0);assert.deepEqual(p.sent.result.dispatch.outcome,{state:'accepted',txid:p.record.txid});
 for(const [name,state] of [['mempool','mempool_spend'],['confirmed','confirmed_spend']]) {
  isolated(p[name]);assert.equal(p[name].dispatch.state,'observed');
  assert.equal(p[name].dispatch.status.state,state);assert.equal(p[name].dispatch.status.txid,p.record.txid);
 }
 assert.equal(p.confirmed.dispatch.status.refund,true);assert(p.confirmed.dispatch.status.confirmations>=1);
 isolated(p.final);assert.equal(p.final.emergency_refund_count,1);
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:signatures,refund_signatures:refunds,tampered_amount_rejections:refunds,explicit_rejections:rejections,approval_timeouts:timeouts}));
