import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';

const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,value)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(value))])).toString('hex');};
let signatures=0,rejections=0;const reports=[];
assert(process.argv.length>2,'provide CLI recovery reports');
for(const path of process.argv.slice(2)) {
 const report=JSON.parse(readFileSync(path));const terms=report.accept.payload.settlement;
 const entries=report.settlement.cli_recovery_authorizations;assert.equal(entries.length,2);
 for(const entry of entries) {
  assert.equal(entry.encrypted_package,true);assert.equal(entry.restored.recovery_only,true);
  assert.equal(entry.restored.pending_count,0);
  assert.deepEqual(entry.rejected.map(x=>x.mode),['deny','wrong_context','eof','wrong_key','writer_changed_before_authorization','tip_changed_during_approval']);
  for(const attempt of entry.rejected) {
   assert.equal(attempt.observed.recovery_only,true);assert.equal(attempt.observed.pending_count,0);
   assert.equal(attempt.observed.authorization_count,0);
   const denied=['deny','wrong_context','eof'].includes(attempt.mode);
   assert.equal(attempt.exit_code,denied?0:1);
   if(denied)assert.equal(attempt.result.status,'not_approved');else assert.equal(attempt.result,null);
   rejections++;
  }
  const {review,result,exit_code}=entry.authorized;
  assert.equal(exit_code,0);assert.equal(result.status,'authorized');assert.equal(result.recovery_only,false);
  assert.equal(result.authorization_count,1);const {body,context,key_proof:proof}=result.record;
  assert.deepEqual(review.review,body);assert.equal(review.context,context);assert.equal(result.context,context);
  assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));
  assert.equal(body.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(body.trade_id,report.trade_id);
  assert.equal(BigInt(body.journal_revision)+1n,BigInt(result.revision));assert.match(body.writer_epoch,/^[1-9][0-9]*$/);
  assert.equal(body.new_trades_allowed,false);assert.deepEqual(body.deadlines_utc,terms.deadlines);
  const initiator=entry.party===report.settlement.creator_index;const maker=(terms.initiator_party==='maker')===initiator;
  assert.equal(body.role,initiator?'Initiator':'Participant');
  assert.equal(body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
  assert.equal(body.keys.first_pubkey,terms.first[initiator?'refund_pubkey':'redeem_pubkey']);
  assert.equal(body.keys.second_pubkey,terms.second[initiator?'redeem_pubkey':'refund_pubkey']);
  const message=Buffer.from(context,'hex');
  assert(schnorr.verify(Buffer.from(proof.identity_signature,'hex'),message,Buffer.from(body.keys.identity_pubkey,'hex')));signatures++;
  for(const leg of ['first','second']) {
   assert(secp256k1.verify(Buffer.from(proof[`${leg}_signature`],'hex'),message,Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));signatures++;
  }
  assert.equal(result.pending_count,body.chains.flatMap(x=>x.transactions).length);
  for(const [index,leg] of ['first','second'].entries()) {
   const view=body.chains[index];assert.equal(view.tip.chain_profile,terms[leg].chain_profile);
   assert.equal(view.funding.status.state,'unspent');assert(BigInt(view.funding.funding_confirmations)>=1n);
   assert.equal(view.refund_mature,BigInt(view.tip.mtp)>BigInt(terms[leg].refund_locktime));
  }
 }
 assert(report.settlement.confirmed[report.settlement.creator_index].second_redeem_confirmation);
 assert(report.settlement.confirmed[1-report.settlement.creator_index].first_redeem_confirmation);
 reports.push({path,restored_parties:entries.length,assertions:'passed'});
}
console.log(JSON.stringify({reports,key_signature_checks:signatures,explicit_rejections:rejections}));
