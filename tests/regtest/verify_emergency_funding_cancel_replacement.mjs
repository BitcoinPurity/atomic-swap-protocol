import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyCancel,parse as parseCancel,verifySignatures as verifyCancelSignatures} from './verify_emergency_funding_cancel.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function outputs(unsigned) {
 const b=Buffer.from(unsigned,'hex');let at=4;const n=b[at++];assert(n>0&&n<253);
 for(let i=0;i<n;i++){at+=36;assert.equal(b[at++],0);at+=4;}
 const count=b[at++];assert(count>0&&count<253);const result=[];
 for(let i=0;i<count;i++){const value=b.readBigUInt64LE(at);at+=8;const size=b[at++];assert(size<253);const script=b.subarray(at,at+size).toString('hex');at+=size;result.push({value,script});}
 assert.equal(at+4,b.length);return result;
}
assert(process.argv.length>2);let events=0,cancels=0,refunds=0,rejections=0,mutations=0,tamperedAmounts=0,slow=0;
const reports=[];
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 assert.equal(p.library_replacement,true);assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept,p.records.abort]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const frozen=p.records.frozen,base=p.records.candidate,all=[base,...p.records.replacements];
 assert.equal(all.length,4);assert.equal(p.records.replacement_approvals.length,3);
 assert.equal(base.min_fee_increment_sat,'2000');
 const scripts=[];
 for(const [i,candidate] of all.entries()) {
  const unsigned=verifyCancel(candidate,frozen);cancels++;
  scripts.push(outputs(unsigned)[0].script);
  const bad=structuredClone(frozen);bad.prevouts[0].amount_sat=(BigInt(bad.prevouts[0].amount_sat)+1n).toString();
  assert.throws(()=>verifyCancelSignatures(parseCancel(candidate.raw_hex,1),bad.prevouts,'cancellation'),/BIP143 cancellation signature/);tamperedAmounts++;
  assert.equal(candidate.agreement_id,p.accept.payload.agreement_id);
  if(!i)continue;
  const previous=all[i-1],approval=p.records.replacement_approvals[i-1],b=approval.body;
  assert.deepEqual(Object.keys(approval).sort(),['body','context','txid']);assert.equal(approval.txid,candidate.txid);
  assert.equal(approval.context,digest('Purity/LocalEmergencyFundingCancelReplacement/v1',b));assert.equal(Object.keys(b).length,19);
  assert.equal(b.kind,'regtest-emergency-funding-cancel-replacement-v1');assert.equal(b.trade_id,terms.trade_id);
  assert.equal(b.agreement_id,p.accept.payload.agreement_id);assert.equal(b.leg,p.leg);assert.equal(b.funding_txid,frozen.txid);
  assert.equal(b.unsigned_tx,unsigned);assert.equal(b.other_chain_checked,false);assert.equal(b.new_trades_allowed,false);
  assert.equal(candidate.previous_txid,previous.txid);
  assert.deepEqual(b.replacement,{previous_txid:previous.txid,previous_fee_sat:previous.fee_sat,previous_min_fee_increment_sat:previous.min_fee_increment_sat});
  for(const field of ['fee_sat','max_fee_sat','min_fee_increment_sat'])assert.equal(b[field],candidate[field]);
  const increment=BigInt(previous.min_fee_increment_sat)>BigInt(b.min_fee_increment_sat)?BigInt(previous.min_fee_increment_sat):BigInt(b.min_fee_increment_sat);
  assert(BigInt(b.fee_sat)>=BigInt(previous.fee_sat)+increment);
  assert.equal(b.cancel_request.abort_event_id,p.records.abort.event_id);assert.equal(b.cancel_request.agreement_id,b.agreement_id);
  assert.equal(b.cancel_request.funding_txid,frozen.txid);assert.equal(b.cancel_request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
  assert(BigInt(b.cancel_request.requested_at_utc)>=BigInt(p.records.abort.created_at));assert(BigInt(b.cancel_request.requested_at_utc)<=BigInt(b.reviewed_at_utc));
  assert.equal(b.chain.tip.chain_profile,terms[p.leg].chain_profile);
  assert.deepEqual(b.chain.inputs,frozen.prevouts.map(v=>({outpoint:`${v.txid}:${v.vout}`,amount_sat:v.amount_sat,script_pubkey:v.script_pubkey,confirmed_unspent:true})));
  if(i<3){assert.equal(b.chain.status.state,'cancel_mempool');assert.equal(b.chain.status.txid,base.txid);assert.equal(b.chain.rbf,'always');assert.equal(b.chain.package.txid,base.txid);assert.equal(b.chain.package.count,'2');assert(BigInt(b.fee_sat)>=BigInt(b.chain.package.fee_sat)+increment);}
  else {assert.deepEqual(b.chain.status,{state:'unspent'});assert.equal(b.chain.rbf,'not_required');assert.equal(b.chain.package,null);}
  const stage=p[['prepared','older','unspent'][i-1]];
  assert.deepEqual(stage.review,{body:b,context:approval.context});assert.equal(stage.txid,candidate.txid);assert.equal(stage.signer_calls,1);assert.equal(stage.status,'staged');
  const dispatch=p[['dispatched','older_sent','final_sent'][i-1]];
  assert.deepEqual(dispatch.result.outcome,{state:'accepted',txid:candidate.txid});assert.equal(dispatch.approval.kind,'regtest-emergency-funding-cancel-replacement-dispatch-v1');
  assert.deepEqual(dispatch.approval.replacement,b.replacement);assert.equal(dispatch.approval.return_script,scripts[0]);
  assert(BigInt(dispatch.approval.min_fee_increment_sat)>=increment);assert.equal(dispatch.approval.txid,candidate.txid);
  assert.equal(dispatch.state_preserved,true);assert.equal(dispatch.pending,0);assert.equal(dispatch.recovery_only,true);
 }
 assert(scripts.every(s=>s===scripts[0]));
 if(p.legacy_initial){assert.equal(p.first.approval,null);assert.deepEqual(p.initial,{ordinary_import:true});}
 else {assert.equal(p.first.approval.context,digest('Purity/LocalEmergencyFundingCancel/v1',p.first.approval.body));assert.equal(p.first.approval.body.unsigned_tx,verifyCancel(base,frozen));}
 assert.deepEqual(p.saved.candidate,base);assert.deepEqual(p.saved.frozen,frozen);assert.deepEqual(p.records.approval,p.first.approval);
 assert.deepEqual(p.saved.replacement_approvals,p.records.replacement_approvals.slice(0,1));assert.deepEqual(p.final,p.records);
 assert.equal(p.records.recovery_only,true);assert.equal(p.records.pending,0);
 for(const key of ['imported','final_import'])assert.deepEqual(p[key],{recovery_only:true,pending:0});
 assert.equal(p.no_termination.status,'review_rejected');assert.equal(p.no_termination.signer_calls,0);rejections++;
 assert.equal(p.mutations.length,20);for(const m of p.mutations){assert.deepEqual(m,{rejected:true,state_preserved:true});mutations++;}
 assert.deepEqual(p.forged_restore,{rejected:true,target_empty:true,pending:0,source_preserved:true});rejections++;
 assert.deepEqual(p.old_dispatch.result,{state:'rejected'});assert.equal(p.old_dispatch.approval,null);rejections++;
 for(const r of p.rejections){const v=r.result;assert(v.status==='review_rejected'||v.status==='rejected'||v.status==='not_approved'||['rejected','not_approved'].includes(v.result?.state));if(v.state_preserved!==undefined)assert.equal(v.state_preserved,true);rejections++;}
 if(p.slow_recheck){assert(p.slow_recheck.elapsed_seconds>=33);assert.equal(p.slow_recheck.delay_count,3);assert.equal(p.slow_recheck.result.signer_calls,0);assert.equal(p.slow_recheck.result.status,'rejected');slow++;rejections++;}
 for(const [key,state] of [['unknown_observation','unknown_spend'],['inherited_budget','cancel_mempool'],['repeated','cancel_mempool'],['confirmed','cancel_confirmed'],['late_funding','funding_confirmed']]){assert.equal(p[key].approval,null);assert.equal(p[key].result.status.status.state,state);assert.equal(p[key].state_preserved,true);}
 assert.equal(p.inherited_budget.result.status.package.fee_sat,'8000');assert.equal(p.inherited_budget.result.status.status.txid,base.txid);rejections++;
 assert.equal(p.late_funding.result.status.status.txid,frozen.txid);
 const [parent,vout]=p.refund_record.body.outpoint.split(':');assert.equal(parent,frozen.txid);
 const bytes=Buffer.from(frozen.raw_hex,'hex');let at=6;const inputs=bytes[at++];for(let i=0;i<inputs;i++){at+=36;assert.equal(bytes[at++],0);at+=4;}
 assert.equal(bytes[at++],2);const funded=[];for(let i=0;i<2;i++){const value=bytes.readBigUInt64LE(at);at+=8;const size=bytes[at++];funded.push({value,script:bytes.subarray(at,at+size).toString('hex')});at+=size;}
 assert.equal(funded[Number(vout)].value,BigInt(terms[p.leg].amount));assert.equal(funded[Number(vout)].script,`0020${sha(htlcScript(terms[p.leg],terms.secret_hash)).toString('hex')}`);
 assert.equal(p.refund_record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(p.refund_record.body.leg,p.leg);
 verifyRefund(p.refund_record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.refund_record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);tamperedAmounts++;
 assert.equal(p.refund_confirmed.result.status.state,'confirmed_spend');assert.equal(p.refund_confirmed.result.status.refund,true);
 reports.push({path,leg:p.leg,reverse:p.reverse,legacy_initial:p.legacy_initial,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,cancellation_transactions:cancels,refund_transactions:refunds,explicit_rejections:rejections,tampered_review_rejections:mutations,tampered_amount_rejections:tamperedAmounts,approval_timeouts:slow}));
