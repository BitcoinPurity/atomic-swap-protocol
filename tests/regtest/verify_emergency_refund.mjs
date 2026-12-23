import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v))).toString('hex');
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};
export function verifyRefund(record,term,secretHash) {
 const {body,context,raw_hex,txid}=record;
 const replacement=body.kind==='regtest-emergency-refund-replacement-v1';
 assert.equal(context,digest(replacement?'Purity/LocalEmergencyRefundReplacement/v1':'Purity/LocalEmergencyRefund/v1',body));
 const bytes=Buffer.from(raw_hex,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const prevout=read(36);assert.equal(`${Buffer.from(prevout.subarray(0,32)).reverse().toString('hex')}:${prevout.readUInt32LE(32)}`,body.outpoint);
 assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=read(8);const destination=read(count());assert.equal(destination.toString('hex'),term.refund_script);
 assert.equal(count(),3);const signature=read(count());assert.equal(count(),0);const script=read(count());
 assert.equal(script.toString('hex'),htlcScript(term,secretHash).toString('hex'));
 const lock=read(4);assert.equal(BigInt(lock.readUInt32LE()),BigInt(term.refund_locktime));assert.equal(offset,bytes.length);
 const output=Buffer.concat([amount,field(destination)]);
 const base=Buffer.concat([version,Buffer.from([1]),prevout,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(base.toString('hex'),body.unsigned_tx);assert.equal(Buffer.from(double(base)).reverse().toString('hex'),txid);
 const sighash=double(Buffer.concat([version,double(prevout),double(sequence),prevout,field(script),u64(term.amount),sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);
 assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.refund_pubkey,'hex'),{prehash:false,lowS:true,format:'der'}),'BIP143 refund signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();assert.equal(fee,BigInt(body.fee_sat));
 assert(fee>0n && fee<=BigInt(body.max_fee_sat) && fee<=BigInt(term.fee_cap));assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 assert(BigInt(body.chain.tip.mtp)>BigInt(term.refund_locktime));assert(BigInt(body.chain.funding_confirmations)>0n);
 assert.equal(body.chain.tip.chain_profile,term.chain_profile);
 if(replacement) {
  const r=body.replacement;
  assert.deepEqual(Object.keys(r).sort(),['min_fee_increment_sat','package_count','package_fee_sat','previous_fee_sat','previous_txid','rbf']);
  assert.equal(Object.keys(body).length,17);assert(BigInt(r.min_fee_increment_sat)>0n);
  assert(fee>=BigInt(r.previous_fee_sat)+BigInt(r.min_fee_increment_sat));
  if(body.chain.status.state==='unspent') {
   assert.equal(r.rbf,'not_checked');assert.equal(r.package_fee_sat,'0');assert.equal(r.package_count,'0');
  } else {
   assert.equal(r.rbf,'always');assert(BigInt(r.package_count)>0n);assert(BigInt(r.package_fee_sat)>=BigInt(r.previous_fee_sat));
   assert(fee>=BigInt(r.package_fee_sat)+BigInt(r.min_fee_increment_sat));
   assert.deepEqual(body.chain.status,{state:'mempool_spend',txid:r.previous_txid,refund:true});
  }
 } else { assert.equal(body.kind,'regtest-emergency-refund-v1');assert.equal(body.chain.status.state,'unspent'); }
 assert.equal(body.other_chain_checked,false);assert.equal(body.new_trades_allowed,false);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
let signatures=0,negative=0;const reports=[];
assert(process.argv.length>2);
for(const path of process.argv.slice(2)) {
 const p=JSON.parse(readFileSync(path));const terms=p.accept.payload.settlement;
 for(const event of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=event;
  assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.record.body.trade_id,terms.trade_id);assert.equal(p.record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(p.record.body.leg,p.leg);
 verifyRefund(p.record,terms[p.leg],terms.secret_hash);
 assert.throws(()=>verifyRefund(p.record,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);
 assert.equal(p.other_chain_stopped,true);assert.deepEqual(p.checks,['immature','fee_bound','fee_bound']);
 assert.deepEqual(p.prepare_rejections.map(r=>r.mode),['deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer']);
 for(const r of p.prepare_rejections) {
  assert.equal(r.result.state_preserved,true);assert.equal(r.result.recovery_only,true);
  assert.equal(r.result.result.status,r.mode==='deny'?'not_approved':'rejected');
 }
 assert.equal(p.staged.state_preserved,true);assert.equal(p.staged.signer_calls,1);
 assert.deepEqual(p.staged.review,{body:p.record.body,context:p.record.context});
 assert.equal(p.dispatch_rejections.length,4);
 for(const r of p.dispatch_rejections)assert(r.result.status==='rejected'||r.result.result.state==='not_approved');
 assert.equal(p.sent.result.outcome.txid,p.record.txid);assert.equal(p.sent.result.outcome.state,'accepted');
 assert.equal(p.mempool.result.status.txid,p.record.txid);assert.equal(p.mempool.result.status.state,'mempool_spend');
 assert.equal(p.confirmed.result.status.txid,p.record.txid);assert.equal(p.confirmed.result.status.refund,true);assert(p.confirmed.result.status.confirmations>=1);
 assert.equal(p.final.recovery_only,true);assert.equal(p.final.pending,0);assert.deepEqual(p.final.records,[p.record]);
 assert.deepEqual(p.reimported,{recovery_only:true,pending:0});
 negative+=p.checks.length+p.prepare_rejections.length+p.dispatch_rejections.length;
 reports.push({path,leg:p.leg,reverse:p.reverse,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:signatures,refund_signatures:reports.length,tampered_amount_rejections:reports.length,explicit_rejections:negative}));
}
