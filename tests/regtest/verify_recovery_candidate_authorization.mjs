import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const t=sha(Buffer.from(tag));return sha(Buffer.concat([t,t,Buffer.from(canonicalize(v))])).toString('hex');};
function verify(p) {
 const [id,revision,before]=p.before.trades[0], [afterId,afterRevision,after]=p.after.trades[0];
 assert.equal(p.before.trades.length,1);assert.equal(p.after.trades.length,1);
 assert.equal(id,p.terms.trade_id);assert.equal(afterId,id);assert.equal(afterRevision,revision+1);
 assert.equal(before.recovery_only,true);assert.deepEqual(p.before.outbox,[]);
 assert.equal(after.recovery_only,false);
 const records=before.recovery_authorizations??[],record=after.recovery_authorizations.at(-1);
 assert.equal(after.recovery_authorizations.length,records.length+1);
 assert.deepEqual(after,{...before,recovery_only:false,recovery_authorizations:[...records,record]});
 const {body,context,key_proof:proof}=record;
 assert.equal(context,p.review.context);assert.deepEqual(body,p.review.review);
 assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));
 assert.equal(body.state_digest,digest('Purity/LocalRecoveryState/v1',before));
 assert.equal(body.journal_revision,String(revision));assert.equal(body.role,p.role);
 assert.equal(body.trade_id,id);assert.equal(body.agreement_id,digest('Purity/Settlement/v1',p.terms));
 assert.equal(body.new_trades_allowed,false);assert.equal(body.kind,'regtest-recovery-authorization-v1');
 assert.equal(body.restored_revision,String(before.restored_revision));
 assert.deepEqual(body.deadlines_utc,p.terms.deadlines);assert.equal(body.chains.length,2);
 for(const [i,leg] of ['first','second'].entries())assert.equal(body.chains[i].tip.chain_profile,p.terms[leg].chain_profile);
 const maker=(p.terms.initiator_party==='maker')===(p.role==='Initiator');
 assert.equal(body.keys.identity_pubkey,p.terms[maker?'maker_pubkey':'taker_pubkey']);
 assert(schnorr.verify(Buffer.from(proof.identity_signature,'hex'),Buffer.from(context,'hex'),Buffer.from(body.keys.identity_pubkey,'hex')));
 for(const leg of ['first','second']) {
  const refund=(p.role==='Initiator')===(leg==='first');
  assert.equal(body.keys[`${leg}_pubkey`],p.terms[leg][refund?'refund_pubkey':'redeem_pubkey']);
  assert(secp256k1.verify(Buffer.from(proof[`${leg}_signature`],'hex'),Buffer.from(context,'hex'),
   Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));
 }
 const actions=[];
 for(const [field,prefix,type,array] of [
  ['frozen_funding','funding','BROADCAST_FUNDING',false],
  ['funding_cpfp_attempts','cpfp','BROADCAST_CPFP',true],
  ['funding_cancel','cancel','BROADCAST_CANCEL',false],
  ['funding_cancel_replacements','cancel','BROADCAST_CANCEL',true],
  ['refund_attempts','refund','BROADCAST_REFUND',true],
  ['queued_first_redeem','redeem','BROADCAST_REDEEM',false],
  ['first_redeem_replacements','redeem','BROADCAST_REDEEM',true],
  ['queued_second_redeem','second-redeem','BROADCAST_SECOND_REDEEM',false],
  ['second_redeem_replacements','second-redeem','BROADCAST_SECOND_REDEEM',true]]) {
  if(!Object.hasOwn(before,field))continue;
  if(field==='frozen_funding'&&(before.funding_released!==true||before.funding_cancel_requested===true||before.local_abort_event||before.peer_abort_event))continue;
  for(const row of array?before[field]:[before[field]])
   actions.push([id,`${prefix}:${row.txid}`,{type,txid:row.txid,raw_hex:row.raw_hex},0]);
 }
 assert.equal(new Set(actions.map(a=>a[1])).size,actions.length);
 assert.deepEqual(p.after.outbox,actions.sort((a,b)=>a[1].localeCompare(b[1])));
 const reviewed=body.chains.flatMap(c=>c.transactions);
 for(const row of actions) {
  const matches=reviewed.filter(t=>t.action_id===row[1]);assert.equal(matches.length,1);
  assert.equal(matches[0].txid,row[2].txid);
  assert.equal(matches[0].candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',row[2]));
 }
}
try {
 let text='';for await(const part of process.stdin)text+=part;
 const p=JSON.parse(text);verify(p);let tamper_refusals=0;
 for(const mutate of [q=>q.after.trades[0][2].watch_reorg_pending={...q.before.trades[0][2].watch_reorg_pending,first:q.before.trades[0][2].watch_reorg_pending?.first!==true},
  q=>q.after.outbox.pop(),q=>q.after.trades[0][2].recovery_authorizations.at(-1).key_proof.first_signature='00',
  q=>q.after.trades[0][2].recovery_authorizations.at(-1).body.new_trades_allowed=true]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>verify(bad));tamper_refusals++;
 }
 console.log(JSON.stringify({signatures_verified:3,tamper_refusals}));
} catch {process.stderr.write('authorization_verification_failed\n');process.exitCode=1;}
