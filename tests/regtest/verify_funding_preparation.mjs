import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {secp256k1} from '@noble/curves/secp256k1.js';

const hash=(name,data)=>createHash(name).update(data).digest();
const sha=data=>hash('sha256',data);
const double=data=>sha(sha(data));
const join=parts=>Buffer.concat(parts);
const u32=value=>{const b=Buffer.alloc(4);b.writeUInt32LE(value);return b;};
const u64=value=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(value));return b;};
const field=bytes=>{assert(bytes.length<253);return join([Buffer.from([bytes.length]),bytes]);};
export function htlcScript(term,secretHash) {
 let lock=BigInt(term.refund_locktime);assert(lock>=500000000n && lock<=4294967295n);
 const encoded=[];while(lock>0n){encoded.push(Number(lock&255n));lock>>=8n;}if(encoded.at(-1)&128)encoded.push(0);
 return join([Buffer.from('6382012088a820','hex'),Buffer.from(secretHash,'hex'),
  Buffer.from('8821','hex'),Buffer.from(term.redeem_pubkey,'hex'),Buffer.from('ac67','hex'),
  Buffer.from([encoded.length,...encoded]),Buffer.from('b17521','hex'),Buffer.from(term.refund_pubkey,'hex'),Buffer.from('ac68','hex')]);
}
export function verifyRedeem(raw,term,fundingTxid,secretHash) {
 const bytes=Buffer.from(raw.hex,'hex');let offset=0;
 const take=n=>{assert(offset+n<=bytes.length);const out=bytes.subarray(offset,offset+n);offset+=n;return out;};
 const count=()=>{const n=take(1)[0];assert(n<253);return n;};
 const version=take(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const outpoint=take(36);assert.equal(Buffer.from(outpoint.subarray(0,32)).reverse().toString('hex'),fundingTxid);
 assert.equal(outpoint.readUInt32LE(32),0);assert.equal(count(),0);
 const sequence=take(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=take(8);const destination=take(count());
 assert.equal(destination.toString('hex'),term.payout_script);
 assert.equal(count(),4);const signature=take(count());const secret=take(count());
 assert.equal(secret.length,32);assert.equal(sha(secret).toString('hex'),secretHash);
 assert.equal(take(count()).toString('hex'),'01');const script=take(count());
 assert.equal(script.toString('hex'),htlcScript(term,secretHash).toString('hex'));
 const lock=take(4);assert.equal(lock.readUInt32LE(),0);assert.equal(offset,bytes.length);
 const output=join([amount,field(destination)]);
 const base=join([version,Buffer.from([1]),outpoint,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(Buffer.from(double(base)).reverse().toString('hex'),raw.txid);
 const sighash=double(join([version,double(outpoint),double(sequence),outpoint,field(script),
  u64(term.amount),sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);
 assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.redeem_pubkey,'hex'),
  {prehash:false,lowS:true,format:'der'}),'BIP143 redeem signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();
 assert(fee>0n && fee<=BigInt(term.fee_cap));assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 assert(fee>=BigInt(Math.ceil((base.length*3+bytes.length)/4)*2));
 return secret.toString('hex');
}
export function parseFunding(raw) {
 const bytes=Buffer.from(raw,'hex');let offset=0;
 const take=n=>{assert(offset+n<=bytes.length);const out=bytes.subarray(offset,offset+n);offset+=n;return out;};
 const byte=()=>take(1)[0];
 const count=()=>{const n=byte();assert(n<253);return n;};
 const version=take(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(byte(),0);assert.equal(byte(),1);
 const n=count();assert(n>=1 && n<=16);const inputs=[];
 for(let i=0;i<n;i++) {
  const outpoint=take(36);const script=take(count());const sequence=take(4);
  assert.equal(script.length,0);assert.equal(sequence.readUInt32LE(),0xfffffffd);
  inputs.push({outpoint,sequence});
 }
 assert.equal(count(),2);const outputs=[];
 for(let i=0;i<2;i++) {const value=take(8);const script=take(count());outputs.push({value,script});}
 for(const input of inputs) {assert.equal(count(),2);input.signature=take(count());input.publicKey=take(count());}
 const lock=take(4);assert.equal(lock.readUInt32LE(),0);assert.equal(offset,bytes.length);
 const base=join([version,Buffer.from([inputs.length]),...inputs.flatMap(i=>[i.outpoint,Buffer.from([0]),i.sequence]),
  Buffer.from([2]),...outputs.flatMap(o=>[o.value,field(o.script)]),lock]);
 return {bytes,base,version,lock,inputs,outputs};
}
export function verifyFunding(saved,expectedAmount,expectedWitnessScript,{feeCap=700n,fixedFee,allowHighS=false}={}) {
 const record=saved.frozen_funding;const tx=parseFunding(record.raw_hex);
 const txid=Buffer.from(double(tx.base)).reverse().toString('hex');
 assert.equal(txid,record.txid);
 assert.equal(saved.funding_released,false);assert.equal(saved.pending_funds,0);
 assert.equal(tx.inputs.length,record.prevouts.length);
 assert.equal(tx.outputs[0].value.readBigUInt64LE(),expectedAmount);
 assert.equal(tx.outputs[0].script.length,34);assert.equal(tx.outputs[0].script.subarray(0,2).toString('hex'),'0020');
 if(expectedWitnessScript)assert.equal(tx.outputs[0].script.toString('hex'),`0020${sha(expectedWitnessScript).toString('hex')}`);
 assert.equal(tx.outputs[1].script.length,22);assert.equal(tx.outputs[1].script.subarray(0,2).toString('hex'),'0014');
 assert(tx.outputs[1].value.readBigUInt64LE()>=10546n);
 const hashPrevouts=double(join(tx.inputs.map(i=>i.outpoint)));
 const hashSequence=double(join(tx.inputs.map(i=>i.sequence)));
 const hashOutputs=double(join(tx.outputs.flatMap(o=>[o.value,field(o.script)])));
 let total=0n;
 tx.inputs.forEach((input,index)=>{
  const prevout=record.prevouts[index];
  assert.equal(Buffer.from(input.outpoint.subarray(0,32)).reverse().toString('hex'),prevout.txid);
  assert.equal(input.outpoint.readUInt32LE(32).toString(),prevout.vout);
  assert.equal(input.publicKey.length,33);
  const script=Buffer.from(prevout.script_pubkey,'hex');
  assert.equal(script.length,22);assert.equal(script.subarray(0,2).toString('hex'),'0014');
  assert.equal(hash('ripemd160',sha(input.publicKey)).toString('hex'),script.subarray(2).toString('hex'));
  assert.equal(tx.outputs[1].script.toString('hex'),script.toString('hex'));
  assert.equal(input.signature.at(-1),1);
  const scriptCode=join([Buffer.from('76a914','hex'),script.subarray(2),Buffer.from('88ac','hex')]);
  const sighash=double(join([tx.version,hashPrevouts,hashSequence,input.outpoint,field(scriptCode),
   u64(prevout.amount_sat),input.sequence,hashOutputs,tx.lock,u32(1)]));
  assert(secp256k1.verify(input.signature.subarray(0,-1),sighash,input.publicKey,
   {prehash:false,lowS:!allowHighS,format:'der'}),'BIP143 funding signature');
  total+=BigInt(prevout.amount_sat);
 });
 const output=tx.outputs.reduce((sum,o)=>sum+o.value.readBigUInt64LE(),0n);
 const fee=total-output;assert(fee>0n && fee<=feeCap);
 const maximumWeight=tx.base.length*3+tx.bytes.length+tx.inputs.reduce((n,i)=>n+73-i.signature.length,0);
 assert.equal(fee,fixedFee ?? BigInt(Math.ceil(maximumWeight/4)*2));
 assert.equal(saved.funding_input_locators.funding_txid,txid);
 return Number(fee);
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
const paths=process.argv.slice(2);assert(paths.length>0);let signatures=0;let negatives=0;const reports=[];
for(const path of paths) {
 const report=JSON.parse(readFileSync(path,'utf8'));
 assert.equal(report.schema,'native-funding-preparation-evidence-v1');assert.equal(report.status,'passed');
 const electrum=report.source==='electrum';
 if(electrum){
  assert.deepEqual(Object.keys(report.electrum_methods).sort(),['bitcoin','purity']);
  for(const methods of Object.values(report.electrum_methods)){
   assert(methods.includes('blockchain.transaction.id_from_pos')&&methods.includes('blockchain.estimatefee'));
   assert(methods.every(method=>method.startsWith('blockchain.')||method==='server.version'));
  }
 }else assert.deepEqual(report.nodes,{bitcoin:310100,purity:290400});
 assert.equal(report.cases.length,report.checkpoint_matrix?2:6);assert.equal(report.second_mempool_empty,true);
 for(const entry of report.cases) {
  const saved=entry.observation;
  if(!entry.case.endsWith('_success')) {
   assert(saved.result.Err);assert.equal(saved.pending_funds,0);assert.equal(saved.frozen_funding,null);
   assert.equal(saved.signer_calls,entry.case==='post_sign_tip'?1:0);
   if(entry.case==='post_sign_tip')assert.deepEqual(saved.watch_reorg_pending,{first:true,second:true});
   else assert.equal(saved.revision,saved.before_revision);
   continue;
  }
  const first=entry.case==='first_success';
  const expected=(first!==report.reverse)?100000000n:100000n;
  assert.equal(verifyFunding(saved,expected),entry.verified_fee_sat);signatures+=saved.frozen_funding.prevouts.length;
  assert.equal(saved.frozen_funding.txid,entry.decoder.txid);
  const restart=entry.restart;
  assert(restart.result.Ok.AlreadyFrozen);assert.equal(restart.signer_calls,0);
  assert.deepEqual(restart.frozen_funding,saved.frozen_funding);
  assert.equal(restart.pending_funds,0);assert.equal(restart.funding_released,false);
  const changed=structuredClone(saved);
  changed.frozen_funding.prevouts[0].amount_sat=(BigInt(changed.frozen_funding.prevouts[0].amount_sat)+1n).toString();
  assert.throws(()=>verifyFunding(changed,expected),/BIP143 funding signature/);negatives++;
 }
 if(report.first_broadcast_source==='native_agent') {
  assert.equal(report.first_fixture_broadcast,null);
  assert.equal(report.funding_queue.length,2);
  for(const evidence of report.funding_queue) {
   const saved=report.cases.find(entry=>entry.case===`${evidence.leg}_success`).observation;
   const txid=saved.frozen_funding.txid;
   const trade=evidence.trade_id;
   assert.equal(evidence.await_watch.result.Ok,'AwaitWatch');
   assert.deepEqual(evidence.disabled.funding_queues,[]);
   assert.deepEqual(evidence.capped.funding_queues,[{trade_id:trade,status:'local_policy_rejected'}]);
   assert.equal(evidence.capped.safety_paused_trades,0);
   assert.deepEqual(evidence.queued.funding_queues,[{trade_id:trade,status:{Queued:{txid}}}]);
   assert.deepEqual(evidence.withdrawn.funding_queues,[]);
   assert.deepEqual(evidence.withdrawn.funding_dispatches,electrum?[]:[{trade_id:trade,status:'no_local_policy'}]);
   assert.deepEqual(evidence.restart.result.Ok,{AlreadyQueued:{txid}});
   assert.equal(evidence.restart.revision,evidence.restart.before_revision);
   assert.deepEqual(evidence.restart.frozen_funding,saved.frozen_funding);
   assert.deepEqual(evidence.restart.funding_actions,[{type:'BROADCAST_FUNDING',txid,raw_hex:saved.frozen_funding.raw_hex}]);
   assert.equal(evidence.quote_calls_added,0);
   if(evidence.leg==='first') {
    assert.deepEqual(evidence.dispatch_next_cycle.funding_dispatches,[{trade_id:trade,status:'broadcast_accepted'}]);
    assert.deepEqual(evidence.dispatch_next_cycle.funding_queues,electrum?[{trade_id:trade,status:{AlreadyQueued:{txid}}}]:[]);
    if(electrum)assert.equal(evidence.dispatch_next_cycle.funding_dispatch_configured,true);
   } else {
    assert(evidence.continuous_cycles.length>=2);
    for(const cycle of evidence.continuous_cycles) {
     assert.deepEqual(cycle.funding_queues,[{trade_id:trade,status:{AlreadyQueued:{txid}}}]);
     assert.deepEqual(cycle.funding_dispatches,electrum?[]:[{trade_id:trade,status:'no_local_policy'}]);
    }
   }
  }
  assert.equal(report.funding_queue_failures.length,report.checkpoint_matrix?0:1);
  if(report.funding_queue_failures.length){
   const failure=report.funding_queue_failures[0];
   assert.equal(failure.case,'opposite_chain_unavailable');
   assert(failure.failure.result.Err);
   assert.deepEqual(failure.failure.watch_reorg_pending,{first:true,second:true});
   assert.equal(failure.failure.pending_funds,0);
   assert.deepEqual(failure.failure.frozen_funding,failure.before.frozen_funding);
   assert.equal(failure.restart.result.Ok,'Blocked');
   assert.equal(failure.restart.revision,failure.failure.revision);
  }
 }
 reports.push({path,cases:report.cases.length,status:'passed'});
}
console.log(JSON.stringify({reports,funding_signatures:signatures,tampered_prevout_rejections:negatives},null,2));

}
