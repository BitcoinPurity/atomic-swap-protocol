import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {validateReceiptCheckpointNativeRun,validateReceiptCheckpointSignature,validateReceiptCheckpointEdge} from '../regtest/verify_receipt_checkpoint.mjs';
const trade='11'.repeat(32),other='22'.repeat(32),action='bb'.repeat(32);
const sha=v=>createHash('sha256').update(v).digest('hex');
function snapshot(rows) {
 return {sealed_rows:rows,writer_epoch:rows[0],actual_digest:sha(JSON.stringify(rows)),current_digest:sha(JSON.stringify(rows)),pending:null,
  trades:rows[1].map(([id,revision,state])=>({id,revision,sealed_digest:sha(state)})),
  outbox:rows[2].map(([trade,id,payload,sent])=>({trade,id,sent,sealed_digest:sha(payload)}))};
}
function edge(operation,phase) {
 const rows=[3,[[trade,7,'00'],[other,2,'cc']],operation==='ack'?[[trade,action,'33',0]]:[]];
 const b=snapshot(rows),claim=structuredClone(rows);claim[0]++;
 const crows=structuredClone(claim),committed=['after_state_commit','after_finish'].includes(phase);
 if(committed) {
  if(operation!=='ack'){crows[1][0][1]++;crows[1][0][2]='ff';}
  if(operation==='proposal'||operation==='queue')crows[2].push([trade,action,'44',0]);
  if(operation==='ack')crows[2][0][3]=1;
 }
 const c=snapshot(crows),previous=sha(JSON.stringify(claim));
 if(phase==='after_prepare'||phase==='after_state_commit'){
  c.current_digest=previous;c.pending=[previous,committed?c.actual_digest:'dd'.repeat(32)];
 }
 return {operation,phase,exit_code:{before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84}[phase],
  marker:{fixture_checkpoint_exit:{phase,ordinal:1}},before_disk:b,crashed_disk:c};
}
test('receipt checkpoint edges distinguish writer takeover commit and ACK without changing trade revision',()=>{
 for(const op of ['proposal','signature','queue','ack'])for(const phase of ['before_prepare','after_prepare','after_state_commit','after_finish'])
  assert.equal(validateReceiptCheckpointEdge(edge(op,phase),trade),['after_state_commit','after_finish'].includes(phase));
});
test('receipt checkpoint rejects invented commits wrong pending digest and cross-trade changes',()=>{
 for(const op of ['proposal','signature','queue','ack'])for(const phase of ['before_prepare','after_prepare','after_state_commit','after_finish']) {
  const r=edge(op,phase);
  const changes=[x=>{x.exit_code=99;},x=>{x.marker.fixture_checkpoint_exit.ordinal=2;},
   x=>{x.crashed_disk.writer_epoch++;},x=>{x.crashed_disk.trades[1].revision++;},
   x=>{x.crashed_disk.actual_digest='ee'.repeat(32);},x=>{x.crashed_disk.outbox=[];x.crashed_disk.sealed_rows[1][0][1]++;}];
  if(r.crashed_disk.pending)changes.push(x=>{x.crashed_disk.pending[0]='ee'.repeat(32);});
  for(const change of changes){const c=structuredClone(r);change(c);assert.throws(()=>validateReceiptCheckpointEdge(c,trade));}
 }
});

test('private proposals and public receipts sign different mandatory protocol domains',()=>{
 const key=Buffer.alloc(32);key[31]=1;
 const author=Buffer.from(schnorr.getPublicKey(key)).toString('hex'),network='55'.repeat(32),agreement='66'.repeat(32);
 const proof={receipt_id:'77'.repeat(32),receipt_body:{fixture:'receipt-checkpoint-domain'}};
 for(const [type,protocol] of [['RECEIPT_PROPOSE','purity-swap'],['TRADE_RECEIPT','purity-order']]){
  for(const wrong of [false,true]){
   const body={protocol:wrong?(protocol==='purity-swap'?'purity-order':'purity-swap'):protocol,protocol_version:'1',message_type:type,
    author_pubkey:author,network_context:network,nonce:'88'.repeat(32),created_at:'100',expires_at:'3700',
    payload:type==='RECEIPT_PROPOSE'?{trade_id:trade,agreement_id:agreement,...proof}:proof};
   const tag=Buffer.from(sha('Purity/'+body.protocol+'/1/'+type),'hex');
   const id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
   const event={...body,event_id:id,signature:Buffer.from(schnorr.sign(Buffer.from(id,'hex'),key,Buffer.alloc(32))).toString('hex')};
   const verify=()=>validateReceiptCheckpointSignature(event,type,proof,author,network,trade,agreement);
   if(wrong)assert.throws(verify);else assert.doesNotThrow(verify);
  }
 }
});

test('a native receipt recovery cannot pass by suppressing a backend failure',()=>{
 const run={exit_code:0,guarded_writer_refused:false,stdout_empty:false,cycle:{backend_errors:0}};
 assert.doesNotThrow(()=>validateReceiptCheckpointNativeRun(run));
 for(const fields of [{cycle:{backend_errors:1}},{cycle:{}},{exit_code:1},{guarded_writer_refused:true},{stdout_empty:true}])
  assert.throws(()=>validateReceiptCheckpointNativeRun({...run,...fields}));
});
