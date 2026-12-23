import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};
function check(p) {
 assert.equal(p.status,'passed');assert(p.supervised,'automatic refund supervision required');
 assert.equal(p.mode,'agent_preparation');assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['first','second'].includes(p.leg));assert(['bitcoin','purity'].includes(p.first_chain));
 assert.equal(p.chain,p.leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin');
 const expected=status=>[{trade_id:p.trade_id,status}];
 assert.deepEqual(p.default.refund_preparations,[]);assert.deepEqual(p.default.refund_dispatches,[]);
 assert.deepEqual(p.before_lock.refund_preparations,expected('waiting_for_lock'));
 for(const name of ['missing_estimate','fee_capped'])assert.deepEqual(p[name].refund_preparations,expected('local_policy_rejected'));
 assert.deepEqual(p.wrong_key.refund_preparations,expected('preparation_rejected'));
 assert.deepEqual(p.queued.refund_preparations,expected({queued:p.refund_txid}));assert.deepEqual(p.queued.refund_dispatches,[]);
 const s=p.supervised;assert.equal(s.automatic_restarts,1);assert.equal(s.child_reaped_on_stop,true);
 assert.equal(s.broadcasts_at_crash,1);assert.equal(s.wrong_signing_key_kept,true);
 assert(Number.isInteger(s.quotes_after_stop)&&s.quotes_after_stop>0);assert.equal(s.quotes_after_stop,p.quote_queries_after_queue);
 assert.deepEqual(s.events,s.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(s.events.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 const [initial,exit,restart,resumed,stop]=s.events;
 assert(Number.isInteger(initial.pid)&&initial.pid>0);assert(Number.isInteger(resumed.pid)&&resumed.pid>0);
 assert.notEqual(initial.pid,resumed.pid);assert.equal(exit.pid,initial.pid);assert.equal(exit.exit_code,-9);
 assert.equal(initial.restarts,0);assert.equal(restart.restarts,1);assert.equal(resumed.restarts,1);assert.equal(stop.pid,resumed.pid);
 const after=s.records.findIndex(r=>r.event==='agent_started'&&r.pid===resumed.pid);
 const mem=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.mempool_cycle));
 const confirmed=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.confirmed_cycle));assert(after<mem&&mem<confirmed);
 for(const [cycle,status] of [[s.mempool_cycle,'in_mempool'],[s.confirmed_cycle,'confirmed'],[p.confirmed,'confirmed']]) {
  assert.deepEqual(cycle.refund_dispatches,expected(status));assert.deepEqual(cycle.refund_preparations,[]);
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.in_mempool,s.mempool_cycle);assert.deepEqual(p.restarted,s.mempool_cycle);
 let signatures=0;
 for(const row of p.signed_events) {
  const {event_id,signature,...body}=row.event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 const accept=p.signed_events.find(r=>r.event.message_type==='ACCEPT').event,terms=accept.payload.settlement,term=terms[p.leg];
 assert.equal(terms.trade_id,p.trade_id);assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const funding=p.funding_transaction;assert.equal(funding.txid,p.funding_txid);assert.equal(funding.vin.length,1);
 assert(funding.confirmations>=1);assert.equal(funding.hex,p.funding_raw);assert.equal(funding.vin[0].txid,p.input_transaction.txid);
 const prev=p.input_transaction.vout.find(v=>v.n===funding.vin[0].vout);assert(prev);
 const prevAmount=prev.value*100000000;assert(Number.isSafeInteger(prevAmount));
 verifyFunding({frozen_funding:{raw_hex:funding.hex,txid:p.funding_txid,
  prevouts:[{txid:funding.vin[0].txid,vout:String(funding.vin[0].vout),amount_sat:String(prevAmount),script_pubkey:prev.scriptPubKey.hex}]},
  funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:p.funding_txid}},BigInt(term.amount),htlcScript(term,terms.secret_hash),{feeCap:BigInt(term.fee_cap),fixedFee:1000n});
 const tx=p.confirmed_transaction;assert.equal(tx.txid,p.refund_txid);assert(tx.confirmations>=1);assert.match(tx.blockhash,/^[0-9a-f]{64}$/);
 assert.equal(s.accepted_transaction.txid,tx.txid);assert.equal(s.accepted_transaction.hex,tx.hex);assert(!s.accepted_transaction.blockhash);
 assert(BigInt(s.mtp_at_broadcast)>BigInt(term.refund_locktime));
 const bytes=Buffer.from(tx.hex,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const outpoint=read(36);assert.equal(`${Buffer.from(outpoint.subarray(0,32)).reverse().toString('hex')}:${outpoint.readUInt32LE(32)}`,`${p.funding_txid}:0`);
 assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=read(8),destination=read(count());assert.equal(destination.toString('hex'),term.refund_script);
 assert.equal(count(),3);const signature=read(count());assert.equal(count(),0);const script=read(count());
 assert.equal(script.toString('hex'),htlcScript(term,terms.secret_hash).toString('hex'));
 const lock=read(4);assert.equal(BigInt(lock.readUInt32LE()),BigInt(term.refund_locktime));assert.equal(offset,bytes.length);
 const output=Buffer.concat([amount,field(destination)]),base=Buffer.concat([version,Buffer.from([1]),outpoint,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(Buffer.from(double(base)).reverse().toString('hex'),p.refund_txid);
 const sighash=double(Buffer.concat([version,double(outpoint),double(sequence),outpoint,field(script),u64(term.amount),sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.refund_pubkey,'hex'),{prehash:false,lowS:true,format:'der'}),'BIP143 refund signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();assert(fee<=1000n&&fee<=BigInt(term.fee_cap));assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 assert.equal(fee,BigInt(Math.ceil((base.length*3+bytes.length+73-signature.length)/4)*2));
 return signatures;
}
const paths=process.argv.slice(2);assert(paths.length>0,'provide both chains and refund legs');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);const direction=`${p.chain}/${p.leg}`;assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.supervised=null;},v=>{v.supervised.broadcasts_at_crash=2;},v=>{v.supervised.quotes_after_stop++;},
  v=>{v.supervised.wrong_signing_key_kept=false;},v=>{v.supervised.child_reaped_on_stop=false;},v=>{v.supervised.events[1].exit_code=0;},
  v=>{v.funding_txid='00'.repeat(32);},v=>{v.input_transaction.vout[0].value+=1;},v=>{v.supervised.mtp_at_broadcast='0';},
  v=>{v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff';},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement[v.leg].amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains and refund legs');
console.log(JSON.stringify({status:'passed',directions:[...seen],funding_signatures:4,refund_signatures:4,event_signature_checks:signatures,tamper_rejections:negatives}));
