import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyNativePublicReceiptPublicationAgents} from '../regtest/verify_multi_taker.mjs';

function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-public-receipt-relay-2026-10-07/forward-final.json.gz')));
 p.public_receipt_publication_agents=p.public_receipt_relays.map(row=>{
  const seeded=row.cases.find(r=>r.kind==='signature').result,e=row.event;
  const grants=row.cases.find(r=>r.kind==='queued').result.public_receipt_publications;
  const kinds=['default_disabled','private_grant_only','signature_grant_only','review_only','send_without_queue',
   'wrong_approval','queue_and_send_same_cycle','queue_revoked','restart_disabled','pending_wrong_approval',
   'exact_rejected_retry','exact_accepted_retry','acknowledged_not_reactivated','restart_revoked'];
  const cases=kinds.map((kind,i)=>{
   const configured=[3,4,5,6,7,9,10,11,12].includes(i),approval=[5,6,9,12].includes(i);
   const receipt_config={trade_id:e.payload.receipt_body.trade_id,
    ...(configured?{public_receipt_publication:{policy:{},...([4,5,6,9,10,11,12].includes(i)?{send:true}:{}),
     ...(approval?{approve:{event_id:[5,9].includes(i)?'ab'.repeat(32):e.event_id}}:{})}}:{}),
    ...(i===1?{receipt_proposal:{policy:{}},send_receipt_proposals:true}:{}),
    ...(i===2?{public_receipt:{approve:{receipt_id:e.payload.receipt_id,lifetime_seconds:600}}}:{})};
   const result={status:[5,9].includes(i)?'approval_mismatch':i===6?'queued':i===12?'already_authorized':'candidate',
    receipt_id:e.payload.receipt_id,receipt_body:e.payload.receipt_body,event_id:e.event_id,
    first_tip:grants[0].first_tip,second_tip:grants[0].second_tip,
    ...([4,6,10,11,12].includes(i)?{transport:{status:i===10?'retryable':i===11?'transport_accepted':'no_pending',
     attempts:[10,11].includes(i)?2:0,accepted_relays:i===11?2:0}}:{}),...([6,12].includes(i)?{event:e}:{})};
   const snapshot={...seeded,public_receipt_publications:i>=6?grants:null,
    latest_public_receipt_unacked:i>=6&&i<=10,non_public_outbox_after:'unchanged'};
   return {kind,receipt_config,cycle:{public_receipt_publications:configured?[result]:[]},
    before:{...snapshot,public_receipt_publications:i===6?null:snapshot.public_receipt_publications,
     latest_public_receipt_unacked:i===6?false:i===11?true:snapshot.latest_public_receipt_unacked},snapshot,
    publications:Array.from({length:i>=11?4:i===10?2:0},()=>({outer:e}))};
  });
  const configuration_rejections=['uppercase_approval','non_boolean_send','unknown_approval_field','invalid_policy'].map(kind=>({kind,
   exit_code:1,stdout_empty:true,hashes_before:{journal_path:'aa'.repeat(32),checkpoint_path:'bb'.repeat(32)},
   hashes_after:{journal_path:'aa'.repeat(32),checkpoint_path:'bb'.repeat(32)}}));
  return {trade_index:row.trade_index,party:row.party,event:e,seeded,cases,stored:[[e],[e]],
   configuration_rejections,source_unchanged:true};
 });
 for(const r of p.public_receipt_publication_agents) {
  const {payload,event_id,signature,...header}=r.event;
  const contact=r.party===0?p.trades[r.trade_index].take.payload.contact:p.order.payload.contact;
  const body={...header,protocol:'purity-wire',message_type:'PRIVATE',payload:{
   recipient_mailbox:contact.recipient_mailbox,recipient_key_id:contact.recipient_key_id}};
  const sha=b=>createHash('sha256').update(b).digest(),tag=sha(Buffer.from('Purity/purity-wire/1/PRIVATE'));
  const id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])),key=Buffer.alloc(32);
  key[31]=r.party===0?1:r.trade_index+2;
  const outer={...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
  for(let i=1;i<r.cases.length;i++)r.cases[i].publications.push({outer},{outer});
 }
 return p;
}

test('native publication verification binds original signatures and distinct queue/send grants',()=>{
 assert.deepEqual(verifyNativePublicReceiptPublicationAgents(example()),{
  native_public_receipt_publication_agents:4,native_public_receipt_publication_cases:56,
  native_public_receipt_configuration_rejections:16});
});

test('native publication verifier rejects implied grants, early sends and reactivation',()=>{
 for(const mutate of [r=>{delete r.cases[6].receipt_config.public_receipt_publication.approve;},
  r=>{r.cases[6].publications=[{outer:r.event}];},r=>{r.cases[11].receipt_config.public_receipt_publication.send=false;},
  r=>{r.cases[12].snapshot.latest_public_receipt_unacked=true;},r=>{r.stored[0]=[];},
  r=>{r.configuration_rejections[0].hashes_after.journal_path='cc'.repeat(32);},
  r=>{r.cases[7].snapshot.local_public_receipts=[];},r=>{r.source_unchanged=false;}]) {
  const p=example();mutate(p.public_receipt_publication_agents[0]);assert.throws(()=>verifyNativePublicReceiptPublicationAgents(p));
 }
});


test('private-only permission keeps signed mailbox attempts distinct from public publication',()=>{
 const p=example();
 assert.equal(verifyNativePublicReceiptPublicationAgents(p).native_public_receipt_publication_cases,56);
 for(const mutate of [r=>{r.cases[1].publications.push({outer:r.event});},
                     r=>{r.cases[0].publications=r.cases[1].publications;},
                     r=>{r.cases[2].publications.at(-1).outer.signature='00'.repeat(64);},
                     r=>{r.cases[1].receipt_config.send_receipt_proposals=false;}]) {
  const bad=structuredClone(p);mutate(bad.public_receipt_publication_agents[0]);
  assert.throws(()=>verifyNativePublicReceiptPublicationAgents(bad));
 }
});
