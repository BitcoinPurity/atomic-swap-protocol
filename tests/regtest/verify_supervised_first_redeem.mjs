import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function check(p) {
 assert.equal(p.status,'passed');assert(p.supervised,'automatic first-redeem supervision required');
 assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['bitcoin','purity'].includes(p.first_chain));assert.equal(p.source_outage,false);
 const expected=status=>[{trade_id:p.trade_id,status}];
 assert.deepEqual(p.disabled_before.first_redeem_preparations,[]);
 assert.deepEqual(p.disabled_before.first_redeem_dispatches,[]);
 assert.deepEqual(p.waiting.first_redeem_preparations,expected('watching'));
 for(const name of ['missing_estimate','fee_capped'])assert.deepEqual(p[name].first_redeem_preparations,expected('local_policy_rejected'));
 assert.deepEqual(p.wrong_key.first_redeem_preparations,expected('preparation_rejected'));
 const s=p.supervised;assert.equal(s.automatic_restarts,1);assert.equal(s.child_reaped_on_stop,true);
 assert.equal(s.broadcasts_at_crash,1);assert.equal(s.wrong_signing_key_kept,true);
 assert.equal(s.quotes_after_stop,p.quote_queries_after_queue);assert(Number.isInteger(s.quotes_after_stop)&&s.quotes_after_stop>0);
 assert.deepEqual(s.events,s.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(s.events.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 const [initial,exit,restart,resumed,stop]=s.events;
 assert(Number.isInteger(initial.pid)&&initial.pid>0);assert(Number.isInteger(resumed.pid)&&resumed.pid>0);
 assert.notEqual(initial.pid,resumed.pid);assert.equal(exit.pid,initial.pid);assert.equal(exit.exit_code,-9);
 assert.equal(initial.restarts,0);assert.equal(restart.restarts,1);assert.equal(resumed.restarts,1);assert.equal(stop.pid,resumed.pid);
 const after=s.records.findIndex(r=>r.event==='agent_started'&&r.pid===resumed.pid);
 const mem=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.mempool_cycle));
 const confirmed=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.confirmed_cycle));
 assert(after<mem&&mem<confirmed);
 for(const [cycle,status] of [[s.mempool_cycle,'in_mempool'],[s.confirmed_cycle,'confirmed'],[p.confirmed,'confirmed']]) {
  assert.deepEqual(cycle.first_redeem_dispatches,expected(status));assert.deepEqual(cycle.first_redeem_preparations,[]);
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.in_mempool,s.mempool_cycle);assert.deepEqual(p.resumed,s.mempool_cycle);
 if(p.crash_after_queue_exit===null) {
  assert.equal(p.queued_inspection,null);
  assert.deepEqual(p.queued.first_redeem_preparations,expected({queued:p.redeem_txid}));
  assert.deepEqual(p.queued.first_redeem_dispatches,[]);
 } else {
  assert.equal(p.crash_after_queue_exit,89);assert.equal(p.queued,null);
  assert.equal(p.queued_inspection.outbox_retained,true);assert.equal(p.queued_inspection.first_risk_paused,false);
  assert.equal(p.queued_inspection.queued_redeem_txid,p.redeem_txid);
 }
 let signatures=0;
 for(const row of p.signed_events) {
  const {event_id,signature,...body}=row.event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 const accept=p.signed_events.find(r=>r.event.message_type==='ACCEPT').event;
 const terms=accept.payload.settlement;assert.equal(terms.trade_id,p.trade_id);
 assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const tx=p.confirmed_transaction;assert.equal(tx.txid,p.redeem_txid);assert(tx.confirmations>=1);
 assert.match(tx.blockhash,/^[0-9a-f]{64}$/);assert.equal(s.accepted_transaction.txid,tx.txid);
 assert.equal(s.accepted_transaction.hex,tx.hex);assert(!s.accepted_transaction.blockhash);
 const source=p.source_transaction;assert.equal(source.txid,p.source_txid);assert(!source.blockhash);
 const first=verifyRedeem(tx.hex,terms.first,terms.secret_hash,`${p.funding_txids.first}:0`);
 const second=verifyRedeem(source.hex,terms.second,terms.secret_hash,`${p.funding_txids.second}:0`);
 assert.equal(first.txid,tx.txid);assert.equal(second.txid,source.txid);
 return signatures;
}
const paths=process.argv.slice(2);assert(paths.length>0,'provide both chains and queue-crash modes');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);
 const direction=`${p.first_chain}/${p.crash_after_queue_exit===null?'direct':'combined'}`;
 assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.supervised=null;},v=>{v.supervised.broadcasts_at_crash=2;},
  v=>{v.supervised.quotes_after_stop++;},v=>{v.supervised.wrong_signing_key_kept=false;},
  v=>{v.supervised.child_reaped_on_stop=false;},v=>{v.supervised.events[1].exit_code=0;},
  v=>{v.funding_txids.first='00'.repeat(32);},v=>{v.funding_txids.second='00'.repeat(32);},
  v=>{v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff';},
  v=>{v.source_transaction.hex=v.source_transaction.hex.slice(0,-2)+'ff';},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement.first.amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains with direct and combined failures');
console.log(JSON.stringify({status:'passed',directions:[...seen],redeem_signatures:8,event_signature_checks:signatures,tamper_rejections:negatives}));
