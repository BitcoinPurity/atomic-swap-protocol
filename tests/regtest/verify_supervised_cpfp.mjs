import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest();
const tagged=(tag,bytes)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,bytes]));};
const digest=(tag,body)=>tagged(tag,Buffer.from(canonicalize(body))).toString('hex');
function check(p) {
 assert.equal(p.status,'passed');assert(p.supervised,'automatic CPFP supervision evidence required');
 assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['first','second'].includes(p.funding_leg));
 const first=p.first_chain;assert(['bitcoin','purity'].includes(first));
 assert.equal(p.funding_chain,p.funding_leg==='first'?first:first==='bitcoin'?'purity':'bitcoin');
 const expected=status=>[{trade_id:p.trade_id,status}];
 assert.deepEqual(p.disabled_cycle.cpfp_dispatches,expected('no_local_policy'));
 assert.deepEqual(p.capped_cycle.cpfp_dispatches,expected('local_policy_rejected'));
 assert.equal(p.dispatched_cycle,null);assert.equal(p.broadcasts_at_crash,1);
 const s=p.supervised;
 assert.equal(s.automatic_restarts,1);assert.equal(s.child_reaped_on_stop,true);
 assert.deepEqual(s.events,s.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(s.events.map(e=>e.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 const [start,exit,restart,resumed]=s.events;
 assert(Number.isInteger(start.pid)&&start.pid>0);assert(Number.isInteger(resumed.pid)&&resumed.pid>0);
 assert.notEqual(start.pid,resumed.pid);assert.equal(exit.exit_code,-9);assert.equal(exit.pid,start.pid);
 assert.equal(start.restarts,0);assert.equal(resumed.restarts,1);assert.equal(restart.restarts,1);
 assert.equal(s.events.at(-1).pid,resumed.pid);
 const resumedIndex=s.records.findIndex(r=>r.event==='agent_started'&&r.pid===resumed.pid);
 const mempoolIndex=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.mempool_cycle));
 const confirmedIndex=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.confirmed_cycle));
 assert(resumedIndex<mempoolIndex&&mempoolIndex<confirmedIndex);
 for(const [cycle,status] of [[s.mempool_cycle,'in_mempool'],[s.confirmed_cycle,'confirmed']]) {
  assert(s.records.some(r=>canonicalize(r)===canonicalize(cycle)));
  assert.deepEqual(cycle.cpfp_dispatches,expected(status));
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.restarted_cycle.cpfp_dispatches,expected('confirmed'));
 assert.deepEqual(p.confirmed_cycle.cpfp_dispatches,expected('confirmed'));
 let signatures=0;
 for(const row of p.signed_events) {
  const {event_id,signature,...body}=row.event;
  assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
  signatures++;
 }
 const accept=p.signed_events.find(r=>r.event.message_type==='ACCEPT').event;
 const terms=accept.payload.settlement;assert.equal(terms.trade_id,p.trade_id);
 assert.equal(digest('Purity/Settlement/v1',terms),accept.payload.agreement_id);
 assert.equal(p.description.agreement_id,accept.payload.agreement_id);
 const term=terms[p.funding_leg];const witness=htlcScript(term,terms.secret_hash);
 assert.equal(p.description.chain,p.funding_chain);assert.equal(p.description.chain_profile,term.chain_profile);
 assert.equal(p.description.script_pubkey,`0020${sha(witness).toString('hex')}`);
 assert.equal(p.description.amount_sat,Number(term.amount));
 const tx=p.confirmed_parent;assert.equal(tx.txid,p.funding_txid);assert.equal(tx.hex,p.funding_raw);
 assert(tx.confirmations>=1);assert.match(tx.blockhash,/^[0-9a-f]{64}$/);
 assert.equal(tx.vin.length,1);assert.equal(tx.vin[0].txid,p.input_transaction.txid);
 const output=p.input_transaction.vout.find(v=>v.n===tx.vin[0].vout);assert(output);
 const amount=output.value*100000000;assert(Number.isSafeInteger(amount));
 // This adapter invokes the existing transaction verifier; its flags are not journal-state evidence.
 verifyFunding({frozen_funding:{raw_hex:p.funding_raw,txid:p.funding_txid,
  prevouts:[{txid:tx.vin[0].txid,vout:String(tx.vin[0].vout),amount_sat:String(amount),script_pubkey:output.scriptPubKey.hex}]},
  funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:p.funding_txid}},BigInt(term.amount),witness,{feeCap:BigInt(term.fee_cap),fixedFee:1000n});
 const child=p.confirmed_child;assert.equal(child.txid,p.cpfp_txid);
 assert(child.confirmations>=1);assert.equal(child.blockhash,tx.blockhash);
 const parent=parse(p.funding_raw,2);const parsed=parse(child.hex,1);
 const double=bytes=>sha(sha(bytes));
 assert.equal(Buffer.from(double(parsed.base)).reverse().toString('hex'),child.txid);
 const change=parent.outputs[1];
 const prev=[{txid:p.funding_txid,vout:1,amount_sat:change.value.readBigUInt64LE().toString(),script_pubkey:change.script.toString('hex')}];
 assert.equal(verifySignatures(parsed,prev,'supervised CPFP'),3000n);
 assert.equal(parsed.outputs[0].script.toString('hex'),change.script.toString('hex'));
 assert(parsed.outputs[0].value.readBigUInt64LE()>=546n);
 return signatures;
}
const paths=process.argv.slice(2);assert(paths.length>0,'provide saved supervised CPFP reports');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);
 const direction=`${p.funding_chain}/${p.funding_leg}`;assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.supervised=null;},v=>{v.broadcasts_at_crash=2;},
  v=>{v.cpfp_txid='00'.repeat(32);},
  v=>{v.confirmed_child.hex=v.confirmed_child.hex.slice(0,-2)+'ff';},
  v=>{v.supervised.events[1].exit_code=0;},v=>{v.supervised.child_reaped_on_stop=false;},
  v=>{v.supervised.mempool_cycle.cpfp_dispatches[0].status='broadcast_accepted';},
  v=>{v.funding_raw=v.funding_raw.slice(0,-2)+'ff';},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement[p.funding_leg].amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains and funding legs');
console.log(JSON.stringify({status:'passed',directions:[...seen],funding_signatures:4,cpfp_signatures:4,event_signature_checks:signatures,tamper_rejections:negatives}));
