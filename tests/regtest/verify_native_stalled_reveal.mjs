import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {schnorr} from '@noble/curves/secp256k1.js';
import canonicalize from 'canonicalize';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {verifyAdversarialRefund} from './verify_native_late_redeem.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex');
const tagged=(tag,v)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,Buffer.from(canonicalize(v))]));};

function verifyElectrumStall(report) {
 const {order,take,accept,stalled_leg:stalled,before,after_risk:after,funding,gate,recovery}=report;
 const legs=['first','second'];
 assert.equal(report.source,'electrum');
 assert(legs.includes(stalled));
 const terms=accept.payload.settlement;
 for(const {event_id,signature,...body} of [order,take,accept]) {
  assert.equal(tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 }
 assert.equal(take.payload.order_id,order.event_id);
 assert.equal(accept.payload.take_id,take.event_id);
 assert.equal(accept.payload.agreement_id,tagged('Purity/Settlement/v1',terms));
 assert.equal(report.trade_id,terms.trade_id);
 const moving=legs.find(leg=>leg!==stalled);
 assert.deepEqual(after[stalled],before[stalled]);
 assert.equal(after[moving].height,before[moving].height+1);
 assert.notEqual(after[moving].hash,before[moving].hash);
 assert.equal(report.required_confirmations,before[stalled].height-funding[stalled].height+2);
 assert.equal(report.policy.reveal[stalled].min_confirmations,report.required_confirmations);
 assert.equal(gate.error,'Binding(Risk)');
 assert.equal(gate.signer_calls,0);
 assert.equal(gate.secret_exposure_possible,false);
 assert.equal(gate.queued_second_redeem,false);
 for(const leg of legs) {
  for(const state of [report.gate_state[leg],report.final_state[leg]]) {
   for(const field of ['secret_exposure_possible','observed_secret','queued_first_redeem','queued_second_redeem',
                       'public_receipts','inventory_receipt']) assert(!state[field]);
  }
  const calls=report.gate_methods[leg];
  if(leg==='first'||stalled==='second') {
   assert(calls.includes('blockchain.scripthash.get_history'));
   assert(calls.includes('blockchain.block.header')||calls.includes('blockchain.block.headers'));
  }
  assert(!calls.includes('blockchain.transaction.broadcast')&&!calls.includes('blockchain.estimatefee'));
  assert.equal(report.waiting[leg].status,'waiting_for_lock');
  const refund=report.refunds[leg];
  verifyAdversarialRefund(refund,{first:terms[leg],secret_hash:terms.secret_hash},{frozen_funding:funding[leg]});
  assert.equal(refund.confirmed.txid,refund.txid);
  assert.equal(refund.confirmed.wtxid,sha(sha(Buffer.from(refund.raw_hex,'hex'))).reverse().toString('hex'));
  assert(refund.confirmed.height>=after[leg].height+12);
  assert.match(refund.confirmed.block_hash,/^[0-9a-f]{64}$/);
 }
 assert.equal(report.waiting_after_control.status,'waiting_for_lock');
 // A risk pause no longer blocks the refund; before the lock it still waits.
 assert.equal(report.paused_funding_refund.error,null);
 assert.equal(report.paused_funding_refund.status,'waiting_for_lock');
 assert.equal(report.paused_funding_refund.own_risk_paused,true);
 assert.equal(report.paused_funding_refund.signer_calls,0);
 assert.equal(recovery.imported.recovery_only,true);
 assert.equal(recovery.imported.pending_count,0);
 assert.equal(recovery.peer_requests,0);
 assert.equal(recovery.denied_prepare.result.status,'not_approved');
 assert.equal(recovery.prepared.result.status,'staged');
 assert.equal(recovery.denied_dispatch.result.dispatch.state,'not_approved');
 assert.deepEqual(recovery.sent.result.dispatch.outcome,{state:'accepted',txid:report.refunds.first.txid});
 assert.equal(recovery.final.pending_count,0);
 assert.equal(recovery.final.dispatch.status.state,'confirmed_spend');
 assert.equal(recovery.final.dispatch.status.txid,report.refunds.first.txid);
 assert.equal(recovery.record.raw_hex,report.refunds.first.raw_hex);
 verifyRefund(recovery.record,terms.first,terms.secret_hash);
 return {event_signatures:3,refund_signatures:2,secret_exposure_absent:true};
}

export function verifyStallGate(e,terms) {
 assert.equal(e.scope,'native-stalled-reveal-refunds-v1');assert([0,1].includes(e.creator));
 const leg=e.stalled_leg,other=leg==='first'?'second':'first';assert(['first','second'].includes(leg));
 for(const field of ['blocks','bestblockhash','mediantime'])assert.equal(e.after_risk[leg].tip[field],e.before[leg].tip[field]);
 assert.equal(e.after_risk[leg].funding.confirmations,e.before[leg].funding.confirmations);
 assert.deepEqual(e.after_risk[leg].utxo,e.before[leg].utxo);
 assert.equal(e.required_confirmations,e.before[leg].funding.confirmations+1);
 assert.equal(e.policy.reveal[leg].min_confirmations,e.required_confirmations);
 assert(e.after_risk[other].tip.blocks>e.before[other].tip.blocks);
 assert.notEqual(e.after_risk[other].tip.bestblockhash,e.before[other].tip.bestblockhash);
 for(const probes of [e.before_probes,e.after_risk_probes,e.final_probes]) {
  assert.equal(probes.length,2);
  for(const p of probes){assert.equal(p.secret_exposure_possible,false);assert.equal(p.observed_secret,false);assert.equal(p.queued_first_redeem_txid,null);assert.equal(p.queued_second_redeem_txid,null);}
 }
 for(const name of ['gate_quote_delta','gate_broadcast_delta'])assert.deepEqual(e[name],{bitcoin:0,purity:0});
 for(const calls of Object.values(e.gate_methods)) {
  assert(calls.includes('getblockheader')&&calls.includes('gettxout'));
  assert(!calls.some(m=>['sendrawtransaction','estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 }
 assert.equal(e.gate_rows.length,2);
 for(const [party,rows] of e.gate_rows.entries()) {
  assert(rows.length>0);
  for(const r of rows){assert.equal(r.backend_errors,0);assert.deepEqual(r.second_redeem_preparations,party===e.creator?[{trade_id:terms.trade_id,status:'preparation_rejected'}]:[]);}
 }
 assert.equal(e.mock_time,Number(terms[leg].refund_locktime)+2);
 for(const tip of [e.waiting_tip,e.restarted_tip])for(const field of ['blocks','bestblockhash','mediantime'])assert.equal(tip[field],e.before[leg].tip[field]);
 assert(e.waiting_tip.mediantime<Number(terms[leg].refund_locktime));assert.deepEqual(e.waiting_mempool,[]);
 for(const group of [e.waiting_rows,e.restart_wait_rows])for(const rows of group){assert(rows.length>0);for(const r of rows)assert.deepEqual(r.refund_preparations,[{trade_id:terms.trade_id,status:'waiting_for_lock'}]);}
 const normalize=v=>Object.fromEntries(Object.entries(v).filter(([k])=>k!=='closed'));
 assert.deepEqual(normalize(e.inventory_final),normalize(e.inventory_before));
 for(const name of ['first','second'])assert(e.refunds[name].confirmed.confirmations>0);
 const r=e.recovery;assert(r);assert.equal(r.imported.recovery_only,true);assert.equal(r.imported.pending_count,0);
 assert.equal(r.source_after.writer_epoch,r.source_before.writer_epoch+1);
 assert.deepEqual(r.source_after.sealed_rows.slice(1),r.source_before.sealed_rows.slice(1));
 assert(r.ordinary_rejected_rows.length>0);
 for(const row of r.ordinary_rejected_rows)assert.deepEqual(row.refund_preparations,[{trade_id:terms.trade_id,status:'local_policy_rejected'}]);
 for(const name of ['denied_prepare','prepared','denied_dispatch','sent'])assert.equal(r[name].exit_code,0);
 assert.equal(r.denied_prepare.result.status,'not_approved');assert.equal(r.prepared.result.status,'staged');
 assert.equal(r.prepared.result.txid,e.refunds.first.txid);assert.equal(r.denied_dispatch.result.dispatch.state,'not_approved');
 assert.equal(r.sent.result.dispatch.state,'broadcast');assert.equal(r.sent.result.dispatch.outcome.state,'accepted');
 assert.equal(r.sent.result.dispatch.outcome.txid,e.refunds.first.txid);
 assert.equal(r.final.recovery_only,true);assert.equal(r.final.pending_count,0);assert.equal(r.final.emergency_refund_count,1);
 assert.equal(r.final.dispatch.state,'observed');assert.equal(r.final.dispatch.status.state,'confirmed_spend');
 assert.equal(r.final.dispatch.status.refund,true);assert.equal(r.final.dispatch.status.txid,e.refunds.first.txid);
 assert.deepEqual(r.broadcasts,{denied_prepare:0,prepared:0,denied_dispatch:0,sent:1,final:0});
 return leg;
}

export function verifyNativeStalledReveal(p) {
 const e=p.stalled_reveal,t=p.accept.payload.settlement;verifyStallGate(e,t);
 assert.equal(e.creator,p.reverse?1:0);const f=p.funding_preparation;
 let headerChecks=0,refundChecks=0,snapshots=0;const secretSet=new Set();
 for(const leg of ['first','second']) {
  const term=t[leg],profile=e.profiles[leg],tag=sha(Buffer.from('Purity/ChainProfile/v1'));
  assert.equal(hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(profile))])),term.chain_profile);
  assert.equal(profile.network,'regtest');assert.equal(profile.runtime_enabled,true);
  const views=[e.before[leg],e.after_risk[leg],e.refunds[leg].chain];
  for(const c of views) {
   const path=headers(c);headerChecks+=path.length;
   assert.equal(path[0],profile.identity.genesis_hash);assert.equal(path[Number(profile.identity.anchor_height)],profile.identity.anchor_hash);
   assert.equal(c.funding.txid,f[leg].frozen_funding.txid);assert.equal(c.funding.hex,f[leg].frozen_funding.raw_hex);
   assert.equal(c.funding.confirmations,c.tip.blocks-path.indexOf(c.funding.blockhash)+1);
   assert.equal(block(c.funding_block,c.funding.blockhash).find(x=>x.txid===c.funding.txid)?.raw.toString('hex'),c.funding.hex);
  }
  const refund=e.refunds[leg],path=headers(refund.chain);
  verifyAdversarialRefund(refund,{first:term,secret_hash:t.secret_hash},f[leg]);refundChecks++;
  assert.equal(refund.confirmed.txid,refund.txid);assert.equal(refund.confirmed.hex,refund.raw_hex);
  const height=path.indexOf(refund.confirmed.blockhash);assert(height>0);
  assert.equal(refund.confirmed.confirmations,refund.chain.tip.blocks-height+1);
  assert.equal(block(refund.spend_block,refund.confirmed.blockhash).find(x=>x.txid===refund.txid)?.raw.toString('hex'),refund.raw_hex);
  assert(refund.chain.tip.mediantime>Number(term.refund_locktime));assert.equal(refund.chain.utxo,null);assert.deepEqual(refund.chain.mempool,[]);
  for(const c of [e.before[leg],e.after_risk[leg]]){assert(c.utxo&&c.utxo.confirmations>0);assert.deepEqual(c.mempool,[]);}
  const signed=t.risk.chains.find(r=>r.chain_profile===term.chain_profile),local=e.policy.reveal[leg];
  assert(local.min_confirmations>=Number(signed.min_confirmations));assert(local.min_chainwork_delta>=Number(signed.min_chainwork_delta));
 }
 const opened={};
 for(const [phase,pair] of Object.entries(e.snapshots)) {
  assert.equal(pair.length,2);opened[phase]=[];
  for(const [party,disk] of pair.entries()) {
   snapshots++;assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
   assert.equal(disk.actual_digest,hash(Buffer.from(JSON.stringify(disk.sealed_rows))));
   assert.equal(disk.sealed_rows[0],disk.writer_epoch);
   const key=Buffer.alloc(32,41+party),open=(aad,hex)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(aad)),Buffer.from(hex,'hex')));
   const states=new Map(disk.sealed_rows[1].map(([id,revision,hex])=>[id,open(['state',id,revision],hex)]));
   const state=states.get(t.trade_id);assert(state);assert.equal(state.signed_agreement_transcript.accept.event_id,p.accept.event_id);
   assert.equal(state.funding_released,true);assert.notEqual(state.secret_exposure_possible,true);assert(!state.observed_secret);
   assert(!state.queued_first_redeem&&!state.queued_second_redeem&&!state.second_redeem_preparation);
   assert.deepEqual(state.frozen_funding,f[party===e.creator?'first':'second'].frozen_funding);
   for(const [,v] of states)if(v.local_swap_secret){assert.equal(v.local_swap_secret.secret_hash,t.secret_hash);assert.equal(hash(Buffer.from(v.local_swap_secret.secret_hex,'hex')),t.secret_hash);secretSet.add(v.local_swap_secret.secret_hex);}
   for(const [id,action,hex] of disk.sealed_rows[2]) {
    const payload=open(['action',id,action],hex);assert(!['BROADCAST_REDEEM','BROADCAST_SECOND_REDEEM'].includes(payload.type));
   }
   if(phase!=='before'&&party===e.creator)for(const leg of ['first','second'])assert.equal(state.watch_reorg_pending[leg],true);
   if(phase==='final') {
    const leg=party===e.creator?'first':'second',r=e.refunds[leg];
    if(party!==e.creator)assert(state.refund_attempts.some(a=>a.txid===r.txid&&a.raw_hex===r.raw_hex&&a.leg===leg));
    else {assert(!state.refund_attempts?.length);assert(!state.emergency_refunds);}
    for(const name of ['first','second'])assert.equal(state.htlc_spend_history[name].at(-1).refund,true);
   }
   opened[phase].push(states);
  }
 }
 assert.deepEqual(Object.keys(opened),['before','after_risk','final']);assert.equal(secretSet.size,1);
 const storage=p.native_secret.handle.storage_id;
 for(const name of ['after_risk','final'])assert.deepEqual(opened[name][e.creator].get(storage),opened.before[e.creator].get(storage));
 const recovery=e.recovery,r=e.refunds.first;
 assert.equal(recovery.source_after.writer_epoch,recovery.source_before.writer_epoch+1);
 assert.deepEqual(recovery.source_after.sealed_rows.slice(1),recovery.source_before.sealed_rows.slice(1));
 const record={body:recovery.prepared.review.review,context:recovery.prepared.review.context,raw_hex:r.raw_hex,txid:r.txid};
 verifyRefund(record,t.first,t.secret_hash);assert.equal(record.body.trade_id,t.trade_id);
 assert.equal(record.body.agreement_id,p.accept.payload.agreement_id);assert.equal(record.body.leg,'first');
 for(const name of ['denied_dispatch','sent']) {
  const approval=recovery[name].review;assert.equal(approval.review.operation,'emergency_refund_dispatch');
  assert.equal(approval.context,tagged('Purity/LocalEmergencyDispatch/v1',approval.review));
  assert.match(approval.review.approval_nonce,/^[0-9a-f]{64}$/);assert.equal(approval.review.candidate.txid,r.txid);
 }
 assert.notEqual(recovery.denied_dispatch.review.review.approval_nonce,recovery.sent.review.review.approval_nonce);
 const openRecovery=disk=>{
  assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
  assert.equal(disk.actual_digest,hash(Buffer.from(JSON.stringify(disk.sealed_rows))));
  assert.equal(disk.sealed_rows[0],disk.writer_epoch);assert.equal(disk.sealed_rows[1].length,1);assert.deepEqual(disk.sealed_rows[2],[]);
  const [id,revision,hex]=disk.sealed_rows[1][0];assert.equal(id,t.trade_id);snapshots++;
  return JSON.parse(decryptXChaCha(Buffer.alloc(32,41+e.creator),Buffer.from(JSON.stringify(['state',id,revision])),Buffer.from(hex,'hex')));
 };
 const initial=openRecovery(recovery.snapshots.imported);assert.equal(initial.recovery_only,true);
 for(const disk of [recovery.source_before,recovery.source_after]) {
  assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
  assert.equal(disk.actual_digest,hash(Buffer.from(JSON.stringify(disk.sealed_rows))));
  assert.equal(disk.sealed_rows[0],disk.writer_epoch);
 }
 const [sourceId,sourceRevision,sourceHex]=recovery.source_before.sealed_rows[1].find(([id])=>id===t.trade_id);
 const key=Buffer.alloc(32,41+e.creator),source=JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(['state',sourceId,sourceRevision])),Buffer.from(sourceHex,'hex')));
 const pending=recovery.source_before.sealed_rows[2].filter(([id,,,sent])=>id===t.trade_id&&sent===0)
  .map(([id,action,hex])=>({id:action,payload:JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(['action',id,action])),Buffer.from(hex,'hex')))}));
 for(const action of pending) {
  assert.equal(action.payload.type,'BROADCAST_FUNDING');
  assert.equal(action.payload.txid,f.first.frozen_funding.txid);assert.equal(action.payload.raw_hex,f.first.frozen_funding.raw_hex);
 }
 assert.deepEqual(initial,{...source,recovery_only:true,restored_revision:sourceRevision,recovery_pending_actions:[]});
 for(const leg of ['first','second'])assert.equal(initial.watch_reorg_pending[leg],true);
 assert.equal(record.body.state_digest,tagged('Purity/LocalRecoveryState/v1',initial));
 assert.deepEqual(openRecovery(recovery.snapshots.denied_prepare),initial);
 for(const name of ['prepared','denied_dispatch','sent','final'])assert.deepEqual(openRecovery(recovery.snapshots[name]),{...initial,emergency_refunds:[record]});
 return {header_pow_checks:headerChecks,refund_signature_checks:refundChecks,snapshots_decrypted:snapshots,stalled_leg:e.stalled_leg,secret_exposure_absent:true,inventory_not_released:true,secret:[...secretSet][0]};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
 try {
  if(process.argv[2]==='--electrum-input') {
   const report=JSON.parse(readFileSync(0,'utf8'));
   const verification=verifyElectrumStall(report);
   const mutations=[
    x=>{x.after_risk[x.stalled_leg].height++;},x=>{x.required_confirmations--;},
    x=>{x.gate.secret_exposure_possible=true;},x=>{x.gate_methods.first.push('blockchain.estimatefee');},
    x=>{x.gate_methods.second.push('blockchain.transaction.broadcast');},
    x=>{x.waiting_after_control.status='queued';},x=>{x.refunds.second.fee_sat='1';},
    x=>{x.recovery.denied_dispatch.result.dispatch.state='broadcast';},x=>{x.recovery.peer_requests++;},
   ];
   for(const mutate of mutations) {const copy=structuredClone(report);mutate(copy);assert.throws(()=>verifyElectrumStall(copy));}
   console.log(JSON.stringify({report,verification:{...verification,negative_cases_rejected:mutations.length}}));
  } else {
  assert.equal(process.argv[2],'--private-input');const raw=readFileSync(process.argv[3]),p=JSON.parse(raw),checked=verifyNativeStalledReveal(p);
  const dir=mkdtempSync(join(tmpdir(),'purity-stall-verify-'));
  try {const baseline=structuredClone(p);delete baseline.stalled_reveal;const path=join(dir,'baseline.json');writeFileSync(path,JSON.stringify(baseline),{mode:0o600});execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',path],{stdio:'pipe'});}finally{rmSync(dir,{recursive:true});}
  const mutations=[x=>{x.stalled_reveal.after_risk[x.stalled_reveal.stalled_leg].tip.blocks++;},x=>{x.stalled_reveal.required_confirmations--;},
   x=>{x.stalled_reveal.after_risk_probes[0].secret_exposure_possible=true;},x=>{x.stalled_reveal.gate_quote_delta.purity=1;},
   x=>{x.stalled_reveal.gate_broadcast_delta.bitcoin=1;},x=>{x.stalled_reveal.restarted_tip.mediantime++;},
   x=>{x.stalled_reveal.inventory_final.reserved=0;},x=>{x.stalled_reveal.refunds.first.fee_sat='1';},
   x=>{x.stalled_reveal.refunds.second.spend_block='00';},x=>{x.stalled_reveal.snapshots.final[0].pending=['old','new'];},
   x=>{x.stalled_reveal.recovery.final.recovery_only=false;},x=>{x.stalled_reveal.recovery.denied_dispatch.result.dispatch.state='broadcast';},
   x=>{x.stalled_reveal.recovery.source_after.writer_epoch++;},x=>{x.stalled_reveal.recovery.sent.review.context='00'.repeat(32);},
   x=>{x.stalled_reveal.recovery.snapshots.final.sealed_rows[1][0][2]='00';},
   x=>{x.funding_preparation.first.frozen_funding.prevouts[0].amount_sat='1';}];
  for(const mutate of mutations){const copy=structuredClone(p);mutate(copy);assert.throws(()=>verifyNativeStalledReveal(copy));}
  const project=v=>{
   if(typeof v==='string'&&v.includes(checked.secret))return {preimage_redacted:true,sha256:hash(Buffer.from(v))};
   if(Array.isArray(v))return v.map(project);
   if(v&&typeof v==='object'){assert(!Object.hasOwn(v,'secret_hex'));return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));}return v;
  };
  const {secret,...verification}=checked,report=project(p);assert(!JSON.stringify(report).includes(secret));
  console.log(JSON.stringify({report,verification:{...verification,negative_cases_rejected:mutations.length,private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(JSON.stringify(report))),private_witness_required_for_reverification:true}}));
  }
 }catch(error){console.error('native stalled reveal verification rejected');const frame=error.stack?.split('\n').find(s=>s.includes('verify_native_stalled_reveal.mjs:'));if(frame)console.error(frame.trim());process.exitCode=1;}
}
