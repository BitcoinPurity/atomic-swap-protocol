import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyNativeReceiptLifecycles} from '../regtest/verify_public_receipt_lifecycle.mjs';

const sha=b=>createHash('sha256').update(b).digest();
function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-public-receipt-relay-2026-10-07/forward-final.json.gz')));
 const kinds=['queued','revoked','recovery_default','recovery_old_grants','recovery_restart',
  'expired_cached','expired_send','expired_requeue','expired_revoked'];
 p.public_receipt_lifecycles=[];
 for(const index of [0,1])for(const party of [0,1]) {
  const original=p.public_receipt_relays.find(r=>r.trade_index===index&&r.party===party);
  const {event_id,signature,...body}=original.event;body.expires_at=String(BigInt(body.created_at)+60n);
  const tag=sha(Buffer.from('Purity/purity-order/1/TRADE_RECEIPT')),id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
  const key=Buffer.alloc(32);key[31]=party===0?1:index+2;
  const event={...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
  const seed=structuredClone(original.cases.find(r=>r.kind==='signature').result);
  seed.local_public_receipts[0].event=event;seed.receipt.public_event=event;
  const grant=structuredClone(original.cases.find(r=>r.kind==='queued').result.public_receipt_publications);
  grant[0].event_id=event.event_id;
  const cases=kinds.map((kind,i)=>{
   const recovery=kind.startsWith('recovery'),expired=i>=5;
   const snapshot={local_public_receipts:seed.local_public_receipts,public_receipt_publications:grant,
    pending_public_receipts:i<2?[{id:event.event_id,payload:{type:'TRADE_RECEIPT',event}}]:[],
    latest_public_receipt_unacked:!recovery,recovery_only:recovery?true:null,
    non_public_outbox_after:'stable'};
   const result={trade_id:event.payload.receipt_body.trade_id,status:kind==='queued'?'queued':kind==='expired_requeue'?'review_rejected':kind==='expired_send'?'candidate':recovery?'isolated':'expired_cached',
    ...(kind==='queued'||kind==='expired_cached'?{event}:{}),
    ...(kind==='expired_send'?{transport:{status:'no_pending',attempts:0,accepted_relays:0}}:{}),
    ...(kind==='expired_requeue'?{error:'State'}:{})};
   const cycle={backend_errors:0,public_receipts:kind==='expired_cached'?[result]:kind==='recovery_old_grants'?[{trade_id:event.payload.receipt_body.trade_id,status:'isolated'}]:[],
    public_receipt_publications:['queued','expired_send','expired_requeue','recovery_old_grants'].includes(kind)?[result]:[],
    receipt_proposals:[]};
   return {kind,window_utc:[Number(event.created_at)+(expired?61:2),Number(event.created_at)+(expired?62:3)],
    before:{...snapshot,public_receipt_publications:kind==='queued'?null:grant},snapshot,cycle,
    publications:[]};
  });
  p.public_receipt_lifecycles.push({trade_index:index,party,source_unchanged:true,seeded:seed,event,cases,
   imported:{recovery_only:true,pending_count:0},exported_before_expiry_utc:Number(event.created_at)+1,
   stored:[[],[]]});
 }
 return p;
}

test('receipt expiry preserves exact signatures and recovered grants remain inactive',()=>{
 assert.deepEqual(verifyNativeReceiptLifecycles(example()),{native_receipt_lifecycle_copies:4,native_receipt_lifecycle_cases:36});
});

test('receipt lifecycle evidence rejects renewal publication activation and early-expiry claims',()=>{
 for(const mutate of [
  row=>{row.source_unchanged=false;},row=>{row.cases[5].window_utc=[Number(row.event.expires_at)-1,Number(row.event.expires_at)-1];},
  row=>{row.cases[5].cycle.public_receipts[0].event={...row.event,expires_at:String(BigInt(row.event.expires_at)+60n)};},
  row=>{row.cases[6].cycle.public_receipt_publications[0].transport.attempts=1;},
  row=>{row.cases[3].cycle.public_receipts[0].status='prepared';},
  row=>{row.cases[2].snapshot.pending_public_receipts=[{id:row.event.event_id}];},
  row=>{row.cases[8].snapshot.public_receipt_publications=[];},
  row=>{row.cases[5].snapshot.local_public_receipts=[];},
  row=>{row.imported.pending_count=1;},row=>{row.exported_before_expiry_utc=Number(row.event.expires_at);},
  row=>{row.cases[4].publications=[{outer:row.event}];},row=>{row.stored=[[row.event],[]];},
 ]) {
  const p=example();mutate(p.public_receipt_lifecycles[0]);assert.throws(()=>verifyNativeReceiptLifecycles(p));
 }
});

test('receipt lifecycle evidence cannot use backend failures or missing health as permission proof',()=>{
 for(const index of [0,1,2,3,4,5,6,7,8])for(const value of [1,undefined]) {
  const p=example(),cycle=p.public_receipt_lifecycles[0].cases[index].cycle;
  if(value===undefined)delete cycle.backend_errors;else cycle.backend_errors=value;
  assert.throws(()=>verifyNativeReceiptLifecycles(p));
 }
});
