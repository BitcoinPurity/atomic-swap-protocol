import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';

const sha=b=>createHash('sha256').update(b).digest();
const kinds=['default_disabled','review_only','private_created','private_delivered','public_signed',
 'public_queued','public_sent','public_received','cached_reapproval','revoked_restart'];
const list=v=>v??[];
function wire(e,type,protocol) {
 assert.equal(e.message_type,type);assert.equal(e.protocol,protocol);assert.equal(e.protocol_version,'1');
 const {event_id,signature,...v}=e,tag=sha(Buffer.from(`Purity/${protocol}/1/${type}`));
 assert.equal(event_id,sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(v))])).toString('hex'));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(e.author_pubkey,'hex')));
}

export function verifyContinuousReceipts(p) {
 const r=p.continuous_receipts;if(r==null)return {};
 assert.equal(r.measurement_version,2);
 assert.equal(r.source_unchanged,true);assert.deepEqual(r.runtime_calls_after,r.runtime_calls_before);
 for(const chain of ['bitcoin','purity'])for(const key of ['broadcasts','quotes'])
  assert(Number.isSafeInteger(r.runtime_calls_before[chain][key])&&r.runtime_calls_before[chain][key]>=0);
 assert.deepEqual(r.phases.map(row=>row.kind),kinds);
 assert.equal(r.participants.length,4);
 const signatures=r.phases[4].snapshots.map(v=>v.snapshot.local_public_receipts[0].event);
 const proposals=r.phases[2].snapshots.map(v=>v.snapshot.local_receipt_proposals[0].event);
 assert.equal(new Set(signatures.map(e=>e.event_id)).size,4);
 assert.equal(new Set(proposals.map(e=>e.event_id)).size,4);
 for(const [j,v] of r.participants.entries()) {
  const index=Math.floor(j/2),party=j%2,trade=p.trades[index];
  assert.deepEqual(v,{trade_index:index,party,client:party===0?0:index+1,trade_id:trade.accept.payload.trade_id});
  const claim=p.live_receipts[index*2+party].receipt,e=signatures[j],proposal=proposals[j];
  const author=party===0?p.order.author_pubkey:trade.take.author_pubkey;
  wire(e,'TRADE_RECEIPT','purity-order');wire(proposal,'RECEIPT_PROPOSE','purity-swap');
  for(const signed of [e,proposal]) {
   assert.equal(signed.author_pubkey,author);assert.equal(signed.network_context,p.order.network_context);
   assert.equal(signed.payload.receipt_id,claim.receipt_id);assert.deepEqual(signed.payload.receipt_body,claim.receipt_body);
   assert.equal(BigInt(signed.expires_at)-BigInt(signed.created_at),3600n);
  }
  assert.equal(proposal.payload.trade_id,v.trade_id);
  assert.equal(proposal.payload.agreement_id,trade.accept.payload.agreement_id);
  assert.deepEqual(e.payload,signatures[j^1].payload);
 }
 const funds=r.phases[0].snapshots.map(v=>v.funds);
 for(const [n,row] of r.phases.entries()) {
  assert.equal(row.processes.length,3);assert.equal(new Set(row.processes.map(v=>v.pid)).size,3);
  assert.equal(row.configurations.length,3);assert.equal(row.snapshots.length,4);
  for(const [client,process] of row.processes.entries()) {
   assert.equal(process.continuous,true);assert.equal(process.exit_code,0);
   assert(Number.isSafeInteger(process.pid)&&process.pid>0);assert(/^[0-9a-f]{64}$/.test(process.log_sha256));
   assert(process.cycles.length>=4);
   assert.equal(process.observation_budget_seconds,n===8?300:180);
   assert(Number.isSafeInteger(process.gate_cycles)&&process.gate_cycles>=4&&process.gate_cycles<=process.cycles.length);
   assert(Number.isSafeInteger(process.gate_elapsed_ms)&&process.gate_elapsed_ms>=0&&process.gate_elapsed_ms<=process.observation_budget_seconds*1000);
   const owned=r.participants.map((v,j)=>({...v,j})).filter(v=>v.client===client);
   const config=row.configurations[client];
   if(n===0||n===9)assert.deepEqual(config,{});
   const outboxes=list(config.relay_outbox);
   assert.equal(outboxes.length,[1,2,3,4,5,6,8].includes(n)?owned.length:0);
   for(const [k,outbox] of outboxes.entries()) {
    const {j,trade_id}=owned[k];assert.equal(outbox.trade_id,trade_id);
    assert.equal(outbox.send_receipt_proposals===true,n===3);
    assert.equal(!!outbox.receipt_proposal,[1,2,8].includes(n));
    assert.equal(!!outbox.public_receipt,[4,8].includes(n));
    assert.equal(!!outbox.public_receipt_publication,[5,6,8].includes(n));
    for(const field of ['receipt_proposal','public_receipt'])if(outbox[field]) {
     const approve=outbox[field].approve;
     if(n===1)assert.equal(approve,undefined);
     else assert.deepEqual(approve,{receipt_id:signatures[j].payload.receipt_id,lifetime_seconds:n===8?600:3600});
    }
    if(outbox.public_receipt_publication) {
     assert.equal(outbox.public_receipt_publication.send,n===6);
     if(n===6)assert.equal(outbox.public_receipt_publication.approve,undefined);
     else assert.deepEqual(outbox.public_receipt_publication.approve,{event_id:signatures[j].event_id});
    }
   }
   if(n===3)assert.deepEqual(config.relay_inbox.map(v=>v.trade_id),owned.map(v=>v.trade_id));
   assert.equal(list(config.public_receipt_inbox).length,n===7?owned.length:0);
   for(const cycle of process.cycles)assert.equal(cycle.backend_errors,0);
   for(const [field,active,created] of [
    ['receipt_proposals',[1,2,8],'prepared'],['public_receipts',[4,8],'prepared'],
    ['public_receipt_publications',[5,6,8],'queued'],['public_receipt_inbox',[7],null]]) {
    const fresh=new Map(owned.map(v=>[v.trade_id,0])),transport=new Map(owned.map(v=>[v.trade_id,0]));
    for(const cycle of process.cycles) {
     const reports=cycle[field];assert(Array.isArray(reports));assert.equal(reports.length,active.includes(n)?owned.length:0);
     assert.deepEqual(reports.map(v=>v.trade_id).sort(),active.includes(n)?owned.map(v=>v.trade_id).sort():[]);
     for(const report of reports) {
      const {j}=owned.find(v=>v.trade_id===report.trade_id);
      if(field==='public_receipt_inbox') {
       assert.equal(report.status,'verified_pair');assert.equal(report.receipt_id,signatures[j].payload.receipt_id);
       assert.deepEqual(report.receipt_body,signatures[j].payload.receipt_body);
       assert.deepEqual(report.event_ids,[signatures[j].event_id,signatures[j^1].event_id]);
      } else if(n===1||n===6) {
       assert.equal(report.status,'candidate');
       if(n===6) {
        const t=report.transport;assert(['transport_accepted','no_pending'].includes(t.status));
        assert.equal(t.attempts,t.status==='transport_accepted'?2:0);
        assert.equal(t.accepted_relays,t.status==='transport_accepted'?2:0);
        if(t.status==='transport_accepted')transport.set(report.trade_id,transport.get(report.trade_id)+1);
       }
      } else {
       const cached=field==='public_receipt_publications'?'already_authorized':'already_prepared';
       assert([created,cached].includes(report.status));if(n===8)assert.equal(report.status,cached);
       if(report.status===created)fresh.set(report.trade_id,fresh.get(report.trade_id)+1);
       assert.deepEqual(report.event,field==='receipt_proposals'?proposals[j]:signatures[j]);
      }
     }
    }
    if(field==='receipt_proposals'&&n===2||field==='public_receipts'&&n===4||field==='public_receipt_publications'&&n===5)
     assert([...fresh.values()].every(v=>v===1));
    if(n===6&&field==='public_receipt_publications')assert([...transport.values()].every(v=>v===1));
   }
   const privateSends=process.cycles.flatMap(c=>c.relay_outbox).filter(v=>v.status.attempts>0);
   assert.equal(privateSends.length,n===3?owned.length:0);
   assert.equal(new Set(privateSends.map(v=>v.trade_id)).size,privateSends.length);
   for(const send of privateSends) {
    assert(owned.some(v=>v.trade_id===send.trade_id));
    assert.equal(send.status.message_type,'RECEIPT_PROPOSE');assert.equal(send.status.status,'transport_accepted');
    assert.equal(send.status.attempts,2);assert.equal(send.status.accepted_relays,2);
   }
  }
  assert.equal(row.publications.length,n===6?8:0);assert.equal(row.private_publications.length,n===3?8:0);
  for(const relay_index of [0,1]) {
   const published=row.publications.filter(v=>v.relay_index===relay_index).map(v=>v.outer);
   const private_=row.private_publications.filter(v=>v.relay_index===relay_index).map(v=>v.inner);
   assert.deepEqual(published.map(e=>e.event_id).sort(),n===6?signatures.map(e=>e.event_id).sort():[]);
   assert.deepEqual(private_.map(e=>e.event_id).sort(),n===3?proposals.map(e=>e.event_id).sort():[]);
   for(const event of published)assert.deepEqual(event,signatures.find(v=>v.event_id===event.event_id));
   for(const event of private_)assert.deepEqual(event,proposals.find(v=>v.event_id===event.event_id));
   assert.deepEqual(row.stored[relay_index].map(e=>e.event_id).sort(),n>=6?signatures.map(e=>e.event_id).sort():[]);
   for(const event of row.stored[relay_index])assert.deepEqual(event,signatures.find(v=>v.event_id===event.event_id));
  }
  for(const [j,{snapshot:s,funds:f}] of row.snapshots.entries()) {
   assert.deepEqual(f,funds[j]);
   for(const [field,start,expected] of [['local_receipt_proposals',2,proposals[j]],['peer_receipt_proposals',3,proposals[j^1]],
    ['local_public_receipts',4,signatures[j]],['peer_public_receipts',7,signatures[j^1]]]) {
    const records=list(s[field]);assert.equal(records.length,n>=start?1:0);
    if(n>=start) {
     assert.deepEqual(records[0].event,expected);
     if(field==='local_public_receipts') {
      assert.equal(records[0].peer_proposal_id,proposals[j^1].event_id);
      assert.equal(records[0].consented_at_utc,signatures[j].created_at);
     }
     if(n>start)assert.deepEqual(records,r.phases[start].snapshots[j].snapshot[field]);
    }
   }
   const grants=list(s.public_receipt_publications);assert.equal(grants.length,n>=5?1:0);
   if(n>=5) {
    assert.equal(grants[0].event_id,signatures[j].event_id);
    assert(BigInt(grants[0].authorized_at_utc)>=BigInt(signatures[j].created_at));
    assert(BigInt(grants[0].authorized_at_utc)<BigInt(signatures[j].expires_at));
    if(n>5)assert.deepEqual(grants,r.phases[5].snapshots[j].snapshot.public_receipt_publications);
   }
   assert.deepEqual(s.pending_public_receipts,n===5?[{id:signatures[j].event_id,payload:{type:'TRADE_RECEIPT',event:signatures[j]}}]:[]);
   assert.deepEqual(s.pending_proposals,n===2?[{id:proposals[j].event_id,payload:{type:'RECEIPT_PROPOSE',event:proposals[j]}}]:[]);
   assert.equal(s.latest_public_receipt_unacked,n===5?true:n>=4?false:null);
   assert.equal(s.latest_proposal_unacked,n===2?true:n>=2?false:null);
  }
 }
 return {continuous_receipt_phases:10,continuous_receipt_clients:3,continuous_receipt_signatures:4};
}
