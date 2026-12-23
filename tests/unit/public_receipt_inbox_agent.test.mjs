import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyNativePublicReceiptInboxes} from '../regtest/verify_multi_taker.mjs';

function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-public-receipt-relay-2026-10-07/forward-final.json.gz')));
 const kinds=['default_disabled_0','queue_0','publish_0','default_disabled_1','queue_1',
  'await_peer_0','receive_pair_1','publish_1','receive_pair_0',
  'restart_pair_0','risk_rejected_0','risk_restored_0','revoked_0',
  'restart_pair_1','risk_rejected_1','risk_restored_1','revoked_1'];
 p.public_receipt_inbox_agents=[0,1].map(index=>{
  const source=[0,1].map(party=>p.public_receipt_relays.find(r=>r.trade_index===index&&r.party===party));
  const events=source.map(r=>r.event),seeded=source.map(r=>r.cases.find(c=>c.kind==='signature').result);
  const cases=kinds.map((kind,i)=>{
   const party=Number(kind.at(-1)),own=events[party],peer=events[1-party];
   const inbox=i>=5&&!kind.startsWith('revoked');
   const received=party===0?i>=8:i>=6;
   const pair=inbox&&kind!=='await_peer_0'&&!kind.startsWith('risk_rejected');
   const snapshot={...seeded[party],peer_public_receipts:received?[{event:peer,received_at_utc:peer.created_at}]:null};
   const policy={settlement:{first:{min_confirmations:kind.startsWith('risk_rejected')?10000:2},second:{min_confirmations:2}}};
   const cfg={trade_id:own.payload.receipt_body.trade_id,relay_urls:['ws://127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],max_events:8,policy};
   const tips=source[party].cases.find(c=>c.kind==='queued').result.public_receipt_publications[0];
   const result={status:pair?'verified_pair':kind==='await_peer_0'?'waiting_for_signatures':'review_rejected',
    polls:[0,1].map(relay_index=>({relay_index,status:{received:0,changed:0,duplicates:0,rejected:0,cursor_reset:false}})),
    ...(pair?{receipt_id:own.payload.receipt_id,receipt_body:own.payload.receipt_body,
      event_ids:[own.event_id,peer.event_id],first_tip:tips.first_tip,second_tip:tips.second_tip}:{})};
   return {kind,party,before:structuredClone(snapshot),snapshot,configuration:inbox?{public_receipt_inbox:[cfg]}:{},
    cycle:{public_receipts:[],receipt_proposals:[],public_receipt_inbox:inbox?[result]:[]},
    stored:i<2?[[],[]]:i<7?[[events[0]],[events[0]]]:[events,events]};
  });
  return {trade_index:index,events,seeded,cases,source_unchanged:true};
 });
 return p;
}

test('signed peer claims become live pairs only with current chain evidence and independent inbox grant',()=>{
 const checked=verifyNativePublicReceiptInboxes(example());
 assert.deepEqual(checked,{native_public_receipt_inbox_trades:2,native_public_receipt_inbox_cases:34});
});

test('public pair verification rejects false bodies permissions history and unsigned cache entries',()=>{
 for(const change of [
  r=>{r.source_unchanged=false;},
  r=>{r.cases[6].snapshot.peer_public_receipts=[];},
  r=>{r.cases[8].cycle.public_receipt_inbox[0].event_ids=[r.events[0].event_id,r.events[0].event_id];},
  r=>{r.cases[8].cycle.public_receipt_inbox[0].receipt_body.first.redeem_txid='ab'.repeat(32);},
  r=>{r.cases[10].cycle.public_receipt_inbox[0].status='verified_pair';},
  r=>{r.cases[12].cycle.public_receipt_inbox=r.cases[8].cycle.public_receipt_inbox;},
  r=>{r.events[0].signature='00'.repeat(64);},
  r=>{r.cases[8].snapshot.non_public_outbox_after='ab'.repeat(32);},
 ]) {
  const p=example();change(p.public_receipt_inbox_agents[0]);
  assert.throws(()=>verifyNativePublicReceiptInboxes(p));
 }
});


test('two valid receipt signatures cannot fabricate the quote amount of an observed settlement',()=>{
 const p=example(),row=p.public_receipt_inbox_agents[0],old=row.events.map(e=>e.event_id);
 const sha=b=>createHash('sha256').update(b).digest();
 const hash=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
 const forged=row.events.map((e,i)=>{
  const copy=structuredClone(e);copy.payload.receipt_body.quote_amount='999';
  copy.payload.receipt_id=hash('Purity/Receipt/v1',copy.payload.receipt_body);
  const {signature,event_id,...unsigned}=copy;
  copy.event_id=hash('Purity/purity-order/1/TRADE_RECEIPT',unsigned);
  const key=Buffer.alloc(32);key[31]=i+1;
  copy.signature=Buffer.from(schnorr.sign(Buffer.from(copy.event_id,'hex'),key,new Uint8Array(32))).toString('hex');
  assert(schnorr.verify(Buffer.from(copy.signature,'hex'),Buffer.from(copy.event_id,'hex'),Buffer.from(copy.author_pubkey,'hex')));
  return copy;
 });
 const visit=value=>{
  if(typeof value==='string'&&old.includes(value))return forged[old.indexOf(value)].event_id;
  if(Array.isArray(value))return value.map(visit);
  if(!value||typeof value!=='object')return value;
  if(value.message_type==='TRADE_RECEIPT'&&old.includes(value.event_id))return structuredClone(forged[old.indexOf(value.event_id)]);
  const result=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,visit(v)]));
  if(result.receipt_body?.trade_id===forged[0].payload.receipt_body.trade_id){result.receipt_body=structuredClone(forged[0].payload.receipt_body);result.receipt_id=forged[0].payload.receipt_id;}
  return result;
 };
 p.public_receipt_inbox_agents[0]=visit(row);
 assert.throws(()=>verifyNativePublicReceiptInboxes(p));
});
