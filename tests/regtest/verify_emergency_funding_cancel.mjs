import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {verifyRefund} from './verify_emergency_refund.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};
export function parse(raw,outputCount) {
 const bytes=Buffer.from(raw,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);assert.equal(count(),0);assert.equal(count(),1);
 const n=count();assert(n>0&&n<=16);const inputs=[];
 for(let i=0;i<n;i++){const outpoint=read(36);assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);inputs.push({outpoint,sequence});}
 assert.equal(count(),outputCount);const outputs=[];
 for(let i=0;i<outputCount;i++){const value=read(8);const script=read(count());outputs.push({value,script});}
 for(const input of inputs){assert.equal(count(),2);input.signature=read(count());input.pubkey=read(count());}
 const lock=read(4);assert.equal(lock.readUInt32LE(),0);assert.equal(offset,bytes.length);
 const outputBytes=Buffer.concat(outputs.flatMap(o=>[o.value,field(o.script)]));
 const base=Buffer.concat([version,Buffer.from([n]),...inputs.flatMap(i=>[i.outpoint,Buffer.from([0]),i.sequence]),Buffer.from([outputCount]),outputBytes,lock]);
 return {inputs,outputs,base,version,lock,outputBytes};
}
export function verifySignatures(tx,prevouts,label) {
 assert.equal(tx.inputs.length,prevouts.length);let total=0n;
 const hp=double(Buffer.concat(tx.inputs.map(i=>i.outpoint))),hs=double(Buffer.concat(tx.inputs.map(i=>i.sequence))),ho=double(tx.outputBytes);
 for(const [i,input] of tx.inputs.entries()) {
  const prev=prevouts[i],script=Buffer.from(prev.script_pubkey,'hex');
  assert.equal(`${Buffer.from(input.outpoint.subarray(0,32)).reverse().toString('hex')}:${input.outpoint.readUInt32LE(32)}`,`${prev.txid}:${prev.vout}`);
  assert.equal(script.length,22);assert.equal(script.subarray(0,2).toString('hex'),'0014');assert.equal(input.pubkey.length,33);
  assert.equal(createHash('ripemd160').update(sha(input.pubkey)).digest('hex'),script.subarray(2).toString('hex'));
  const code=Buffer.concat([Buffer.from('76a914','hex'),script.subarray(2),Buffer.from('88ac','hex')]);
  const sighash=double(Buffer.concat([tx.version,hp,hs,input.outpoint,field(code),u64(prev.amount_sat),input.sequence,ho,tx.lock,u32(1)]));
  assert.equal(input.signature.at(-1),1);
  assert(secp256k1.verify(input.signature.subarray(0,-1),sighash,input.pubkey,{prehash:false,lowS:true,format:'der'}),`BIP143 ${label} signature`);
  total+=BigInt(prev.amount_sat);
 }
 return total-tx.outputs.reduce((n,o)=>n+o.value.readBigUInt64LE(),0n);
}
export function verifyCancel(record,frozen) {
 const tx=parse(record.raw_hex,1),original=parse(frozen.raw_hex,2);
 assert.equal(Buffer.from(double(tx.base)).reverse().toString('hex'),record.txid);
 assert.equal(Buffer.from(double(original.base)).reverse().toString('hex'),frozen.txid);assert.equal(record.original_txid,frozen.txid);
 const originalFee=verifySignatures(original,frozen.prevouts,'funding');
 const fee=verifySignatures(tx,frozen.prevouts,'cancellation');
 assert.deepEqual(tx.inputs.map(i=>i.outpoint),original.inputs.map(i=>i.outpoint));
 assert(frozen.prevouts.some(p=>p.script_pubkey===tx.outputs[0].script.toString('hex')));
 assert.equal(fee,BigInt(record.fee_sat));assert(fee<=BigInt(record.max_fee_sat));assert(fee>=originalFee+BigInt(record.min_fee_increment_sat));
 assert(tx.outputs[0].value.readBigUInt64LE()>=546n);return tx.base.toString('hex');
}
export function verifyElectrumCancelChain(chain,frozen) {
 assert.equal(chain.source,'electrum');assert.deepEqual(chain.status,{state:'unspent'});
 assert.equal(chain.package,null);assert.equal(chain.mempool_sequence,null);assert.equal(chain.rbf,'not_required');
 assert.deepEqual(chain.inputs,frozen.prevouts.map(v=>({outpoint:`${v.txid}:${v.vout}`,
  amount_sat:v.amount_sat,script_pubkey:v.script_pubkey,confirmed_unspent:true})));
}
if (import.meta.url===pathToFileURL(process.argv[1]).href) {
assert(process.argv.length>2);const reports=[];let events=0,cancels=0,refunds=0,rejections=0,mutations=0,tamperedAmounts=0,slow=0;
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement;
 const electrum=p.source==='electrum';
 assert.equal(p.library_only,true);
 if(electrum)assert.equal(p.peer_electrum_requests_after_isolation,0);
 else assert.equal(p.other_chain_stopped,true);
 for(const event of [p.order,p.take,p.accept,p.saved.abort]) {
  const {event_id,signature,...body}=event;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const candidate=p.saved.candidate,approval=p.saved.approval,b=approval.body;
 assert.equal(verifyCancel(candidate,p.saved.frozen),b.unsigned_tx);cancels++;
 const bad=structuredClone(p.saved.frozen);bad.prevouts[0].amount_sat=(BigInt(bad.prevouts[0].amount_sat)+1n).toString();
 assert.throws(()=>verifySignatures(parse(candidate.raw_hex,1),bad.prevouts,'cancellation'),/BIP143 cancellation signature/);tamperedAmounts++;
 assert.equal(approval.context,digest('Purity/LocalEmergencyFundingCancel/v1',b));assert.equal(Object.keys(b).length,18);
 assert.equal(b.kind,'regtest-emergency-funding-cancel-v1');assert.equal(b.trade_id,terms.trade_id);assert.equal(b.agreement_id,p.accept.payload.agreement_id);
 assert.equal(b.leg,p.leg);assert.equal(b.funding_txid,p.saved.frozen.txid);assert.equal(b.other_chain_checked,false);assert.equal(b.new_trades_allowed,false);
 assert.equal(b.cancel_request.abort_event_id,p.saved.abort.event_id);
 assert.equal(b.cancel_request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
 assert(BigInt(b.cancel_request.requested_at_utc)>=BigInt(p.saved.abort.created_at));assert(BigInt(b.cancel_request.requested_at_utc)<=BigInt(b.reviewed_at_utc));
 if(electrum)verifyElectrumCancelChain(b.chain,p.saved.frozen);
 else {
  assert.equal(b.chain.rbf,'always');assert.equal(b.chain.status.state,'funding_mempool');assert.equal(b.chain.package.count,'2');
  assert.deepEqual(b.chain.inputs,p.saved.frozen.prevouts.map(v=>({outpoint:`${v.txid}:${v.vout}`,amount_sat:v.amount_sat,script_pubkey:v.script_pubkey,confirmed_unspent:true})));
  assert(BigInt(b.fee_sat)>=BigInt(b.chain.package.fee_sat)+BigInt(b.min_fee_increment_sat));
 }
 assert.equal(b.chain.tip.chain_profile,terms[p.leg].chain_profile);
 assert.deepEqual(p.prepared.review,approval);assert.equal(p.prepared.signer_calls,1);assert.equal(p.prepared.state_preserved,true);
 assert.equal(p.saved.pending,0);assert.equal(p.saved.recovery_only,true);assert.deepEqual(p.reimported,{recovery_only:true,pending:0});
 assert.equal(p.no_termination.status,'review_rejected');assert.equal(p.no_termination.signer_calls,0);rejections++;
 assert.equal(p.no_termination_scope.recovery_only,true);assert.equal(p.no_termination_scope.pending,0);
 assert.equal(p.no_termination_scope.abort,null);assert.equal(p.no_termination_scope.candidate,null);
 assert.equal(p.tampered_reviews.length,18);for(const r of p.tampered_reviews){assert.equal(r.rejected,true);assert.equal(r.state_preserved,true);mutations++;}
 assert.deepEqual(p.forged_restore,{rejected:true,target_empty:true,pending:0,source_preserved:true});rejections++;
 for(const r of p.rejections) {
  const v=r.result;assert(v.status==='review_rejected'||v.status==='rejected'||v.status==='not_approved'||['rejected','not_approved'].includes(v.result?.state));
  if(v.state_preserved!==undefined)assert.equal(v.state_preserved,true);
  if(r.operation==='prepare'&&r.mode!=='policy')assert.equal(v.signer_calls,['wrong_key','sign_tip','sign_writer','sign_package','sign_funding'].includes(r.mode)?1:0);
  rejections++;
 }
 if(p.slow_recheck){
  assert(p.slow_recheck.elapsed_seconds>=(electrum?31.5:33));
  assert.equal(p.slow_recheck.delay_count,electrum?9:3);
  assert.equal(p.slow_recheck.result.signer_calls,0);assert.equal(p.slow_recheck.result.status,'rejected');slow++;rejections++;
 }
 assert.equal(p.unknown_observation.approval,null);assert.equal(p.unknown_observation.result.status.status.state,'unknown_spend');
 assert.equal(p.unknown_observation.state_preserved,true);assert.equal(p.unknown_observation.recovery_only,true);assert.equal(p.unknown_observation.pending,0);
 assert.deepEqual(p.dispatched.result.outcome,{state:'accepted',txid:candidate.txid});
 for(const [key,state] of [['repeated','cancel_mempool'],['confirmed','cancel_confirmed'],['late_funding','funding_confirmed']]){assert.equal(p[key].approval,null);assert.equal(p[key].result.status.status.state,state);assert.equal(p[key].state_preserved,true);}
 assert.equal(p.late_funding.result.status.status.txid,p.saved.frozen.txid);
 const [parent,vout]=p.refund_record.body.outpoint.split(':');assert.equal(parent,p.saved.frozen.txid);
 const funded=parse(p.saved.frozen.raw_hex,2).outputs[Number(vout)];assert(funded);
 assert.equal(funded.value.readBigUInt64LE(),BigInt(terms[p.leg].amount));
 assert.equal(funded.script.toString('hex'),`0020${sha(htlcScript(terms[p.leg],terms.secret_hash)).toString('hex')}`);
 assert.equal(p.refund_record.body.trade_id,terms.trade_id);assert.equal(p.refund_record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(p.refund_record.body.leg,p.leg);
 verifyRefund(p.refund_record,terms[p.leg],terms.secret_hash);refunds++;
 assert.throws(()=>verifyRefund(p.refund_record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);tamperedAmounts++;
 assert.equal(p.refund_confirmed.result.status.state,'confirmed_spend');assert.equal(p.refund_confirmed.result.status.refund,true);
 assert.deepEqual(p.final.candidate,candidate);assert.deepEqual(p.final.approval,approval);assert.deepEqual(p.final.frozen,p.saved.frozen);
 assert.equal(p.final.recovery_only,true);assert.equal(p.final.pending,0);
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,funding_transactions:cancels,cancellation_transactions:cancels,refund_transactions:refunds,explicit_rejections:rejections,tampered_review_rejections:mutations,tampered_amount_rejections:tamperedAmounts,approval_timeouts:slow}));

}
