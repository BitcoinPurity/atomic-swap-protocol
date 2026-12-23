import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {verifyAdversarialRefund} from './verify_native_late_redeem.mjs';
import {verifyRedeem,htlcScript} from './verify_funding_preparation.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';

const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex');

export function openPreparedCandidate(disk,keyByte,trade) {
 assert([41,42].includes(keyByte));assert.equal(disk.pending,null);
 assert.equal(disk.actual_digest,disk.current_digest);
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
 const row=rows.find(r=>r[0]===trade);assert(row);
 const open=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,keyByte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const state=open(['state',trade,row[1]],row[2]);
 assert.equal(state.funding_released,true);assert.notEqual(state.recovery_only,true);assert(state.observed_secret);
 const candidate=state.queued_first_redeem;assert(candidate);
 assert.match(candidate.txid,/^[a-f0-9]{64}$/);assert.match(candidate.raw_hex,/^(?:[a-f0-9]{2})+$/);
 const id='redeem:'+candidate.txid,action=outbox.find(r=>r[0]===trade&&r[1]===id);assert(action);
 assert.equal(action[3],0);
 assert.deepEqual(open(['action',trade,id],action[2]),{type:'BROADCAST_REDEEM',txid:candidate.txid,raw_hex:candidate.raw_hex});
 return {txid:candidate.txid,raw_hex:candidate.raw_hex};
}

export function verifyCompetitionPolicy(e) {
 assert(['always','never'].includes(e.mode));
 assert.deepEqual(e.pool_before,[e.refund.txid]);assert.deepEqual(e.pool_after_native,e.pool_before);
 assert(e.chain_utxo&&e.chain_utxo.confirmations>0);assert.equal(e.mempool_utxo,null);
 assert.equal(e.native_preflight.txid,e.native.txid);
 assert.equal(e.native_preflight.allowed,e.mode==='always');
 if(e.mode==='never')assert.equal(e.native_preflight['reject-reason'],'txn-mempool-conflict');
 assert.equal(e.native_dispatch.error,'Backend');assert.equal(e.native_dispatch.signer_calls,0);
 assert.equal(e.native_broadcast_delta,0);
 return {node_replacement_allowed:e.mode==='always',native_replacement_performed:false};
}

export function verifyProtectiveApprovals(e,terms) {
 const p=e.protective_dispatch;assert.equal(p.no_signing_key_supplied,true);
 const persistent=Boolean(p.persistent_pinning);
 assert.equal(p.broadcast_delta,e.mode==='always'&&!persistent?1:0);
 const expected=persistent?['max_fee_sat','min_fee_increment_sat']:e.mode==='always'?['max_fee_sat','min_fee_increment_sat','deny','wrong_context','stale_context','approval_tip','approval_writer']:
  ['max_fee_sat','min_fee_increment_sat','rbf_never'];
 assert.deepEqual(p.rejected.map(x=>x.mode),expected);
 const contexts=new Set(),nonces=new Set();
 for(const entry of p.rejected.slice(0,2)){assert.equal(entry.exit_code,1);assert.equal(entry.stdout_empty,true);}
 if(persistent){assert.equal(e.mode,'always');assert.equal(p.sent,null);return 0;}
 if(e.mode==='never') {
  assert.equal(p.sent,null);assert.equal(p.rejected[2].exit_code,1);assert.equal(p.rejected[2].stdout_empty,true);return 0;
 }
 for(const [index,r] of [...p.rejected.slice(2),p.sent].entries()) {
  assert.equal(r.exit_code,index===3||index===4?1:0);
  const b=r.review.review,tag=sha(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1'));
  assert.equal(r.review.context,hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(b))])));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  assert.match(b.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonces.has(b.approval_nonce));nonces.add(b.approval_nonce);
  assert.equal(b.operation,'emergency_first_redeem_refund_replacement_dispatch');
  assert.equal(b.max_fee_sat,'1000');assert.equal(b.min_fee_increment_sat,'100');
  assert(!JSON.stringify(b).includes('raw_hex'));assert(!JSON.stringify(b).includes('secret_hex'));
  const c=b.candidate;assert.equal(c.trade_id,terms.trade_id);assert.equal(c.txid,e.native.txid);
  assert.equal(c.fee_sat,String(e.preparation.first_redeem_fee_sat));
  assert.equal(c.new_trades_allowed,false);assert.equal(c.other_chain_checked,false);
  assert.equal(c.chain.tip.chain_profile,terms.first.chain_profile);
  assert(BigInt(c.chain.tip.mtp)>BigInt(terms.first.refund_locktime));assert.equal(c.chain.refund_mature,true);
  assert.deepEqual(c.chain.status,{state:'mempool_spend',txid:e.refund.txid,refund:true});
  const affordable=index===5&&p.affordable_descendant;
  assert.deepEqual(c.replacement,{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:affordable?'400':'150',package_count:affordable?'2':'1',min_fee_increment_sat:'100',rbf:'always'});
  assert(BigInt(c.fee_sat)>=BigInt(c.replacement.package_fee_sat)+BigInt(b.min_fee_increment_sat));
  assert(BigInt(c.fee_sat)<=BigInt(b.max_fee_sat)&&BigInt(c.fee_sat)<=BigInt(terms.first.fee_cap));
  if(index<3)assert.equal(r.result.dispatch.state,'not_approved');
  if(index===5)assert.deepEqual(r.result.dispatch,{state:'broadcast',outcome:{state:'accepted',txid:e.native.txid}});
 }
 return contexts.size;
}

export function verifyRefundPinning(e,terms) {
 const p=e.protective_dispatch,pin=p.pinning;
 assert.equal(pin.scope,'native-refund-descendant-pinning-v1');
 const c=pin.child,tx=parse(c.raw_hex,1);
 assert.equal(tx.inputs.length,1);
 assert.equal(hash(sha(tx.base)),Buffer.from(c.txid,'hex').reverse().toString('hex'));
 assert.deepEqual(c.prevout,{txid:e.refund.txid,vout:'0',amount_sat:e.refund.amount_sat,script_pubkey:e.refund.destination});
 assert.equal(verifySignatures(tx,[c.prevout],'refund descendant'),1000n);
 assert.equal(c.fee_sat,'1000');assert.equal(c.destination,tx.outputs[0].script.toString('hex'));
 assert(tx.outputs[0].value.readBigUInt64LE()>=546n);
 assert.equal(pin.candidate_preserved,true);assert.equal(pin.recovery_only,true);assert.equal(pin.pending_count,0);
 assert.deepEqual(pin.pool_restored,[e.refund.txid]);
 assert.equal(pin.reset_tip_hashes.length,3);assert.match(pin.reset_tip_hashes[0],/^[a-f0-9]{64}$/);
 assert(pin.reset_tip_hashes.every(x=>x===pin.reset_tip_hashes[0]));
 assert.deepEqual(pin.scenarios.map(x=>x.mode),['high_fee_descendant','approval_descendant','post_admission_descendant']);
 const contexts=new Set(),nonces=new Set();
 for(const r of [...p.rejected,p.sent].filter(x=>x?.review)) {
  contexts.add(r.review.context);nonces.add(r.review.review.approval_nonce);
 }
 for(const [i,row] of pin.scenarios.entries()) {
  assert.equal(row.broadcast_delta,0);assert.equal(row.signer_calls,0);
  assert.equal(row.state_preserved,true);assert.equal(row.tip_unchanged,true);
  assert.deepEqual(row.pool_after,[e.refund.txid,c.txid].sort());
  assert.equal(row.entry.descendantcount,2);
  assert.equal(row.entry.fees.base,Number(e.refund.fee_sat)/100000000);
  assert.equal(row.entry.fees.descendant,(Number(e.refund.fee_sat)+1000)/100000000);
  for(const snap of [row.before,row.after]) {
   assert.equal(snap.pending,null);assert.equal(snap.actual_digest,snap.current_digest);
   assert.equal(snap.actual_digest,hash(Buffer.from(JSON.stringify(snap.sealed_rows))));
   assert.deepEqual(snap.sealed_rows.slice(1),p.before.sealed_rows.slice(1));
  }
  assert.equal(row.result.exit_code,1);
  assert.equal(row.admission_allowed,i===2);assert.equal(row.hook_triggered,i===2);
  assert(!row.rpc_methods.some(m=>['sendrawtransaction','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
  if(i===0){assert.equal(row.result.stdout_empty,true);continue;}
  assert.equal(row.result.result,null);
  const packet=row.result.review,b=packet.review,candidate=b.candidate;
  const tag=sha(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1'));
  assert.equal(packet.context,hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(b))])));
  assert(!contexts.has(packet.context));contexts.add(packet.context);
  assert.match(b.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonces.has(b.approval_nonce));nonces.add(b.approval_nonce);
  assert.equal(b.operation,'emergency_first_redeem_refund_replacement_dispatch');
  assert.equal(b.max_fee_sat,'1000');assert.equal(b.min_fee_increment_sat,'100');
  assert.equal(candidate.txid,e.native.txid);assert.equal(candidate.trade_id,terms.trade_id);
  assert.equal(candidate.fee_sat,String(e.preparation.first_redeem_fee_sat));
  assert.equal(candidate.new_trades_allowed,false);assert.equal(candidate.other_chain_checked,false);
  assert.equal(candidate.chain.tip.hash,pin.reset_tip_hashes[0]);
  assert.equal(candidate.chain.tip.chain_profile,terms.first.chain_profile);
  assert(BigInt(candidate.chain.tip.mtp)>BigInt(terms.first.refund_locktime));
  assert.equal(candidate.chain.refund_mature,true);
  assert.deepEqual(candidate.chain.status,{state:'mempool_spend',txid:e.refund.txid,refund:true});
  assert.deepEqual(candidate.replacement,{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'150',package_count:'1',min_fee_increment_sat:'100',rbf:'always'});
  assert(BigInt(candidate.fee_sat)<=BigInt(terms.first.fee_cap));
  assert(BigInt(candidate.fee_sat)<BigInt(e.refund.fee_sat)+1000n+BigInt(b.min_fee_increment_sat));
  if(i===2)assert(row.rpc_methods.includes('testmempoolaccept'));
 }
 return pin.scenarios.length;
}

export function verifyAffordableDescendant(e,terms) {
 const p=e.protective_dispatch,a=p.affordable_descendant;assert(p.pinning);
 assert.equal(a.scope,'native-affordable-refund-descendant-v1');
 const c=a.child,tx=parse(c.raw_hex,1);assert.equal(tx.inputs.length,1);
 assert.equal(hash(sha(tx.base)),Buffer.from(c.txid,'hex').reverse().toString('hex'));
 assert.deepEqual(c.prevout,{txid:e.refund.txid,vout:'0',amount_sat:e.refund.amount_sat,script_pubkey:e.refund.destination});
 const fee=verifySignatures(tx,[c.prevout],'affordable refund descendant');
 assert.equal(fee,250n);assert.equal(c.fee_sat,'250');
 assert.equal(c.destination,tx.outputs[0].script.toString('hex'));assert(tx.outputs[0].value.readBigUInt64LE()>=546n);
 assert.equal(a.entry_before.descendantcount,2);assert.equal(a.entry_before.fees.base,0.0000015);
 assert.equal(a.entry_before.fees.descendant,0.000004);
 assert.deepEqual(a.pool_before,[e.refund.txid,c.txid].sort());assert.deepEqual(a.pool_after,[e.native.txid]);
 assert.equal(a.preflight.allowed,true);assert.equal(a.preflight.txid,e.native.txid);
 assert.equal(a.broadcast_delta,1);assert.equal(a.quote_delta,0);
 assert.equal(a.rpc_methods.filter(m=>m==='sendrawtransaction').length,1);
 assert(a.rpc_methods.includes('getmempoolentry')&&a.rpc_methods.includes('testmempoolaccept'));
 assert(!a.rpc_methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 for(const snap of [a.before,a.after]) {
  assert.equal(snap.pending,null);assert.equal(snap.actual_digest,snap.current_digest);
  assert.equal(snap.actual_digest,hash(Buffer.from(JSON.stringify(snap.sealed_rows))));
  assert.deepEqual(snap.sealed_rows.slice(1),p.before.sealed_rows.slice(1));
 }
 assert.equal(a.previous_context,p.rejected.at(-1).review.context);
 const old=[...p.rejected,...p.pinning.scenarios.map(x=>x.result)].filter(x=>x?.review);
 const contexts=new Set(old.map(x=>x.review.context)),nonces=new Set(old.map(x=>x.review.review.approval_nonce));
 for(const [i,r] of [a.stale_approval,p.sent].entries()) {
  assert.equal(r.exit_code,0);
  const b=r.review.review,tag=sha(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1'));
  assert.equal(r.review.context,hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(b))])));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  assert.match(b.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonces.has(b.approval_nonce));nonces.add(b.approval_nonce);
  assert.equal(b.operation,'emergency_first_redeem_refund_replacement_dispatch');
  assert.equal(b.max_fee_sat,'1000');assert.equal(b.min_fee_increment_sat,'100');
  assert(!JSON.stringify(b).includes('raw_hex')&&!JSON.stringify(b).includes('secret_hex'));
  const candidate=b.candidate;
  assert.equal(candidate.trade_id,terms.trade_id);assert.equal(candidate.txid,e.native.txid);
  assert.equal(candidate.fee_sat,String(e.preparation.first_redeem_fee_sat));
  assert.equal(candidate.new_trades_allowed,false);assert.equal(candidate.other_chain_checked,false);
  assert.equal(candidate.chain.tip.chain_profile,terms.first.chain_profile);
  assert(BigInt(candidate.chain.tip.mtp)>BigInt(terms.first.refund_locktime));assert.equal(candidate.chain.refund_mature,true);
  assert.deepEqual(candidate.chain.status,{state:'mempool_spend',txid:e.refund.txid,refund:true});
  assert.deepEqual(candidate.replacement,{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'400',package_count:'2',min_fee_increment_sat:'100',rbf:'always'});
  assert(BigInt(candidate.fee_sat)>=400n+BigInt(b.min_fee_increment_sat));
  assert(BigInt(candidate.fee_sat)<=BigInt(b.max_fee_sat)&&BigInt(candidate.fee_sat)<=BigInt(terms.first.fee_cap));
  assert.deepEqual(r.result.dispatch,i===0?{state:'not_approved'}:{state:'broadcast',outcome:{state:'accepted',txid:e.native.txid}});
 }
 return fee;
}

export function verifyProtectiveDispatchFaults(e,terms) {
 const p=e.protective_dispatch,d=p.dispatch_faults;
 assert.equal(d.scope,'native-protective-dispatch-faults-v1');
 const modes=['unknown_before_send','unknown_after_accept','crash_before_send','crash_after_accept'];
 assert.deepEqual(d.scenarios.map(x=>x.mode),modes);
 assert.equal(d.candidate_preserved,true);assert.equal(d.recovery_only,true);assert.equal(d.pending_count,0);
 assert.deepEqual(d.pool_restored,[e.refund.txid]);assert.equal(d.reset_tip_hashes.length,4);
 const contexts=new Set(),nonces=new Set();
 const review=r=>{
  const b=r.review.review,tag=sha(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1'));
  assert.equal(r.review.context,hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(b))])));
  assert(!contexts.has(r.review.context));contexts.add(r.review.context);
  assert.match(b.approval_nonce,/^[a-f0-9]{64}$/);assert(!nonces.has(b.approval_nonce));nonces.add(b.approval_nonce);
  assert.equal(b.operation,'emergency_first_redeem_refund_replacement_dispatch');
  assert.equal(b.max_fee_sat,'1000');assert.equal(b.min_fee_increment_sat,'100');
  assert(!JSON.stringify(b).includes('raw_hex')&&!JSON.stringify(b).includes('secret_hex'));
  const c=b.candidate;assert.equal(c.trade_id,terms.trade_id);assert.equal(c.txid,e.native.txid);
  assert.equal(c.fee_sat,String(e.preparation.first_redeem_fee_sat));
  assert.equal(c.new_trades_allowed,false);assert.equal(c.other_chain_checked,false);
  assert.equal(c.chain.tip.chain_profile,terms.first.chain_profile);assert.equal(c.chain.refund_mature,true);
  assert(BigInt(c.chain.tip.mtp)>BigInt(terms.first.refund_locktime));
  assert.deepEqual(c.chain.status,{state:'mempool_spend',txid:e.refund.txid,refund:true});
  assert.deepEqual(c.replacement,{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'150',package_count:'1',min_fee_increment_sat:'100',rbf:'always'});
  assert(BigInt(c.fee_sat)>=250n&&BigInt(c.fee_sat)<=BigInt(terms.first.fee_cap));
 };
 for(const r of [...(p.rejected||[]),...(p.sent?[p.sent]:[])])if(r.review)review(r);
 for(const [i,row] of d.scenarios.entries()) {
  const delivered=i%2===1,crash=i>=2;review(row.result);
  assert.equal(row.result.exit_code,crash?-9:0);
  assert.deepEqual(row.result.result,crash?null:{...row.result.result,dispatch:{state:'broadcast',outcome:{state:'unknown',txid:e.native.txid}}});
  assert.deepEqual(row.fault_counts,{broadcast_calls:1,broadcast_forwarded:delivered?1:0});
  assert.equal(row.accepted_event,delivered);assert.equal(row.blocked_event,crash);
  assert.deepEqual(row.pool_after_fault,[delivered?e.native.txid:e.refund.txid]);
  assert.deepEqual(row.pool_after_recovery,[e.native.txid]);
  assert.equal(row.restart_broadcast_delta,0);assert.equal(row.recovery_broadcast_delta,delivered?0:1);
  assert.equal(row.state_preserved,true);assert.equal(row.tip_unchanged,true);
  assert.equal(d.reset_tip_hashes[i],row.result.review.review.candidate.chain.tip.hash);
  for(const snap of [row.before,row.after_fault,row.after_recovery]) {
   assert.equal(snap.pending,null);assert.equal(snap.actual_digest,snap.current_digest);
   assert.equal(snap.actual_digest,hash(Buffer.from(JSON.stringify(snap.sealed_rows))));
   assert.deepEqual(snap.sealed_rows.slice(1),p.before.sealed_rows.slice(1));
  }
  if(delivered) {
   assert(!Object.hasOwn(row.restart,'review'));assert.equal(row.recovery,null);
   assert.deepEqual(row.restart.dispatch,{state:'observed',status:{state:'mempool_spend',txid:e.native.txid,refund:false}});
  } else {
   review(row.restart);assert.equal(row.restart.exit_code,0);assert.equal(row.restart.result.dispatch.state,'not_approved');
   review(row.recovery);assert.equal(row.recovery.exit_code,0);
   assert.deepEqual(row.recovery.result.dispatch,{state:'broadcast',outcome:{state:'accepted',txid:e.native.txid}});
  }
  assert.equal(row.rpc_methods.filter(m=>m==='sendrawtransaction').length,delivered?1:2);
  assert(row.rpc_methods.includes('testmempoolaccept'));
  assert(!row.rpc_methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 }
 return 4;
}

export function verifyPersistentPinning(e,terms) {
 const p=e.protective_dispatch,pin=p.persistent_pinning;assert.equal(pin.scope,'native-persistent-refund-pinning-v1');
 const child=pin.child,tx=parse(child.raw_hex,1);assert.equal(tx.inputs.length,1);
 assert.equal(hash(sha(tx.base)),Buffer.from(child.txid,'hex').reverse().toString('hex'));
 assert.deepEqual(child.prevout,{txid:e.refund.txid,vout:'0',amount_sat:e.refund.amount_sat,script_pubkey:e.refund.destination});
 assert.equal(verifySignatures(tx,[child.prevout],'persistent refund descendant'),1000n);assert.equal(child.fee_sat,'1000');
 assert.equal(child.destination,tx.outputs[0].script.toString('hex'));assert(tx.outputs[0].value.readBigUInt64LE()>=546n);
 assert.equal(p.sent,null);assert.equal(p.broadcast_delta,0);assert.equal(pin.attempts.length,4);
 const disk=s=>{assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);
  assert.equal(s.actual_digest,hash(Buffer.from(JSON.stringify(s.sealed_rows))));assert.deepEqual(s.sealed_rows.slice(1),p.before.sealed_rows.slice(1));};
 const methods=calls=>assert(!calls.some(m=>['sendrawtransaction','estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 for(const [i,row] of pin.attempts.entries()) {
  assert.equal(row.tip.blocks,pin.attempts[0].tip.blocks+i);assert.match(row.tip.bestblockhash,/^[0-9a-f]{64}$/);
  assert(BigInt(row.tip.mediantime)>BigInt(terms.first.refund_locktime));
  if(i){assert.notEqual(row.tip.bestblockhash,pin.attempts[i-1].tip.bestblockhash);assert(row.tip.mediantime>=pin.attempts[i-1].tip.mediantime);}
  assert.deepEqual(row.pool,[e.refund.txid,child.txid].sort());assert.equal(row.entry.descendantcount,2);
  assert.equal(row.entry.fees.base,Number(e.refund.fee_sat)/100000000);assert.equal(row.entry.fees.descendant,0.0000115);
  assert(BigInt(e.preparation.first_redeem_fee_sat)<BigInt(e.refund.fee_sat)+1000n+100n);
  assert.deepEqual(row.result,{exit_code:1,stdout_empty:true});assert.equal(row.broadcast_delta,0);assert.equal(row.quote_delta,0);
  assert.equal(row.ordinary.recovery_only,true);assert.equal(row.ordinary.pending_count,0);
  assert.deepEqual(row.ordinary.dispatch,{state:'observed',status:{state:'mempool_spend',txid:e.refund.txid,refund:true}});
  assert(row.rpc_methods.includes('getrawmempool')&&row.rpc_methods.includes('getmempoolentry'));methods(row.rpc_methods);
  disk(row.before);disk(row.after);
 }
 disk(pin.final_before);disk(pin.final_after);disk(p.after);methods(pin.final_methods);
 assert.equal(pin.final.recovery_only,true);assert.equal(pin.final.pending_count,0);assert.equal(pin.final.dispatch.state,'observed');
 assert.equal(pin.final.dispatch.status.state,'confirmed_spend');assert.equal(pin.final.dispatch.status.txid,e.refund.txid);
 assert.equal(pin.final.dispatch.status.refund,true);assert(pin.final.dispatch.status.confirmations>0);
 assert.equal(pin.final_broadcast_delta,0);assert.equal(pin.final_quote_delta,0);assert.deepEqual(pin.final_pool,[]);
 assert.equal(pin.native_preflight.allowed,false);assert.equal(pin.native_preflight.txid,e.native.txid);
 assert.equal(pin.child_confirmed.txid,child.txid);assert.equal(pin.child_confirmed.hex,child.raw_hex);assert(pin.child_confirmed.confirmations>0);
 return 4;
}

function verifyIsolatedProtection(e,terms,keyByte) {
 const p=e.protective_dispatch,count=verifyProtectiveApprovals(e,terms);
 for(const summary of [p.imported,p.final,p.ordinary_observation]) {
  assert.equal(summary.recovery_only,true);assert.equal(summary.pending_count,0);
 }
 assert.deepEqual(p.ordinary_observation.dispatch,{state:'observed',status:{state:'mempool_spend',txid:e.refund.txid,refund:true}});
 for(const disk of [p.before,p.after]) {
  assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
  assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
  assert.equal(disk.writer_epoch,disk.sealed_rows[0]);assert.deepEqual(disk.sealed_rows[2],[]);
  const row=disk.sealed_rows[1].find(x=>x[0]===terms.trade_id);assert(row);
  const state=JSON.parse(decryptXChaCha(Buffer.alloc(32,keyByte),Buffer.from(JSON.stringify(['state',terms.trade_id,row[1]])),Buffer.from(row[2],'hex')));
  assert.equal(state.recovery_only,true);assert(state.restored_revision>0);assert(state.observed_secret);
  assert.equal(state.observed_secret.secret_hash,terms.secret_hash);
  assert.equal(state.queued_first_redeem.txid,e.native.txid);assert.equal(state.queued_first_redeem.raw_hex,e.native.raw_hex);
 }
 assert.deepEqual(p.before.sealed_rows.slice(1),p.after.sealed_rows.slice(1));
 return count;
}

export function verifyNativeRefundCompetition(p) {
 const e=p.refund_competition,terms=p.accept.payload.settlement,f=p.funding_preparation;
 assert.equal(e.scope,'native-refund-first-competition-v1');
 assert.equal(e.participant,p.reverse?0:1);
 assert.deepEqual(e.ready,p.final.map(x=>x.ready_event));
 if(e.mode==='never')assert.equal(p.reverse,false);
 const policy=verifyCompetitionPolicy(e);
 assert.equal(verifyAdversarialRefund(e.refund,terms,f.first),150n);
 assert.deepEqual(openPreparedCandidate(e.prepared_disk,41+e.participant,p.trade_id),e.native);
 assert.deepEqual(openPreparedCandidate(e.after_native_disk,41+e.participant,p.trade_id),e.native);
 assert.equal(e.preparation.error,null);assert.equal(e.preparation.signer_calls,1);
 assert.equal(e.preparation.first_redeem_candidates,1);assert.equal(e.preparation.txid,e.native.txid);
 assert(e.preparation.first_redeem_fee_sat>150&&e.preparation.first_redeem_fee_sat<=1000);
 assert.equal(e.equal_tip.mediantime,Number(terms.first.refund_locktime));
 assert.equal(e.equal_preflight.allowed,false);assert.equal(e.equal_preflight['reject-reason'],'non-final');
 assert.equal(e.mature_tip.mediantime,Number(terms.first.refund_locktime)+1);
 assert.equal(e.refund_preflight.allowed,true);assert.equal(e.refund_preflight.txid,e.refund.txid);
 const script='0020'+hash(htlcScript(terms.first,terms.secret_hash));
 assert.equal(e.chain_utxo.bestblock,e.mature_tip.bestblockhash);assert.equal(e.chain_utxo.scriptPubKey.hex,script);
 const [whole,fraction='']=String(e.chain_utxo.value).split('.');
 assert.equal(BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0')),BigInt(terms.first.amount));
 for(const probes of [e.before_competition,e.after_native,e.final_probes]) {
  assert.equal(probes[1-e.participant].secret_exposure_possible,true);
  assert.equal(probes[e.participant].observed_secret,true);
  assert.equal(probes[e.participant].queued_first_redeem_txid,e.native.txid);
 }
 const secret=verifyRedeem({hex:e.native.raw_hex,txid:e.native.txid},terms.first,f.first.frozen_funding.txid,terms.secret_hash);
 assert.equal(verifyRedeem(e.chains.second.spend,terms.second,f.second.frozen_funding.txid,terms.secret_hash),secret);
 let headerChecks=0;
 for(const leg of ['first','second']) {
  const c=e.chains[leg],t=terms[leg],tag=sha(Buffer.from('Purity/ChainProfile/v1'));
  assert.equal(hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(c.profile))])),t.chain_profile);
  assert.equal(c.profile.network,'regtest');assert.equal(c.profile.runtime_enabled,true);
  const path=headers(c);headerChecks+=path.length;
  assert.equal(path[0],c.profile.identity.genesis_hash);
  assert.equal(path[Number(c.profile.identity.anchor_height)],c.profile.identity.anchor_hash);
  for(const kind of ['funding','spend']) {
   const tx=c[kind],height=path.indexOf(tx.blockhash);assert(height>0);
   assert.equal(tx.confirmations,c.tip.blocks-height+1);
   assert.equal(block(c[kind+'_block'],tx.blockhash).find(x=>x.txid===tx.txid)?.raw.toString('hex'),tx.hex);
  }
  assert.equal(c.funding.txid,f[leg].frozen_funding.txid);
  assert.equal(c.funding.hex,f[leg].frozen_funding.raw_hex);
  assert.equal(c.funding_utxo,null);
 }
 const first=e.chains.first;
 for(const tip of [e.equal_tip,e.mature_tip])headers({...first,tip,headers:first.headers.slice(0,tip.blocks+1)});
 const persistent=e.protective_dispatch?.persistent_pinning;
 if(e.mode==='always'&&!persistent) {
  assert.equal(first.spend.txid,e.native.txid);assert.equal(first.spend.hex,e.native.raw_hex);
  assert.equal(e.manual_node_broadcast,e.protective_dispatch?null:e.native.txid);assert.deepEqual(e.pool_final,[e.native.txid]);
  assert(e.final_probes[e.participant].first_redeem_confirmation);
 } else {
  assert.equal(first.spend.txid,e.refund.txid);assert.equal(first.spend.hex,e.refund.raw_hex);
  assert.equal(e.manual_node_broadcast,null);assert.deepEqual(e.pool_final,persistent?[]:[e.refund.txid]);
  assert.equal(e.final_probes[e.participant].first_redeem_confirmation,null);
 }
 const approvals=e.protective_dispatch?verifyIsolatedProtection(e,terms,41+e.participant):null;
 const pinning=e.protective_dispatch?.pinning?verifyRefundPinning(e,terms):null;
 const faults=e.protective_dispatch?.dispatch_faults?verifyProtectiveDispatchFaults(e,terms):null;
 const affordable=e.protective_dispatch?.affordable_descendant?verifyAffordableDescendant(e,terms):null;
 if(persistent) {
  verifyPersistentPinning(e,terms);
  const path=headers(first),child=persistent.child_confirmed;
  const height=path.indexOf(child.blockhash);assert(height>0);assert.equal(child.blockhash,first.spend.blockhash);
  assert(child.confirmations<=first.tip.blocks-height+1);
  assert.equal(block(first.spend_block,child.blockhash).find(x=>x.txid===child.txid)?.raw.toString('hex'),child.hex);
  for(const row of persistent.attempts)headers({...first,tip:row.tip,headers:first.headers.slice(0,row.tip.blocks+1)});
 }
 return {...policy,...(approvals===null?{}:{protective_approval_contexts:approvals,protective_cli_broadcast:e.mode==='always'&&!persistent}),header_pow_checks:headerChecks,refund_signature_checks:1,redeem_signature_checks:2,
  ...(pinning===null?{}:{pinning_scenarios:pinning,descendant_signature_checks:1}),
  ...(affordable===null?{}:{affordable_descendant_fee_sat:affordable.toString(),affordable_package_replaced:true,affordable_descendant_signature_checks:1}),
  ...(faults===null?{}:{protective_dispatch_fault_windows:faults}),
  ...(persistent?{persistent_pin_retries:4,persistent_pin_cleared_by_test:false,descendant_signature_checks:1}:{}),
  actual_refund_entered_mempool:true,first_outcome:persistent?'pinned_counterparty_refund':e.mode==='always'?(e.protective_dispatch?'approved_redeem':'manual_redeem'):'counterparty_refund',secret};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
 try {
 if(process.argv[2]==='--native-candidate') {
  let input='';for await(const chunk of process.stdin)input+=chunk;
  const p=JSON.parse(input);console.log(JSON.stringify(openPreparedCandidate(p.disk,p.key_byte,p.trade_id)));
 } else {
  assert.equal(process.argv[2],'--private-input');const raw=readFileSync(process.argv[3]),p=JSON.parse(raw);
  const checked=verifyNativeRefundCompetition(p),temp=mkdtempSync(join(tmpdir(),'purity-competition-verify-'));
  try {
   const baseline=structuredClone(p);delete baseline.refund_competition;
   const file=join(temp,'baseline.json');writeFileSync(file,JSON.stringify(baseline),{mode:0o600});
   execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',file],{stdio:'pipe'});
  } finally {rmSync(temp,{recursive:true});}
  const changes=[x=>{x.refund_competition.native_broadcast_delta=1;},x=>{x.refund_competition.native_preflight.allowed=!x.refund_competition.native_preflight.allowed;},
   x=>{x.refund_competition.equal_tip.mediantime++;},x=>{x.refund_competition.chain_utxo=null;},
   x=>{x.refund_competition.refund.fee_sat='151';},x=>{x.refund_competition.pool_after_native=[];},
   x=>{x.refund_competition.chains.second.headers[101]='00'.repeat(80);},
   x=>{x.refund_competition.after_native[x.refund_competition.participant].observed_secret=false;}];
  if(p.refund_competition.protective_dispatch)changes.push(x=>{x.refund_competition.protective_dispatch.broadcast_delta++;});
  if(p.refund_competition.protective_dispatch?.pinning)changes.push(
   x=>{x.refund_competition.protective_dispatch.pinning.child.prevout.amount_sat='1';},
   x=>{x.refund_competition.protective_dispatch.pinning.scenarios[0].entry.fees.descendant=0.0000015;},
   x=>{x.refund_competition.protective_dispatch.pinning.scenarios[1].broadcast_delta=1;},
   x=>{x.refund_competition.protective_dispatch.pinning.scenarios[2].hook_triggered=false;});
  if(p.refund_competition.protective_dispatch?.affordable_descendant)changes.push(
   x=>{x.refund_competition.protective_dispatch.affordable_descendant.child.fee_sat='251';},
   x=>{x.refund_competition.protective_dispatch.affordable_descendant.entry_before.descendantcount=1;},
   x=>{x.refund_competition.protective_dispatch.affordable_descendant.quote_delta=1;},
   x=>{x.refund_competition.protective_dispatch.affordable_descendant.stale_approval=x.refund_competition.protective_dispatch.sent;});
  if(p.refund_competition.protective_dispatch?.dispatch_faults)changes.push(
   x=>{x.refund_competition.protective_dispatch.dispatch_faults.scenarios[0].fault_counts.broadcast_forwarded=1;},
   x=>{x.refund_competition.protective_dispatch.dispatch_faults.scenarios[1].restart_broadcast_delta=1;},
   x=>{x.refund_competition.protective_dispatch.dispatch_faults.scenarios[2].result.exit_code=0;},
   x=>{x.refund_competition.protective_dispatch.dispatch_faults.scenarios[3].pool_after_fault=[];});
  if(p.refund_competition.protective_dispatch?.persistent_pinning)changes.push(
   x=>{x.refund_competition.protective_dispatch.persistent_pinning.attempts[1].pool=[];},
   x=>{x.refund_competition.protective_dispatch.persistent_pinning.attempts[2].broadcast_delta=1;},
   x=>{x.refund_competition.protective_dispatch.persistent_pinning.final.dispatch.status.refund=false;},
   x=>{x.refund_competition.protective_dispatch.persistent_pinning.child_confirmed.blockhash='00'.repeat(32);},
   x=>{x.refund_competition.protective_dispatch.persistent_pinning.native_preflight.allowed=true;});
  for(const change of changes){const copy=structuredClone(p);change(copy);assert.throws(()=>verifyNativeRefundCompetition(copy));}
  const project=value=>{
   if(typeof value==='string'&&value.includes(checked.secret))return {preimage_redacted:true,sha256:hash(Buffer.from(value))};
   if(Array.isArray(value))return value.map(project);
   if(value&&typeof value==='object'){assert(!Object.hasOwn(value,'secret_hex'));return Object.fromEntries(Object.entries(value).filter(([k])=>k!=='sealed_rows').map(([k,v])=>[k,project(v)]));}
   return value;
  };
  const {secret,...verification}=checked,report=project(p);assert(!JSON.stringify(report).includes(secret));
  console.log(JSON.stringify({report,verification:{...verification,negative_cases_rejected:changes.length,
   default_native_dispatch_refused_counterparty_refund:true,private_input_sha256:hash(raw),preimages_removed:true,
   public_body_sha256:hash(Buffer.from(JSON.stringify(report))),private_witness_required_for_reverification:true}}));
 }
 } catch {
  console.error('native refund competition verification rejected');process.exitCode=1;
 }
}
