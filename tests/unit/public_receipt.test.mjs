import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyPublicReceipts} from '../regtest/verify_multi_taker.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-receipt-transport-2026-10-07/forward-final.json.gz')));p.public_receipts=[];
 for(let trade_index=0;trade_index<2;trade_index++)for(const party of [0,1]) {
  const scalar=party===0?1:trade_index+2,key=Buffer.alloc(32);key[31]=scalar;
  const source=p.local_receipt_proposals.find(r=>r.trade_index===trade_index&&r.party===party&&r.kind==='created').receipt.proposal_event;
  const peer=p.local_receipt_proposals.find(r=>r.trade_index===trade_index&&r.party===1-party&&r.kind==='created').receipt.proposal_event;
  const {event_id,signature,...body}=source;body.protocol='purity-order';body.message_type='TRADE_RECEIPT';
  body.created_at=String((BigInt(source.created_at)>BigInt(peer.created_at)?BigInt(source.created_at):BigInt(peer.created_at))+1n);
  body.payload={receipt_id:source.payload.receipt_id,receipt_body:source.payload.receipt_body};
  body.expires_at=String(BigInt(body.created_at)+3600n);
  const id=digest('Purity/purity-order/1/TRADE_RECEIPT',body),event={...body,event_id:id,signature:Buffer.from(schnorr.sign(Buffer.from(id,'hex'),key)).toString('hex')};
  const privacy_grant={identity_scalar:scalar,lifetime_seconds:3600,approve:true,expected_receipt_id:body.payload.receipt_id};
  for(const kind of ['deny','wrong_id','wrong_identity','invalid_ttl','recovery','wrong_peer_body','advance_first','advance_second']) {
   const grant=structuredClone(privacy_grant);
   if(kind==='deny')grant.approve=false;if(kind==='wrong_id')grant.expected_receipt_id='ab'.repeat(32);
   if(kind==='invalid_ttl')grant.lifetime_seconds=0;if(kind==='wrong_identity')grant.identity_scalar=scalar===1?2:1;
   p.public_receipts.push({trade_index,party,kind,privacy_grant:grant,receipt:{error:'State'},local_public_receipts:null,
    approval_calls:['wrong_identity','invalid_ttl','recovery','wrong_peer_body'].includes(kind)?0:1,
    state_before:'a',state_after:'a',outbox_before:'b',outbox_after:'b',public_signature_requested:true,public_publication_requested:false,
    ...(kind.startsWith('advance_')?{approval_boundary_fired:true}:{})});
  }
  const old=p.local_receipt_proposals.find(r=>r.trade_index===trade_index&&r.party===party&&r.kind==='created').local_receipt_proposals[0];
  const record={event,consented_at_utc:event.created_at,peer_proposal_id:peer.event_id,first_tip:old.first_tip,second_tip:old.second_tip};
  const made={trade_index,party,privacy_grant,receipt:{public_event:event},local_public_receipts:[record],
   peer_receipt_proposals:[{event:peer}],approval_calls:1,revision_before:1,revision_after:2,
   public_signature_requested:true,public_publication_requested:false,outbox_before:'b',outbox_after:'b',
   state_without_public_receipts_before:'c',state_without_public_receipts_after:'c'};
  p.public_receipts.push({...made,kind:'created'},{...structuredClone(made),kind:'restart_reuse',approval_calls:0,
   state_before:'d',state_after:'d'});
 }
 return p;
}
test('public receipt consent binds both independent signatures to exact current bodies without publication',()=>{
 assert.deepEqual(verifyPublicReceipts(example()),{public_receipt_signatures:4,public_receipt_rejections:32,public_receipt_reuse:4});
});
test('public receipt verifier rejects missing consent, unilateral author and changed cached history',()=>{
 for(const mutate of [r=>{r.privacy_grant.approve=false;},r=>{r.local_public_receipts[0].peer_proposal_id='ab'.repeat(32);},
  r=>{r.public_publication_requested=true;},r=>{r.outbox_after='changed';},r=>{r.local_public_receipts[0].consented_at_utc='1';}]) {
  const p=example(),row=p.public_receipts.find(r=>r.kind==='created');mutate(row);assert.throws(()=>verifyPublicReceipts(p));
 }
});
