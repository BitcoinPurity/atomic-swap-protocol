import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84,before_decision:91,after_decision:92};

export function verifyCancelInventoryCheckpoints(p,walk,privateProof=false) {
 const m=p.inventory_checkpoints;if(!m)return 0;
 assert.equal(m.scope,'native-cancel-library-inventory-checkpoint-v1');
 assert(m.no_relay_calls&&m.read_only_chain_calls&&m.no_funds_authority);
 assert(Number.isSafeInteger(m.started_utc)&&Number.isSafeInteger(m.finished_utc)&&m.finished_utc>=m.started_utc);
 assert.deepEqual(m.source_before,m.source_after);
 assert.equal(m.source_before.actual_digest,p.snapshots.before_approval[0].actual_digest);
 assert.deepEqual(m.rows.map(r=>r.phase),Object.keys(phases));
 let count=0;
 function decode(disk) {
  count++;const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
  assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
  assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
  assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
  const key=Buffer.alloc(32,41),states=new Map(rows.map(([id,revision,sealed])=>[id,
   JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(['state',id,revision])),Buffer.from(sealed,'hex')))]));
  for(const state of states.values())walk(state);
  return states;
 }
 function validateReview(review) {
  assert.deepEqual(review.policy,{chain:{min_confirmations:3,min_chainwork_delta:6,max_recent_reorg_depth:0,max_age:30},max_clock_uncertainty:0});
  assert.equal(review.utc_lower,review.utc_upper);
  assert(review.utc_lower>=m.started_utc&&review.utc_upper<=m.finished_utc);
  const evidence=review.evidence,c=p.cancellation,term=p.accept.payload.settlement[p.risk_leg];
  for(const [field,value] of [['profile',term.chain_profile],['tip',c.tip.bestblockhash],
    ['original_txid',c.funding.txid],['cancel_txid',c.raw.txid],['cancel_block',c.confirmed.blockhash]])
   assert.equal(Buffer.from(evidence[field]).toString('hex'),value);
  assert.deepEqual(evidence.conflicting_inputs,c.funding.vin.map(i=>i.txid+':'+i.vout));
  assert.equal(evidence.confirmations,c.confirmed.confirmations);assert.equal(evidence.recent_reorg_depth,0);
  assert.equal(BigInt('0x'+Buffer.from(evidence.chainwork_delta).toString('hex')),BigInt(evidence.confirmations)*2n);
  assert(evidence.observed_utc>=m.started_utc&&evidence.observed_utc<=review.utc_upper);
  assert(review.utc_upper-evidence.observed_utc<=30);
 }
 function validateRecord(record,revision) {
  assert.deepEqual(Object.keys(record).sort(),['kind','order_id','trade_id','take_id','agreement_id','accept_event_id','swap_revision','resolution','review'].sort());
  assert.equal(record.kind,'regtest-maker-cancellation-resolution-v1');
  assert.equal(record.order_id,p.order.event_id);assert.equal(record.trade_id,p.trade_id);
  assert.equal(record.take_id,p.take.event_id);assert.equal(record.agreement_id,p.accept.payload.agreement_id);
  assert.equal(record.accept_event_id,p.accept.event_id);assert.equal(record.resolution,'CancelConfirmed');
  assert.equal(record.swap_revision,String(revision));validateReview(record.review);
 }
 const source=privateProof?decode(m.source_before):null;
 if(privateProof)assert.deepEqual(decode(m.source_after),source);
 for(const row of m.rows) {
  const committed=['after_state_commit','after_finish'].includes(row.phase);
  assert.equal(row.exit_code,phases[row.phase]);
  assert.deepEqual(row.marker,row.exit_code>=91?{fixture_approval_exit:row.phase}:{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
  const revision=d=>d.trades.find(r=>r.id===p.order.event_id).revision;
  const beforeRev=revision(row.before_disk);
  assert.equal(row.before.order_revision,beforeRev);assert.equal(row.denied.order_revision,beforeRev);
  assert.equal(row.denied.result,null);assert.equal(row.denied.approval_calls,1);
  assert.deepEqual(row.denied.inventory,p.before.inventory);
  assert.deepEqual(row.crashed_disk.outbox,row.before_disk.outbox);
  assert.deepEqual(row.crashed_disk.trades.filter(r=>r.id!==p.order.event_id),row.before_disk.trades.filter(r=>r.id!==p.order.event_id));
  assert.equal(revision(row.crashed_disk),beforeRev+Number(committed));
  const pending=row.crashed_disk.pending;
  if(['after_prepare','after_state_commit'].includes(row.phase)) {
   assert(pending&&pending[0]!==pending[1]);assert.equal(row.crashed_disk.current_digest,pending[0]);
   assert.equal(row.crashed_disk.actual_digest,pending[Number(committed)]);
  } else {assert.equal(pending,null);assert.equal(row.crashed_disk.actual_digest,row.crashed_disk.current_digest);}
  validateReview(row.denied.review);
  const swapRevision=row.before_disk.trades.find(r=>r.id===p.trade_id).revision;
  if(row.phase==='after_prepare') {
   assert.deepEqual(row.refusal,{helper_exit:1,native_exit:1,native_local_rejected:true,disk_unchanged:true});
   assert.deepEqual(row.final_disk,row.crashed_disk);assert.equal(row.recovered,null);assert.equal(row.retry,null);
  } else {
   assert.equal(row.recovered.order_revision,beforeRev+Number(committed));
   assert.deepEqual(row.recovered.inventory,committed?p.approved.inventory:p.before.inventory);
   assert.equal(row.retry.approval_calls,Number(!committed));assert.equal(row.retry.result.already_recorded,committed);
   assert.equal(row.repeat.approval_calls,0);assert.equal(row.repeat.result.already_recorded,true);
   assert.deepEqual(row.repeat.record,row.retry.record);assert.deepEqual(row.repeat.inventory,p.approved.inventory);
   validateRecord(row.repeat.record,swapRevision);
   assert.deepEqual(row.retry.result.evidence,row.repeat.record);assert.deepEqual(row.repeat.result.evidence,row.repeat.record);
   assert.equal(row.retry.result.resolution,'CancelConfirmed');assert.equal(row.repeat.result.resolution,'CancelConfirmed');
   assert.equal(revision(row.final_disk),beforeRev+1);assert.equal(row.final_disk.pending,null);
   assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  }
  if(row.phase==='before_prepare') {assert.equal(row.invalid.length,4);for(const r of row.invalid)assert(r.exit_code===1&&r.disk_unchanged);}
  else assert.deepEqual(row.invalid,[]);
  if(!privateProof)continue;
  const before=decode(row.before_disk);assert.deepEqual(before,source);
  const sourceTrade=before.get(p.trade_id),sourceOrder=before.get(p.order.event_id);
  assert.equal(sourceTrade.funding_cancel_confirmed_blocks[p.cancellation.raw.txid],p.cancellation.confirmed.blockhash);
  const record=row.retry?.record;
  if(record)validateRecord(record,swapRevision);
  const next={...sourceOrder,inventory:p.approved.inventory,maker_inventory_resolutions:{...(sourceOrder.maker_inventory_resolutions??{}),[p.trade_id]:record}};
  for(const [disk,resolved] of [[row.denied_disk,false],[row.crashed_disk,committed],
    ...(row.recovered_disk?[[row.recovered_disk,committed]]:[]),[row.final_disk,row.phase!=='after_prepare']]) {
   const states=decode(disk);assert.equal(states.size,before.size);
   for(const [id,state] of states)assert.deepEqual(state,id===p.order.event_id&&resolved?next:before.get(id));
   assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  }
 }
 return count;
}
