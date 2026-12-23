import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open,counts} from './verify_mixed_refund_history.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const emptyFileHash=createHash('sha256').update('').digest('hex');
const phases=['before_checkpoint_open','after_checkpoint_file_create','after_checkpoint_open','after_journal_file_create','before_initial_cas','after_initial_cas','after_guard_create'];
const emptyFile={kind:'empty_file',mode:384,size:0,sha256:emptyFileHash};
export function validateInitializationEdge(row,trade,packageHash) {
 const i=phases.indexOf(row.phase),s=row.crashed_disk;assert(i>=0);
 assert.equal(row.faulted.exit_code,101+i);assert.deepEqual(row.packet,{phase:row.phase,trade_id:trade,package_sha256:packageHash});
 assert.match(trade,/^[0-9a-f]{64}$/);assert.match(packageHash,/^[0-9a-f]{64}$/);
 assert.deepEqual(Object.keys(s).sort(),['checkpoint_path','journal_path']);
 if(i<3)assert.equal(s.journal_path,null);
 else if(i===3)assert.deepEqual(s.journal_path,emptyFile);
 else {
  const j=s.journal_path;assert.equal(j.kind,'journal');assert.equal(j.mode,384);assert.equal(j.epoch,1);
  assert.equal(j.guard,'external-checkpoint-v1');assert.equal(j.trades,0);assert.equal(j.outbox,0);assert.match(j.key_check_sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(j.tables,['journal_guard','journal_meta','outbox','trades','writer_fence']);
 }
 if(i===0)assert.equal(s.checkpoint_path,null);
 else if(i===1)assert.deepEqual(s.checkpoint_path,emptyFile);
 else {
  const c=s.checkpoint_path;assert.equal(c.kind,'checkpoint');assert.equal(c.mode,384);assert.equal(c.pending,null);
  assert.deepEqual(c.tables,['checkpoint','takeover_pending']);assert.equal(c.current,i>=5?hash([1,[],[]]):null);
 }
 return i>=5;
}
export function verifyInitializationCheckpoints(g,e,p,privateMode) {
 assert.equal(g.scope,'recovery-initialization-checkpoints-v1');assert.equal(g.label,e.label);assert.equal(g.umask,'022');
 assert.equal(g.package_sha256,e.package_sha256);assert.deepEqual(g.source_before,e.exported_disk);assert.deepEqual(g.source_after,g.source_before);
 assert.deepEqual([g.actual_initialization_exits,g.ordinary_inspect_reopens,g.same_target_import_refusals,g.same_target_import_successes,g.fresh_target_imports,g.children_reaped],[7,14,6,1,7,42]);
 assert.deepEqual(g.rows.map(r=>r.phase),phases);
 const trade=p.accept.payload.trade_id,expected=privateMode?open(e.imported_disk,p):null;
 const inspectStages=['files_and_keys','files_and_keys','files_and_keys','guarded_writer','guarded_writer','inspection','inspection'];
 for(const [i,row] of g.rows.entries()) {
  const guarded=validateInitializationEdge(row,trade,e.package_sha256),c=row.crashed_disk;
  assert.equal(row.faulted.stderr,'');assert.deepEqual(row.faulted.records,[{fixture_initialization_exit:{phase:row.phase,ordinal:1}}]);
  const rejected=row.default_refusal;assert.equal(rejected.exit_code,1);assert.deepEqual(rejected.records,[]);assert(rejected.stderr.includes('stage=configuration'));
  for(const child of [rejected,row.faulted,row.same_target_retry,...row.reopens.map(r=>r.episode),row.fresh_retry])assert.equal(child.children_reaped,true);
  assert.equal(row.reopens.length,2);
  for(const [n,r] of row.reopens.entries()) {
   assert.equal(r.episode.exit_code,1);assert.deepEqual(r.episode.records,[]);assert(r.episode.stderr.includes(`stage=${inspectStages[i]}`));
   if(!guarded)assert.deepEqual(r.disk,c);
   else {
    assert.deepEqual(r.disk.journal_path,{...c.journal_path,epoch:2+n});
    assert.deepEqual(r.disk.checkpoint_path,{...c.checkpoint_path,current:hash([2+n,[],[]])});
   }
  }
  const retry=row.same_target_retry;
  if(i===0) {
   assert.equal(retry.exit_code,0);assert.deepEqual(retry.records,[e.imported]);assert.equal(retry.stderr,'');
   assert.equal(row.retry_disk.writer_epoch,1);assert.equal(row.retry_disk.pending,null);assert.deepEqual(row.retry_disk.outbox,[]);
   if(privateMode)assert.deepEqual(open(row.retry_disk,p),expected);
  }else {assert.equal(retry.exit_code,1);assert.deepEqual(retry.records,[]);assert(retry.stderr.includes('stage=files_and_keys'));assert.deepEqual(row.retry_disk,row.reopens.at(-1).disk);}
  assert.equal(row.fresh_retry.exit_code,0);assert.deepEqual(row.fresh_retry.records,[e.imported]);assert.equal(row.fresh_retry.stderr,'');
  assert.equal(row.fresh_disk.writer_epoch,1);assert.equal(row.fresh_disk.pending,null);assert.equal(row.fresh_disk.actual_digest,row.fresh_disk.current_digest);
  assert.equal(row.fresh_disk.trades.length,1);assert.deepEqual(row.fresh_disk.outbox,[]);
  if(privateMode)assert.deepEqual(open(row.fresh_disk,p),expected);
  counts.initialization_exits=(counts.initialization_exits??0)+1;
 }
}
