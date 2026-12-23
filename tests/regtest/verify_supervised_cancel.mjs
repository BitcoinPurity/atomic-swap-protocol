import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function check(p) {
 assert.equal(p.status,'passed');assert(p.supervised,'automatic cancel supervision required');assert.equal(p.mode,'agent_normal');
 assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['first','second'].includes(p.leg));assert(['bitcoin','purity'].includes(p.first_chain));
 assert.equal(p.chain,p.leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin');
 const expected=status=>[{trade_id:p.trade_id,status}];
 for(const name of ['disabled','unauthorized'])assert.deepEqual(p[name].cancel_preparations,[]);
 assert.deepEqual(p.automatic_request.cancel_preparations,expected('cancel_requested'));
 assert.deepEqual(p.automatic_request.cancel_requests_needing_resolution,[p.trade_id]);
 for(const name of ['missing_estimate','capped'])assert.deepEqual(p[name].cancel_preparations,expected('local_policy_rejected'));
 for(const name of ['wrong_key','wrong_input_count'])assert.deepEqual(p[name].cancel_preparations,expected('preparation_rejected'));
 assert.deepEqual(p.queued.cancel_preparations,expected({queued:p.cancel_txid}));assert.deepEqual(p.queued.cancel_requests_needing_resolution,[]);
 assert.equal(p.crash_exit,null);assert.equal(p.replacement_library,null);assert.equal(p.replacement_agent,null);
 const s=p.supervised;assert.equal(s.automatic_restarts,1);assert.equal(s.child_reaped_on_stop,true);
 assert.equal(s.broadcasts_at_crash,1);assert.equal(s.wrong_signing_key_kept,true);
 assert(Number.isInteger(s.quotes_after_stop)&&s.quotes_after_stop>0);assert.equal(s.quotes_after_stop,p.quote_queries_after_queue);
 assert.deepEqual(s.events,s.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(s.events.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 const [initial,exit,restart,resumed,stop]=s.events;
 assert(Number.isInteger(initial.pid)&&initial.pid>0);assert(Number.isInteger(resumed.pid)&&resumed.pid>0);
 assert.notEqual(initial.pid,resumed.pid);assert.equal(exit.pid,initial.pid);assert.equal(exit.exit_code,-9);
 assert.equal(initial.restarts,0);assert.equal(restart.restarts,1);assert.equal(resumed.restarts,1);assert.equal(stop.pid,resumed.pid);
 const after=s.records.findIndex(r=>r.event==='agent_started'&&r.pid===resumed.pid);
 const mem=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.mempool_cycle));
 const confirmed=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.confirmed_cycle));assert(after<mem&&mem<confirmed);
 for(const [cycle,status] of [[s.mempool_cycle,'cancel_in_mempool'],[s.confirmed_cycle,'cancel_confirmed'],[p.confirmed,'cancel_confirmed']]) {
  assert.deepEqual(cycle.cancel_dispatches,expected(status));assert.deepEqual(cycle.cancel_preparations,[]);
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.in_mempool,s.mempool_cycle);assert.deepEqual(p.sent,s.mempool_cycle);
 let signatures=0;
 for(const event of [...p.signed_events.map(r=>r.event),p.abort]) {
  const {event_id,signature,...body}=event;
  assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 const accept=p.signed_events.find(r=>r.event.message_type==='ACCEPT').event,terms=accept.payload.settlement,term=terms[p.leg];
 assert.equal(terms.trade_id,p.trade_id);assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const owner=p.leg==='first'?terms.initiator_party:terms.initiator_party==='maker'?'taker':'maker';
 assert.equal(p.abort.author_pubkey,terms[`${owner}_pubkey`]);assert.equal(p.abort.message_type,'ABORT');
 assert.equal(p.abort.payload.trade_id,p.trade_id);assert.equal(p.abort.payload.agreement_id,accept.payload.agreement_id);
 assert.equal(p.abort.payload.phase,p.leg==='first'?'WAIT_INITIATOR_CONFIRMATIONS':'WAIT_PARTICIPANT_CONFIRMATIONS');
 const funding=p.funding_transaction;assert.equal(funding.txid,p.funding_txid);assert.equal(funding.hex,p.funding_raw);
 assert(!funding.blockhash);assert.equal(funding.vin.length,1);assert.equal(funding.vin[0].txid,p.input_transaction.txid);
 const prev=p.input_transaction.vout.find(v=>v.n===funding.vin[0].vout);assert(prev);
 const amount=prev.value*100000000;assert(Number.isSafeInteger(amount));
 const prevouts=[{txid:funding.vin[0].txid,vout:String(funding.vin[0].vout),amount_sat:String(amount),script_pubkey:prev.scriptPubKey.hex}];
 verifyFunding({frozen_funding:{raw_hex:funding.hex,txid:p.funding_txid,prevouts},
  funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:p.funding_txid}},BigInt(term.amount),htlcScript(term,terms.secret_hash),{feeCap:BigInt(term.fee_cap),fixedFee:1000n});
 const tx=p.confirmed_transaction;assert.equal(tx.txid,p.cancel_txid);assert(tx.confirmations>=1);assert.match(tx.blockhash,/^[0-9a-f]{64}$/);
 assert.equal(s.accepted_transaction.txid,tx.txid);assert.equal(s.accepted_transaction.hex,tx.hex);assert(!s.accepted_transaction.blockhash);
 const cancel=parse(tx.hex,1),original=parse(funding.hex,2);assert.equal(cancel.inputs.length,1);
 assert.equal(Buffer.from(double(cancel.base)).reverse().toString('hex'),p.cancel_txid);
 assert.deepEqual(cancel.inputs.map(i=>i.outpoint),original.inputs.map(i=>i.outpoint));
 assert.equal(cancel.outputs[0].script.toString('hex'),original.outputs[1].script.toString('hex'));
 assert.equal(cancel.outputs[0].script.toString('hex'),p.description.owner_script_pubkey);
 assert(cancel.outputs[0].value.readBigUInt64LE()>=546n);
 const originalFee=verifySignatures(original,prevouts,'funding'),fee=verifySignatures(cancel,prevouts,'cancellation');
 assert.equal(originalFee,1000n);assert.equal(fee,originalFee+1000n);assert(fee<=10000n);
 return signatures;
}
const paths=process.argv.slice(2);assert(paths.length>0,'provide both chains and cancel legs');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);const direction=`${p.chain}/${p.leg}`;assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.supervised=null;},v=>{v.supervised.broadcasts_at_crash=2;},v=>{v.supervised.quotes_after_stop++;},
  v=>{v.supervised.wrong_signing_key_kept=false;},v=>{v.supervised.child_reaped_on_stop=false;},v=>{v.supervised.events[1].exit_code=0;},
  v=>{v.funding_txid='00'.repeat(32);},v=>{v.input_transaction.vout[0].value+=1;},
  v=>{v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff';},
  v=>{v.abort.payload.agreement_id='00'.repeat(32);},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement[v.leg].amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains and cancel legs');
console.log(JSON.stringify({status:'passed',directions:[...seen],funding_signatures:4,cancel_signatures:4,event_signature_checks:signatures,tamper_rejections:negatives}));
