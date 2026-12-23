import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {schnorr} from '@noble/curves/secp256k1.js';
import {reset,project,open,restore,authorization,reseal,counts,digest} from './verify_mixed_refund_history.mjs';
import {parse,verifyCancel,verifyElectrumCancelChain,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {verifyRecoveryCheckpoints} from './verify_recovery_authorization_checkpoint.mjs';
import {verifyImportCheckpoints} from './verify_recovery_import_checkpoint.mjs';
import {verifyInitializationCheckpoints} from './verify_recovery_initialization_checkpoint.mjs';
import {verifyWriterTakeoverCheckpoints} from './verify_recovery_writer_checkpoint.mjs';
import {verifyExportBoundaries} from './verify_recovery_export_boundaries.mjs';
import {verifyConcurrentWriterTakeovers} from './verify_recovery_writer_race.mjs';
function observations(state,prior,p,record) {
 const {watch_cursors:oldCursors,watch_hits:oldHits,...oldFixed}=prior;
 const {watch_cursors:cursors,watch_hits:hits,...fixed}=state;assert.deepEqual(fixed,oldFixed);assert.deepEqual(hits,oldHits);
 for(const [n,leg] of ['first','second'].entries()) {
  const c=cursors[leg],tip=record.body.chains[n].tip;
  assert.deepEqual(c,{next_height:String(BigInt(tip.height)+1n),tip_hash:tip.tip_hash,tip_height:tip.height,observed_at_utc:c.observed_at_utc});
  assert(BigInt(c.observed_at_utc)>=BigInt(oldCursors[leg].observed_at_utc));assert(BigInt(c.observed_at_utc)>=BigInt(p.observed_start_utc)&&BigInt(c.observed_at_utc)<=BigInt(p.observed_end_utc));
 }
}
function verify(p,privateMode) {
 const electrum=p.source==='electrum';
 if(process.argv.includes('--require-cpfp'))assert(electrum?p.indexed_cpfp_history:p.cpfp_history);
 if(process.argv.includes('--require-descendants'))assert(electrum?p.indexed_descendants:p.cancel_descendants);
 if(process.argv.includes('--require-recovery-checkpoints'))assert(p.authorization_checkpoints);
 if(process.argv.includes('--require-writer-races'))assert(p.authorization_checkpoints?.writer_races);
 if(process.argv.includes('--require-import-checkpoints'))assert(p.stages.every(s=>s.restored.import_checkpoints));
 if(process.argv.includes('--require-initialization-checkpoints'))assert(p.stages.every(s=>s.restored.initialization_checkpoints));
 if(process.argv.includes('--require-concurrent-writers'))assert(p.stages.every(s=>s.restored.writer_races));
 if(process.argv.includes('--require-export-boundaries'))assert(p.stages.every(s=>s.restored.export_boundaries));
 if(process.argv.includes('--require-writer-checkpoints'))assert(p.stages.every(s=>s.restored.writer_checkpoints));
 assert.equal(p.scope,'mixed-cancel-history-v1');
 if(electrum)assert.deepEqual(p.funding_mempool_refusal,{result:{status:'review_rejected',signer_calls:0},broadcast_calls:0});
 else assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 assert.equal(p.role,p.leg==='first'?'Initiator':'Participant');const terms=p.accept.payload.settlement,trade=terms.trade_id;
 assert(Number.isSafeInteger(p.observed_start_utc)&&Number.isSafeInteger(p.observed_end_utc));assert(p.observed_start_utc<=p.observed_end_utc);
 const frozen=p.stages[0].before.frozen_funding;
 const funding=parse(frozen.raw_hex,2);assert.equal(funding.outputs[0].value.readBigUInt64LE(),BigInt(terms[p.leg].amount));
 assert.equal(funding.outputs[0].script.toString('hex'),'0020'+createHash('sha256').update(htlcScript(terms[p.leg],terms.secret_hash)).digest('hex'));
 assert(funding.outputs[1].value.readBigUInt64LE()>=BigInt(terms[p.leg].cpfp_reserve)+546n);
 const cpfp=electrum?p.indexed_cpfp_history:p.cpfp_history;
 const children=cpfp?.attempts??[];
 const descendants=p.cancel_descendants;
 if(p.indexed_descendants) {
  const {parent,children,checks}=p.indexed_descendants;
  assert(electrum);
  assert.equal(parent,p.attempts[0].txid);
  const output=parse(p.attempts[0].raw_hex,1).outputs[0];
  const prev={txid:parent,vout:'0',amount_sat:output.value.readBigUInt64LE().toString(),script_pubkey:output.script.toString('hex')};
  assert.equal(children.length,2);
  assert.notEqual(children[0].txid,children[1].txid);
  for(const [i,child] of children.entries()) {
   const tx=parse(child.raw_hex,1),sha=bytes=>createHash('sha256').update(bytes).digest();
   assert.equal(child.txid,sha(sha(tx.base)).reverse().toString('hex'));
   assert.equal(verifySignatures(tx,[prev],'cancel descendant'),i?10000n:1000n);
   counts.descendant_signature_checks=(counts.descendant_signature_checks??0)+1;
  }
  assert.deepEqual(checks.map(row=>[row.phase,row.status]),[['prepare','review_rejected'],['approval','rejected'],['dispatch','cancel_in_mempool']]);
  for(const [i,row] of checks.entries()) {
   assert.equal(row.broadcast_calls,0);
   assert.deepEqual(new Set(row.mempool),new Set([parent,children[i===0?0:1].txid]));
   if(privateMode) {
    const baseline=[p.seed.imported_disk,p.replacement_after_disk,p.stages[1].authorized_disk][i];
    assert.deepEqual(open(row.disk,p),open(baseline,p));
   }
  }
  assert.equal(checks[1].result.exit_code,1);
  assert.equal(checks[1].result.result,null);
  assert.equal(checks[1].result.review.status,'awaiting_approval');
 }
 if(descendants) {
  assert(BigInt(p.observed_end_utc)<BigInt(terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']));
  assert.equal(p.cpfp_history,undefined);assert.equal(descendants.initial_raw_hex,p.attempts[0].raw_hex);
  assert.deepEqual(descendants.initial_dispatch,{status:'broadcast_accepted'});
  const parent=parse(p.attempts[0].raw_hex,1),output=parent.outputs[0];
  assert.deepEqual(descendants.children.map(c=>c.fee_sat),['1000','10000']);
  const prev={txid:p.attempts[0].txid,vout:'0',amount_sat:output.value.readBigUInt64LE().toString(),script_pubkey:output.script.toString('hex')};
  for(const c of descendants.children){const tx=parse(c.raw_hex,1),sha=b=>createHash('sha256').update(b).digest();
   assert.equal(Buffer.from(sha(sha(tx.base))).reverse().toString('hex'),c.txid);
   assert.equal(verifySignatures(tx,[prev],'cancel descendant'),BigInt(c.fee_sat));assert.deepEqual(tx.outputs[0].script,output.script);
   counts.descendant_signature_checks=(counts.descendant_signature_checks??0)+1;}
  const sats=n=>{const [whole,fraction='']=String(n).split('.');return BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0'));};
  assert.deepEqual(descendants.mempool.slice().sort(),[p.attempts[0].txid,descendants.children[0].txid].sort());
  assert.equal(sats(descendants.parent_entry.fees.base),6000n);assert.equal(sats(descendants.parent_entry.fees.descendant),7000n);
  assert.equal(sats(descendants.child_entry.fees.base),1000n);assert.equal(descendants.parent_entry.descendantcount,2);
  assert.deepEqual(descendants.prepare_refusal.result,{status:'review_rejected',signer_calls:0});
  assert.deepEqual(descendants.dispatch_refusal.result,{status:'local_policy_rejected'});assert.equal(descendants.dispatch_refusal.broadcast_calls,0);
  const stale=descendants.stale_approval,review=stale.result.review,body=review.review;
  assert.equal(stale.result.exit_code,1);assert.equal(stale.result.result,null);assert.equal(stale.broadcast_calls,0);
  assert.equal(review.status,'awaiting_approval');assert.equal(review.approval_timeout_seconds,30);
  assert.equal(review.context,digest('Purity/LocalEmergencyFundingCancelReplacementDispatch/v1',body));
  assert.deepEqual(Object.keys(body).sort(),['operation','approval_nonce','max_fee_sat','min_fee_increment_sat','candidate'].sort());
  assert.equal(body.operation,'emergency_funding_cancel_replacement_dispatch');assert.match(body.approval_nonce,/^[0-9a-f]{64}$/);
  assert.equal(body.max_fee_sat,'20000');assert.equal(body.min_fee_increment_sat,'2000');
  const candidate=body.candidate;assert.equal(candidate.kind,'regtest-emergency-funding-cancel-replacement-dispatch-v1');
  assert.equal(candidate.trade_id,trade);assert.equal(candidate.agreement_id,p.accept.payload.agreement_id);assert.equal(candidate.txid,p.attempts[3].txid);
  assert.equal(candidate.funding_txid,frozen.txid);assert.equal(candidate.fee_sat,'15000');assert.equal(candidate.max_fee_sat,'20000');assert.equal(candidate.min_fee_increment_sat,'2000');
  assert.equal(candidate.return_script,output.script.toString('hex'));assert.equal(candidate.other_chain_checked,false);assert.equal(candidate.new_trades_allowed,false);
  assert.deepEqual(candidate.replacement,{previous_txid:p.attempts[2].txid,previous_fee_sat:'12000',previous_min_fee_increment_sat:'2000'});
  assert.deepEqual(candidate.chain.status,{state:'cancel_mempool',txid:p.attempts[0].txid});assert.equal(candidate.chain.rbf,'always');
  assert.deepEqual(candidate.chain.package,{txid:p.attempts[0].txid,fee_sat:'7000',count:'2'});
  assert.deepEqual(candidate.chain.tip,p.records[1].body.chain.tip);
  assert.deepEqual(candidate.chain.inputs,frozen.prevouts.map(v=>({outpoint:`${v.txid}:${v.vout}`,amount_sat:v.amount_sat,script_pubkey:v.script_pubkey,confirmed_unspent:true})));
  for(const item of [descendants.prepare_refusal,descendants.dispatch_refusal,stale]) {
   assert.deepEqual(item.mempool.slice().sort(),[p.attempts[0].txid,descendants.children[1].txid].sort());
   assert.equal(sats(item.parent_entry.fees.base),6000n);assert.equal(sats(item.parent_entry.fees.descendant),16000n);assert.equal(item.parent_entry.descendantcount,2);
   if(privateMode){const before=open(item.before_disk,p),after=open(item.after_disk,p);assert.deepEqual(after,before);
    assert.equal(item.after_disk.writer_epoch,item.before_disk.writer_epoch+1);assert.equal(before.state.funding_cancel_requested,true);
    assert.notEqual(before.state.watch_reorg_pending?.first,true);assert.notEqual(before.state.watch_reorg_pending?.second,true);
    assert.equal(before.state.recovery_only,item!==descendants.dispatch_refusal);
    assert.deepEqual(before,open(item===descendants.prepare_refusal?p.seed.imported_disk:item===stale?p.replacement_after_disk:p.stages[1].authorized_disk,p));}
  }
  assert.deepEqual(descendants.setup_reinjections.map(r=>r.phase),['after_prepare_refusal','after_stale_approval','after_dispatch_refusal']);
  for(const r of descendants.setup_reinjections){assert.deepEqual(r.txids,[p.attempts[0].txid,descendants.children[0].txid]);assert.deepEqual(r.mempool.slice().sort(),r.txids.slice().sort());}
  if(privateMode){assert.deepEqual(descendants.before_dispatch_disk,p.initial.after_disk);
   assert.deepEqual(open(descendants.after_dispatch_disk,p),open(descendants.before_dispatch_disk,p));
   assert.equal(descendants.after_dispatch_disk.writer_epoch,descendants.before_dispatch_disk.writer_epoch+1);
   const s=open(stale.reviewed_disk,p);assert.deepEqual(s,open(stale.before_disk,p));assert.deepEqual(stale.reviewed_disk,stale.after_disk);
   assert.equal(candidate.state_digest,digest('Purity/LocalRecoveryState/v1',s.state));assert.equal(candidate.journal_revision,String(s.revision));assert.equal(candidate.writer_epoch,String(stale.reviewed_disk.writer_epoch));}
 }
 if(cpfp) {
  assert.equal(children.length,2);assert.deepEqual(children.map(a=>a.fee_sat),['1000','2000']);
  const change=funding.outputs[1],prev={txid:frozen.txid,vout:'1',amount_sat:change.value.readBigUInt64LE().toString(),script_pubkey:change.script.toString('hex')};
  const parentFee=verifySignatures(funding,frozen.prevouts,'CPFP parent');
  if(electrum)assert(parentFee>0n&&parentFee<=1000n);else assert.equal(parentFee,1000n);
  counts.funding_signature_checks+=frozen.prevouts.length;
  for(const [i,a] of children.entries()) {
   const tx=parse(a.raw_hex,1),sha=bytes=>createHash('sha256').update(bytes).digest();
   assert.equal(Buffer.from(sha(sha(tx.base))).reverse().toString('hex'),a.txid);assert.equal(verifySignatures(tx,[prev],'mixed CPFP'),BigInt(a.fee_sat));
   counts.cpfp_signature_checks=(counts.cpfp_signature_checks??0)+1;
   assert.equal(a.agreement_id,p.accept.payload.agreement_id);assert.equal(a.funding_txid,frozen.txid);assert.equal(a.change_vout,'1');
   assert.equal(a.previous_txid,i?children[0].txid:null);assert.equal(a.min_fee_increment_sat,'500');assert.equal(a.max_fee_sat,'5000');assert.equal(a.min_net_amount,'546');
   assert.deepEqual(tx.outputs[0].script,change.script);assert(tx.outputs[0].value.readBigUInt64LE()>=546n);
  }
  if(electrum) {
   assert.deepEqual(cpfp.dispatch,{status:'broadcast_accepted',approval_calls:1});
   assert.deepEqual(cpfp.observed,{status:'in_mempool',approval_calls:0});
   assert.deepEqual(cpfp.evicted,{status:'broadcast_accepted',approval_calls:0});
   assert.deepEqual(new Set(cpfp.mempool),new Set([frozen.txid,children[1].txid]));
   assert.equal(cpfp.rows.length,2);
   for(const [i,row] of cpfp.rows.entries()) {
    assert.equal(row.fee_sat,i?2000:1000);
    assert.deepEqual(row.queued,{ordinary:true,txid:children[i].txid});
    if(privateMode) {
     const before=open(row.before_disk,p),after=open(row.after_disk,p);
     assert.equal(after.revision,before.revision+1);
     assert.deepEqual(after.state,{...before.state,funding_cpfp_attempts:children.slice(0,i+1)});
     const id='cpfp:'+children[i].txid;
     assert.deepEqual(after.actions.filter(a=>a.id===id),[{trade,id,sent:0,payload:{type:'BROADCAST_CPFP',txid:children[i].txid,raw_hex:children[i].raw_hex}}]);
     assert.deepEqual(after.actions.filter(a=>a.id!==id),before.actions);
    }
   }
   if(privateMode) {
    const before=open(cpfp.before_dispatch_disk,p),after=open(cpfp.after_dispatch_disk,p);
    const [attempt]=after.state.electrum_cpfp_dispatches;
    const tx=children[1],sha=bytes=>createHash('sha256').update(bytes).digest();
    assert.equal(attempt.state,'accepted');assert.equal(attempt.txid,tx.txid);
    assert.equal(attempt.wtxid,sha(sha(Buffer.from(tx.raw_hex,'hex'))).reverse().toString('hex'));
    assert.equal(after.revision,before.revision+2);
    assert.deepEqual(after.actions,before.actions);
    assert.deepEqual(after.state,{...before.state,electrum_cpfp_dispatches:[attempt]});
    assert.deepEqual(open(cpfp.after_observation_disk,p),open(cpfp.before_observation_disk,p));
   }
  } else {
  assert.deepEqual(p.cpfp_history.dispatch,{status:'broadcast_accepted',broadcast_calls:1});
  assert.deepEqual(p.cpfp_history.mempool.slice().sort(),[frozen.txid,children[1].txid].sort());
  const sats=n=>{const [whole,fraction='']=String(n).split('.');return BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0'));};
  assert.equal(sats(p.cpfp_history.parent_entry.fees.base),parentFee);assert.equal(sats(p.cpfp_history.child_entry.fees.base),2000n);
  assert.equal(sats(p.cpfp_history.parent_entry.fees.descendant),3000n);assert.equal(p.cpfp_history.parent_entry.descendantcount,2);
  assert.deepEqual(p.cpfp_checks.map(c=>c.phase),['after_first_authorization','evicted_child','unbroadcast','mempool','confirmed','confirmed_reimport']);
  for(const [i,c] of p.cpfp_checks.entries()) {
   assert(Number.isSafeInteger(c.observed_at_utc));assert(c.observed_at_utc>=p.observed_start_utc&&c.observed_at_utc<=p.observed_end_utc);
   if(i<2)assert(BigInt(c.observed_at_utc)<BigInt(terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']));
   assert.deepEqual(c.result,{status:i===0?'in_mempool':i===1?'local_policy_rejected':'parent_unavailable',broadcast_calls:0});
   assert.deepEqual(c.mempool.slice().sort(),i===0?[frozen.txid,children[1].txid].sort():i===1?[frozen.txid]:i<4?[p.attempts[3].txid]:[]);
   if(privateMode){const before=open(c.before_disk,p),after=open(c.after_disk,p);assert.deepEqual(after,before);
    assert.equal(c.after_disk.writer_epoch,c.before_disk.writer_epoch+1);assert.equal(before.state.funding_cancel_requested,true);assert.equal(before.state.recovery_only,false);assert.deepEqual(before.state.funding_cpfp_attempts,children);
    assert.equal(before.state.funding_released,true);assert.notEqual(before.state.watch_reorg_pending?.first,true);assert.notEqual(before.state.watch_reorg_pending?.second,true);
    const source=i<2?open(p.stages[i===0?0:1].authorized_disk,p):open(p.phases[i-2].disk,p);assert.deepEqual(before,source);}
  }
  if(privateMode) {
   assert.equal(p.cpfp_history.rows.length,2);
   for(const [i,row] of p.cpfp_history.rows.entries()) {
    assert.equal(row.fee_sat,i?2000:1000);assert.deepEqual(row.queued,{ordinary:true,txid:children[i].txid});
    const before=open(row.before_disk,p),after=open(row.after_disk,p);assert.equal(after.revision,before.revision+1);
    assert.deepEqual(after.state,{...before.state,funding_cpfp_attempts:children.slice(0,i+1)});
    const id='cpfp:'+children[i].txid;assert.deepEqual(after.actions.filter(a=>a.id===id),[{trade,id,sent:0,payload:{type:'BROADCAST_CPFP',txid:children[i].txid,raw_hex:children[i].raw_hex}}]);
    assert.deepEqual(after.actions.filter(a=>a.id!==id),before.actions);
    if(i)assert.deepEqual(row.before_disk,p.cpfp_history.rows[i-1].after_disk);
   }
   assert.deepEqual(p.cpfp_history.before_dispatch_disk,p.cpfp_history.rows[1].after_disk);
   assert.deepEqual(open(p.cpfp_history.after_dispatch_disk,p),open(p.cpfp_history.before_dispatch_disk,p));
  }
  }
 }
 for(const e of [p.order,p.take,p.accept,p.stages[0].before.local_abort_event]) {
  const {event_id,signature,...body}=e;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));counts.event_signature_checks++;
 }
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.attempts.length,4);assert.deepEqual(p.attempts.map(a=>a.fee_sat),['6000','9000','12000','15000']);assert.equal(new Set(p.attempts.map(a=>a.txid)).size,4);
 for(const [i,a] of p.attempts.entries()) {
  verifyCancel(a,frozen);assert.equal(a.agreement_id,p.accept.payload.agreement_id);
  counts.funding_signature_checks+=frozen.prevouts.length;counts.cancel_signature_checks=(counts.cancel_signature_checks??0)+frozen.prevouts.length;
  if(i)assert.equal(a.previous_txid,p.attempts[i-1].txid);
  assert.equal(a.min_fee_increment_sat,'2000');assert.equal(a.max_fee_sat,'20000');
 }
 assert.equal(p.records.length,2);
 for(const [i,r] of p.records.entries()) {
  const a=p.attempts[2*i+1],b=r.body;assert.equal(r.txid,a.txid);
  const before=i?p.replacement_before_disk:p.first_emergency_before_disk;
  assert.equal(b.journal_revision,String(before.trades[0].revision));assert.equal(b.writer_epoch,String(before.writer_epoch+1));
  assert(BigInt(b.reviewed_at_utc)>=BigInt(p.observed_start_utc)&&BigInt(b.reviewed_at_utc)<=BigInt(p.observed_end_utc));
  assert.equal(r.context,digest('Purity/LocalEmergencyFundingCancelReplacement/v1',b));assert.equal(b.unsigned_tx,verifyCancel(a,frozen));
  counts.funding_signature_checks+=frozen.prevouts.length;counts.cancel_signature_checks+=frozen.prevouts.length;
  assert.equal(b.trade_id,trade);assert.equal(b.agreement_id,p.accept.payload.agreement_id);assert.equal(b.leg,p.leg);
  assert.equal(b.funding_txid,frozen.txid);assert.equal(b.fee_sat,a.fee_sat);assert.equal(b.other_chain_checked,false);assert.equal(b.new_trades_allowed,false);
  assert.equal(b.replacement.previous_txid,p.attempts[2*i].txid);assert.equal(b.replacement.previous_fee_sat,p.attempts[2*i].fee_sat);
  assert.equal(b.replacement.previous_min_fee_increment_sat,'2000');
  if(electrum)verifyElectrumCancelChain(b.chain,frozen);
  else {assert.equal(b.chain.status.state,descendants?'cancel_mempool':'funding_mempool');assert.equal(b.chain.rbf,'always');}
  if(descendants){assert.equal(b.chain.status.txid,p.attempts[0].txid);assert.deepEqual(b.chain.package,{txid:p.attempts[0].txid,fee_sat:'7000',count:'2'});assert(BigInt(b.fee_sat)>=9000n);}
  if(children.length&&!electrum){assert.equal(b.chain.package.count,'2');assert.equal(b.chain.package.fee_sat,'3000');assert(BigInt(b.fee_sat)>=3000n+BigInt(b.min_fee_increment_sat));}
  const tip=b.chain.tip,height=Number(tip.height);
  assert.equal(tip.chain_profile,terms[p.leg].chain_profile);
  if(electrum)assert.equal(tip.hash,p.chains.own.positions[height]);
  else {
   const raw=p.chains.own.headers[height];assert(raw);
   const sha=bytes=>createHash('sha256').update(bytes).digest();
   assert.equal(tip.hash,Buffer.from(sha(sha(Buffer.from(raw,'hex')))).reverse().toString('hex'));
   assert.equal(BigInt('0x'+tip.chainwork),2n*(BigInt(tip.height)+1n));
   const times=p.chains.own.headers.slice(Math.max(0,height-10),height+1).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(BigInt(tip.mtp),BigInt(times[Math.floor(times.length/2)]));
  }
 }
 const paths={};for(const name of ['own','other']) {
  const c=p.chains[name];
  assert.equal(c.profile.network,'regtest');
  if(electrum) {
   assert.equal(c.tip.hash,c.positions[c.tip.height]);
   for(const [height,hash] of Object.entries(c.positions)){assert(Number(height)<=c.tip.height);assert.match(hash,/^[0-9a-f]{64}$/);}
   counts.header_checks+=Object.keys(c.positions).length;
  } else {
   paths[name]=headers(c);counts.header_checks+=paths[name].length;
   assert.equal(c.profile.identity.genesis_hash,paths[name][0]);assert.equal(c.profile.identity.anchor_hash,paths[name][Number(c.profile.identity.anchor_height)]);
  }
  assert.equal(digest('Purity/ChainProfile/v1',c.profile),terms[name==='own'?p.leg:p.leg==='first'?'second':'first'].chain_profile);
 }
 assert.equal(p.settled.txid,p.attempts[3].txid);assert.equal(p.settled.hex,p.attempts[3].raw_hex);
 assert.deepEqual(p.mempool,[]);assert(p.cancel_utxo);
 const amount=frozen.prevouts.reduce((sum,v)=>sum+BigInt(v.amount_sat),0n)-15000n;
 if(electrum) {
  const {height}=p.settled;
  assert(Number.isSafeInteger(height)&&height>0);
  assert.equal(p.settled.blockhash,p.chains.own.positions[height]);
  assert.equal(p.settled.confirmations,p.chains.own.tip.height-height+1);
  assert.equal(p.settled.wtxid,createHash('sha256').update(createHash('sha256').update(Buffer.from(p.settled.hex,'hex')).digest()).digest().reverse().toString('hex'));
  assert.deepEqual(p.cancel_utxo,{tx_hash:p.settled.txid,tx_pos:0,height,value:Number(amount)});
 } else {
  const height=paths.own.indexOf(p.settled.blockhash);assert(height>0);assert.equal(p.settled.confirmations,p.chains.own.tip.blocks-height+1);
  assert.equal(block(p.settlement_block,p.settled.blockhash).find(tx=>tx.txid===p.settled.txid)?.raw.toString('hex'),p.settled.hex);
  assert.equal(p.cancel_utxo.bestblock,p.chains.own.tip.bestblockhash);
  assert.equal(p.cancel_utxo.confirmations,p.settled.confirmations);assert.equal(p.cancel_utxo.coinbase,false);
  assert(frozen.prevouts.some(v=>v.script_pubkey===p.cancel_utxo.scriptPubKey.hex));
  const [whole,fraction='']=String(p.cancel_utxo.value).split('.');assert.equal(BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0')),amount);
 }
 assert.deepEqual(p.dispatch_refusals,[{case:'missing_permission',result:{status:'local_policy_rejected'},broadcast_calls:0},
  {case:'fee_cap',result:{status:'local_policy_rejected'},broadcast_calls:0}]);
 assert.deepEqual(p.stages.map(s=>s.phase),['first_authorization','mixed_unbroadcast','mempool','confirmed','confirmed_reimport']);
 assert.deepEqual(p.seed,p.stages[0].restored);assert.deepEqual(p.seed.source_disk,descendants?descendants.after_dispatch_disk:p.initial.after_disk);
 if(descendants){assert.deepEqual(p.seed.imported_disk,descendants.prepare_refusal.before_disk);
  assert.deepEqual(descendants.prepare_refusal.after_disk,p.first_emergency_before_disk);}
 else if(electrum) {
  assert.equal(p.first_emergency_before_disk.writer_epoch,p.seed.imported_disk.writer_epoch+(p.indexed_descendants?2:1));
  for(const field of ['trades','outbox','pending'])assert.deepEqual(p.first_emergency_before_disk[field],p.seed.imported_disk[field]);
  if(privateMode)assert.deepEqual(open(p.first_emergency_before_disk,p),open(p.seed.imported_disk,p));
 }
 else assert.deepEqual(p.seed.imported_disk,p.first_emergency_before_disk);
 assert.deepEqual(p.stages[1].restored.source_disk,p.ordinary_after_disk);assert.deepEqual(p.stages[1].restored.imported_disk,p.replacement_before_disk);
 for(const [i,s] of p.stages.entries()) {
  const attempts=p.attempts.slice(0,i?4:2),records=p.records.slice(0,i?2:1);
  if(i>=2)assert.deepEqual(s.restored.source_disk,p.phases[i-2].disk);
  assert.equal(s.before.recovery_only,true);assert.deepEqual(s.before.pending_action_ids,[]);
  assert.deepEqual([s.before.funding_cancel,...s.before.funding_cancel_replacements],attempts);assert.deepEqual(s.before.emergency_funding_cancel_replacements,records);
  assert.equal(s.restored.imported.authorization_count,s.restored.exported.authorization_count);
  assert.deepEqual(s.refusals.map(r=>r.mode),['deny','wrong_key','approval_writer']);
  for(const r of s.refusals){assert.equal(r.result.exit_code,r.mode==='deny'?0:1);assert.deepEqual(r.view,s.before);}
  assert.equal(s.approved.exit_code,0);assert.equal(s.approved.result.status,'authorized');const record=s.approved.result.record;
  assert.deepEqual(s.approved.review,{status:'awaiting_approval',context:record.context,review:record.body,approval_timeout_seconds:30});authorization(record,p);
  assert(BigInt(record.body.reviewed_at_utc)>=BigInt(p.observed_start_utc)&&BigInt(record.body.reviewed_at_utc)<=BigInt(p.observed_end_utc));
  if(!electrum)for(const c of record.body.chains)assert.equal(BigInt('0x'+c.tip.chainwork),2n*(BigInt(c.tip.height)+1n));
  const all=record.body.chains.flatMap(c=>c.transactions),cancels=all.filter(c=>c.action_id.startsWith('cancel:'));
  assert.equal(all.length,attempts.length+1+children.length);assert.equal(new Set(all.map(c=>c.action_id)).size,all.length);
  const cpfps=all.filter(c=>c.action_id.startsWith('cpfp:'));
  assert.deepEqual(cpfps.map(c=>c.txid).sort(),children.map(a=>a.txid).sort());
  for(const c of cpfps){const a=children.find(a=>a.txid===c.txid);assert.equal(c.action_id,'cpfp:'+a.txid);
   assert.equal(c.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:'BROADCAST_CPFP',txid:a.txid,raw_hex:a.raw_hex}));
   assert.equal(c.status.state,!electrum&&i<2&&a.txid===children.at(-1).txid?'mempool':'not_found');}
  assert.deepEqual(cancels.map(c=>c.txid).sort(),attempts.map(a=>a.txid).sort());
  for(const c of cancels) {
   const a=attempts.find(a=>a.txid===c.txid);assert.equal(c.action_id,'cancel:'+a.txid);
   assert.equal(c.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:'BROADCAST_CANCEL',txid:a.txid,raw_hex:a.raw_hex}));
   assert.equal(c.status.state,i>=2&&c.txid===p.settled.txid?(i===2?'mempool':'confirmed'):descendants&&i<2&&c.txid===p.attempts[0].txid?'mempool':'not_found');
  }
  assert.equal(s.view.recovery_only,false);assert.deepEqual(s.view.emergency_funding_cancel_replacements,records);
  assert.deepEqual(s.view.pending_action_ids,['cancel:'+attempts.at(-1).txid]);
  if(children.length){assert.deepEqual(s.before.funding_cpfp_attempts,children);assert.deepEqual(s.view.funding_cpfp_attempts,children);assert.equal(s.view.funding_cpfp_confirmed_blocks,null);}
  if(s.restored.import_checkpoints)verifyImportCheckpoints(s.restored.import_checkpoints,s.restored,p,privateMode);
  if(s.restored.initialization_checkpoints)verifyInitializationCheckpoints(s.restored.initialization_checkpoints,s.restored,p,privateMode);
  if(s.restored.writer_checkpoints)verifyWriterTakeoverCheckpoints(s.restored.writer_checkpoints,s.restored,p,privateMode);
  if(s.restored.export_boundaries)verifyExportBoundaries(s.restored.export_boundaries,s.restored,p,privateMode);
  if(s.restored.writer_races)verifyConcurrentWriterTakeovers(s.restored.writer_races,s.restored,p,privateMode);
  if(!privateMode)continue;
  restore(s.restored,p,(a,state)=>{
   assert(['READY','ABORT','BROADCAST_FUNDING','BROADCAST_CANCEL',...(children.length?['BROADCAST_CPFP']:[])].includes(a.payload.type));
   if(['READY','BROADCAST_FUNDING','BROADCAST_CPFP'].includes(a.payload.type))return false;
   return a.payload.type==='ABORT'||a.payload.txid===(state.funding_cancel_replacements?.at(-1)??state.funding_cancel).txid;
  });const baseline=open(i===0?p.first_emergency_after_disk:i===1?p.replacement_after_disk:s.restored.imported_disk,p);
  assert.deepEqual(open(s.before_disk,p).state,baseline.state);
  const reviewed=open(s.reviewed_disk,p),active=open(s.authorized_disk,p);
  observations(reviewed.state,baseline.state,p,record);
  assert.equal(record.body.state_digest,digest('Purity/LocalRecoveryState/v1',reviewed.state));assert.equal(record.body.journal_revision,String(reviewed.revision));
  assert.equal(record.body.writer_epoch,String(s.reviewed_disk.writer_epoch));assert.equal(record.body.restored_revision,String(reviewed.state.restored_revision));
  assert.deepEqual(active.state,{...reviewed.state,recovery_only:false,recovery_authorizations:[...(reviewed.state.recovery_authorizations??[]),record]});assert.equal(active.revision,reviewed.revision+1);
  assert.deepEqual(active.actions,[...cancels,...cpfps].sort((a,b)=>a.action_id.localeCompare(b.action_id)).map(c=>({trade,id:c.action_id,sent:0,payload:{type:c.action_id.startsWith('cpfp:')?'BROADCAST_CPFP':'BROADCAST_CANCEL',txid:c.txid,raw_hex:[...attempts,...children].find(a=>a.txid===c.txid).raw_hex}})));
  for(const r of s.refusals){const opened=open(r.disk,p);observations(opened.state,baseline.state,p,record);assert.deepEqual(opened.actions,[]);}
 }
 assert.deepEqual(p.phases.map(s=>s.phase),['unbroadcast','mempool','confirmed','confirmed_reimport']);
 for(const [i,s] of p.phases.entries()) {
  assert.equal(s.authorization,p.stages[i+1].phase);assert.equal(s.broadcast_calls,i?0:1);
  assert.equal(s.dispatch.status,i===0?'broadcast_accepted':i===1?'cancel_in_mempool':'cancel_confirmed');
  assert.deepEqual(s.mempool,i<2?[p.settled.txid]:[]);assert.equal(s.final.recovery_only,false);
  assert.deepEqual([s.final.funding_cancel,...s.final.funding_cancel_replacements],p.attempts);assert.deepEqual(s.final.emergency_funding_cancel_replacements,p.records);
  if(children.length)assert.deepEqual(s.final.funding_cpfp_attempts,children);
  if(privateMode){const before=open(s.before_disk,p),after=open(s.disk,p);assert.deepEqual(before,open(p.stages[i+1].authorized_disk,p));
   assert.deepEqual(after.actions,before.actions);
   if(electrum&&i===0) {
    const [attempt]=after.state.electrum_cancel_replacement_dispatches;
    const ownTip=p.stages[1].approved.result.record.body.chains[p.leg==='first'?0:1].tip;
    assert.deepEqual(attempt,{txid:p.settled.txid,wtxid:p.settled.wtxid,tip_hash:ownTip.tip_hash,state:'accepted',attempted_at_utc:attempt.attempted_at_utc});
    assert(Number.isSafeInteger(attempt.attempted_at_utc)&&attempt.attempted_at_utc>=p.observed_start_utc&&attempt.attempted_at_utc<=p.observed_end_utc);
    assert.equal(after.revision,before.revision+2);
    assert.deepEqual(after.state,{...before.state,electrum_cancel_replacement_dispatches:[attempt]});
   } else assert.deepEqual(after.state,i===2?{...before.state,funding_cancel_confirmed_blocks:{[p.settled.txid]:p.settled.blockhash}}:before.state);
  }
 }
 assert.equal(p.initial.prepared.txid,p.attempts[0].txid);assert.equal(p.normal_after_authorization.txid,p.attempts[2].txid);
 if(p.authorization_checkpoints)verifyRecoveryCheckpoints(p.authorization_checkpoints,p,privateMode);
 if(!privateMode)return;
 const initialBefore=open(p.initial.before_disk,p),initial=open(p.initial.after_disk,p);
 const ordinaryBefore=open(p.ordinary_before_disk,p),ordinary=open(p.ordinary_after_disk,p);
 assert.deepEqual(initial.state.funding_cancel,p.attempts[0]);assert.equal(initialBefore.state.funding_cancel,undefined);
 assert.equal(initial.revision,initialBefore.revision+2);
 const request=initial.state.funding_cancel_record;
 assert.equal(request.agreement_id,p.accept.payload.agreement_id);assert.equal(request.funding_txid,frozen.txid);
 assert.equal(request.abort_event_id,initialBefore.state.local_abort_event.event_id);
 assert.equal(request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
 assert(BigInt(request.requested_at_utc)>=BigInt(initialBefore.state.local_abort_event.created_at));
 assert.deepEqual(initial.state,{...initialBefore.state,funding_cancel_requested:true,funding_cancel_record:request,funding_cancel:p.attempts[0]});
 assert.deepEqual(initial.actions.filter(a=>a.id!=='cancel:'+p.attempts[0].txid),initialBefore.actions);
 assert.deepEqual(initial.actions.filter(a=>a.id==='cancel:'+p.attempts[0].txid),[{trade,id:'cancel:'+p.attempts[0].txid,sent:0,payload:{type:'BROADCAST_CANCEL',txid:p.attempts[0].txid,raw_hex:p.attempts[0].raw_hex}}]);
 assert.deepEqual(ordinary.state,{...ordinaryBefore.state,funding_cancel_replacements:p.attempts.slice(1,3)});
 assert.equal(ordinary.revision,ordinaryBefore.revision+1);
 const newAction={trade,id:'cancel:'+p.attempts[2].txid,sent:0,payload:{type:'BROADCAST_CANCEL',txid:p.attempts[2].txid,raw_hex:p.attempts[2].raw_hex}};
 assert.deepEqual(ordinary.actions.filter(a=>a.id===newAction.id),[newAction]);assert.deepEqual(ordinary.actions.filter(a=>a.id!==newAction.id),ordinaryBefore.actions);
 for(const [before,after,i] of [[p.first_emergency_before_disk,p.first_emergency_after_disk,0],[p.replacement_before_disk,p.replacement_after_disk,1]]) {
  const prior=open(before,p),next=open(after,p);assert.equal(next.revision,prior.revision+1);assert.deepEqual(next.actions,[]);
  assert.deepEqual(next.state,{...prior.state,funding_cancel_replacements:p.attempts.slice(1,2*i+2),emergency_funding_cancel_replacements:p.records.slice(0,i+1)});
  assert.equal(p.records[i].body.state_digest,digest('Purity/LocalRecoveryState/v1',prior.state));
  assert.equal(p.records[i].body.restored_revision,String(prior.state.restored_revision));assert.deepEqual(p.records[i].body.cancel_request,prior.state.funding_cancel_record);
 }
 assert.deepEqual(initial.state.signed_agreement_transcript.order,p.order);assert.deepEqual(initial.state.signed_agreement_transcript.take,p.take);assert.deepEqual(initial.state.signed_agreement_transcript.accept,p.accept);
}
function mutations(p,privateMode) {
 const cases=[q=>q.attempts[2].previous_txid=q.attempts[0].txid,q=>q.attempts.pop(),q=>q.records.reverse(),
  q=>q.phases[1].broadcast_calls=1,q=>q.phases[0].broadcast_calls=0,q=>q.cancel_utxo.value=0,
  q=>q.stages[0].approved.result.record.key_proof.first_signature='00',q=>q.settled.hex=q.attempts[0].raw_hex,
  q=>{if(q.source==='electrum')q.chains.own.positions[q.settled.height]='00'.repeat(32);else q.chains.own.headers[1]='00'.repeat(80);},
  q=>q.phases[2].final.funding_cancel_replacements.pop()];
 if(privateMode)cases.push(q=>q.seed.private_package.ciphertext='00'.repeat(80),
  q=>reseal(q.stages[0].authorized_disk,s=>s.funding_cancel_replacements.pop()),
  q=>reseal(q.replacement_after_disk,s=>s.emergency_funding_cancel_replacements.reverse()),
  q=>reseal(q.stages[1].reviewed_disk,s=>s.secret_exposure_possible=true),
  q=>reseal(q.stages[1].authorized_disk,s=>s.type='BROADCAST_FUNDING','cancel:'+q.attempts[3].txid),
  q=>reseal(q.stages[2].refusals[0].disk,s=>s.recovery_only=false),
  q=>reseal(q.phases[3].disk,s=>s.frozen_funding.raw_hex=q.attempts[3].raw_hex),
  q=>reseal(q.initial.after_disk,s=>s.secret_exposure_possible=true),
  q=>reseal(q.stages[1].reviewed_disk,s=>s.watch_cursors.first.tip_hash='00'.repeat(32)));
 if(p.indexed_descendants)cases.push(q=>q.indexed_descendants.children[0].raw_hex=q.indexed_descendants.children[1].raw_hex,
  q=>q.indexed_descendants.checks[1].mempool.pop(),q=>q.indexed_descendants.checks[2].broadcast_calls=1);
 if(p.indexed_cpfp_history)cases.push(q=>q.indexed_cpfp_history.attempts[0].raw_hex=q.indexed_cpfp_history.attempts[1].raw_hex,
  q=>q.indexed_cpfp_history.dispatch.approval_calls=0,q=>q.indexed_cpfp_history.evicted.approval_calls=1);
 if(p.cpfp_history) {
  cases.push(q=>q.cpfp_history.attempts[0].funding_txid='00'.repeat(32),q=>q.cpfp_checks[1].result.broadcast_calls=1,
   q=>q.stages[1].view.pending_action_ids.push('cpfp:'+q.cpfp_history.attempts[1].txid),
   q=>{q.records[1].body.chain.package.fee_sat='1000';q.records[1].context=digest('Purity/LocalEmergencyFundingCancelReplacement/v1',q.records[1].body);});
  if(privateMode)cases.push(q=>reseal(q.cpfp_history.rows[1].after_disk,s=>s.funding_cpfp_attempts[1].previous_txid=null),
   q=>reseal(q.cpfp_checks[1].after_disk,s=>s.funding_cancel_requested=false),
   q=>reseal(q.stages[1].authorized_disk,s=>s.raw_hex=q.attempts[0].raw_hex,'cpfp:'+q.cpfp_history.attempts[1].txid));
 }
 if(p.stages[0].restored.import_checkpoints) {
  cases.push(q=>q.stages[0].restored.import_checkpoints.rows.pop(),
   q=>q.stages[0].restored.import_checkpoints.rows[0].packet.package_sha256='00'.repeat(32),
   q=>q.stages[0].restored.import_checkpoints.rows[1].crashed_disk.pending.reverse(),
   q=>q.stages[0].restored.import_checkpoints.rows[0].reopens[0].episode.exit_code=0,
   q=>q.stages[0].restored.import_checkpoints.rows[2].reopens[0].episode.records[0].recovery_only=false,
   q=>q.stages[0].restored.import_checkpoints.rows[2].fresh_retry.records[0].pending_count=1,
   q=>q.stages[0].restored.import_checkpoints.source_after.writer_epoch++,
   q=>q.stages[0].restored.import_checkpoints.children_reaped++);
  if(privateMode)cases.push(
   q=>{const r=q.stages[1].restored.import_checkpoints.rows[3];for(const s of [r.crashed_disk,...r.reopens.map(r=>r.disk)])reseal(s,state=>state.recovery_only=false);},
   q=>reseal(q.stages[1].restored.import_checkpoints.rows[3].fresh_disk,s=>s.funding_cpfp_attempts.pop()),
   q=>reseal(q.stages[1].restored.import_checkpoints.rows[3].fresh_disk,s=>s.recovery_authorizations.shift()),
   q=>reseal(q.stages[1].restored.import_checkpoints.rows[3].fresh_disk,s=>s.frozen_funding.raw_hex='00'));
 }
 if(p.stages[0].restored.initialization_checkpoints) {
  cases.push(q=>q.stages[0].restored.initialization_checkpoints.rows.pop(),
   q=>q.stages[0].restored.initialization_checkpoints.rows[1].crashed_disk.checkpoint_path.mode=420,
   q=>q.stages[0].restored.initialization_checkpoints.rows[3].crashed_disk.journal_path.kind='journal',
   q=>q.stages[0].restored.initialization_checkpoints.rows[4].crashed_disk.checkpoint_path.current='00'.repeat(32),
   q=>q.stages[0].restored.initialization_checkpoints.rows[5].crashed_disk.journal_path.trades=1,
   q=>q.stages[0].restored.initialization_checkpoints.rows[1].same_target_retry.exit_code=0,
   q=>q.stages[0].restored.initialization_checkpoints.rows[5].reopens[0].disk.journal_path.epoch=1,
   q=>q.stages[0].restored.initialization_checkpoints.source_after.writer_epoch++,
   q=>q.stages[0].restored.initialization_checkpoints.children_reaped++);
  if(privateMode)cases.push(
   q=>reseal(q.stages[1].restored.initialization_checkpoints.rows[6].fresh_disk,s=>s.recovery_only=false),
   q=>reseal(q.stages[1].restored.initialization_checkpoints.rows[6].fresh_disk,s=>s.emergency_funding_cancel_replacements.pop()),
   q=>reseal(q.stages[1].restored.initialization_checkpoints.rows[0].retry_disk,s=>s.frozen_funding.raw_hex='00'));
 }
 if(p.stages[0].restored.writer_races) {
  cases.push(q=>q.stages[0].restored.writer_races.rows.pop(),
   q=>q.stages[0].restored.writer_races.rows[0].second_completed_before_release=true,
   q=>q.stages[0].restored.writer_races.rows[3].second_completed_before_release=false,
   q=>q.stages[0].restored.writer_races.rows[1].probe.pending_checkpoint=null,
   q=>q.stages[0].restored.writer_races.rows[2].held_disk.writer_epoch++,
   q=>q.stages[0].restored.writer_races.rows[3].second.records.pop(),
   q=>q.stages[0].restored.writer_races.rows[0].first_alive_at_probe=false,
   q=>q.stages[0].restored.writer_races.rows[1].first_pid=q.stages[0].restored.writer_races.rows[1].second_pid,
   q=>q.stages[0].restored.writer_races.rows[2].continuation.fault_id='ff'.repeat(32),
   q=>q.stages[0].restored.writer_races.source_after.writer_epoch++);
  if(privateMode)cases.push(
   q=>reseal(q.stages[1].restored.writer_races.rows[3].observer_disk,s=>s.recovery_only=false),
   q=>reseal(q.stages[1].restored.writer_races.rows[0].final_disk,s=>s.recovery_authorizations.shift()),
   q=>reseal(q.stages[1].restored.writer_races.rows[2].held_disk,s=>s.frozen_funding.raw_hex='00'));
 }
 if(p.stages[0].restored.export_boundaries) {
  cases.push(q=>q.stages[0].restored.export_boundaries.rows.pop(),
   q=>q.stages[0].restored.export_boundaries.rows[0].files[0].size=1,
   q=>q.stages[0].restored.export_boundaries.rows[3].final.sha256='ff'.repeat(32),
   q=>q.stages[0].restored.export_boundaries.rows[4].retry.exit_code=0,
   q=>q.stages[0].restored.export_boundaries.rows[2].crashed_disk.outbox.pop(),
   q=>q.stages[0].restored.export_boundaries.rows[1].imported.records[0].recovery_only=false,
   q=>q.stages[0].restored.export_boundaries.source_after.writer_epoch++);
  if(privateMode)cases.push(q=>q.stages[0].restored.export_boundaries.rows[1].files[0].private_package.ciphertext='00'.repeat(80),
   q=>reseal(q.stages[1].restored.export_boundaries.rows[3].imported_disk,s=>s.recovery_only=false),
   q=>reseal(q.stages[1].restored.export_boundaries.rows[2].crashed_disk,s=>s.recovery_authorizations.shift()),
   q=>reseal(q.stages[1].restored.export_boundaries.rows[4].retried_disk,s=>s.frozen_funding.raw_hex='00'));
 }
 if(p.stages[0].restored.writer_checkpoints) {
  cases.push(q=>q.stages[0].restored.writer_checkpoints.rows.pop(),
   q=>q.stages[0].restored.writer_checkpoints.rows[1].expected_next_digest='ff'.repeat(32),
   q=>q.stages[0].restored.writer_checkpoints.rows[2].crashed_disk.trades[0].revision++,
   q=>q.stages[0].restored.writer_checkpoints.rows[1].crashed_disk.pending=null,
   q=>q.stages[0].restored.writer_checkpoints.source_after.writer_epoch++,
   q=>q.stages[0].restored.writer_checkpoints.rows[0].after_default_disk.trades.pop(),
   q=>q.stages[0].restored.writer_checkpoints.rows[3].stale.exit_code=0,
   q=>q.stages[0].restored.writer_checkpoints.rows[0].reopens[0].disk.writer_epoch++);
  if(privateMode)cases.push(
   q=>reseal(q.stages[1].restored.writer_checkpoints.rows[3].reopens[0].disk,s=>s.recovery_only=false),
   q=>reseal(q.stages[1].restored.writer_checkpoints.rows[3].reopens[0].disk,s=>s.recovery_authorizations.shift()),
   q=>reseal(q.stages[1].restored.writer_checkpoints.rows[0].reopens[1].disk,s=>s.frozen_funding.raw_hex='00'));
 }
 if(p.cancel_descendants) {
  cases.push(q=>q.cancel_descendants.children[1].raw_hex=q.cancel_descendants.children[0].raw_hex,
   q=>q.cancel_descendants.prepare_refusal.parent_entry.fees.descendant=0.00007,
   q=>q.cancel_descendants.dispatch_refusal.broadcast_calls=1,q=>q.cancel_descendants.stale_approval.result.exit_code=0,
   q=>q.cancel_descendants.setup_reinjections[0].txids[0]=q.stages[0].before.frozen_funding.txid,
   q=>{const review=q.cancel_descendants.stale_approval.result.review;review.review.candidate.chain.package.fee_sat='16000';review.context=digest('Purity/LocalEmergencyFundingCancelReplacementDispatch/v1',review.review);});
  if(privateMode)cases.push(q=>reseal(q.cancel_descendants.prepare_refusal.after_disk,s=>s.secret_exposure_possible=true),
   q=>reseal(q.cancel_descendants.dispatch_refusal.after_disk,s=>s.funding_cancel_requested=false),
   q=>reseal(q.cancel_descendants.stale_approval.reviewed_disk,s=>s.recovery_only=false),
   q=>reseal(q.cancel_descendants.after_dispatch_disk,s=>s.funding_cancel_record.abort_event_id='00'.repeat(32)));
 }
 if(p.authorization_checkpoints) {
  cases.push(q=>q.authorization_checkpoints.rows.pop(),
   q=>q.authorization_checkpoints.rows[0].exit_code=0,
   q=>q.authorization_checkpoints.rows[0].faulted.records[1].fixture_recovery_authorization_ready.context='00'.repeat(32),
   q=>q.authorization_checkpoints.chain_after.own.tip.bestblockhash='00'.repeat(32),
   q=>q.authorization_checkpoints.runtime_broadcasts.bitcoin.broadcasts=1,
   q=>q.authorization_checkpoints.rows[1].crashed_disk.pending.reverse(),
   q=>q.authorization_checkpoints.rows[2].record.key_proof.identity_signature='00'.repeat(64),
   q=>q.authorization_checkpoints.rows[0].denied.records[1].authorization_count=2);
  if(privateMode)cases.push(
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.secret_exposure_possible=true),
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.funding_cancel_replacements.pop()),
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.emergency_funding_cancel_replacements.pop()),
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.recovery_authorizations[0].context='00'.repeat(32)),
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.frozen_funding.raw_hex='00'),
   q=>reseal(q.authorization_checkpoints.rows[0].final_disk,s=>s.type='BROADCAST_FUNDING','cancel:'+q.attempts[3].txid));
 }
 if(p.authorization_checkpoints?.writer_races) {
  cases.push(q=>q.authorization_checkpoints.writer_races.pop(),
   q=>q.authorization_checkpoints.writer_races[0].rejected_disk.writer_epoch++,
   q=>q.authorization_checkpoints.writer_races[1].winner.records[1].record.key_proof.identity_signature='00'.repeat(64),
   q=>q.authorization_checkpoints.writer_races[0].stale.exit_code=0);
  if(privateMode)cases.push(q=>reseal(q.authorization_checkpoints.writer_races[0].final_disk,s=>s.recovery_authorizations.shift()),
   q=>reseal(q.authorization_checkpoints.writer_races[1].final_disk,s=>s.secret_exposure_possible=true));
 }
 for(const change of cases){const q=structuredClone(p);change(q);assert.throws(()=>verify(q,privateMode));}
 return {tampered_report_rejections:cases.length,valid_aead_semantic_rejections:privateMode?(p.cpfp_history?11:p.cancel_descendants?12:8)+(p.authorization_checkpoints?6:0)+(p.authorization_checkpoints?.writer_races?2:0)+(p.stages[0].restored.import_checkpoints?4:0)+(p.stages[0].restored.initialization_checkpoints?3:0)+(p.stages[0].restored.writer_checkpoints?3:0)+(p.stages[0].restored.writer_races?3:0)+(p.stages[0].restored.export_boundaries?3:0):0};
}
try {
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');
 const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();verify(p,privateMode);const positive={...counts};
 const negatives=mutations(p,privateMode);
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification:{mode:'local-private',...positive,...negatives}}));
 else console.log(JSON.stringify({status:'passed',mode:'public-projection',...positive,...negatives}));
}catch(error){const frame=String(error.stack??'').split('\n').find(line=>line.includes('/tests/regtest/'));
 process.stderr.write('mixed cancel history verification rejected'+(frame?' '+frame.trim():'')+'\n');process.exitCode=1;}
