import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,value)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(value))])).toString('hex');};
function approval(record,terms,role) {
 const {body,context,key_proof}=record;
 assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));
 assert.equal(body.kind,'regtest-recovery-authorization-v1');assert.equal(body.role,role);
 assert.equal(body.trade_id,terms.trade_id);assert.equal(body.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(body.new_trades_allowed,false);assert.match(body.state_digest,/^[0-9a-f]{64}$/);
 const maker=(terms.initiator_party==='maker')===(role==='Initiator');
 assert.equal(body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
 const hash=Buffer.from(context,'hex');
 assert(schnorr.verify(Buffer.from(key_proof.identity_signature,'hex'),hash,Buffer.from(body.keys.identity_pubkey,'hex')));
 for(const leg of ['first','second']) {
  const refund=(role==='Initiator')===(leg==='first');
  assert.equal(body.keys[`${leg}_pubkey`],terms[leg][refund?'refund_pubkey':'redeem_pubkey']);
  assert(secp256k1.verify(Buffer.from(key_proof[`${leg}_signature`],'hex'),hash,Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));
 }
 assert.deepEqual(body.deadlines_utc,terms.deadlines);assert.equal(body.chains.length,2);
 for(const [i,leg] of ['first','second'].entries()) {
  const chain=body.chains[i];assert.equal(chain.tip.chain_profile,terms[leg].chain_profile);
  assert.equal(chain.refund_mature,BigInt(chain.tip.mtp)>BigInt(terms[leg].refund_locktime));
 }
}
let events=0,refunds=0,keys=0,rejections=0,tampered=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path));const terms=p.accept.payload.settlement;
 assert.equal(p.reactivation,true);
 if(p.source==='electrum') {
  assert.equal(p.peer_electrum_reconnected,true);
  assert.equal(p.refund_confirmation.txid,p.record.txid);
  assert.equal(p.refund_confirmation.wtxid,sha(sha(Buffer.from(p.record.raw_hex,'hex'))).reverse().toString('hex'));
  assert.deepEqual(p.prior_submissions,p.leg==='first'&&!p.reverse ? [
   {receipt:'accepted',sent:{state:'broadcast',outcome:{state:'accepted',txid:p.record.txid}},
    observed:{status:'broadcast_accepted',broadcast_calls:0}},
   {receipt:'unknown',sent:{state:'broadcast',outcome:{state:'unknown',txid:p.record.txid}},
    observed:{status:'unknown',broadcast_calls:0}},
  ] : []);
 } else assert.equal(p.other_chain_restarted,true);
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 verifyRefund(p.record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);
 const expected={agreement_id:p.record.body.agreement_id,leg:p.leg,outpoint:p.record.body.outpoint,txid:p.record.txid,
                 raw_hex:p.record.raw_hex,fee_sat:p.record.body.fee_sat,previous_txid:null};
 const id=`refund:${p.record.txid}`;
 assert.deepEqual(p.phases.map(r=>r.phase),['unbroadcast','mempool','confirmed','confirmed_reimport']);
 for(const r of p.phases) {
  assert.equal(r.before.recovery_only,true);assert.equal(r.before.pending,0);assert.deepEqual(r.before.records,[p.record]);
  assert.deepEqual(r.before.refund_attempts,r.phase==='confirmed_reimport'?[expected]:null);
  assert.deepEqual(r.refusals.map(x=>x.mode),['deny','wrong_key','approval_tip','approval_writer']);
  for(const negative of r.refusals) {
   assert.equal(negative.result.exit_code,negative.mode==='deny'?0:1);
   assert.equal(negative.view.recovery_only,true);assert.equal(negative.view.pending,0);
   assert.deepEqual(negative.view.records,[p.record]);assert.deepEqual(negative.view.refund_attempts,r.before.refund_attempts);rejections++;
  }
  assert.equal(r.approved.exit_code,0);assert.equal(r.approved.result.status,'authorized');
  const record=r.approved.result.record;approval(record,terms,p.role);keys+=3;
  const changed=structuredClone(record);changed.body.chains[0].mempool_sequence='999999';assert.throws(()=>approval(changed,terms,p.role));tampered++;
  const swapped=structuredClone(record);swapped.key_proof.first_signature=swapped.key_proof.second_signature;assert.throws(()=>approval(swapped,terms,p.role));tampered++;
  const all=record.body.chains.flatMap(c=>c.transactions);const candidates=all.filter(c=>c.action_id===id);
  assert.equal(candidates.length,1);const candidate=candidates[0];assert.equal(candidate.txid,p.record.txid);
  assert.equal(candidate.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:'BROADCAST_REFUND',txid:p.record.txid,raw_hex:p.record.raw_hex}));
  assert.equal(candidate.status.state,r.phase==='unbroadcast'?'not_found':r.phase==='mempool'?'mempool':'confirmed');
  assert.deepEqual([...r.projected.pending_action_ids].sort(),all.map(c=>c.action_id).sort());
  for(const view of [r.projected,r.final]) {
   assert.equal(view.recovery_only,false);assert.deepEqual(view.records,[p.record]);assert.deepEqual(view.refund_attempts,[expected]);
   assert.equal(view.restored_revision,r.before.restored_revision);assert.equal(view.secret_exposure_possible,r.before.secret_exposure_possible);
   if(r.before.watch_reorg_pending) for(const leg of ['first','second']) if(r.before.watch_reorg_pending[leg])assert.equal(view.watch_reorg_pending[leg],true);
  }
  assert.equal(r.ordinary_dispatch.broadcast_calls,r.phase==='unbroadcast'?1:0);
  assert.equal(r.ordinary_dispatch.status,r.phase==='unbroadcast'?'broadcast_accepted':r.phase==='mempool'?'in_mempool':'confirmed');
  if(r.phase.startsWith('confirmed')) {
   assert.match(r.final.refund_confirmed_blocks[p.record.txid],/^[0-9a-f]{64}$/);
   if(p.source==='electrum')assert.equal(r.final.refund_confirmed_blocks[p.record.txid],p.refund_confirmation.block_hash);
  }
 }
 reports.push({path,leg:p.leg,reverse:p.reverse,phases:p.phases.length,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,refund_signatures:refunds,key_signature_checks:keys,
 explicit_rejections:rejections,tampered_record_rejections:tampered,tampered_amount_rejections:refunds}));
