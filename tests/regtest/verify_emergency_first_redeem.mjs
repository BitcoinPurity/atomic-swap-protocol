import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};
export function verifyRedeem(raw,term,secretHash,outpoint) {
 const bytes=Buffer.from(raw,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const prevout=read(36);assert.equal(`${Buffer.from(prevout.subarray(0,32)).reverse().toString('hex')}:${prevout.readUInt32LE(32)}`,outpoint);
 assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=read(8);const destination=read(count());assert.equal(destination.toString('hex'),term.payout_script);
 assert.equal(count(),4);const signature=read(count());const secret=read(count());assert.equal(secret.length,32);assert.equal(sha(secret).toString('hex'),secretHash);
 assert.equal(read(count()).toString('hex'),'01');const script=read(count());assert.equal(script.toString('hex'),htlcScript(term,secretHash).toString('hex'));
 const lock=read(4);assert.equal(lock.readUInt32LE(),0);assert.equal(offset,bytes.length);
 const output=Buffer.concat([amount,field(destination)]);
 const base=Buffer.concat([version,Buffer.from([1]),prevout,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 const sighash=double(Buffer.concat([version,double(prevout),double(sequence),prevout,field(script),u64(term.amount),sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);
 assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.redeem_pubkey,'hex'),{prehash:false,lowS:true,format:'der'}),'BIP143 redeem signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();assert(fee>0n && fee<=BigInt(term.fee_cap));assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 return {txid:Buffer.from(double(base)).reverse().toString('hex'),fee:fee.toString(),unsigned:base.toString('hex')};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
let signatures=0,spends=0,rejections=0,tampered=0,recoveryKeys=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const {record,queued}=p.candidate;const {body,context,txid}=record;
 assert.equal(context,digest('Purity/LocalEmergencyFirstRedeem/v1',body));
 assert.equal(body.kind,'regtest-emergency-first-redeem-v1');assert.equal(body.trade_id,terms.trade_id);
 assert.equal(body.agreement_id,p.accept.payload.agreement_id);assert.equal(body.secret_hash,terms.secret_hash);
 assert.equal(body.source_txid,p.source.txid);assert.equal(body.source_txid,queued.source_txid);
 assert.equal(queued.first_outpoint,body.first_outpoint);assert.equal(queued.agreement_id,body.agreement_id);
 const redeem=verifyRedeem(queued.raw_hex,terms.first,terms.secret_hash,body.first_outpoint);
 assert.equal(redeem.txid,txid);assert.equal(redeem.txid,queued.txid);assert.equal(redeem.unsigned,body.unsigned_tx);assert.equal(redeem.fee,body.fee_sat);
 assert(BigInt(body.fee_sat)<=BigInt(body.max_fee_sat));assert.equal(body.other_chain_checked,false);assert.equal(body.new_trades_allowed,false);
 assert.equal(body.chain.tip.chain_profile,terms.first.chain_profile);assert.equal(body.chain.status.state,'unspent');
 assert(BigInt(body.chain.funding_confirmations)>0n);assert.equal(body.chain.refund_mature,BigInt(body.chain.tip.mtp)>BigInt(terms.first.refund_locktime));
 const source=verifyRedeem(p.source.raw_hex,terms.second,terms.secret_hash,body.second_outpoint);assert.equal(source.txid,p.source.txid);spends+=2;
 for(const [raw,term,point] of [[queued.raw_hex,terms.first,body.first_outpoint],[p.source.raw_hex,terms.second,body.second_outpoint]]) {
  assert.throws(()=>verifyRedeem(raw,{...term,amount:(BigInt(term.amount)+1n).toString()},terms.secret_hash,point),/BIP143 redeem signature/);tampered++;
 }
 if(p.chain_source==='electrum')assert.equal(p.peer_electrum_requests_after_isolation,0);
 else assert.equal(p.other_chain_stopped,true);
 assert.equal(p.observed.secret_recorded,true);assert.equal(p.observed.source_txid,p.source.txid);
 if(p.slow_recheck) {
  const slow=p.slow_recheck;
  if(p.chain_source==='electrum') {
   assert.equal(slow.delay_count,9);assert(slow.elapsed_seconds>=31.5);
   assert(slow.delay_methods.includes('blockchain.scripthash.get_history'));
   assert(slow.delay_methods.every(method=>method==='server.version' ||
    (method.startsWith('blockchain.') && method!=='blockchain.transaction.broadcast')));
  } else {
   assert.equal(slow.delay_count,3);assert(slow.elapsed_seconds>=33);
   assert.deepEqual(slow.delay_methods,['getrawmempool','getrawmempool','getrawmempool']);
  }
  assert(slow.review_age_at_return>30);
  assert.equal(slow.result.signer_calls,0);assert.equal(slow.result.result.status,'rejected');
  assert.equal(slow.result.state_preserved,true);assert.equal(slow.result.recovery_only,true);
  assert.equal(slow.after.queued,null);assert.equal(slow.after.record,null);
  assert.equal(slow.after.secret_recorded,true);assert.equal(slow.after.recovery_only,true);assert.equal(slow.after.pending,0);
  assert.equal(slow.after.revision,slow.result.revision);rejections++;
 }
 assert.deepEqual(p.missing_secret,{status:'review_rejected',signer_calls:0});rejections++;
 for(const r of p.fee_limits){assert.deepEqual(r,{status:'review_rejected',signer_calls:0});rejections++;}
 assert.deepEqual(p.prepare_rejections.map(r=>r.mode),['deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer']);
 for(const {mode,result:r} of p.prepare_rejections) {
  assert.equal(r.result.status,mode==='deny'?'not_approved':'rejected');assert.equal(r.state_preserved,true);assert.equal(r.recovery_only,true);rejections++;
 }
 assert.equal(p.staged.result.status,'staged');assert.equal(p.staged.signer_calls,1);assert.deepEqual(p.staged.review,{body,context});
 assert.deepEqual(p.duplicate,{status:'review_rejected',signer_calls:0});rejections++;
 assert.deepEqual(p.dispatch_rejections.map(r=>r.mode),['deny','approval_tip','approval_writer']);
 for(const {result:r} of p.dispatch_rejections){assert(r.status==='rejected'||r.result?.state==='not_approved');rejections++;}
 assert.deepEqual(p.fee_cap_rejection,{status:'rejected'});rejections++;
 assert.equal(p.sent.result.outcome.txid,txid);assert.equal(p.sent.result.outcome.state,'accepted');
 for(const key of ['mempool','confirmed']) {assert.equal(p[key].result.status.txid,txid);assert.equal(p[key].result.status.refund,false);}
 assert.equal(p.mempool.result.status.state,'mempool_spend');assert.equal(p.confirmed.result.status.state,'confirmed_spend');assert(p.confirmed.result.status.confirmations>=1);
 for(const key of ['candidate','recovered','final']) {const v=p[key];assert.equal(v.recovery_only,true);assert.equal(v.pending,0);assert.equal(v.secret_recorded,true);assert.deepEqual(v.record,record);assert.deepEqual(v.queued,queued);}
 assert.equal(p.final.restored_revision,p.recovered.restored_revision);assert.equal(p.final.secret_exposure_possible,p.recovered.secret_exposure_possible);
 assert.deepEqual(p.final.watch_reorg_pending,p.recovered.watch_reorg_pending);
 const auth=p.full_authorization_after_peer_reconnect??p.full_authorization_after_other_node_restart;
 assert.equal(auth.status,'authorized');assert.equal(auth.original_state_preserved,true);assert.equal(auth.recovery_only,false);
 const a=auth.record;assert.equal(a.context,digest('Purity/LocalRecoveryAuthorization/v1',a.body));
 assert.equal(a.body.role,'Participant');assert.equal(a.body.trade_id,terms.trade_id);assert.equal(a.body.agreement_id,body.agreement_id);
 assert.equal(a.body.keys.identity_pubkey,terms[terms.initiator_party==='maker'?'taker_pubkey':'maker_pubkey']);
 assert.equal(a.body.keys.first_pubkey,terms.first.redeem_pubkey);assert.equal(a.body.keys.second_pubkey,terms.second.refund_pubkey);
 const authHash=Buffer.from(a.context,'hex');
 assert(schnorr.verify(Buffer.from(a.key_proof.identity_signature,'hex'),authHash,Buffer.from(a.body.keys.identity_pubkey,'hex')));
 for(const leg of ['first','second']) assert(secp256k1.verify(Buffer.from(a.key_proof[`${leg}_signature`],'hex'),authHash,Buffer.from(a.body.keys[`${leg}_pubkey`],'hex'),{prehash:false,lowS:true,format:'der'}));
 recoveryKeys+=3;
 const candidate=a.body.chains.flatMap(c=>c.transactions).filter(c=>c.action_id===`redeem:${txid}`);
 assert.equal(candidate.length,1);assert.equal(candidate[0].status.state,'confirmed');
 assert.equal(candidate[0].candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:'BROADCAST_REDEEM',txid,raw_hex:queued.raw_hex}));
 assert(auth.pending_action_ids.includes(`redeem:${txid}`));assert.equal(p.activated.recovery_only,false);
 assert.deepEqual(p.activated.record,record);assert.deepEqual(p.activated.queued,queued);
 reports.push({path,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:signatures,redeem_signatures:spends,recovery_key_signatures:recoveryKeys,explicit_rejections:rejections,tampered_amount_rejections:tampered}));
}
