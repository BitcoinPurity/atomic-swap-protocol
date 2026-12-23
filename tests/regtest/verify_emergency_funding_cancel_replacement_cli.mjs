import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyCancel,parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
assert(process.argv.length>2);let events=0,cancels=0,refunds=0,rejections=0,tampered=0,timeouts=0;
const reports=[];
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 assert.equal(p.user_cancel_replacement_cli,true);assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept,p.records.abort]) {
  const {event_id,signature,...body}=event;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const original=p.records.frozen,all=[p.records.candidate,...p.records.replacements],approvals=p.records.replacement_approvals;
 assert.equal(all.length,4);assert.equal(approvals.length,3);assert.equal(all[0].min_fee_increment_sat,'2000');
 const nonceSet=new Set();
 function prompt(v,dispatch,initial=false) {
  assert.equal(v.status,'awaiting_approval');assert.equal(v.approval_timeout_seconds,30);
  if(!dispatch){assert.equal(v.context,digest(`Purity/LocalEmergencyFundingCancel${initial?'':'Replacement'}/v1`,v.review));return;}
  const r=v.review;assert.deepEqual(Object.keys(r).sort(),['operation','approval_nonce','max_fee_sat','min_fee_increment_sat','candidate'].sort());
  assert.equal(r.operation,`emergency_funding_cancel_${initial?'':'replacement_'}dispatch`);assert.equal(r.max_fee_sat,'20000');assert.equal(r.min_fee_increment_sat,'1000');
  assert.match(r.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonceSet.has(r.approval_nonce));nonceSet.add(r.approval_nonce);
  assert.equal(v.context,digest(`Purity/LocalEmergencyFundingCancel${initial?'':'Replacement'}Dispatch/v1`,r));
  assert(!JSON.stringify(r).includes('raw_hex'));assert(!JSON.stringify(r).includes('secret_hash'));assert(!JSON.stringify(r).includes('secret"'));
  assert(!all.some(c=>JSON.stringify(r).includes(c.raw_hex)));
 }
 prompt(p.initial_sent.review,true,true);assert.equal(p.initial_sent.result.dispatch.outcome.txid,all[0].txid);
 if(p.legacy_initial){assert.deepEqual(p.initial,{ordinary_import:true});assert.equal(p.first.approval,null);}
 else {prompt(p.initial.review,false,true);assert.equal(p.first.approval.context,p.initial.review.context);assert.deepEqual(p.first.approval.body,p.initial.review.review);}
 const scripts=[];
 for(const [i,candidate] of all.entries()) {
  const unsigned=verifyCancel(candidate,original),tx=parse(candidate.raw_hex,1);scripts.push(tx.outputs[0].script.toString('hex'));cancels++;
  const bad=structuredClone(original.prevouts);bad[0].amount_sat=(BigInt(bad[0].amount_sat)+1n).toString();
  assert.throws(()=>verifySignatures(tx,bad,'cancellation'),/BIP143 cancellation signature/);tampered++;
  assert.equal(candidate.agreement_id,p.accept.payload.agreement_id);
  if(!i)continue;
  const previous=all[i-1],approval=approvals[i-1],b=approval.body,stage=p[['prepared','older','unspent'][i-1]],sent=p[['sent','older_sent','final_sent'][i-1]];
  assert.deepEqual(Object.keys(approval).sort(),['body','context','txid']);assert.equal(approval.txid,candidate.txid);assert.equal(Object.keys(b).length,19);
  assert.equal(approval.context,digest('Purity/LocalEmergencyFundingCancelReplacement/v1',b));assert.equal(b.kind,'regtest-emergency-funding-cancel-replacement-v1');
  assert.equal(b.trade_id,terms.trade_id);assert.equal(b.agreement_id,p.accept.payload.agreement_id);assert.equal(b.leg,p.leg);assert.equal(b.funding_txid,original.txid);
  assert.equal(b.unsigned_tx,unsigned);assert.equal(b.other_chain_checked,false);assert.equal(b.new_trades_allowed,false);assert.equal(candidate.previous_txid,previous.txid);
  assert.deepEqual(b.replacement,{previous_txid:previous.txid,previous_fee_sat:previous.fee_sat,previous_min_fee_increment_sat:previous.min_fee_increment_sat});
  for(const f of ['fee_sat','max_fee_sat','min_fee_increment_sat'])assert.equal(b[f],candidate[f]);
  const minimum=BigInt(previous.min_fee_increment_sat)>BigInt(candidate.min_fee_increment_sat)?BigInt(previous.min_fee_increment_sat):BigInt(candidate.min_fee_increment_sat);
  assert(BigInt(candidate.fee_sat)>=BigInt(previous.fee_sat)+minimum);assert.equal(b.chain.tip.chain_profile,terms[p.leg].chain_profile);
  assert.equal(b.cancel_request.abort_event_id,p.records.abort.event_id);assert.equal(b.cancel_request.agreement_id,b.agreement_id);assert.equal(b.cancel_request.funding_txid,original.txid);
  assert.equal(b.cancel_request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
  assert(BigInt(b.cancel_request.requested_at_utc)>=BigInt(p.records.abort.created_at));assert(BigInt(b.cancel_request.requested_at_utc)<=BigInt(b.reviewed_at_utc));
  assert.deepEqual(b.chain.inputs,original.prevouts.map(v=>({outpoint:`${v.txid}:${v.vout}`,amount_sat:v.amount_sat,script_pubkey:v.script_pubkey,confirmed_unspent:true})));
  if(i<3){assert.equal(b.chain.status.state,'cancel_mempool');assert.equal(b.chain.status.txid,all[0].txid);assert.equal(b.chain.rbf,'always');assert.equal(b.chain.package.txid,all[0].txid);assert.equal(b.chain.package.count,'2');assert(BigInt(b.fee_sat)>=BigInt(b.chain.package.fee_sat)+minimum);}
  else {assert.deepEqual(b.chain.status,{state:'unspent'});assert.equal(b.chain.package,null);assert.equal(b.chain.rbf,'not_required');}
  prompt(stage.review,false);assert.deepEqual(stage.review.review,b);assert.equal(stage.review.context,approval.context);assert.equal(stage.result.txid,candidate.txid);
  assert.equal(stage.result.status,'staged');assert.equal(stage.result.emergency_funding_cancel_replacement_count,i);assert.equal(stage.result.pending_count,0);assert.equal(stage.result.recovery_only,true);
  prompt(sent.review,true);const publicReview=sent.review.review.candidate;
  assert.equal(publicReview.kind,'regtest-emergency-funding-cancel-replacement-dispatch-v1');assert.equal(publicReview.txid,candidate.txid);assert.equal(publicReview.return_script,scripts[0]);
  assert.deepEqual(publicReview.replacement,b.replacement);assert(BigInt(publicReview.min_fee_increment_sat)>=minimum);
  assert.deepEqual(sent.result.dispatch.outcome,{state:'accepted',txid:candidate.txid});assert.equal(sent.result.recovery_only,true);assert.equal(sent.result.pending_count,0);
 }
 assert(scripts.every(s=>s===scripts[0]));assert.deepEqual(p.first.candidate,all[0]);assert.deepEqual(p.records.approval,p.first.approval);assert.deepEqual(p.records.frozen,p.first.frozen);assert.deepEqual(p.final,p.records);
 assert.equal(p.review_only.status,'review_only');assert.equal(p.review_only.reusable_after_restart,false);assert.equal(p.review_only.context,digest('Purity/LocalEmergencyFundingCancelReplacement/v1',p.review_only.review));
 for(const r of p.refusals){assert.equal(r.exit_code,1);assert.match(r.diagnostic,/local recovery rejected at stage=/);rejections++;}
 assert(p.refusals.some(r=>r.mode==='old_initial_dispatch'));assert(p.refusals.some(r=>r.mode==='late_funding'));
 for(const [list,dispatch] of [[p.prepare_rejections,false],[p.dispatch_rejections,true]]) {
  for(const r of list){prompt(r.review,dispatch);assert.equal(r.exit_code,['wrong_key','approval_tip','approval_writer','approval_package'].includes(r.mode)?1:0);
   assert.equal(r.observed.recovery_only,true);assert.equal(r.observed.pending_count,0);if(r.result){assert.equal(r.result.status,dispatch?'emergency_funding_cancel_observed':'not_approved');if(dispatch)assert.equal(r.result.dispatch.state,'not_approved');}rejections++;if(r.mode==='timeout')timeouts++;}
  for(const mode of ['deny','wrong_context','eof','stale_context','approval_tip','approval_writer','approval_package'])assert(list.some(r=>r.mode===mode));
 }
 assert(p.dispatch_rejections.some(r=>r.mode==='initial_dispatch_context'));assert(p.dispatch_rejections.some(r=>r.mode==='preparation_context'));
 if(!p.legacy_initial)assert(p.prepare_rejections.some(r=>r.mode==='initial_prepare_context'));
 assert.equal(p.imports.length,2);for(const [i,r] of p.imports.entries()){assert.equal(r.encrypted_package,true);assert.equal(r.imported.recovery_only,true);assert.equal(r.imported.pending_count,0);assert.equal(r.imported.emergency_funding_cancel_replacement_count,i===0?1:3);}
 const budget=p.inherited_budget;assert.equal(budget.dispatch.state,'observed');assert.equal(budget.dispatch.status.status.state,'cancel_mempool');assert.equal(budget.dispatch.status.package.fee_sat,'8000');rejections++;
 for(const [key,state] of [['repeated','cancel_mempool'],['confirmed','cancel_confirmed'],['late_funding','funding_confirmed']]){assert.equal(p[key].dispatch.state,'observed');assert.equal(p[key].dispatch.status.status.state,state);assert.equal(p[key].pending_count,0);assert.equal(p[key].recovery_only,true);}
 assert.equal(p.late_funding.dispatch.status.status.txid,original.txid);
 const [parent,vout]=p.refund_record.body.outpoint.split(':');assert.equal(parent,original.txid);const funding=parse(original.raw_hex,2).outputs[Number(vout)];
 assert.equal(funding.value.readBigUInt64LE(),BigInt(terms[p.leg].amount));assert.equal(funding.script.toString('hex'),`0020${sha(htlcScript(terms[p.leg],terms.secret_hash)).toString('hex')}`);
 assert.equal(p.refund_record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(p.refund_record.body.leg,p.leg);verifyRefund(p.refund_record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.refund_record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);tampered++;
 assert.equal(p.refund_confirmed.result.status.state,'confirmed_spend');assert.equal(p.refund_confirmed.result.status.refund,true);
 if(p.leg==='second'&&p.reverse){assert.equal(p.signing_key_count,2);assert.equal(p.unknown_observation.state_preserved,true);assert.deepEqual(p.unknown_observation.result.dispatch.status.status,{state:'unknown_spend',txid:p.unknown_observation.txid});assert.equal(p.unknown_observation.result.pending_count,0);assert.equal(p.unknown_observation.result.recovery_only,true);}
 reports.push({path,leg:p.leg,reverse:p.reverse,legacy_initial:p.legacy_initial,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,cancellation_transactions:cancels,refund_transactions:refunds,explicit_rejections:rejections,tampered_amount_rejections:tampered,approval_timeouts:timeouts}));
