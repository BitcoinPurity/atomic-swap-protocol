import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open,counts} from './verify_mixed_refund_history.mjs';
import {validateWriterTakeoverEdge} from './verify_recovery_writer_checkpoint.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const phases=['before_prepare','after_prepare','after_state_commit','after_finish'];
export function validateWriterRaceBoundary(row,trade) {
 const b=row.copied_disk,c=row.paused_disk,phase=row.phase;
 const committed=validateWriterTakeoverEdge({...row,packet:{phase,trade_id:trade,checkpoint_digest:row.packet.checkpoint_digest},
  crashed_disk:c,faulted:row.first},trade);
 assert.deepEqual(row.packet,{operation:'writer_takeover',phase,trade_id:trade,checkpoint_digest:b.current_digest,fault_id:row.packet.fault_id});
 assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);assert.deepEqual(row.continuation,row.packet);
 assert.deepEqual(row.probe,{trade_id:trade,checkpoint_digest:c.current_digest,pending_checkpoint:c.pending});
 assert(Number.isSafeInteger(row.first_pid)&&row.first_pid>0);assert(Number.isSafeInteger(row.second_pid)&&row.second_pid>0);
 assert.notEqual(row.first_pid,row.second_pid);assert.equal(row.first_alive_at_probe,true);
 assert.equal(typeof row.second_alive_at_probe,'boolean');
 assert.equal(row.second_completed_before_release,phase==='after_finish');
 assert(Number.isSafeInteger(row.held_ms)&&row.held_ms>=0&&row.held_ms<20000);
 if(phase!=='after_finish'){assert.equal(row.second_alive_at_probe,true);assert(row.held_ms>=150);assert.deepEqual(row.held_disk,c);}
 else assert.deepEqual(row.held_disk,row.observer_disk);
 const o=row.observer_disk;
 assert.equal(o.writer_epoch,b.writer_epoch+Number(committed)+1);assert.equal(o.pending,null);assert.equal(o.current_digest,o.actual_digest);
 assert.notEqual(o.actual_digest,b.actual_digest);
 if(committed)assert.notEqual(o.actual_digest,row.expected_next_digest);else assert.equal(o.actual_digest,row.expected_next_digest);
 assert.deepEqual(o.trades,b.trades);assert.deepEqual(o.outbox,b.outbox);
 return committed;
}
export function verifyConcurrentWriterTakeovers(g,e,p,privateMode) {
 assert.equal(g.scope,'recovery-writer-races-v1');assert.equal(g.label,e.label);assert.equal(g.package_sha256,e.package_sha256);
 assert.deepEqual(g.source_before,e.imported_disk);assert.deepEqual(g.source_after,g.source_before);
 assert.deepEqual(g.rows.map(r=>r.phase),phases);
 assert.deepEqual([g.actual_writer_exits,g.competing_writer_successes,g.ordinary_inspect_reopens,g.default_field_refusals,
  g.reused_control_refusals,g.stale_probe_refusals,g.children_reaped],[4,4,4,8,4,4,28]);
 const trade=p.accept.payload.trade_id,summary={...e.imported,status:'inspected'},expected=privateMode?open(e.imported_disk,p):null;
 for(const row of g.rows) {
  assert.equal(row.packet.fault_id,createHash('sha256').update(`${g.label}/${row.phase}/writer-race-v1`).digest('hex'));
  assert.deepEqual(row.copied_disk,g.source_before);const committed=validateWriterRaceBoundary(row,trade),b=row.copied_disk;
  assert.equal(row.first.stderr,'');assert.deepEqual(row.first.records,[{fixture_writer_pause:row.packet},{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}}]);
  assert.equal(row.second.exit_code,0);assert.equal(row.second.stderr,'');assert.deepEqual(row.second.records,[{fixture_writer_open_ready:row.probe},summary]);
  assert.equal(row.reopened.exit_code,0);assert.equal(row.reopened.stderr,'');assert.deepEqual(row.reopened.records,[summary]);
  for(const [result,stage] of [[row.default_refusal,'configuration'],[row.default_probe_refusal,'configuration'],[row.reuse_refusal,'files_and_keys'],[row.stale_probe_refusal,'guarded_writer']]) {
   assert.equal(result.exit_code,1);assert.deepEqual(result.records,[]);assert(result.stderr.includes(`stage=${stage}`));
  }
  const f=row.final_disk;assert.equal(f.writer_epoch,b.writer_epoch+Number(committed)+2);
  assert.equal(f.pending,null);assert.equal(f.actual_digest,f.current_digest);assert.deepEqual(f.trades,b.trades);assert.deepEqual(f.outbox,b.outbox);
  assert.deepEqual(row.after_refusals_disk,f);
  if(privateMode) {
   const [epoch,trades,actions]=b.sealed_rows;assert.equal(row.expected_next_digest,hash([epoch+1,trades,actions]));
   for(const disk of [row.paused_disk,row.held_disk,row.observer_disk,f,row.after_refusals_disk]) {
    assert.deepEqual(disk.sealed_rows,[disk.writer_epoch,trades,actions]);
    assert.deepEqual(open({...disk,pending:null,current_digest:disk.actual_digest},p),expected);
   }
  }
  for(const child of [row.first,row.second,row.reopened,row.default_refusal,row.default_probe_refusal,row.reuse_refusal,row.stale_probe_refusal])assert.equal(child.children_reaped,true);
  counts.concurrent_writer_takeovers=(counts.concurrent_writer_takeovers??0)+1;
 }
}
