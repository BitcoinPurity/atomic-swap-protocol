import assert from 'node:assert/strict';
import {verifyArchiveEnvelopeHistory} from './funded-archive-history-proof.mjs';
export function verifyWorkspaceArchiveHistory(proof){
 const {archive,warm,cold,source,workspace_source_closed}=proof;verifyArchiveEnvelopeHistory(archive);
 assert.equal(workspace_source_closed,true);assert.equal(source.current_sdk_matches_archive,true);assert.equal(source.base_archive_unchanged,true);
 assert.equal(warm.recovery_opens,0);assert(Number.isSafeInteger(cold.recovery_opens)&&cold.recovery_opens>=1);assert.equal(warm.opening_locks,0);assert(Number.isSafeInteger(cold.opening_locks)&&cold.opening_locks>=1);
 const original=archive.warm.report,withoutTime=({evaluated_at_utc,...body})=>body,normalized=r=>({...withoutTime(r),original_archive:withoutTime(r.original_archive)});
 assert.deepEqual(normalized(warm.report),normalized(cold.report));assert(BigInt(cold.report.evaluated_at_utc)>=BigInt(warm.report.evaluated_at_utc));
 for(const entry of [warm,cold]){
  assert.equal(entry.effects,0);assert.equal(entry.signs,0);assert.equal(entry.workspace_unchanged,true);const r=entry.report;
  assert.equal(r.format,'purity-wallet-recovery-workspace-history-v1');assert.equal(r.workspace_id,source.workspace_id);assert.equal(r.archive_id,original.archive_id);assert.equal(r.wallet_id,original.wallet_id);
  for(const flag of ['workspace_authenticated','root_authenticated','recovery_only'])assert.equal(r[flag],true);
  for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[flag],false);
  assert.equal(r.evaluated_at_utc,r.original_archive.evaluated_at_utc);assert.deepEqual(withoutTime(r.original_archive),withoutTime(original));
  assert.deepEqual(r.sdk_rows.map(x=>x.key).sort(),[...source.sdk_rows].sort());assert.deepEqual(r.recovery_rows.map(x=>x.key).sort(),[...source.recovery_rows].sort());assert.deepEqual(source.sdk_rows,[...archive.expected.sdk_rows].sort());assert.deepEqual(source.recovery_rows,[]);
  assert.equal(new Set(r.sdk_rows.map(x=>x.key)).size,r.sdk_rows.length);assert.deepEqual(r.unreviewed_sdk_rows,[]);assert.deepEqual(r.unreviewed_recovery_rows,[]);
  assert.deepEqual(r.sessions.map(x=>x.session_id).sort(),[...archive.expected.session_ids].sort());assert.equal(new Set(r.sessions.map(x=>x.session_id)).size,r.sessions.length);
  for(const selected of r.sessions){const before=original.sessions.find(x=>x.session_id===selected.session_id);assert(before);assert.equal(selected.role,before.role);assert.equal(selected.sdk_namespace,before.sdk_namespace);assert.equal(selected.sdk_status,before.sdk_status);assert.equal(selected.sidecar_status,before.sdk_status==='verified'?'verified':'not-applicable');}
  for(const row of r.sdk_rows){const before=original.sdk_rows.find(x=>x.key===row.key);assert(before);assert.equal(row.kind,before.kind);assert.equal(row.status,'verified');assert.equal(row.session_id,before.session_id);
   if(row.kind==='swap'){assert.equal(row.history_retained,true);assert.equal(row.registration_lineage_verified,false);assert.deepEqual(row.source_checkpoint,before.checkpoint);assert.deepEqual(row.checkpoint,before.checkpoint);for(const field of ['funding_released','secret_exposure_possible','settled','source_recovery_only','outbox_total','outbox_pending'])assert.equal(row[field],before[field]);}
  }
  assert.deepEqual(r.orders.map(x=>x.parent_session_id).sort(),original.orders.map(x=>x.parent_session_id).sort());
  for(const order of r.orders){const before=original.orders.find(x=>x.parent_session_id===order.parent_session_id);for(const field of ['order_id','projection_key','projection_status','order_revision','transport_attempts','unresolved_transport_attempts','control_pending','inventory_pending'])assert.equal(order[field],before[field]);}
  const text=JSON.stringify(r);for(const field of ['seed_hex','identity_key_hex','encryption_key_hex','secret_hex','key_hex','signed_context_json','ledger_json','signed_tx_hex','request_json','ciphertext'])assert(!text.includes('"'+field+'"'));
 }
}
