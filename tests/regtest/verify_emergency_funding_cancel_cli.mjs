import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyCancel,verifyElectrumCancelChain} from './verify_emergency_funding_cancel.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
assert(process.argv.length>2);
const reports=[];let events=0,cancels=0,refunds=0,rejections=0,tampered=0,timeouts=0;
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 const electrum=p.source==='electrum';
 assert.equal(p.user_cancel_cli,true);
 if(electrum)assert.equal(p.peer_electrum_requests_after_isolation,0);
 else assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept,p.saved.abort]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const candidate=p.saved.candidate,approval=p.saved.approval,b=approval.body;
 assert.equal(verifyCancel(candidate,p.saved.frozen),b.unsigned_tx);cancels++;
 const bad=structuredClone(p.saved.frozen);bad.prevouts[0].amount_sat=(BigInt(bad.prevouts[0].amount_sat)+1n).toString();
 assert.throws(()=>verifyCancel(candidate,bad),/BIP143/);tampered++;
 assert.equal(approval.context,digest('Purity/LocalEmergencyFundingCancel/v1',b));
 assert.equal(Object.keys(b).length,18);assert.equal(b.trade_id,terms.trade_id);assert.equal(b.leg,p.leg);
 assert.equal(b.agreement_id,p.accept.payload.agreement_id);assert.equal(b.funding_txid,p.saved.frozen.txid);
 assert.equal(b.other_chain_checked,false);assert.equal(b.new_trades_allowed,false);
 assert.equal(b.cancel_request.abort_event_id,p.saved.abort.event_id);
 assert.equal(b.cancel_request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
 if(electrum)verifyElectrumCancelChain(b.chain,p.saved.frozen);
 else {
  assert.equal(b.chain.rbf,'always');assert.equal(b.chain.status.state,'funding_mempool');assert.equal(b.chain.package.count,'2');
  assert(BigInt(b.fee_sat)>=BigInt(b.chain.package.fee_sat)+BigInt(b.min_fee_increment_sat));
 }
 assert.equal(p.prepared.exit_code,0);assert.equal(p.prepared.result.status,'staged');assert.equal(p.prepared.result.txid,candidate.txid);
 assert.deepEqual(p.prepared.review.review,b);assert.equal(p.prepared.review.context,approval.context);
 assert.equal(p.saved.pending,0);assert.equal(p.saved.recovery_only,true);
 assert.equal(p.review_only.status,'review_only');assert.equal(p.review_only.reusable_after_restart,false);
 const nonceSet=new Set();
 function validatePrompt(prompt,isDispatch) {
  assert.equal(prompt.status,'awaiting_approval');assert.equal(prompt.approval_timeout_seconds,30);
  if(!isDispatch) {assert.equal(prompt.context,digest('Purity/LocalEmergencyFundingCancel/v1',prompt.review));return;}
  const r=prompt.review;assert.deepEqual(Object.keys(r).sort(),['operation','approval_nonce','max_fee_sat','min_fee_increment_sat','candidate'].sort());
  assert.equal(r.operation,'emergency_funding_cancel_dispatch');assert.equal(r.max_fee_sat,'10000');assert.equal(r.min_fee_increment_sat,'1000');
  assert.match(r.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonceSet.has(r.approval_nonce));nonceSet.add(r.approval_nonce);
  assert.equal(prompt.context,digest('Purity/LocalEmergencyFundingCancelDispatch/v1',r));assert.notEqual(prompt.context,approval.context);
  assert.equal(JSON.stringify(r).includes(candidate.raw_hex),false);
 }
 for(const r of p.refusals){assert.equal(r.exit_code,1);assert.match(r.diagnostic,/local recovery rejected at stage=/);rejections++;}
 assert(p.refusals.some(r=>r.mode==='no_termination'));assert(p.refusals.some(r=>r.mode==='late_funding'));
 if(electrum)assert(p.refusals.some(r=>r.mode==='funding_visible'));
 const fundingChange=electrum?'approval_funding':'approval_package';
 for(const [list,dispatch] of [[p.prepare_rejections,false],[p.dispatch_rejections,true]]) {
  for(const r of list) {
   validatePrompt(r.review,dispatch);
   const errorModes=['wrong_key','approval_tip','approval_writer',fundingChange];
   assert.equal(r.exit_code,errorModes.includes(r.mode)?1:0);
   if(r.result) {
    assert.equal(r.result.status,dispatch?'emergency_funding_cancel_observed':'not_approved');
    if(dispatch)assert.equal(r.result.dispatch.state,'not_approved');
   }
   assert.equal(r.observed.recovery_only,true);assert.equal(r.observed.pending_count,0);rejections++;
   if(r.mode==='timeout')timeouts++;
  }
  for(const mode of ['deny','wrong_context','eof','stale_context','approval_tip','approval_writer',fundingChange])assert(list.some(r=>r.mode===mode));
 }
 for(const r of p.imports) {assert.equal(r.encrypted_package,true);assert.equal(r.imported.recovery_only,true);assert.equal(r.imported.pending_count,0);assert.equal(r.imported.emergency_funding_cancel_staged,true);}
 assert.equal(p.imports.length,2);validatePrompt(p.sent.review,true);assert.equal(p.sent.exit_code,0);
 assert.deepEqual(p.sent.result.dispatch.outcome,{state:'accepted',txid:candidate.txid});
 for(const [key,state] of [['repeated','cancel_mempool'],['confirmed','cancel_confirmed'],['late_funding','funding_confirmed']]) {
  assert.equal(p[key].dispatch.state,'observed');assert.equal(p[key].dispatch.status.status.state,state);
  assert.equal(p[key].recovery_only,true);assert.equal(p[key].pending_count,0);
 }
 assert.equal(p.late_funding.dispatch.status.status.txid,p.saved.frozen.txid);
 verifyRefund(p.refund_record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.refund_record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143/);tampered++;
 assert.equal(p.refund_confirmed.result.status.state,'confirmed_spend');assert.equal(p.refund_confirmed.result.status.refund,true);
 if(p.leg==='second'&&p.reverse)assert.equal(p.signing_key_count,2);
 if(electrum||(p.leg==='second'&&p.reverse)) {
  assert.equal(p.unknown_observation.state_preserved,true);
  const u=p.unknown_observation;assert.equal(u.result.dispatch.state,'observed');
  assert.deepEqual(u.result.dispatch.status.status,{state:'unknown_spend',txid:u.txid});
  assert.equal(u.result.recovery_only,true);assert.equal(u.result.pending_count,0);
 }
 assert.deepEqual(p.final,p.saved);
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,cancellation_transactions:cancels,refund_transactions:refunds,explicit_rejections:rejections,tampered_amount_rejections:tampered,approval_timeouts:timeouts}));
