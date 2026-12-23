import test from 'node:test';
import assert from 'node:assert/strict';
import {localReceiptTransport,w} from '../helpers/local-receipt-transport.mjs';
function api(){for(const n of ['validate_browser_receipt_send_permission','prepare_browser_receipt_send_attempt','prepare_browser_receipt_send_delivery'])assert.equal(typeof w[n],'function','Native receipt transport/history gate required');}
const revise=s=>String(BigInt(s)+1n);
test('Native receipt fanout persists one exact frame for two relays, accepts matching ACKs and preserves all funds and approval state',async()=>{
 api();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=await localReceiptTransport(side,party,leg),{snapshot,revision}=d.saved,id=d.attempt.action_id;
  const p=JSON.parse(w.validate_browser_receipt_send_permission(JSON.stringify(snapshot),revision,'1',id,d.e.f.now));assert.equal(p.inner_event_json,d.record.event_json);assert.equal(p.receipt_authorized,false);
  let next=JSON.parse(w.prepare_browser_receipt_send_attempt(JSON.stringify(snapshot),revision,'1',JSON.stringify(d.attempt),d.e.f.now));assert.equal(next.private_material.receipt_send_attempts.length,1);assert.deepEqual(next.state,snapshot.state);assert.deepEqual(next.outbox,snapshot.outbox);let rev=revise(revision);
  for(const url of d.attempt.relay_urls){next=JSON.parse(w.prepare_browser_receipt_send_delivery(JSON.stringify(next),rev,'1',JSON.stringify(d.ack(url)),d.e.f.now));rev=revise(rev);}
  assert.equal(next.private_material.receipt_send_deliveries.length,2);assert.equal(next.outbox.at(-1).acknowledged,true);assert.deepEqual(next.private_material.local_receipt_proposals,snapshot.private_material.local_receipt_proposals);const h=JSON.parse(w.validate_browser_local_receipt_history(JSON.stringify(next),rev,'1'));assert.equal(h.receipt_authorized,false);
  for(const mutate of [s=>s.private_material.receipt_send_deliveries[0].ack_json=d.ack(d.attempt.relay_urls[0]).ack_json.replace(d.outer.event_id,'ab'.repeat(32)),s=>s.private_material.receipt_send_attempts[0].outer_json='{}',s=>s.runtime.receipt_send_attempts=[],s=>delete s.private_material.receipt_send_attempts,s=>s.private_material.receipt_send_deliveries[0].source_revision=rev]){const bad=structuredClone(next);mutate(bad);assert.throws(()=>w.validate_browser_local_receipt_history(JSON.stringify(bad),rev,'1'));}
 }
});
test('Native receipt transport rejects cold paused expired wrong-author or context sources, replayed attempts and forged ACK without changing inputs',async()=>{
 api();const d=await localReceiptTransport(),{snapshot,revision}=d.saved;
 for(const change of [s=>s.state.recovery_only=true,s=>s.runtime.watch.paused=true,s=>s.runtime.watch.legs.first.error='CHAIN_READ_FAILED']){const s=structuredClone(snapshot);change(s);assert.throws(()=>w.validate_browser_receipt_send_permission(JSON.stringify(s),revision,'1',d.attempt.action_id,d.e.f.now));}
 assert.throws(()=>w.validate_browser_receipt_send_permission(JSON.stringify(snapshot),revision,'1',d.attempt.action_id,d.event.expires_at));
 for(const change of [a=>a.relay_urls=['ws://example.com/ws'],a=>a.relay_urls.push(a.relay_urls[0]),a=>a.started_at_utc=String(BigInt(d.e.f.now)+1n),a=>a.outer_json=w.sign_event(JSON.stringify({...d.outer,event_id:undefined,signature:undefined,network_context:'ab'.repeat(32)}),'01'.padStart(64,'0'),'02'.padStart(64,'0'),d.e.f.now)]){const a=structuredClone(d.attempt);let failed=false;try{change(a);w.prepare_browser_receipt_send_attempt(JSON.stringify(snapshot),revision,'1',JSON.stringify(a),d.e.f.now);}catch{failed=true;}assert(failed);}
 const next=JSON.parse(w.prepare_browser_receipt_send_attempt(JSON.stringify(snapshot),revision,'1',JSON.stringify(d.attempt),d.e.f.now)),rev=revise(revision);assert.throws(()=>w.prepare_browser_receipt_send_attempt(JSON.stringify(next),rev,'1',JSON.stringify(d.attempt),d.e.f.now));const ack=d.ack(d.attempt.relay_urls[0]);ack.ack_json=JSON.stringify({...JSON.parse(ack.ack_json),request_id:'ef'.repeat(32)});assert.throws(()=>w.prepare_browser_receipt_send_delivery(JSON.stringify(next),rev,'1',JSON.stringify(ack),d.e.f.now));
});
test('PRIVATE wire schema rejects unsupported envelope domains before durable receipt sending',async()=>{
 api();const d=await localReceiptTransport(),b=structuredClone(d.outer);delete b.event_id;delete b.signature;b.protocol='purity-order';assert.throws(()=>{const raw=w.sign_event(JSON.stringify(b),'01'.padStart(64,'0'),'02'.padStart(64,'0'),d.e.f.now),attempt={...d.attempt,outer_json:raw};w.prepare_browser_receipt_send_attempt(JSON.stringify(d.saved.snapshot),d.saved.revision,'1',JSON.stringify(attempt),d.e.f.now);});
});
