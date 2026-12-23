import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {open,counts} from './verify_mixed_refund_history.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const codes={after_temp_create:91,after_write:92,after_file_sync:93,after_publish:94,after_directory_sync:95};
export function validateExportBoundary(r,trade) {
 const b=r.copied_disk,c=r.crashed_disk;assert(Object.hasOwn(codes,r.phase));
 assert.deepEqual(r.packet,{phase:r.phase,trade_id:trade,checkpoint_digest:b.current_digest});
 assert.match(trade,/^[0-9a-f]{64}$/);assert.equal(b.pending,null);assert.equal(b.current_digest,b.actual_digest);
 assert.equal(r.faulted.exit_code,codes[r.phase]);assert.equal(r.faulted.stderr,'');assert.equal(r.faulted.children_reaped,true);
 assert.deepEqual(r.faulted.records,[{fixture_export_exit:{phase:r.phase}}]);
 assert.equal(c.writer_epoch,b.writer_epoch+1);assert.equal(c.pending,null);assert.equal(c.current_digest,c.actual_digest);
 assert.deepEqual(c.trades,b.trades);assert.deepEqual(c.outbox,b.outbox);
 const published=['after_publish','after_directory_sync'].includes(r.phase),empty=r.phase==='after_temp_create';
 assert.equal(r.published,published);assert(r.files.length>=1&&r.files.length<=2);
 assert.equal(r.files.filter(f=>f.name==='package.json').length,Number(published));
 for(const f of r.files) {
  assert(f.name==='package.json'||/^\.purity-recovery-[a-zA-Z0-9_-]+$/.test(f.name));
  assert.equal(f.mode,384);assert.match(f.sha256,/^[0-9a-f]{64}$/);assert(Number.isSafeInteger(f.size));
  if(empty){assert.equal(f.size,0);assert.equal(f.sha256,hash(Buffer.alloc(0)));assert(!Object.hasOwn(f,'private_package'));}
  else assert(f.size>0&&f.size<=8*1024*1024+4096);
 }
 if(published)for(const f of r.files)assert.equal(f.sha256,r.files[0].sha256);
 return published;
}
export function verifyExportBoundaries(g,e,p,privateMode) {
 assert.equal(g.scope,'recovery-export-boundaries-v1');assert.equal(g.label,e.label);
 assert.deepEqual(g.source_before,e.exported_disk);assert.deepEqual(g.source_after,g.source_before);
 assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(codes));
 assert.deepEqual([g.actual_export_exits,g.default_field_refusals,g.fresh_imports,g.children_reaped],[5,5,5,20]);
 const trade=p.accept.payload.trade_id,source=privateMode?open(e.exported_disk,p):null;
 const decode=f=>{
  const pack=f.private_package,raw=Buffer.from(canonicalize(pack)+'\n');
  assert.deepEqual(Object.keys(pack).sort(),['ciphertext','trade_id','version']);assert.equal(pack.trade_id,trade);assert.equal(pack.version,'1');
  assert.equal(f.sha256,hash(raw));assert.equal(f.size,raw.length);counts.package_decrypts++;
  return JSON.parse(decryptXChaCha(Buffer.alloc(32,59),Buffer.from(JSON.stringify(['purity-recovery-1',trade])),Buffer.from(pack.ciphertext,'hex')));
 };
 let expectedBody;
 if(privateMode)expectedBody=decode({private_package:e.private_package,sha256:e.package_sha256,size:Buffer.byteLength(canonicalize(e.private_package)+'\n')});
 for(const r of g.rows) {
  assert.deepEqual(r.copied_disk,g.source_before);const published=validateExportBoundary(r,trade);
  assert.deepEqual(r.after_default_disk,r.copied_disk);assert.equal(r.default_refusal.exit_code,1);assert.deepEqual(r.default_refusal.records,[]);
  assert(r.default_refusal.stderr.includes('stage=configuration'));
  assert.equal(r.retry.exit_code,published?1:0);
  if(published){assert.deepEqual(r.retry.records,[]);assert(r.retry.stderr.includes('stage=files_and_keys'));
   assert.deepEqual(r.final,r.files.find(f=>f.name==='package.json'));}
  else {assert.equal(r.retry.stderr,'');assert.deepEqual(r.retry.records,[e.exported]);}
  assert.equal(r.retried_disk.writer_epoch,r.crashed_disk.writer_epoch+Number(!published));
  assert.equal(r.retried_disk.pending,null);assert.equal(r.retried_disk.actual_digest,r.retried_disk.current_digest);
  assert.deepEqual(r.retried_disk.trades,r.copied_disk.trades);assert.deepEqual(r.retried_disk.outbox,r.copied_disk.outbox);
  assert.equal(r.final.name,'package.json');assert.equal(r.final.mode,384);assert(Number.isSafeInteger(r.final.size)&&r.final.size>0&&r.final.size<=8*1024*1024+4096);assert.match(r.final.sha256,/^[0-9a-f]{64}$/);
  assert.equal(r.imported.exit_code,0);assert.equal(r.imported.stderr,'');assert.deepEqual(r.imported.records,[e.imported]);
  assert.equal(r.imported_disk.pending,null);assert.deepEqual(r.imported_disk.outbox,[]);
  for(const child of [r.default_refusal,r.faulted,r.retry,r.imported])assert.equal(child.children_reaped,true);
  if(privateMode) {
   assert.deepEqual(open(r.copied_disk,p),source);assert.deepEqual(open(r.crashed_disk,p),source);assert.deepEqual(open(r.retried_disk,p),source);
   for(const f of r.files)if(f.size)assert.deepEqual(decode(f),expectedBody);
   assert.deepEqual(decode(r.final),expectedBody);
   const imported=open(r.imported_disk,p);assert.deepEqual(imported.actions,[]);
   assert.deepEqual(imported.state,{...source.state,recovery_only:true,restored_revision:source.revision,recovery_pending_actions:expectedBody.pending});
  }
  counts.export_publication_exits=(counts.export_publication_exits??0)+1;
 }
}
