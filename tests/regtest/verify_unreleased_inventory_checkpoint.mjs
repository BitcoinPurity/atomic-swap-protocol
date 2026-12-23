import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84,before_decision:91,after_decision:92};

export function verifyInventoryCheckpoints(p,walk,privateProof=false) {
 const m=p.inventory_checkpoints;if(!m)return 0;
 assert.equal(m.scope,'native-unreleased-library-inventory-checkpoint-v1');
 assert(m.no_node_or_relay_calls&&m.no_funds_authority);
 assert.deepEqual(m.source_before,m.source_after);
 assert.equal(m.source_before.actual_digest,p.snapshots.before_decision[0].actual_digest);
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
  const deniedRecord=row.denied.review;
  assert.equal(deniedRecord.trade_id,p.trade_id);assert.equal(deniedRecord.order_id,p.order.event_id);
  assert.equal(deniedRecord.accept_event_id,p.accept.event_id);assert.equal(deniedRecord.resolution,'UnreleasedAborted');
  if(row.phase==='after_prepare') {
   assert.deepEqual(row.refusal,{helper_exit:1,native_exit:1,native_local_rejected:true,disk_unchanged:true});
   assert.deepEqual(row.final_disk,row.crashed_disk);assert.equal(row.recovered,null);assert.equal(row.retry,null);
  } else {
   assert.equal(row.recovered.order_revision,beforeRev+Number(committed));
   assert.deepEqual(row.recovered.inventory,committed?p.approved.inventory:p.before.inventory);
   assert.equal(row.retry.approval_calls,Number(!committed));assert.equal(row.retry.result.already_recorded,committed);
   assert.equal(row.repeat.approval_calls,0);assert.equal(row.repeat.result.already_recorded,true);
   assert.deepEqual(row.repeat.record,row.retry.record);assert.deepEqual(row.repeat.inventory,p.approved.inventory);
   assert.equal(revision(row.final_disk),beforeRev+1);assert.equal(row.final_disk.pending,null);
   assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  }
  if(row.phase==='before_prepare') {assert.equal(row.invalid.length,4);for(const r of row.invalid)assert(r.exit_code===1&&r.disk_unchanged);}
  else assert.deepEqual(row.invalid,[]);
  if(!privateProof)continue;
  const before=decode(row.before_disk);assert.deepEqual(before,source);
  const sourceTrade=before.get(p.trade_id),sourceOrder=before.get(p.order.event_id);
  const record={kind:'maker-unreleased-inventory-resolution-v1',order_id:p.order.event_id,trade_id:p.trade_id,
   take_id:p.take.event_id,agreement_id:p.accept.payload.agreement_id,accept_event_id:p.accept.event_id,
   swap_revision:String(row.before_disk.trades.find(r=>r.id===p.trade_id).revision),resolution:'UnreleasedAborted',
   abort_event_id:sourceTrade.local_abort_event_id};
  assert.deepEqual(deniedRecord,record);
  const next={...sourceOrder,inventory:p.approved.inventory,maker_inventory_resolutions:{[p.trade_id]:record}};
  for(const [disk,resolved] of [[row.denied_disk,false],[row.crashed_disk,committed],
    ...(row.recovered_disk?[[row.recovered_disk,committed]]:[]),[row.final_disk,row.phase!=='after_prepare']]) {
   const states=decode(disk);assert.equal(states.size,before.size);
   for(const [id,state] of states)assert.deepEqual(state,id===p.order.event_id&&resolved?next:before.get(id));
   assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  }
 }
 return count;
}
