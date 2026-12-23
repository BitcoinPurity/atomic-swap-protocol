import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open,counts} from './verify_mixed_refund_history.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const codes={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const empty=hash([1,[],[]]);
export function validateImportEdge(row,trade,packageHash) {
 const {phase,crashed_disk:s}=row;
 assert(Object.hasOwn(codes,phase));assert.equal(row.faulted.exit_code,codes[phase]);
 assert.deepEqual(row.packet,{phase,trade_id:trade,package_sha256:packageHash});
 assert.match(trade,/^[0-9a-f]{64}$/);assert.match(packageHash,/^[0-9a-f]{64}$/);
 assert.equal(s.writer_epoch,1);assert.deepEqual(s.outbox,[]);
 const committed=['after_state_commit','after_finish'].includes(phase);
 assert.equal(s.trades.length,Number(committed));
 if(committed){assert.equal(s.trades[0].id,trade);assert.equal(s.trades[0].revision,1);assert.match(s.trades[0].sealed_digest,/^[0-9a-f]{64}$/);assert.notEqual(s.actual_digest,empty);}
 else assert.equal(s.actual_digest,empty);
 assert.equal(s.current_digest,phase==='after_finish'?s.actual_digest:empty);
 if(['after_prepare','after_state_commit'].includes(phase)) {
  assert.equal(s.pending.length,2);assert.equal(s.pending[0],empty);assert.match(s.pending[1],/^[0-9a-f]{64}$/);assert.notEqual(s.pending[1],empty);
  if(committed)assert.equal(s.pending[1],s.actual_digest);
 }else assert.equal(s.pending,null);
 return committed;
}
export function verifyImportCheckpoints(g,e,p,privateMode) {
 assert.equal(g.scope,'recovery-import-checkpoints-v1');assert.equal(g.label,e.label);
 assert.equal(g.package_sha256,e.package_sha256);assert.deepEqual(g.source_before,e.exported_disk);assert.deepEqual(g.source_after,g.source_before);
 assert.deepEqual([g.actual_checkpoint_exits,g.ordinary_inspect_reopens,g.same_config_import_refusals,g.fresh_target_imports,g.children_reaped],[4,8,4,4,24]);
 assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(codes));
 const trade=p.accept.payload.trade_id,expected=privateMode?open(e.imported_disk,p):null;
 const decode=s=>open({...s,pending:null,current_digest:s.actual_digest},p);
 for(const row of g.rows) {
  const committed=validateImportEdge(row,trade,e.package_sha256),c=row.crashed_disk;
  assert.deepEqual(row.faulted.records,[{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}}]);assert.equal(row.faulted.stderr,'');
  for(const child of [row.default_refusal,row.faulted,row.repeated,...row.reopens.map(r=>r.episode),row.fresh_retry])assert.equal(child.children_reaped,true);
  for(const [child,stage] of [[row.default_refusal,'configuration'],[row.repeated,'files_and_keys']]) {
   assert.equal(child.exit_code,1);assert.deepEqual(child.records,[]);assert(child.stderr.includes(`stage=${stage}`));
  }
  assert.equal(row.reopens.length,2);
  for(const [i,r] of row.reopens.entries()) {
   if(row.phase==='after_prepare') {
    assert.equal(r.episode.exit_code,1);assert(r.episode.stderr.includes('stage=guarded_writer'));assert.deepEqual(r.disk,c);
   }else {
    assert.equal(r.disk.writer_epoch,2+i);assert.equal(r.disk.pending,null);assert.equal(r.disk.actual_digest,r.disk.current_digest);
    assert.deepEqual(r.disk.trades,c.trades);assert.deepEqual(r.disk.outbox,[]);
    if(committed) {
     assert.equal(r.episode.exit_code,0);const summary=r.episode.records[0];assert.equal(r.episode.records.length,1);
     assert.equal(summary.status,'inspected');assert.equal(summary.trade_id,trade);assert.equal(summary.revision,1);
     assert.equal(summary.recovery_only,true);assert.equal(summary.pending_count,0);assert.equal(summary.restored_revision,e.exported.revision);
     assert.equal(summary.authorization_count,e.imported.authorization_count);
     if(privateMode)assert.deepEqual(open(r.disk,p),expected);
    }else {assert.equal(r.episode.exit_code,1);assert.deepEqual(r.episode.records,[]);assert(r.episode.stderr.includes('stage=inspection'));}
   }
  }
  const fresh=row.fresh_retry;assert.equal(fresh.exit_code,0);assert.equal(fresh.records.length,1);assert.deepEqual(fresh.records[0],e.imported);
  assert.equal(row.fresh_disk.writer_epoch,1);assert.equal(row.fresh_disk.pending,null);assert.equal(row.fresh_disk.actual_digest,row.fresh_disk.current_digest);
  assert.equal(row.fresh_disk.trades.length,1);assert.deepEqual(row.fresh_disk.outbox,[]);
  if(privateMode) {
   if(committed)assert.deepEqual(decode(c),expected);
   else {assert.deepEqual(c.sealed_rows,[1,[],[]]);for(const r of row.reopens){assert.deepEqual(r.disk.sealed_rows,[r.disk.writer_epoch,[],[]]);assert.equal(hash(r.disk.sealed_rows),r.disk.actual_digest);}}
   assert.deepEqual(open(row.fresh_disk,p),expected);
  }
  counts.import_checkpoint_exits=(counts.import_checkpoint_exits??0)+1;
 }
}
