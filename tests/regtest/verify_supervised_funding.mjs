import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest();
const tagged=(tag,bytes)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,bytes]));};
const digest=(tag,body)=>tagged(tag,Buffer.from(canonicalize(body))).toString('hex');

export function verifyElectrumFunding(p) {
 assert.equal(p.status,'passed');assert.equal(p.source,'electrum');
 assert(['first','second'].includes(p.funding_leg));
 const first=p.first_chain;assert(['bitcoin','purity'].includes(first));
 assert.equal(p.funding_chain,p.funding_leg==='first'?first:first==='bitcoin'?'purity':'bitcoin');
 const expected=status=>[{trade_id:p.trade_id,status}];
 assert.deepEqual(p.disabled_cycle.funding_dispatches,[]);
 assert.deepEqual(p.queued_cycle.funding_queues,expected({Queued:{txid:p.funding_txid}}));
 assert.deepEqual(p.queued_cycle.funding_dispatches,[]);
 assert.deepEqual(p.capped_cycle.funding_dispatches,expected('local_policy_rejected'));
 assert.deepEqual(p.wrong_witness_cycle.funding_dispatches,expected('local_policy_rejected'));
 assert.equal(p.funding_broadcast_calls,1);
 assert(Object.values(p.electrum_methods).every(methods=>methods.every(m=>/^(?:server\.|blockchain\.)/.test(m))));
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
 const saved=p.funding_preparation,record=saved.frozen_funding;
 assert.equal(record.raw_hex,p.funding_raw);assert.equal(record.txid,p.funding_txid);
 assert.equal(record.prevouts.length,1);
 const prev=record.prevouts[0],locator=p.funding_locator,coinbase=Buffer.from(p.input_transaction,'hex');
 const txid=raw=>sha(sha(raw)).reverse().toString('hex');
 assert.equal(coinbase.subarray(4,41).toString('hex'),'01'+'00'.repeat(32)+'ffffffff');
 const scriptLength=coinbase[41];
 assert(coinbase.subarray(42+scriptLength,47+scriptLength).equals(Buffer.from('ffffffff01','hex')));
 const start=47+scriptLength,length=coinbase[start+8];
 assert.equal(coinbase.length,start+9+length+4);
 assert.equal(coinbase.readBigUInt64LE(start),BigInt(prev.amount_sat));
 assert.equal(coinbase.subarray(start+9,start+9+length).toString('hex'),prev.script_pubkey);
 assert.equal(prev.txid,txid(coinbase));assert.equal(prev.vout,'0');
 assert.equal(locator.outpoint,`${prev.txid}:${prev.vout}`);
 assert.equal(locator.root_txid,prev.txid);assert.equal(locator.root_vout,0);assert.equal(locator.root_height,1);
 assert.match(locator.intended_root_block,/^[0-9a-f]{64}$/);
 assert.match(locator.opposite_root_block,/^[0-9a-f]{64}$/);
 assert.notEqual(locator.intended_root_block,locator.opposite_root_block);
 verifyFunding(saved,BigInt(term.amount),witness,{feeCap:BigInt(term.fee_cap)});
 if(p.confirmed_transaction!==null) {
  const tx=p.confirmed_transaction;
  assert.equal(tx.txid,p.funding_txid);assert.equal(tx.wtxid,txid(Buffer.from(p.funding_raw,'hex')));
  assert(Number.isSafeInteger(tx.height)&&tx.height>locator.root_height);
  assert.match(tx.block_hash,/^[0-9a-f]{64}$/);
 }
 return signatures;
}

function check(p) {
 const signatures=verifyElectrumFunding(p);
 assert(p.supervised,'automatic supervision evidence required');
 assert(p.confirmed_transaction);
 assert.equal(p.dispatched_cycle,null);assert.equal(p.broadcasts_at_crash,1);
 const expected=status=>[{trade_id:p.trade_id,status}];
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
  assert.deepEqual(cycle.funding_dispatches,expected(status));
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.restarted_cycle.funding_dispatches,expected('confirmed'));
 assert.deepEqual(p.confirmed_cycle.funding_dispatches,expected('confirmed'));
 return signatures;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
const paths=process.argv.slice(2);assert(paths.length>0,'provide saved supervised funding reports');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);
 const direction=`${p.funding_chain}/${p.funding_leg}`;assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.supervised=null;},v=>{v.broadcasts_at_crash=2;},
  v=>{v.supervised.events[1].exit_code=0;},v=>{v.supervised.child_reaped_on_stop=false;},
  v=>{v.supervised.mempool_cycle.funding_dispatches[0].status='broadcast_accepted';},
  v=>{v.funding_raw=v.funding_raw.slice(0,-2)+'ff';},
  v=>{v.confirmed_transaction.wtxid='ff'.repeat(32);},
  v=>{v.input_transaction=v.input_transaction.slice(0,-12)+'ff'+v.input_transaction.slice(-10);},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement[p.funding_leg].amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains and funding legs');
console.log(JSON.stringify({status:'passed',directions:[...seen],funding_signatures:4,event_signature_checks:signatures,tamper_rejections:negatives}));
}
