import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open,counts} from './verify_mixed_refund_history.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const codes={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
export function validateWriterTakeoverEdge(row,trade) {
 const b=row.copied_disk,c=row.crashed_disk,next=row.expected_next_digest,phase=row.phase;
 assert(Object.hasOwn(codes,phase));assert.equal(row.faulted.exit_code,codes[phase]);
 assert.deepEqual(row.packet,{phase,trade_id:trade,checkpoint_digest:b.current_digest});
 assert.match(trade,/^[0-9a-f]{64}$/);assert.match(next,/^[0-9a-f]{64}$/);
 assert.equal(b.pending,null);assert.equal(b.current_digest,b.actual_digest);assert.notEqual(next,b.current_digest);
 const committed=['after_state_commit','after_finish'].includes(phase);
 assert.equal(c.writer_epoch,b.writer_epoch+Number(committed));assert.deepEqual(c.trades,b.trades);assert.deepEqual(c.outbox,b.outbox);
 assert.equal(c.actual_digest,committed?next:b.actual_digest);assert.equal(c.current_digest,phase==='after_finish'?next:b.current_digest);
 assert.deepEqual(c.pending,['after_prepare','after_state_commit'].includes(phase)?[b.current_digest,next]:null);
 return committed;
}
export function verifyWriterTakeoverCheckpoints(g,e,p,privateMode) {
 assert.equal(g.scope,'recovery-writer-checkpoints-v1');assert.equal(g.label,e.label);
 assert.equal(g.package_sha256,e.package_sha256);assert.deepEqual(g.source_before,e.imported_disk);assert.deepEqual(g.source_after,g.source_before);
 assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(codes));
 assert.deepEqual([g.actual_writer_exits,g.ordinary_inspect_reopens,g.stale_binding_refusals,g.default_field_refusals,g.children_reaped],[4,8,4,4,20]);
 const trade=p.accept.payload.trade_id,expected=privateMode?open(e.imported_disk,p):null;
 for(const row of g.rows) {
  assert.deepEqual(row.copied_disk,g.source_before);
  const committed=validateWriterTakeoverEdge(row,trade),b=row.copied_disk;
  assert.equal(row.faulted.stderr,'');assert.deepEqual(row.faulted.records,[{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}}]);
  const rejected=row.default_refusal;assert.equal(rejected.exit_code,1);assert.deepEqual(rejected.records,[]);assert(rejected.stderr.includes('stage=configuration'));
  assert.deepEqual(row.after_default_disk,b);
  assert.equal(row.reopens.length,2);
  if(privateMode) {
   const [epoch,rows,actions]=b.sealed_rows;assert.equal(row.expected_next_digest,hash([epoch+1,rows,actions]));
   const c=row.crashed_disk;assert.deepEqual(c.sealed_rows,[epoch+Number(committed),rows,actions]);
   assert.deepEqual(open({...c,pending:null,current_digest:c.actual_digest},p),expected);
  }
  for(const [i,r] of row.reopens.entries()) {
   assert.equal(r.episode.exit_code,0);assert.equal(r.episode.stderr,'');assert.deepEqual(r.episode.records,[{...e.imported,status:'inspected'}]);
   assert.equal(r.disk.writer_epoch,b.writer_epoch+Number(committed)+1+i);assert.equal(r.disk.pending,null);assert.equal(r.disk.actual_digest,r.disk.current_digest);
   assert.deepEqual(r.disk.trades,b.trades);assert.deepEqual(r.disk.outbox,b.outbox);
   if(privateMode){assert.deepEqual(r.disk.sealed_rows,[r.disk.writer_epoch,b.sealed_rows[1],b.sealed_rows[2]]);assert.deepEqual(open(r.disk,p),expected);}
  }
  assert.equal(row.stale.exit_code,1);assert.deepEqual(row.stale.records,[]);assert(row.stale.stderr.includes('stage=guarded_writer'));
  assert.deepEqual(row.stale_disk,row.reopens.at(-1).disk);
  for(const child of [rejected,row.faulted,row.stale,...row.reopens.map(r=>r.episode)])assert.equal(child.children_reaped,true);
  counts.writer_takeover_exits=(counts.writer_takeover_exits??0)+1;
 }
}
