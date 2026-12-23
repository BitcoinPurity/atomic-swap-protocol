import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const isolated=s=>{assert.equal(s.recovery_only,true);assert.equal(s.pending_count,0);};
const privateOutput=v=>{const s=JSON.stringify(v);assert(!s.includes('07'.repeat(32)));assert(!s.includes('secret_hex'));assert(!s.includes('raw_hex'));};
let signatures=0,spends=0,rejections=0,timeouts=0,tampered=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 assert.equal(p.user_cli,true);assert.equal(p.private_cli_output,true);
 if(p.chain_source==='electrum')assert.equal(p.peer_electrum_requests_after_isolation,0);
 else assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const {record,queued}=p.candidate,{body,context,txid}=record;
 assert.equal(context,digest('Purity/LocalEmergencyFirstRedeem/v1',body));
 assert.equal(body.kind,'regtest-emergency-first-redeem-v1');assert.equal(body.trade_id,terms.trade_id);
 assert.equal(body.agreement_id,p.accept.payload.agreement_id);assert.equal(body.secret_hash,terms.secret_hash);
 assert.equal(body.source_txid,p.source.txid);assert.equal(queued.source_txid,p.source.txid);
 assert.equal(body.first_outpoint,queued.first_outpoint);assert.equal(queued.agreement_id,body.agreement_id);
 const redeem=verifyRedeem(queued.raw_hex,terms.first,terms.secret_hash,body.first_outpoint);
 assert.equal(redeem.txid,txid);assert.equal(redeem.txid,queued.txid);assert.equal(redeem.unsigned,body.unsigned_tx);assert.equal(redeem.fee,body.fee_sat);
 assert.equal(verifyRedeem(p.source.raw_hex,terms.second,terms.secret_hash,body.second_outpoint).txid,p.source.txid);spends+=2;
 for(const [raw,term,point] of [[queued.raw_hex,terms.first,body.first_outpoint],[p.source.raw_hex,terms.second,body.second_outpoint]]) {
  assert.throws(()=>verifyRedeem(raw,{...term,amount:(BigInt(term.amount)+1n).toString()},terms.secret_hash,point),/BIP143 redeem signature/);tampered++;
 }
 assert(BigInt(body.fee_sat)>0n && BigInt(body.fee_sat)<=BigInt(body.max_fee_sat));
 assert.equal(body.other_chain_checked,false);assert.equal(body.new_trades_allowed,false);
 assert.equal(body.chain.tip.chain_profile,terms.first.chain_profile);assert.equal(body.chain.status.state,'unspent');assert(BigInt(body.chain.funding_confirmations)>0n);
 assert.equal(p.observed.secret_recorded,true);assert.equal(p.observed.source_txid,p.source.txid);
 assert.equal(p.missing_secret.exit_code,1);assert.equal(p.wrong_role.exit_code,1);assert.equal(p.duplicate.exit_code,1);
 assert.equal(p.fee_rejections.length,2);for(const r of p.fee_rejections)assert.equal(r.exit_code,1);
 assert.equal(p.dispatch_fee_rejection.exit_code,1);rejections+=6;
 assert.equal(p.review_only.context,digest('Purity/LocalEmergencyFirstRedeem/v1',p.review_only.review));assert.equal(p.review_only.reusable_after_restart,false);privateOutput(p.review_only);
 const modes=['deny','wrong_context','eof','stale_review','wrong_key','approval_tip','approval_writer'];if(p.reverse)modes.push('timeout');
 assert.deepEqual(p.prepare_rejections.map(r=>r.mode),modes);
 for(const r of p.prepare_rejections) {
  isolated(r.observed);assert.equal(r.observed.emergency_first_redeem_staged,false);privateOutput(r);
  assert.equal(r.review.context,digest('Purity/LocalEmergencyFirstRedeem/v1',r.review.review));
  assert.equal(r.exit_code,['wrong_key','approval_tip','approval_writer'].includes(r.mode)?1:0);
  if(r.exit_code===0)assert.equal(r.result.status,'not_approved');
  if(r.mode==='stale_review')assert.notEqual(r.review.context,p.review_only.context);
  if(r.mode==='timeout')timeouts++;rejections++;
 }
 assert.equal(p.prepared.exit_code,0);assert.equal(p.prepared.result.status,'staged');isolated(p.prepared.result);
 assert.equal(p.prepared.result.emergency_first_redeem_staged,true);assert.equal(p.prepared.result.txid,txid);
 assert.deepEqual(p.prepared.review.review,body);assert.equal(p.prepared.review.context,context);privateOutput(p.prepared);
 for(const key of ['candidate','recovered','final_candidate']) {const v=p[key];assert.equal(v.recovery_only,true);assert.equal(v.pending,0);assert.equal(v.secret_recorded,true);assert.deepEqual(v.record,record);assert.deepEqual(v.queued,queued);}
 assert.deepEqual(p.final_candidate.watch_reorg_pending,p.recovered.watch_reorg_pending);assert.equal(p.final_candidate.secret_exposure_possible,p.recovered.secret_exposure_possible);
 isolated(p.imported);assert.equal(p.imported.emergency_first_redeem_staged,true);privateOutput(p.imported);privateOutput(p.exported);
 assert.deepEqual(p.dispatch_rejections.map(r=>r.mode),['deny','wrong_context','eof','stale_context','approval_tip','approval_writer']);
 const contexts=new Set();
 for(const r of [...p.dispatch_rejections,p.sent]) {
  privateOutput(r);const review=r.review.review;
  assert.equal(review.operation,'emergency_first_redeem_dispatch');assert.match(review.approval_nonce,/^[0-9a-f]{64}$/);assert.equal(review.max_fee_sat,'1000');
  assert.equal(r.review.context,digest('Purity/LocalEmergencyFirstRedeemDispatch/v1',review));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  assert.equal(review.candidate.txid,txid);assert.equal(review.candidate.source_txid,p.source.txid);
  assert.equal(review.candidate.other_chain_checked,false);assert.equal(review.candidate.new_trades_allowed,false);
  if(r.mode) {isolated(r.observed);assert.equal(r.observed.emergency_first_redeem_staged,true);assert.equal(r.exit_code,['approval_tip','approval_writer'].includes(r.mode)?1:0);if(r.exit_code===0)assert.equal(r.result.dispatch.state,'not_approved');rejections++;}
 }
 assert.equal(p.sent.exit_code,0);assert.deepEqual(p.sent.result.dispatch.outcome,{state:'accepted',txid});
 for(const [key,state] of [['mempool','mempool_spend'],['confirmed','confirmed_spend']]) {const v=p[key];isolated(v);privateOutput(v);assert.equal(v.dispatch.state,'observed');assert.equal(v.dispatch.status.state,state);assert.equal(v.dispatch.status.txid,txid);}
 assert.equal(p.confirmed.dispatch.status.refund,false);assert(p.confirmed.dispatch.status.confirmations>=1);
 isolated(p.final);assert.equal(p.final.emergency_first_redeem_staged,true);privateOutput(p.final);
 reports.push({path,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:signatures,redeem_signatures:spends,tampered_amount_rejections:tampered,explicit_rejections:rejections,approval_timeouts:timeouts}));
