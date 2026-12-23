import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const hex=a=>{assert.equal(a.length,32);assert(a.every(v=>Number.isInteger(v)&&v>=0&&v<=255));return Buffer.from(a).toString('hex');};
const n=v=>{if(typeof v==='number')assert(Number.isSafeInteger(v));return BigInt(v);};
function check(p) {
 assert.equal(p.status,'passed');assert(p.supervised_recovery,'automatic supervision required');
 assert(p.signed_events&&p.exposure_inspections,'complete signed/exposure evidence required');
 assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['bitcoin','purity'].includes(p.second_chain));assert.notEqual(p.first_chain,p.second_chain);
 const combined=p.review_before_preflight_crash!==null,count=combined?2:1,s=p.supervised_recovery;
 const expected=status=>[{trade_id:p.trade_id,status}];
 assert.deepEqual(p.disabled_cycle.second_redeem_dispatches,expected('no_local_policy'));
 for(const name of ['capped_cycle','insufficient_depth_cycle'])assert.deepEqual(p[name].second_redeem_dispatches,expected('local_policy_rejected'));
 assert.equal(p.sent_cycle,null);assert.equal(p.broadcast_calls_after_crash,1);assert.equal(s.automatic_restarts,count);assert.equal(s.child_reaped_on_stop,true);
 assert.deepEqual(s.events,s.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(s.events.map(r=>r.event),['agent_started',...Array.from({length:count},()=>['agent_exited','restarting','agent_started']).flat(),'stopped']);
 const starts=s.events.filter(r=>r.event==='agent_started'),exits=s.events.filter(r=>r.event==='agent_exited'),restarts=s.events.filter(r=>r.event==='restarting');
 assert.equal(new Set(starts.map(r=>r.pid)).size,count+1);
 starts.forEach((r,i)=>{assert(Number.isInteger(r.pid)&&r.pid>0);assert.equal(r.restarts,i);});
 exits.forEach((r,i)=>{assert.equal(r.pid,starts[i].pid);assert.equal(r.exit_code,-9);assert.equal(restarts[i].restarts,i+1);});
 assert.equal(s.events.at(-1).pid,starts.at(-1).pid);
 const after=s.records.findIndex(r=>r.event==='agent_started'&&r.pid===starts.at(-1).pid);
 const mem=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.mempool_cycle));
 const confirmed=s.records.findIndex(r=>canonicalize(r)===canonicalize(s.confirmed_cycle));assert(after<mem&&mem<confirmed);
 for(const [cycle,status] of [[s.mempool_cycle,'in_mempool'],[s.confirmed_cycle,'confirmed'],[p.confirmed_cycle,'confirmed']]) {
  assert.deepEqual(cycle.second_redeem_dispatches,expected(status));assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
 }
 assert.deepEqual(p.restarted_cycle,s.mempool_cycle);
 let signatures=0;
 for(const row of p.signed_events) {
  const {event_id,signature,...body}=row.event;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures++;
 }
 const accept=p.signed_events.find(r=>r.event.message_type==='ACCEPT').event,terms=accept.payload.settlement;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 for(const leg of ['first','second']) {
  const funding=p.chain_snapshots[leg].funding;assert.equal(funding.txid,p.funding_txids[leg]);assert.equal(funding.hex,p.funding_raw[leg]);assert(funding.confirmations>=1);
  assert.equal(funding.vin.length,1);assert.equal(funding.vin[0].txid,p.input_transactions[leg].txid);
  const prev=p.input_transactions[leg].vout.find(v=>v.n===funding.vin[0].vout);assert(prev);const amount=prev.value*100000000;assert(Number.isSafeInteger(amount));
  verifyFunding({frozen_funding:{raw_hex:funding.hex,txid:funding.txid,prevouts:[{txid:funding.vin[0].txid,vout:String(funding.vin[0].vout),amount_sat:String(amount),script_pubkey:prev.scriptPubKey.hex}]},
   funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:funding.txid}},n(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash),{feeCap:n(terms[leg].fee_cap),fixedFee:1000n});
 }
 const tx=p.confirmed_transaction;assert.equal(tx.txid,p.redeem_txid);assert(tx.confirmations>=1);assert.match(tx.blockhash,/^[0-9a-f]{64}$/);
 assert.equal(s.accepted_transaction.txid,tx.txid);assert.equal(s.accepted_transaction.hex,tx.hex);assert(!s.accepted_transaction.blockhash);
 const redeem=verifyRedeem(tx.hex,terms.second,terms.secret_hash,`${p.funding_txids.second}:0`);assert.equal(redeem.txid,tx.txid);assert.equal(redeem.fee,'500');
 const inspections=p.exposure_inspections;assert.deepEqual(inspections.queued.reviews,[]);
 assert.equal(inspections.before_preflight_crash===null,!combined);
 if(combined)assert.deepEqual(inspections.before_preflight_crash.reviews,[p.review_before_preflight_crash]);
 let previous=0;for(const name of ['queued','before_preflight_crash','before_broadcast_crash','in_mempool','confirmed']) {
  const v=inspections[name];if(v===null)continue;
  assert.deepEqual(Object.keys(v.exposure).sort(),['recovery_only','revision','secret_exposure_possible']);
  assert.equal(v.exposure.secret_exposure_possible,true);assert.equal(v.exposure.recovery_only,false);
  assert(Number.isInteger(v.exposure.revision)&&v.exposure.revision>=previous);previous=v.exposure.revision;
 }
 assert.equal(p.reveal_dispatch_reviews.length,count);
 for(const name of ['before_broadcast_crash','in_mempool','confirmed'])assert.deepEqual(inspections[name].reviews,p.reveal_dispatch_reviews);
 if(combined)assert.deepEqual(p.reveal_dispatch_reviews[0],p.review_before_preflight_crash);
 const policy=p.dispatch_policy.reveal;assert.equal(policy.latest_reveal,Number(terms.deadlines.latest_reveal_utc));
 assert.equal(policy.max_clock_uncertainty,Number(terms.risk.clock_uncertainty_seconds));
 for(const review of p.reveal_dispatch_reviews) {
  assert.equal(review.version,'1');assert.equal(review.agreement_id,accept.payload.agreement_id);assert.equal(review.action_id,`second-redeem:${p.redeem_txid}`);
  const e=review.risk_evidence;assert.deepEqual(e.policy,policy);const width=n(e.utc_upper)-n(e.utc_lower);
  assert(width>=0n&&width<=n(policy.max_clock_uncertainty));assert(n(e.utc_upper)<n(policy.latest_reveal));
  assert(n(review.evaluated_at_utc)>=n(e.utc_lower)&&n(review.evaluated_at_utc)<=n(e.utc_upper));
  for(const leg of ['first','second']) {
   const v=e[leg],r=policy[leg],snapshot=p.chain_snapshots[leg],signed=terms.risk.chains.find(c=>c.chain_profile===terms[leg].chain_profile);assert(signed);
   assert.equal(hex(v.profile),terms[leg].chain_profile);assert.equal(hex(v.tip),snapshot.tip.bestblockhash);assert.equal(hex(e[`${leg}_tip`]),hex(v.tip));
   assert.equal(Buffer.from(v.funding_txid).reverse().toString('hex'),p.funding_txids[leg]);assert.equal(v.funding_vout,0);
   assert.equal(v.mtp,snapshot.tip.mediantime);assert.equal(v.confirmations,snapshot.funding.confirmations);assert.equal(v.refund_locktime,Number(terms[leg].refund_locktime));
   for(const field of ['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin'])
    assert.equal(r[field],Number(signed[field+(['min_confirmations','min_chainwork_delta'].includes(field)?'':'_seconds')]));
   assert(v.unspent&&v.mempool&&v.replacement_reliable&&v.fee_reserve_sufficient);assert(n(v.confirmations)>=n(r.min_confirmations));assert(n(v.chainwork_delta)>=n(r.min_chainwork_delta));
   assert(n(v.observed_utc)<=n(e.utc_upper)&&n(e.utc_upper)-n(v.observed_utc)<=n(r.max_age));
   const budget=n(r.confirmation_budget)+n(r.reorg_margin)+n(r.fee_bump_margin)+(leg==='first'?n(policy.second.observation_budget):0n);
   assert(n(policy.latest_reveal)+budget<n(v.refund_locktime)-n(r.mtp_advance)-width);assert(n(v.mtp)+budget<n(v.refund_locktime));
  }
  const gap=n(policy.second.mtp_lag)+n(policy.first.mtp_advance)+n(policy.second.observation_budget)+n(policy.first.confirmation_budget)+n(policy.first.reorg_margin)+n(policy.first.fee_bump_margin)+width;
  assert(n(terms.first.refund_locktime)-n(terms.second.refund_locktime)>gap);
 }
 return signatures;
}
const paths=process.argv.slice(2);assert(paths.length>0,'provide both chains and direct/combined crashes');
const seen=new Set();let signatures=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));signatures+=check(p);const direction=`${p.second_chain}/${p.review_before_preflight_crash===null?'direct':'combined'}`;assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.signed_events=null;},v=>{v.supervised_recovery.records=[];},v=>{v.broadcast_calls_after_crash=2;},
  v=>{v.supervised_recovery.events[1].exit_code=0;v.supervised_recovery.records.find(r=>r.event==='agent_exited').exit_code=0;},v=>{v.supervised_recovery.child_reaped_on_stop=false;},
  v=>{v.exposure_inspections.before_broadcast_crash.exposure.secret_exposure_possible=false;},v=>{v.funding_txids.first='00'.repeat(32);},
  v=>{v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff';},v=>{v.reveal_dispatch_reviews.forEach(r=>{r.risk_evidence.first.funding_vout=1;});Object.values(v.exposure_inspections).filter(Boolean).forEach(i=>i.reviews.forEach(r=>{r.risk_evidence.first.funding_vout=1;}));if(v.review_before_preflight_crash)v.review_before_preflight_crash.risk_evidence.first.funding_vout=1;},
  v=>{v.reveal_dispatch_reviews.forEach(r=>{r.risk_evidence.utc_upper=v.dispatch_policy.reveal.latest_reveal;});Object.values(v.exposure_inspections).filter(Boolean).forEach(i=>i.reviews.forEach(r=>{r.risk_evidence.utc_upper=v.dispatch_policy.reveal.latest_reveal;}));if(v.review_before_preflight_crash)v.review_before_preflight_crash.risk_evidence.utc_upper=v.dispatch_policy.reveal.latest_reveal;},
  v=>{v.signed_events.find(r=>r.event.message_type==='ACCEPT').event.payload.settlement.second.amount='1';}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>check(bad));negatives++;
 }
}
assert.equal(seen.size,4,'require both chains with direct and combined crashes');
console.log(JSON.stringify({status:'passed',directions:[...seen],funding_signatures:8,redeem_signatures:4,event_signature_checks:signatures,tamper_rejections:negatives}));
