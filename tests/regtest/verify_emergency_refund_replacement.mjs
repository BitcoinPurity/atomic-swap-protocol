import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
assert(process.argv.length>2);
let events=0,refunds=0,keys=0,rejections=0;const reports=[];
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path));const terms=p.accept.payload.settlement;
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 for(const record of [p.old,p.replacement,p.unspent_record]) {
  assert.equal(record.body.trade_id,terms.trade_id);assert.equal(record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(record.body.leg,p.leg);
  verifyRefund(record,terms[p.leg],terms.secret_hash);refunds++;
  assert.throws(()=>verifyRefund(record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);
 }
 const r=p.replacement.body.replacement;
 assert.equal(r.previous_txid,p.old.txid);assert.equal(r.previous_fee_sat,p.old.body.fee_sat);
 assert.equal(r.min_fee_increment_sat,'100');assert.equal(r.package_fee_sat,'450');assert.equal(r.package_count,'2');
 if(p.slow_recheck) {
  assert.equal(p.slow_recheck.delay_count,3);assert(p.slow_recheck.elapsed_seconds>=33);
  assert.equal(p.slow_recheck.result.signer_calls,0);assert.equal(p.slow_recheck.result.result.status,'rejected');
  assert.equal(p.slow_recheck.result.state_preserved,true);assert.equal(p.slow_recheck.result.recovery_only,true);rejections++;
 }
 assert.equal(p.isolated_other_chain_stopped,true);
 assert.equal(p.prepared.signer_calls,1);assert.equal(p.prepared.state_preserved,true);
 assert.deepEqual(p.prepared.review,{body:p.replacement.body,context:p.replacement.context});
 assert.deepEqual(p.reimport,{recovery_only:true,pending:0});
 assert.equal(p.initial_dispatch.result.status.txid,p.old.txid);assert.equal(p.initial_dispatch.approval,null);
 assert.equal(p.unknown_observation.result.state,'observed');assert.equal(p.unknown_dispatch.result.state,'observed');
 assert.equal(p.unknown_observation.result.status.txid,p.unknown_dispatch.result.status.txid);
 assert.notEqual(p.unknown_dispatch.result.status.txid,p.old.txid);assert.notEqual(p.unknown_dispatch.result.status.txid,p.replacement.txid);
 assert.equal(p.unknown_dispatch.approval,null);
 for(const rejected of p.refusals) {
  const result=rejected.result;
  assert(result.status==='rejected'||result.status==='review_rejected'||result.result?.status==='rejected'||result.result?.status==='not_approved'||result.result?.state==='not_approved');
  if(result.state_preserved!==undefined)assert.equal(result.state_preserved,true);
  if(result.signer_calls!==undefined) {
   const called=['wrong_key','sign_tip','sign_writer','sign_package'].includes(rejected.mode);
   assert.equal(result.signer_calls,called?1:0);
  }
  rejections++;
 }
 for(const mode of ['deny','wrong_key','initial_stage','approval_tip','sign_tip','approval_writer','sign_writer','approval_package','sign_package'])
  assert(p.refusals.some(r=>r.operation==='prepare_replacement'&&r.mode===mode));
 assert.equal(p.dispatch.result.outcome.txid,p.replacement.txid);assert.equal(p.dispatch.result.outcome.state,'accepted');
 assert.equal(p.dispatch.approval.replacement.current_conflict.package_fee_sat,'450');
 assert.equal(p.repeated.approval,null);assert.equal(p.repeated.result.status.txid,p.replacement.txid);
 assert.deepEqual(p.unspent_import,{recovery_only:true,pending:0});
 assert.equal(p.unspent_reprice.signer_calls,1);assert.equal(p.unspent_reprice.state_preserved,true);
 assert.equal(p.unspent_record.body.replacement.previous_txid,p.replacement.txid);
 assert.equal(p.unspent_record.body.replacement.previous_fee_sat,p.replacement.body.fee_sat);
 assert.equal(p.unspent_record.body.replacement.rbf,'not_checked');
 assert.equal(p.evicted_dispatch.approval.replacement.current_conflict,null);assert.equal(p.evicted_dispatch.result.outcome.txid,p.unspent_record.txid);
 assert.equal(p.confirmed.result.status.txid,p.unspent_record.txid);assert.equal(p.confirmed.result.status.state,'confirmed_spend');assert.equal(p.confirmed.approval,null);
 assert.equal(p.final.recovery_only,true);assert.equal(p.final.pending,0);assert.deepEqual(p.final.records,[p.old,p.replacement,p.unspent_record]);
 assert.equal(p.authorized.exit_code,0);const a=p.authorized.result.record;
 assert.equal(a.context,digest('Purity/LocalRecoveryAuthorization/v1',a.body));
 const role=p.leg==='first'?'Initiator':'Participant';
 assert.equal(a.body.role,role);
 const maker=(terms.initiator_party==='maker')===(role==='Initiator');
 assert.equal(a.body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
 assert.equal(a.body.trade_id,terms.trade_id);assert.equal(a.body.agreement_id,p.accept.payload.agreement_id);
 assert(schnorr.verify(Buffer.from(a.key_proof.identity_signature,'hex'),Buffer.from(a.context,'hex'),Buffer.from(a.body.keys.identity_pubkey,'hex')));keys++;
 for(const leg of ['first','second']) {
  const refund=(p.leg==='first')===(leg==='first');
  assert.equal(a.body.keys[`${leg}_pubkey`],terms[leg][refund?'refund_pubkey':'redeem_pubkey']);
  assert(secp256k1.verify(Buffer.from(a.key_proof[`${leg}_signature`],'hex'),Buffer.from(a.context,'hex'),Buffer.from(a.body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));keys++;
 }
 assert.equal(p.projected.recovery_only,false);assert.deepEqual(p.projected.records,[p.old,p.replacement,p.unspent_record]);
 assert.deepEqual(p.projected.refund_attempts,[p.old,p.replacement,p.unspent_record].map((record,i)=>({agreement_id:record.body.agreement_id,leg:p.leg,
  outpoint:record.body.outpoint,txid:record.txid,raw_hex:record.raw_hex,fee_sat:record.body.fee_sat,previous_txid:i?[p.old,p.replacement][i-1].txid:null})));
 assert.equal(p.ordinary.status,'confirmed');assert.equal(p.ordinary.broadcast_calls,0);
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,refund_signatures:refunds,key_signature_checks:keys,explicit_rejections:rejections,tampered_amount_rejections:refunds}));
