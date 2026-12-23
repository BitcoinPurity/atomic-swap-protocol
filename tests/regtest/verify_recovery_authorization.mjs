import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';

const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function verifyRecord(record,terms,trade,role) {
 const {body,context,key_proof:proof}=record;
 assert.deepEqual(Object.keys(record).sort(),['body','context','key_proof']);
 assert.equal(body.kind,'regtest-recovery-authorization-v1');
 assert.equal(body.trade_id,trade);assert.equal(body.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(body.role,role);assert.equal(body.new_trades_allowed,false);assert.match(body.state_digest,/^[0-9a-f]{64}$/);
 assert.match(body.writer_epoch,/^[1-9][0-9]*$/);
 assert.equal(digest('Purity/LocalRecoveryAuthorization/v1',body),context);
 const maker=(terms.initiator_party==='maker')===(role==='Initiator');
 assert.equal(body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
 assert.equal(body.keys.first_pubkey,terms.first[role==='Initiator'?'refund_pubkey':'redeem_pubkey']);
 assert.equal(body.keys.second_pubkey,terms.second[role==='Initiator'?'redeem_pubkey':'refund_pubkey']);
 const message=Buffer.from(context,'hex');
 assert(schnorr.verify(Buffer.from(proof.identity_signature,'hex'),message,Buffer.from(body.keys.identity_pubkey,'hex')));
 for(const leg of ['first','second'])assert(secp256k1.verify(Buffer.from(proof[`${leg}_signature`],'hex'),message,
  Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));
 assert.deepEqual(body.deadlines_utc,terms.deadlines);
 for(const [index,leg] of ['first','second'].entries()) {
  const view=body.chains[index];assert.equal(view.tip.chain_profile,terms[leg].chain_profile);
  assert.equal(view.refund_mature,BigInt(view.tip.mtp)>BigInt(terms[leg].refund_locktime));
  assert.equal(view.funding.status.state,'unspent');assert(BigInt(view.funding.funding_confirmations)>=1n);
  assert.match(view.tip.tip_hash,/^[0-9a-f]{64}$/);assert.match(view.tip.chainwork,/^[0-9a-f]{64}$/);
 }
}

let signatures=0,negatives=0,tampered=0;const reports=[];
assert(process.argv.length>2,'provide recovery authorization reports');
for(const path of process.argv.slice(2)) {
 const report=JSON.parse(readFileSync(path));const terms=report.accept.payload.settlement;
 const records=report.settlement.recovery_authorizations;
 assert.equal(records.length,2);
 for(const entry of records) {
  const {restored,rejected,authorized}=entry;
  assert.equal(restored.recovery_only,true);assert.equal(restored.pending,0);assert.equal(restored.encrypted_package,true);
  assert.deepEqual(rejected.map(x=>x.mode),['wrong_key','deny','writer_changed_before_authorization','tip_changed_during_approval']);
  for(const {mode,result} of rejected) {
   assert.equal(result.status,mode==='deny'?'not_approved':'rejected');assert.equal(result.recovery_only,true);
   assert.equal(result.no_commit_on_rejection,true);assert.deepEqual(result.pending_action_ids,[]);negatives++;
  }
  assert.equal(authorized.status,'authorized');assert.equal(authorized.recovery_only,false);
  assert.equal(authorized.after_revision,authorized.before_revision+1);assert.equal(authorized.original_state_preserved,true);
  const role=entry.party===report.settlement.creator_index?'Initiator':'Participant';
  verifyRecord(authorized.record,terms,report.trade_id,role);signatures+=3;
  const ids=authorized.record.body.chains.flatMap(x=>x.transactions.map(t=>t.action_id)).sort();
  assert.deepEqual([...authorized.pending_action_ids].sort(),ids);
  assert(ids.every(id=>/^(funding|second-redeem):[0-9a-f]{64}$/.test(id)));
  const changed=structuredClone(authorized.record);changed.body.chains[0].tip.mtp=(BigInt(changed.body.chains[0].tip.mtp)+1n).toString();
  assert.throws(()=>verifyRecord(changed,terms,report.trade_id,role));tampered++;
  const swapped=structuredClone(authorized.record);swapped.key_proof.first_signature=swapped.key_proof.second_signature;
  assert.throws(()=>verifyRecord(swapped,terms,report.trade_id,role));tampered++;
 }
 reports.push({path,assertions:'passed',restored_parties:records.length});
}
console.log(JSON.stringify({reports,key_signature_checks:signatures,explicit_rejections:negatives,tampered_record_rejections:tampered}));
