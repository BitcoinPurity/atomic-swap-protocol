import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84,before_decision:91,after_decision:92};
const configFields=['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path',
 'base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path',
 'maker_inventory','public_regtest_inventory_fault'];

export function verifyNativeInventoryCheckpoints(p,walk,privateProof=false) {
 const m=p.native_inventory_checkpoints;if(!m)return 0;
 const resolution=m.resolution,settled=resolution==='Settled',refunded=resolution==='RefundConfirmed',
  cancelled=resolution==='CancelConfirmed',unreleased=resolution==='UnreleasedAborted',legs=settled?p.redeems:refunded?p.refunds:null;
 assert(settled||refunded||cancelled||unreleased);
 assert.equal(resolution,p.approved.inventory.trades[p.trade_id].resolution);
 const grantField=unreleased?'maker_unreleased_inventory':cancelled?'maker_cancel_inventory':'maker_inventory';
 assert.equal(m.scope,'native-agent-inventory-checkpoint-v1');assert.equal(m.resolution,resolution);assert.equal(m.participant,p.reverse);
 assert.equal(m.order_id,p.order.event_id);assert.equal(m.trade_id,p.trade_id);
 assert(m.no_relay_grants&&m.no_funds_grants&&m.same_config_supervision);
 assert(Number.isSafeInteger(m.started_utc)&&Number.isSafeInteger(m.finished_utc)&&m.finished_utc>=m.started_utc);
 assert.deepEqual(m.source_before,m.source_after);
 assert.equal(m.source_before.actual_digest,p.inventory_checkpoints.source_before.actual_digest);
 assert.deepEqual(m.rows.map(r=>r.phase),Object.keys(phases));
 if(cancelled||unreleased) {
  assert.deepEqual(Object.keys(m.watch_tips),['first','second']);
  for(const leg of ['first','second']) {
   const tip=m.watch_tips[leg];assert.deepEqual(Object.keys(tip).sort(),['bestblockhash','blocks','profile']);
   assert.equal(tip.profile,p.accept.payload.settlement[leg].chain_profile);
   assert(Number.isSafeInteger(tip.blocks)&&tip.blocks>=0);assert.match(tip.bestblockhash,/^[0-9a-f]{64}$/);
  }
  if(cancelled)assert.deepEqual(m.watch_tips[p.risk_leg],{profile:p.accept.payload.settlement[p.risk_leg].chain_profile,
   blocks:p.cancellation.tip.blocks,bestblockhash:p.cancellation.tip.bestblockhash});
 }
 let count=0;
 function decode(disk) {
  count++;const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
  assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
  assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
  assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
  const key=Buffer.alloc(32,41),states=new Map(rows.map(([id,revision,sealed])=>[id,
   JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(['state',id,revision])),Buffer.from(sealed,'hex')))]));
  for(const state of states.values())walk(state);
  for(const [trade,id,sealed] of outbox)walk(JSON.parse(decryptXChaCha(key,
   Buffer.from(JSON.stringify(['action',trade,id])),Buffer.from(sealed,'hex'))));
  return states;
 }
 const revision=d=>d.trades.find(r=>r.id===p.order.event_id).revision;
 function validateRecord(record,swapRevision) {
  assert.deepEqual(Object.keys(record).sort(),['kind','order_id','trade_id','take_id','agreement_id','accept_event_id','swap_revision','resolution',unreleased?'abort_event_id':'review'].sort());
  assert.equal(record.kind,unreleased?'maker-unreleased-inventory-resolution-v1':cancelled?'regtest-maker-cancellation-resolution-v1':'regtest-maker-inventory-resolution-v1');assert.equal(record.order_id,p.order.event_id);
  assert.equal(record.trade_id,p.trade_id);assert.equal(record.take_id,p.take.event_id);
  assert.equal(record.accept_event_id,p.accept.event_id);assert.equal(record.agreement_id,p.accept.payload.agreement_id);
  assert.equal(record.resolution,resolution);assert.equal(record.swap_revision,String(swapRevision));
  if(unreleased) {
   assert.equal(record.abort_event_id,source.get(p.trade_id).local_abort_event_id);
   assert.equal(source.get(p.trade_id).local_abort_event.message_type,'ABORT');
   assert.equal(source.get(p.trade_id).local_abort_event.author_pubkey,p.order.author_pubkey);
   assert.deepEqual(source.get(p.trade_id).local_abort_event.payload.known_transactions,[]);
   for(const field of ['funding_released','secret_exposure_possible','recovery_only'])assert.notEqual(source.get(p.trade_id)[field],true);
   for(const field of ['frozen_funding','observed_secret','queued_first_redeem','queued_second_redeem','refund_history'])assert.equal(source.get(p.trade_id)[field],undefined);
   return;
  }
  if(cancelled) {
   const review=record.review,e=review.evidence,c=p.cancellation;
   assert.deepEqual(review.policy,{chain:{min_confirmations:3,min_chainwork_delta:6,max_recent_reorg_depth:0,max_age:30},max_clock_uncertainty:0});
   assert.equal(review.utc_lower,review.utc_upper);assert(review.utc_lower>=m.started_utc&&review.utc_upper<=m.finished_utc);
   for(const [field,value] of [['profile',p.accept.payload.settlement[p.risk_leg].chain_profile],['tip',c.tip.bestblockhash],
    ['original_txid',c.funding.txid],['cancel_txid',c.raw.txid],['cancel_block',c.confirmed.blockhash]])
    assert.equal(Buffer.from(e[field]).toString('hex'),value);
   assert.deepEqual(e.conflicting_inputs,c.funding.vin.map(i=>i.txid+':'+i.vout));
   assert.equal(e.confirmations,c.confirmed.confirmations);assert.equal(e.recent_reorg_depth,0);
   assert.equal(BigInt('0x'+Buffer.from(e.chainwork_delta).toString('hex')),BigInt(e.confirmations)*2n);
   assert(e.observed_utc>=m.started_utc&&e.observed_utc<=review.utc_upper&&review.utc_upper-e.observed_utc<=30);
   return;
  }
  const review=record.review,risk={min_confirmations:3,min_chainwork_delta:6,max_recent_reorg_depth:0,max_age:30};
  assert.deepEqual(review.policy,{first:risk,second:risk,max_clock_uncertainty:0});
  assert.equal(review.outcome,settled?'Redeemed':'Refunded');assert.equal(review.utc_lower,review.utc_upper);
  assert(review.utc_lower>=m.started_utc&&review.utc_upper<=m.finished_utc);
  for(const leg of ['first','second']) {
   const e=review[leg],expected=legs[leg],term=p.accept.payload.settlement[leg];
   for(const [field,value] of [['profile',term.chain_profile],['tip',expected.tip.bestblockhash],
    ['funding_txid',expected.funding_txid],['spending_txid',expected.raw.txid],['spending_block',expected.confirmed.blockhash]])
    assert.equal(Buffer.from(e[field]).toString('hex'),value);
   assert.equal(e.funding_vout,0);assert.equal(e.refund,!settled);assert.equal(e.confirmations,expected.confirmed.confirmations);
   assert.equal(e.recent_reorg_depth,0);assert.equal(BigInt('0x'+Buffer.from(e.chainwork_delta).toString('hex')),BigInt(e.confirmations)*2n);
   assert(e.observed_utc>=m.started_utc&&e.observed_utc<=review.utc_upper&&review.utc_upper-e.observed_utc<=30);
  }
 }
 // Only continuous watch observations may refresh; signed agreements, secrets and funds history are immutable here.
 function stable(state) {
  const copy=structuredClone(state);for(const key of ['watch_cursors'])delete copy[key];return copy;
 }
 const source=privateProof?decode(m.source_before):null;
 if(privateProof)assert.deepEqual(decode(m.source_after),source);
 for(const row of m.rows) {
  const committed=['after_state_commit','after_finish'].includes(row.phase),ambiguous=row.phase==='after_prepare';
  assert.equal(row.exit_code,phases[row.phase]);assert.equal(row.packet.phase,row.phase);assert.equal(row.packet.trade_id,p.trade_id);
  assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);assert.deepEqual(row.ready,{fixture_inventory_ready:row.packet});
  assert(row.config_unchanged&&row.children_reaped);assert.match(row.config_sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(row.config_fields,configFields.map(f=>f==='maker_inventory'?grantField:f));assert.equal(row.ambiguous_refused_without_write,ambiguous);
  assert.deepEqual(row.default_refusal,row.phase==='before_prepare'?{exit_code:1,unknown_field_rejected:true,disk_unchanged:true}:null);
  assert.deepEqual(row.invalid,row.phase==='before_prepare'?
   ['extra_inventory','relay_grant','wrong_trade','checkpoint_control','wrong_key','unknown_phase']
    .map(caseName=>({case:caseName,exit_code:1,disk_unchanged:true})):[]);
  const events=row.supervisor_events;assert.deepEqual(events,row.records.filter(r=>'event' in r));
  assert.deepEqual(events.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started',
   ...(ambiguous?['agent_exited','restart_budget_exhausted']:['stopped'])]);
  assert(Number.isSafeInteger(events[0].pid)&&Number.isSafeInteger(events[3].pid)&&events[0].pid!==events[3].pid);
  assert.equal(events[0].restarts,0);assert.equal(events[1].pid,events[0].pid);assert.equal(events[1].exit_code,row.exit_code);
  assert.equal(events[2].restarts,1);assert.equal(events[2].delay_seconds,4);assert.equal(events[3].restarts,1);
  const readyIndex=row.records.findIndex(r=>r.fixture_inventory_ready),exitIndex=row.records.findIndex(r=>r.event==='agent_exited');
  assert(readyIndex>0&&readyIndex<exitIndex);assert.equal(row.records.filter(r=>r.fixture_inventory_ready).length,1);
  const marker=phases[row.phase]>=91?{fixture_approval_exit:row.phase}:{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}};
  assert.deepEqual(row.records.filter(r=>r.fixture_approval_exit||r.fixture_checkpoint_exit),[marker]);
  assert(row.records.findIndex(r=>r.fixture_approval_exit||r.fixture_checkpoint_exit)>readyIndex);
  assert(row.records.findIndex(r=>r.fixture_approval_exit||r.fixture_checkpoint_exit)<exitIndex);
  const before=row.before_disk,crashed=row.crashed_disk,final=row.final_disk;
  assert.equal(before.pending,null);assert.equal(before.actual_digest,before.current_digest);
  assert.deepEqual(crashed.outbox,before.outbox);assert.equal(crashed.writer_epoch,before.writer_epoch);
  assert.deepEqual(crashed.trades.filter(r=>r.id!==p.order.event_id),before.trades.filter(r=>r.id!==p.order.event_id));
  assert.equal(revision(crashed),revision(before)+Number(committed));
  if(['after_prepare','after_state_commit'].includes(row.phase)) {
   assert(crashed.pending&&crashed.pending[0]!==crashed.pending[1]);assert.equal(crashed.current_digest,crashed.pending[0]);
   assert.equal(crashed.actual_digest,crashed.pending[Number(committed)]);
  } else {assert.equal(crashed.pending,null);assert.equal(crashed.current_digest,crashed.actual_digest);}
  if(ambiguous) {
   assert.deepEqual(final,crashed);assert.equal(row.recovered,null);assert.equal(events[4].exit_code,1);
   assert.equal(events[4].pid,events[3].pid);assert.equal(events[5].restarts,1);
  } else {
   assert.equal(final.writer_epoch,before.writer_epoch+1);assert.equal(final.pending,null);
   assert.equal(final.actual_digest,final.current_digest);assert.equal(revision(final),revision(before)+1);
   assert.deepEqual(final.outbox,before.outbox);assert.equal(events[4].pid,events[3].pid);
   assert.equal(row.recovered.backend_errors,0);assert.deepEqual(row.recovered[grantField],
    [{trade_id:p.trade_id,status:{resolution,already_recorded:committed}}]);
   for(const field of ['funding_preparations','funding_queues','cpfp_dispatches',
    'relay_inbox','relay_outbox','order_negotiations','control_preparations'])
    assert.deepEqual(row.recovered[field],[]);
   for(const field of ['maker_inventory','maker_cancel_inventory','maker_unreleased_inventory'])
    if(field!==grantField)assert.deepEqual(row.recovered[field],[]);
   for(const field of ['funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches']) {
    if(unreleased)assert.deepEqual(row.recovered[field],[]);
    for(const item of row.recovered[field]) {
     assert.deepEqual(Object.keys(item).sort(),['status','trade_id']);assert.equal(item.trade_id,p.trade_id);
     if(field==='refund_dispatches')assert.equal(item.status,refunded?'confirmed':'no_local_policy');
     else if(field==='cancel_dispatches')assert.equal(item.status,cancelled?'cancel_confirmed':'no_local_policy');
     else assert(item.status==='no_local_policy'||(field==='first_redeem_dispatches'&&p.reverse&&settled&&item.status==='confirmed'));
    }
   }
  }
  const approvals=row.records.filter(r=>r.fixture_inventory_approval_revision).map(r=>r.fixture_inventory_approval_revision);
  assert.deepEqual(approvals[0],{trade_id:p.trade_id,revision:before.trades.find(r=>r.id===p.trade_id).revision,restart:false});
  assert.equal(approvals.length,committed||ambiguous?1:2);
  if(approvals.length===2) {
   assert.equal(approvals[1].trade_id,p.trade_id);assert.equal(approvals[1].restart,true);
   assert(approvals[1].revision>=approvals[0].revision&&approvals[1].revision<=final.trades.find(r=>r.id===p.trade_id).revision);
  }
  const swapRevision=approvals.at(-1).revision;
  if(!privateProof)continue;
  const a=decode(before),b=decode(crashed),c=decode(final);assert.equal(a.size,source.size);assert.equal(b.size,a.size);assert.equal(c.size,a.size);
  for(const states of [a,c]) {
   const state=states.get(p.trade_id);
   assert.deepEqual(state.watch_hits,source.get(p.trade_id).watch_hits);
   for(const leg of ['first','second']) {
    const e=legs?.[leg],tip=e?.tip??m.watch_tips[leg],cursor=state.watch_cursors[leg];
    assert.deepEqual(Object.keys(cursor).sort(),['next_height','observed_at_utc','tip_hash','tip_height']);
    assert.equal(cursor.next_height,String(tip.blocks+1));assert.equal(cursor.tip_hash,tip.bestblockhash);
    assert.equal(cursor.tip_height,String(tip.blocks));assert(Number(cursor.observed_at_utc)>=m.started_utc&&Number(cursor.observed_at_utc)<=m.finished_utc);
    if(!e)continue;
    const anchor=state.settlement_spend_tip_anchor[leg];
    const height=e.headers.findIndex(hex=>{const raw=Buffer.from(hex,'hex');
     return Buffer.from(createHash('sha256').update(createHash('sha256').update(raw).digest()).digest()).reverse().toString('hex')===e.confirmed.blockhash;});
    const anchorHeight=Number(anchor.tip_height);assert(Number.isSafeInteger(anchorHeight)&&anchorHeight>=height&&anchorHeight<=e.tip.blocks);
    const header=Buffer.from(e.headers[anchorHeight],'hex');
    const anchorHash=Buffer.from(createHash('sha256').update(createHash('sha256').update(header).digest()).digest()).reverse().toString('hex');
    assert(height>=0);assert.deepEqual(anchor,{block_hash:e.confirmed.blockhash,outpoint:e.funding_txid+':0',
     spend_height:String(height),tip_hash:anchorHash,tip_height:String(anchorHeight),txid:e.raw.txid});
   }
  }
  assert.deepEqual(a.get(p.order.event_id),source.get(p.order.event_id));
  assert.deepEqual(a.get(p.order.event_id).inventory,p.before.inventory);
  for(const [id,state] of a) {
   if(id===p.order.event_id)continue;
   assert.deepEqual(id===p.trade_id?stable(state):state,id===p.trade_id?stable(source.get(id)):source.get(id));
   assert.deepEqual(b.get(id),state);assert.deepEqual(id===p.trade_id?stable(c.get(id)):c.get(id),id===p.trade_id?stable(state):state);
  }
  assert.deepEqual(crashed.sealed_rows[2],before.sealed_rows[2]);assert.deepEqual(final.sealed_rows[2],before.sealed_rows[2]);
  for(const [states,resolved] of [[b,committed],[c,!ambiguous]]) {
   const state=states.get(p.order.event_id),original=a.get(p.order.event_id);
   if(!resolved){assert.deepEqual(state,original);continue;}
   const record=state.maker_inventory_resolutions[p.trade_id];validateRecord(record,swapRevision);
   assert.deepEqual(state,{...original,inventory:p.approved.inventory,
    maker_inventory_resolutions:{...(original.maker_inventory_resolutions??{}),[p.trade_id]:record}});
  }
  if(committed)assert.deepEqual(c.get(p.order.event_id),b.get(p.order.event_id));
 }
 return count;
}

export function nativeInventoryNegatives(parts,rewriteState) {
 const mutations=[
  ['native-checkpoint-kind',v=>{parts(v).native_inventory_checkpoints.resolution='invalid';}],
  ['native-checkpoint-exit',v=>{parts(v).native_inventory_checkpoints.rows[0].supervisor_events[1].exit_code=0;}],
  ['native-checkpoint-ready',v=>{parts(v).native_inventory_checkpoints.rows[0].ready.fixture_inventory_ready.trade_id='00'.repeat(32);}],
  ['native-checkpoint-grants',v=>{parts(v).native_inventory_checkpoints.rows[0].config_fields.push('funding_preparation');}],
  ['native-checkpoint-refusal',v=>{parts(v).native_inventory_checkpoints.rows[1].final_disk.writer_epoch++;}],
  ['native-checkpoint-approval-revision',v=>{parts(v).native_inventory_checkpoints.rows[0].records.find(r=>r.fixture_inventory_approval_revision).fixture_inventory_approval_revision.revision++;}],
  ['native-checkpoint-revision',v=>{const p=parts(v);p.native_inventory_checkpoints.rows[3].final_disk.trades.find(r=>r.id===p.order.event_id).revision++;}],
 ];
 if(rewriteState)mutations.push(
  ['authenticated-native-other',v=>{const p=parts(v);rewriteState(p.native_inventory_checkpoints.rows[0].final_disk,0,p.other_trade_id,s=>{s.watch_installed=true;});}],
  ['authenticated-native-exposure',v=>{const p=parts(v);rewriteState(p.native_inventory_checkpoints.rows[0].final_disk,0,p.trade_id,s=>{s.secret_exposure_possible=!s.secret_exposure_possible;});}],
  ['authenticated-native-watch',v=>{const p=parts(v);rewriteState(p.native_inventory_checkpoints.rows[0].final_disk,0,p.trade_id,s=>{s.watch_cursors.first.tip_hash='00'.repeat(32);});}],
  ['authenticated-native-record',v=>{const p=parts(v);rewriteState(p.native_inventory_checkpoints.rows[0].final_disk,0,p.order.event_id,s=>{const record=s.maker_inventory_resolutions[p.trade_id];if(record.resolution==='UnreleasedAborted')record.abort_event_id='00'.repeat(32);else if(record.resolution==='CancelConfirmed')record.review.evidence.cancel_block.fill(0);else record.review.first.spending_block.fill(0);});}]);
 return mutations;
}
