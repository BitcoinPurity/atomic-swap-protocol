import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';

const sha=b=>createHash('sha256').update(b).digest();
export function verifyNativeReceiptLifecycles(p) {
 const rows=p.public_receipt_lifecycles??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set();
 const kinds=['queued','revoked','recovery_default','recovery_old_grants','recovery_restart',
  'expired_cached','expired_send','expired_requeue','expired_revoked'];
 for(const row of rows) {
  const {trade_index:index,party,event:e,cases}=row;
  assert([0,1].includes(index)&&[0,1].includes(party));
  const identity=index+':'+party;assert(!seen.has(identity));seen.add(identity);
  assert.equal(row.source_unchanged,true);assert.deepEqual(row.stored,[[],[]]);
  const {event_id,signature,...body}=e;
  assert.equal(body.protocol,'purity-order');assert.equal(body.protocol_version,'1');assert.equal(body.message_type,'TRADE_RECEIPT');
  assert.equal(body.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
  assert.equal(body.network_context,p.order.network_context);
  const tag=sha(Buffer.from('Purity/purity-order/1/TRADE_RECEIPT'));
  assert.equal(event_id,sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).toString('hex'));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
  const proof=p.live_receipts[index*2+party].receipt;
  assert.deepEqual(e.payload,{receipt_id:proof.receipt_id,receipt_body:proof.receipt_body});
  assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),60n);
  assert.deepEqual(row.seeded.receipt.public_event,e);
  const history=row.seeded.local_public_receipts;assert.equal(history.length,1);assert.deepEqual(history[0].event,e);
  assert.equal(history[0].consented_at_utc,e.created_at);
  assert.equal(row.imported.recovery_only,true);assert.equal(row.imported.pending_count,0);
  assert(Number.isSafeInteger(row.exported_before_expiry_utc));
  assert(Number(e.created_at)<=row.exported_before_expiry_utc&&row.exported_before_expiry_utc<Number(e.expires_at));
  assert.deepEqual(cases.map(r=>r.kind),kinds);
  const grants=cases[0].snapshot.public_receipt_publications;
  assert.equal(grants.length,1);assert.equal(grants[0].event_id,e.event_id);
  assert(BigInt(grants[0].authorized_at_utc)>=BigInt(e.created_at)&&BigInt(grants[0].authorized_at_utc)<BigInt(e.expires_at));
  for(const [i,r] of cases.entries()) {
   assert.equal(r.cycle.backend_errors,0);
   const recovery=i>=2&&i<=4,expired=i>=5;
   const [start,end]=r.window_utc;assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end);
   assert(start>=Number(e.created_at));assert(expired?start>=Number(e.expires_at):end<Number(e.expires_at));
   assert.deepEqual(r.publications,[]);
   assert.deepEqual(r.before.local_public_receipts,history);assert.deepEqual(r.snapshot.local_public_receipts,history);
   assert.deepEqual(r.snapshot.public_receipt_publications,grants);
   if(i!==0)assert.deepEqual(r.before.public_receipt_publications,grants);
   else assert.equal(r.before.public_receipt_publications,null);
   assert.equal(r.before.non_public_outbox_after,r.snapshot.non_public_outbox_after);
   assert.equal(r.snapshot.recovery_only,recovery?true:null);assert.equal(r.snapshot.latest_public_receipt_unacked,!recovery);
   assert.deepEqual(r.snapshot.pending_public_receipts,i<2?[{id:e.event_id,payload:{type:'TRADE_RECEIPT',event:e}}]:[]);
   assert.deepEqual(r.cycle.receipt_proposals,[]);
   const signatures=r.cycle.public_receipts.map(({trade_id,...v})=>{
    assert.equal(trade_id,e.payload.receipt_body.trade_id);return v;
   }),publishing=r.cycle.public_receipt_publications.map(({trade_id,...v})=>{
    assert.equal(trade_id,e.payload.receipt_body.trade_id);return v;
   });
   if(i===0){assert.deepEqual(signatures,[]);assert.equal(publishing.length,1);assert.equal(publishing[0].status,'queued');assert.deepEqual(publishing[0].event,e);}
   else if(i===3){assert.deepEqual(signatures,[{status:'isolated'}]);assert.deepEqual(publishing,[{status:'isolated'}]);}
   else if(i===5){assert.equal(signatures.length,1);assert.equal(signatures[0].status,'expired_cached');assert.deepEqual(signatures[0].event,e);assert.deepEqual(publishing,[]);}
   else if(i===6){assert.deepEqual(signatures,[]);assert.equal(publishing.length,1);assert.equal(publishing[0].status,'candidate');assert.deepEqual(publishing[0].transport,{status:'no_pending',attempts:0,accepted_relays:0});}
   else if(i===7){assert.deepEqual(signatures,[]);assert.deepEqual(publishing,[{status:'review_rejected',error:'State'}]);}
   else {assert.deepEqual(signatures,[]);assert.deepEqual(publishing,[]);}
  }
 }
 return {native_receipt_lifecycle_copies:4,native_receipt_lifecycle_cases:36};
}
