import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=(tag,v)=>{const h=Buffer.from(hash(Buffer.from(tag)),'hex');return hash(Buffer.concat([h,h,Buffer.from(canonicalize(v))]));};
const signatures=new Set();let snapshots=0,spends=0;
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const n=v=>{assert(Number.isSafeInteger(v));return BigInt(v);};
function visit(v) {
 if(v===null||typeof v!=='object')return;
 if(v.signature!==undefined&&v.event_id!==undefined) {
  const {event_id,signature,...body}=v;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures.add(event_id);
 }
 for(const child of Object.values(v))visit(child);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object') {
  assert.equal(Object.hasOwn(v,'secret_hex'),false);
  return Object.fromEntries(Object.entries(v).filter(([key])=>key!=='sealed_rows').map(([key,child])=>[key,project(child)]));
 }
 return v;
}
function open(s,p) {
 snapshots++;assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 const [epoch,rows,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);
 assert.deepEqual(s.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,c)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,42),Buffer.from(JSON.stringify(aad)),Buffer.from(c,'hex')));
 const states=new Map(rows.map(([id,revision,sealed])=>[id,decode(['state',id,revision],sealed)]));
 for(const state of states.values())visit(state);
 const actions=outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,...decode(['action',trade,id],sealed)}));
 for(const action of actions) {assert([0,1].includes(action.sent));visit(action);}
 const target=states.get(p.trade_id),terms=p.events[2].payload.settlement;
 for(const [i,name] of ['order','take','accept'].entries())assert.deepEqual(target.signed_agreement_transcript[name],p.events[i]);
 assert.deepEqual(target.ready_event,p.events[3]);
 assert.equal(target.recovery_only,false);assert.equal(target.funding_released,true);
 assert.equal(target.ready_event.payload.sender_role,'Initiator');assert.equal(target.ready_sent,true);assert.equal(target.watch_installed,true);
 for(const name of ['first','second'])assert.notEqual(target.watch_reorg_pending?.[name],true);
 const template=target.second_redeem_preparation,exposure=target.exposure_record,queued=target.queued_second_redeem;
 let templateRaw,templateTx;
 if(template) {
  const unsigned=Buffer.from(template.unsigned_tx,'hex');
  const witness=[Buffer.from(template.signature,'hex'),Buffer.alloc(32,7),Buffer.from([1]),htlcScript(terms.second,terms.secret_hash)];
  assert(witness.every(field=>field.length<253));
  templateRaw=Buffer.concat([unsigned.subarray(0,4),Buffer.from([0,1]),unsigned.subarray(4,-4),Buffer.from([4]),
   ...witness.flatMap(field=>[Buffer.from([field.length]),field]),unsigned.subarray(-4)]).toString('hex');
  templateTx=verifyRedeem(templateRaw,terms.second,terms.secret_hash,`${p.funding.second.txid}:0`);spends++;
  assert.equal(template.unsigned_tx,templateTx.unsigned);assert.equal(template.second_outpoint,`${p.funding.second.txid}:0`);
 }
 if(exposure) {
  assert(template);assert.equal(target.secret_exposure_possible,true);assert.equal(target.secret_hex,'07'.repeat(32));
  assert.equal(hash(Buffer.from(target.secret_hex,'hex')),terms.secret_hash);
  assert.equal(exposure.agreement_id,p.events[2].payload.agreement_id);assert.equal(exposure.secret_hash,terms.secret_hash);
  const proof=exposure.risk_evidence;assert.deepEqual(proof.policy,p.preparation_policy.reveal_policy.reveal);
  assert(proof.utc_lower<=proof.utc_upper&&proof.utc_upper<Number(terms.deadlines.latest_reveal_utc));
  assert.equal(exposure.redeem_txid,templateTx.txid);
  const width=n(proof.utc_upper)-n(proof.utc_lower),policy=proof.policy;
  assert(width<=n(policy.max_clock_uncertainty));
  for(const leg of ['first','second']) {
   const e=proof[leg];assert.equal(Buffer.from(e.funding_txid).reverse().toString('hex'),p.funding[leg].txid);
   assert.equal(e.funding_vout,0);assert.equal(Buffer.from(e.profile).toString('hex'),terms[leg].chain_profile);
   assert.equal(Buffer.from(e.tip).toString('hex'),p.chain_tips[leg].bestblockhash);
   const r=policy[leg],signed=terms.risk.chains.find(c=>c.chain_profile===terms[leg].chain_profile);
   for(const field of ['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin'])
    assert.equal(r[field],Number(signed[field+(['min_confirmations','min_chainwork_delta'].includes(field)?'':'_seconds')]));
   assert.equal(e.mtp,p.chain_tips[leg].mediantime);assert.equal(e.confirmations,p.funding[leg].confirmations);
   assert.equal(e.refund_locktime,Number(terms[leg].refund_locktime));assert.equal(Buffer.from(proof[`${leg}_tip`]).toString('hex'),p.chain_tips[leg].bestblockhash);
   assert(e.unspent&&e.fee_reserve_sufficient);
   assert.equal(e.mempool,p.source!=='electrum');
   assert.equal(e.replacement_reliable,p.source!=='electrum');
   assert(n(e.confirmations)>=n(r.min_confirmations)&&n(e.chainwork_delta)>=n(r.min_chainwork_delta));
   assert(n(e.observed_utc)<=n(proof.utc_upper)&&n(proof.utc_upper)-n(e.observed_utc)<=n(r.max_age));
   const budget=n(r.confirmation_budget)+n(r.reorg_margin)+n(r.fee_bump_margin)+(leg==='first'?n(policy.second.observation_budget):0n);
   assert(n(policy.latest_reveal)+budget<n(e.refund_locktime)-n(r.mtp_advance)-width);
   assert(n(e.mtp)+budget<n(e.refund_locktime));
  }
  const gap=n(policy.second.mtp_lag)+n(policy.first.mtp_advance)+n(policy.second.observation_budget)+n(policy.first.confirmation_budget)+n(policy.first.reorg_margin)+n(policy.first.fee_bump_margin)+width;
  assert(n(Number(terms.first.refund_locktime))-n(Number(terms.second.refund_locktime))>gap);
 } else {assert.notEqual(target.secret_exposure_possible,true);assert.equal(target.secret_hex,undefined);}
 if(queued) {
  assert(exposure&&template);assert.equal(queued.agreement_id,p.events[2].payload.agreement_id);
  const decoded=templateTx;
  assert.equal(decoded.txid,queued.txid);assert.equal(decoded.txid,exposure.redeem_txid);
  assert.equal(template.unsigned_tx,decoded.unsigned);assert.equal(template.second_outpoint,`${p.funding.second.txid}:0`);
  assert.equal(templateRaw,queued.raw_hex);
  const a=actions.filter(a=>a.type==='BROADCAST_SECOND_REDEEM');assert.equal(a.length,1);
  assert.deepEqual(a[0],{trade:p.trade_id,id:`second-redeem:${queued.txid}`,sent:0,type:'BROADCAST_SECOND_REDEEM',txid:queued.txid,raw_hex:queued.raw_hex});
 } else assert.equal(actions.filter(a=>a.type==='BROADCAST_SECOND_REDEEM').length,0);
 return {states,actions,target};
}
function stable(s) {assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
function rewriteState(snapshot,id,mutate) {
 const row=snapshot.sealed_rows[1].find(([storage])=>storage===id),key=Buffer.alloc(32,42);
 const aad=Buffer.from(JSON.stringify(['state',id,row[1]])),prior=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,prior));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,prior.subarray(0,16)),Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]),{authTagLength:16});
 cipher.setAAD(aad);
 row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 snapshot.trades.find(r=>r.id===id).sealed_digest=hash(Buffer.from(row[2]));
 const old=snapshot.actual_digest;snapshot.actual_digest=hash(Buffer.from(JSON.stringify(snapshot.sealed_rows)));
 if(snapshot.current_digest===old)snapshot.current_digest=snapshot.actual_digest;
 if(snapshot.pending) snapshot.pending=snapshot.pending.map(v=>v===old?snapshot.actual_digest:v);
}
function publicCheck(result) {
 assert.deepEqual(project(result),result);
 const p=result.report,receipt=result.verification;
 assert.equal(hash(Buffer.from(JSON.stringify(p))),receipt.public_body_sha256);visit(p.events);
 assert.equal(p.scope,'first-reveal-library-checkpoint-v1');
 if(p.source!=='electrum'){assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);}
 assert.deepEqual([p.first_chain,p.second_chain].sort(),['bitcoin','purity']);
 const [order,take,accept,...ready]=p.events,terms=accept.payload.settlement;
 assert.deepEqual(p.events.map(e=>e.message_type),['ORDER','TAKE','ACCEPT','READY','READY']);
 assert.equal(take.payload.order_id,order.event_id);assert.equal(accept.payload.order_id,order.event_id);assert.equal(accept.payload.take_id,take.event_id);
 assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(p.trade_id,terms.trade_id);
 assert.equal(accept.author_pubkey,order.author_pubkey);assert.equal(terms.maker_pubkey,order.author_pubkey);assert.equal(terms.taker_pubkey,take.author_pubkey);
 assert.equal(terms.initiator_party,order.payload.initiator_party);assert.equal(terms.secret_hash,hash(Buffer.alloc(32,7)));
 ready.forEach((e,i)=>{
  assert.equal(e.payload.sender_role,['Initiator','Participant'][i]);assert.equal(e.payload.trade_id,p.trade_id);assert.equal(e.payload.agreement_id,accept.payload.agreement_id);
  const initiator=terms.initiator_party==='maker'?terms.maker_pubkey:terms.taker_pubkey;
  assert.equal(e.author_pubkey,i===0?initiator:(initiator===terms.maker_pubkey?terms.taker_pubkey:terms.maker_pubkey));
 });
 for(const e of p.events)assert.equal(e.network_context,order.network_context);
 assert.deepEqual(p.source_before,p.source_after);stable(p.source_before);
 const sourceRevision=p.source_before.trades.find(r=>r.id===p.trade_id).revision;
 const other=s=>s.trades.filter(r=>r.id!==p.trade_id),unrelated=s=>s.outbox.filter(a=>!a.id.startsWith('second-redeem:'));
 const revision=s=>s.trades.find(r=>r.id===p.trade_id).revision;
 const count=s=>s.outbox.filter(a=>a.id.startsWith('second-redeem:')).length;
 assert.equal(count(p.source_before),0);
 assert.deepEqual(p.rows.map(r=>[r.ordinal,r.phase]),[1,2,3].flatMap(n=>Object.keys(phases).map(phase=>[n,phase])));
 for(const r of p.rows) {
  const b=r.before_disk,c=r.crashed_disk,f=r.final_disk;
  assert.deepEqual(r.copied_disk,p.source_before);assert.equal(r.watch_refresh.length,2);
  r.watch_refresh.forEach((v,i)=>{assert.equal(v.journal_revision,sourceRevision+i+1);assert(v.caught_up&&!v.reorg_pending);});
  for(const s of [b,c,f,r.recovered_disk,r.retry_disk].filter(Boolean)) {
   assert.deepEqual(other(s),other(p.source_before));assert.deepEqual(unrelated(s),p.source_before.outbox);
   for(const a of s.outbox.filter(a=>a.id.startsWith('second-redeem:')))assert.equal(a.sent,0);
  }
  assert.equal(b.writer_epoch,p.source_before.writer_epoch+3);stable(b);assert.equal(revision(b),sourceRevision+2);
  assert.equal(c.writer_epoch,b.writer_epoch+1);assert.equal(r.exit_code,phases[r.phase]);
  assert.deepEqual(r.marker,{fixture_checkpoint_exit:{phase:r.phase,ordinal:r.ordinal}});
  const prefix=r.ordinal-1+Number(['after_state_commit','after_finish'].includes(r.phase));
  assert.equal(revision(c),revision(b)+prefix);assert.equal(count(c),Number(prefix===3));
  assert.equal(r.fault_quote_calls,1);assert.equal(r.broadcast_calls,0);
  if(['before_prepare','after_finish'].includes(r.phase))stable(c);
  else {assert.equal(c.pending[0],c.current_digest);assert.notEqual(...c.pending);assert.equal(c.actual_digest,c.pending[Number(prefix===r.ordinal)]);}
  if(r.phase==='after_prepare') {
   assert.deepEqual(r.refused,{helper_conflict:true,disk_unchanged:true});assert.deepEqual(f,c);
   for(const name of ['recovered','recovered_disk','retry','retry_disk','repeated','retry_quote_calls'])assert.equal(r[name],null);
  } else {
   const recovered=r.recovered_disk,retry=r.retry_disk;assert.equal(r.refused,null);stable(recovered);stable(retry);stable(f);
   assert.equal(recovered.writer_epoch,c.writer_epoch+1);assert.deepEqual(recovered.trades,c.trades);assert.deepEqual(recovered.outbox,c.outbox);
   assert.equal(retry.writer_epoch,recovered.writer_epoch+1);assert.equal(revision(retry),revision(b)+3);assert.equal(count(retry),1);
   assert.equal(r.retry_quote_calls,Number(prefix===0));assert.equal(r.retry.signer_calls,Number(prefix===0));assert.equal(r.retry.error,null);
   const candidate=retry.outbox.find(a=>a.id.startsWith('second-redeem:'));
   assert.equal(candidate.trade,p.trade_id);assert.equal(candidate.id,`second-redeem:${r.retry.txid}`);
   assert.deepEqual(r.retry.status,{[prefix===3?'already_queued':'queued']:r.retry.txid});assert.equal(r.retry.second_redeem_candidates,1);
   assert.equal(f.writer_epoch,retry.writer_epoch+1);assert.deepEqual(f.trades,retry.trades);assert.deepEqual(f.outbox,retry.outbox);
   assert.equal(r.repeated.signer_calls,0);assert.equal(r.repeated.error,null);assert.deepEqual(r.repeated.status,{already_queued:r.retry.txid});
  }
 }
 assert.equal(receipt.checkpoint_exits,12);assert.equal(receipt.ambiguous_reopens_rejected,3);assert.equal(receipt.snapshots_decrypted,55);
 assert.equal(receipt.private_rows_removed,true);assert.equal(receipt.public_preimage_absent,true);
 assert.equal(JSON.stringify(result).includes('07'.repeat(32)),false);
}
function check(p) {
 assert.equal(p.scope,'first-reveal-library-checkpoint-v1');
 const electrum=p.source==='electrum';
 if(!electrum){assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);}
 assert.notEqual(p.first_chain,p.second_chain);visit(p.events);
 const terms=p.events[2].payload.settlement;assert.equal(p.trade_id,terms.trade_id);
 assert.equal(p.events[2].payload.agreement_id,digest('Purity/Settlement/v1',terms));
 assert.equal(terms.secret_hash,hash(Buffer.alloc(32,7)));
 assert.deepEqual(p.source_before,p.source_after);stable(p.source_before);
 const base=open(p.source_before,p);assert.equal(base.target.second_redeem_preparation,undefined);assert.equal(base.target.exposure_record,undefined);
 for(const leg of ['first','second']) {
  const tx=p.funding[leg],input=p.inputs[leg],prev=electrum?input:input.vout.find(v=>v.n===tx.vin[0].vout);
  const amount=electrum?Number(prev.amount_sat):prev.value*100000000;
  assert(Number.isSafeInteger(amount));assert(tx.confirmations>=1);assert.equal(tx.vin[0].txid,p.inputs[leg].txid);
  if(electrum){
   assert.match(tx.block_hash,/^[0-9a-f]{64}$/);
   const transactionHash=Buffer.from(hash(Buffer.from(tx.hex,'hex')),'hex');
   assert.equal(tx.wtxid,Buffer.from(hash(transactionHash),'hex').reverse().toString('hex'));
   assert.equal(tx.confirmations,p.chain_tips[leg].height-tx.height+1);
  }
  verifyFunding({frozen_funding:{raw_hex:tx.hex,txid:tx.txid,prevouts:[{txid:tx.vin[0].txid,vout:String(tx.vin[0].vout),amount_sat:String(amount),script_pubkey:electrum?prev.script_pubkey:prev.scriptPubKey.hex}]},
   funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:tx.txid}},BigInt(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash),
   {feeCap:1000n,...(electrum?{}:{fixedFee:1000n})});
 }
 const fields=['second_redeem_preparation','secret_exposure_possible','secret_hex','exposure_record','queued_second_redeem'];
 function unchanged(view,s,baseline=base.target) {
  const original={...view.target};for(const field of fields) {if(Object.hasOwn(baseline,field))original[field]=baseline[field];else delete original[field];}
  assert.deepEqual(original,baseline);
  assert.deepEqual(s.sealed_rows[1].filter(([id])=>id!==p.trade_id),p.source_before.sealed_rows[1].filter(([id])=>id!==p.trade_id));
  assert.deepEqual(s.sealed_rows[2].filter(([trade,id])=>!id.startsWith('second-redeem:')),p.source_before.sealed_rows[2]);
 }
 const baseRevision=p.source_before.trades.find(r=>r.id===p.trade_id).revision;
 assert.deepEqual(p.rows.map(r=>[r.ordinal,r.phase]),[1,2,3].flatMap(n=>Object.keys(phases).map(phase=>[n,phase])));
 for(const r of p.rows) {
  const before=open(r.before_disk,p),crashed=open(r.crashed_disk,p),final=open(r.final_disk,p);
  assert.deepEqual(r.copied_disk,p.source_before);
  const refreshed=structuredClone(before.target);
  for(const leg of ['first','second']) {
   const time=Number(refreshed.watch_cursors[leg].observed_at_utc);assert(time>=Number(base.target.watch_cursors[leg].observed_at_utc));
   refreshed.watch_cursors[leg].observed_at_utc=base.target.watch_cursors[leg].observed_at_utc;
  }
  assert.deepEqual(refreshed,base.target);
  assert.equal(r.watch_refresh.length,2);r.watch_refresh.forEach((progress,i)=>{
   assert.equal(progress.journal_revision,baseRevision+i+1);assert.equal(progress.caught_up,true);assert.equal(progress.reorg_pending,false);
  });
  for(const [v,s] of [[before,r.before_disk],[crashed,r.crashed_disk],[final,r.final_disk]])unchanged(v,s,before.target);
  stable(r.before_disk);
  assert.equal(r.before_disk.writer_epoch,p.source_before.writer_epoch+3);assert.equal(r.crashed_disk.writer_epoch,r.before_disk.writer_epoch+1);
  const rowBase=baseRevision+2;assert.equal(r.before_disk.trades.find(v=>v.id===p.trade_id).revision,rowBase);
  assert.equal(r.exit_code,phases[r.phase]);assert.deepEqual(r.marker,{fixture_checkpoint_exit:{phase:r.phase,ordinal:r.ordinal}});
  const prefix=r.ordinal-1+Number(['after_state_commit','after_finish'].includes(r.phase));
  assert.equal(r.crashed_disk.trades.find(v=>v.id===p.trade_id).revision,rowBase+prefix);
  assert.equal(Boolean(crashed.target.second_redeem_preparation),prefix>=1);assert.equal(Boolean(crashed.target.exposure_record),prefix>=2);assert.equal(Boolean(crashed.target.queued_second_redeem),prefix>=3);
  assert.equal(r.fault_quote_calls,1);assert.equal(r.broadcast_calls,0);
  if(['before_prepare','after_finish'].includes(r.phase))stable(r.crashed_disk);
  else {const [old,next]=r.crashed_disk.pending;assert.notEqual(old,next);assert.equal(old,r.crashed_disk.current_digest);assert.equal(r.crashed_disk.actual_digest,prefix===r.ordinal?next:old);}
  if(r.phase==='after_prepare') {
   assert.deepEqual(r.refused,{helper_conflict:true,disk_unchanged:true});assert.deepEqual(r.final_disk,r.crashed_disk);
   for(const name of ['recovered','recovered_disk','retry','retry_disk','repeated','retry_quote_calls'])assert.equal(r[name],null);
   continue;
  }
  const recovered=open(r.recovered_disk,p),retry=open(r.retry_disk,p);
  assert.equal(r.refused,null);assert.equal(r.recovered_disk.writer_epoch,r.crashed_disk.writer_epoch+1);
  assert.deepEqual(r.recovered_disk.sealed_rows.slice(1),r.crashed_disk.sealed_rows.slice(1));stable(r.recovered_disk);
  assert.equal(r.retry_disk.writer_epoch,r.recovered_disk.writer_epoch+1);stable(r.retry_disk);unchanged(retry,r.retry_disk,before.target);
  assert.equal(r.retry_disk.trades.find(v=>v.id===p.trade_id).revision,rowBase+3);
  assert.equal(r.retry.error,null);assert.equal(r.retry.signer_calls,Number(prefix===0));assert.equal(r.retry_quote_calls,Number(prefix===0));
  assert.deepEqual(r.retry.status,{[prefix===3?'already_queued':'queued']:retry.target.queued_second_redeem.txid});
  assert.equal(r.retry.txid,retry.target.queued_second_redeem.txid);assert.equal(r.retry.second_redeem_candidates,1);
  if(prefix>=1)assert.deepEqual(retry.target.second_redeem_preparation,recovered.target.second_redeem_preparation);
  if(prefix>=2)assert.deepEqual(retry.target.exposure_record,recovered.target.exposure_record);
  assert.equal(r.final_disk.writer_epoch,r.retry_disk.writer_epoch+1);stable(r.final_disk);
  assert.deepEqual(r.final_disk.sealed_rows.slice(1),r.retry_disk.sealed_rows.slice(1));assert.equal(r.repeated.signer_calls,0);
  assert.deepEqual(r.repeated.status,{already_queued:retry.target.queued_second_redeem.txid});
 }
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);check(p);
  const negative=[['exposure-prefix',v=>{v.rows[4].ordinal=1;}],['epoch',v=>{v.rows[0].final_disk.writer_epoch++;}],
   ['quote',v=>{v.rows[8].retry_quote_calls=1;}],['resign',v=>{v.rows[4].retry.signer_calls=1;}],
   ['checkpoint',v=>{v.rows[2].crashed_disk.pending[1]='00'.repeat(32);}],['refusal',v=>{v.rows[5].refused.disk_unchanged=false;}],
   ['signature',v=>{v.events[2].signature='00'.repeat(64);}],['funding',v=>{v.funding.second.hex=v.funding.second.hex.slice(0,-2)+'ff';}],
   ['source',v=>{v.source_after.actual_digest='00'.repeat(32);}],['broadcast',v=>{v.rows[0].broadcast_calls=1;}],
   ['authenticated-template-signature',v=>rewriteState(v.rows[4].crashed_disk,v.trade_id,s=>{s.second_redeem_preparation.signature='00';})],
   ['authenticated-exposure-preimage',v=>rewriteState(v.rows[8].crashed_disk,v.trade_id,s=>{s.secret_hex='00'.repeat(32);})],
   ['authenticated-exposure-txid',v=>rewriteState(v.rows[8].crashed_disk,v.trade_id,s=>{s.exposure_record.redeem_txid='00'.repeat(32);})],
   ['authenticated-exposure-outpoint',v=>rewriteState(v.rows[8].crashed_disk,v.trade_id,s=>{s.exposure_record.risk_evidence.first.funding_vout=1;})],
   ['authenticated-exposure-mtp',v=>rewriteState(v.rows[8].crashed_disk,v.trade_id,s=>{s.exposure_record.risk_evidence.second.mtp++;})],
   ['authenticated-exposure-utc',v=>rewriteState(v.rows[8].crashed_disk,v.trade_id,s=>{s.exposure_record.risk_evidence.utc_upper=s.exposure_record.risk_evidence.policy.latest_reveal;})],
   ['authenticated-queued-witness',v=>rewriteState(v.rows[10].crashed_disk,v.trade_id,s=>{s.queued_second_redeem.raw_hex=s.queued_second_redeem.raw_hex.slice(0,-2)+'ff';})]];
  for(const [,mutate] of negative) {const v=structuredClone(p);mutate(v);let rejected=false;try{check(v);}catch{rejected=true;}assert(rejected);}
  signatures.clear();snapshots=0;spends=0;check(p);assert.equal(snapshots,55);
  const published=project(p),encoded=JSON.stringify(published);assert.equal(encoded.includes('07'.repeat(32)),false);
  const result={report:published,verification:{private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   snapshots_decrypted:snapshots,unique_signed_events:signatures.size,redeem_signature_checks:spends,
   checkpoint_exits:12,ambiguous_reopens_rejected:3,negative_cases_rejected:negative.map(([name])=>name),
   private_rows_removed:true,public_preimage_absent:true}};
  publicCheck(result);console.log(JSON.stringify(result));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));publicCheck(result);
  const negative=[['signature',v=>{v.report.events[2].signature='00'.repeat(64);}],['phase',v=>{v.report.rows[0].phase='unknown';}],
   ['checkpoint',v=>{v.report.rows[2].crashed_disk.pending[1]='00'.repeat(32);}],['epoch',v=>{v.report.rows[0].final_disk.writer_epoch++;}],
   ['resign',v=>{v.report.rows[4].retry.signer_calls=1;}],['outbox',v=>{v.report.rows[0].final_disk.outbox.at(-1).sent=1;}]];
  for(const [,mutate] of negative) {const v=structuredClone(result);mutate(v);v.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(v.report)));assert.throws(()=>publicCheck(v));}
  signatures.clear();publicCheck(result);
  console.log(JSON.stringify({status:'passed',second_chain:result.report.second_chain,unique_signed_events:signatures.size,
   public_negative_cases_rejected:negative.map(([name])=>name),private_proof:'requires local regtest rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('reveal checkpoint verification rejected');
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}
