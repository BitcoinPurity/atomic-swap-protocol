import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyContinuousReceipts} from '../regtest/verify_receipt_continuous.mjs';

const sha=b=>createHash('sha256').update(b).digest();
const kinds=['default_disabled','review_only','private_created','private_delivered','public_signed',
 'public_queued','public_sent','public_received','cached_reapproval','revoked_restart'];
function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-public-receipt-relay-2026-10-07/forward-final.json.gz')));
 const events=p.public_receipt_relays.map(r=>r.event);
 const proposals=events.map((e,i)=>{
  const {event_id,signature,...v}=e;v.protocol='purity-swap';v.message_type='RECEIPT_PROPOSE';
  v.payload={...v.payload,trade_id:v.payload.receipt_body.trade_id,agreement_id:v.payload.receipt_body.agreement_id};
  const tag=sha(Buffer.from('Purity/purity-swap/1/RECEIPT_PROPOSE'));
  const id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(v))])),key=Buffer.alloc(32);key[31]=i%2===0?1:Math.floor(i/2)+2;
  return {...v,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
 });
 const participants=events.map((e,j)=>({trade_index:Math.floor(j/2),party:j%2,client:j%2===0?0:Math.floor(j/2)+1,
  trade_id:e.payload.receipt_body.trade_id}));
 const policy=p.public_receipt_relays[0].cases.find(r=>r.kind==='queued').publication_request?.policy??{};
 const phases=kinds.map((kind,n)=>{
  const configurations=[0,1,2].map(client=>{
   const owned=participants.map((v,j)=>({...v,j})).filter(v=>v.client===client);
   if(n===0||n===9)return {};
   if(n===7)return {public_receipt_inbox:owned.map(v=>({trade_id:v.trade_id,policy}))};
   return {...(n===3?{relay_inbox:owned.map(v=>({trade_id:v.trade_id}))}:{}),relay_outbox:owned.map(({trade_id,j})=>({trade_id,
    ...(n===1?{receipt_proposal:{policy}}:{}),
    ...(n===2||n===8?{receipt_proposal:{policy,approve:{receipt_id:events[j].payload.receipt_id,lifetime_seconds:n===8?600:3600}}}:{}),
    ...(n===3?{send_receipt_proposals:true}:{}),
    ...(n===4||n===8?{public_receipt:{policy,approve:{receipt_id:events[j].payload.receipt_id,lifetime_seconds:n===8?600:3600}}}:{}),
    ...(n===5||n===8?{public_receipt_publication:{policy,approve:{event_id:events[j].event_id},send:false}}:{}),
    ...(n===6?{public_receipt_publication:{policy,send:true}}:{})}))};
  });
  const processes=[0,1,2].map(client=>({observation_budget_seconds:n===8?300:180,gate_cycles:4,gate_elapsed_ms:10,continuous:true,pid:100+client,exit_code:0,log_sha256:'aa'.repeat(32),
   cycles:[0,1,2,3].map(c=>{
    const owned=participants.map((v,j)=>({...v,j})).filter(v=>v.client===client);
    const rows=(status,field)=>owned.map(v=>({trade_id:v.trade_id,status,...(field?{event:field[v.j]}:{})}));
    return {backend_errors:0,receipt_proposals:n===1?rows('candidate'):n===2?rows(c===0?'prepared':'already_prepared',proposals):n===8?rows('already_prepared',proposals):[],
     public_receipts:n===4?rows(c===0?'prepared':'already_prepared',events):n===8?rows('already_prepared',events):[],
     public_receipt_publications:n===5?rows(c===0?'queued':'already_authorized',events):n===8?rows('already_authorized',events):n===6?owned.map(v=>({trade_id:v.trade_id,status:'candidate',transport:{status:c===0?'transport_accepted':'no_pending',attempts:c===0?2:0,accepted_relays:c===0?2:0}})):[],
     relay_outbox:n===3&&c===0?owned.map(v=>({trade_id:v.trade_id,status:{message_type:'RECEIPT_PROPOSE',status:'transport_accepted',attempts:2,accepted_relays:2}})):[],
     public_receipt_inbox:n===7?owned.map(v=>({trade_id:v.trade_id,status:'verified_pair',receipt_id:events[v.j].payload.receipt_id,receipt_body:events[v.j].payload.receipt_body,
      event_ids:[events[v.j].event_id,events[v.j^1].event_id]})):[]};
   })}));
  const snapshots=events.map((e,j)=>({funds:{stable:true},snapshot:{
   local_receipt_proposals:n>=2?[{event:proposals[j]}]:null,
   peer_receipt_proposals:n>=3?[{event:proposals[j^1]}]:null,
   local_public_receipts:n>=4?[{event:e,peer_proposal_id:proposals[j^1].event_id,consented_at_utc:e.created_at}]:null,
   peer_public_receipts:n>=7?[{event:events[j^1]}]:null,
   public_receipt_publications:n>=5?[{event_id:e.event_id,authorized_at_utc:e.created_at}]:null,
   pending_public_receipts:n===5?[{id:e.event_id,payload:{type:'TRADE_RECEIPT',event:e}}]:[],
   latest_public_receipt_unacked:n===5?true:n>=4?false:null,
   latest_proposal_unacked:n===2?true:n>=2?false:null,
   pending_proposals:n===2?[{id:proposals[j].event_id,payload:{type:'RECEIPT_PROPOSE',event:proposals[j]}}]:[]}}));
  return {kind,configurations,processes,snapshots,publications:n===6?[0,1].flatMap(relay_index=>events.map(outer=>({relay_index,outer}))):[],
   private_publications:n===3?[0,1].flatMap(relay_index=>proposals.map(inner=>({relay_index,inner}))):[],
   stored:[n>=6?events:[],n>=6?events:[]]};
 });
 p.continuous_receipts={measurement_version:2,participants,phases,source_unchanged:true,runtime_calls_before:{bitcoin:{broadcasts:2,quotes:2},purity:{broadcasts:2,quotes:2}},
  runtime_calls_after:{bitcoin:{broadcasts:2,quotes:2},purity:{broadcasts:2,quotes:2}}};
 return p;
}

test('persistent receipt phases preserve independent grants and exact event histories',()=>{
 assert.deepEqual(verifyContinuousReceipts(example()),{continuous_receipt_phases:10,continuous_receipt_clients:3,continuous_receipt_signatures:4});
});

test('continuous evidence rejects missing cycles, errors, repeats, renewal and implicit publication',()=>{
 const changes=[
  r=>{r.source_unchanged=false;},r=>{r.runtime_calls_after.bitcoin.broadcasts++;},
  r=>{r.phases[2].processes[0].continuous=false;},r=>{r.phases[2].processes[0].exit_code=1;},
  r=>{r.phases[2].processes[0].cycles.pop();},r=>{r.phases[3].processes[0].cycles[1].backend_errors=1;},
  r=>{delete r.phases[4].processes[0].cycles[1].backend_errors;},
  r=>{r.phases[4].snapshots[0].snapshot.local_public_receipts[0].event.signature='00'.repeat(64);},
  r=>{r.phases[8].snapshots[0].snapshot.local_public_receipts[0].event.expires_at='1';},
  r=>{r.phases[3].snapshots[0].snapshot.peer_receipt_proposals=[];},
  r=>{r.phases[4].publications=r.phases[6].publications;},
  r=>{r.phases[6].publications.push(r.phases[6].publications[0]);},
  r=>{r.phases[6].processes[0].cycles[1].public_receipt_publications[0].transport.attempts=2;},
  r=>{r.phases[8].snapshots[0].snapshot.pending_public_receipts=r.phases[5].snapshots[0].snapshot.pending_public_receipts;},
  r=>{r.phases[7].processes[0].cycles[0].public_receipt_inbox[0].receipt_body={};},
  r=>{r.phases[5].configurations[0].relay_outbox[0].public_receipt_publication.send=true;},
  r=>{r.phases[9].configurations[0].relay_outbox=[];},
  r=>{r.phases[8].snapshots[0].funds.stable=false;},
 ];
 for(const change of changes){const p=example();change(p.continuous_receipts);assert.throws(()=>verifyContinuousReceipts(p));}
});

test('each trade must have its own single creation and accepted send',()=>{
 for(const [phase,field] of [[2,'receipt_proposals'],[4,'public_receipts'],[5,'public_receipt_publications']]) {
  const p=example(),rows=p.continuous_receipts.phases[phase].processes[0].cycles;
  rows[0][field][1].status=phase===5?'already_authorized':'already_prepared';
  rows[1][field][0].status=phase===5?'queued':'prepared';
  assert.throws(()=>verifyContinuousReceipts(p));
 }
 const p=example(),rows=p.continuous_receipts.phases[6].processes[0].cycles;
 rows[0].public_receipt_publications[1].transport={status:'no_pending',attempts:0,accepted_relays:0};
 rows[1].public_receipt_publications[0].transport={status:'transport_accepted',attempts:2,accepted_relays:2};
 assert.throws(()=>verifyContinuousReceipts(p));
});

 test('public pair order is local signer then peer signer for either party',()=>{
 const p=example();assert.doesNotThrow(()=>verifyContinuousReceipts(p));
 p.continuous_receipts.phases[7].processes[1].cycles[0].public_receipt_inbox[0].event_ids.reverse();
 assert.throws(()=>verifyContinuousReceipts(p));
});

test('the observation gate requires four cycles before its bounded deadline',()=>{
 for(const change of [r=>{delete r.phases[8].processes[0].gate_cycles;},
  r=>{r.phases[8].processes[0].gate_cycles=3;},r=>{r.phases[8].processes[0].gate_elapsed_ms=300001;},
  r=>{r.phases[8].processes[0].observation_budget_seconds=180;},
  r=>{r.phases[7].processes[0].observation_budget_seconds=300;},r=>{r.measurement_version=3;},r=>{delete r.measurement_version;}]) {
  const p=example();change(p.continuous_receipts);assert.throws(()=>verifyContinuousReceipts(p));
 }
});
