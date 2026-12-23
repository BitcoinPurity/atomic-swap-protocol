import assert from 'node:assert/strict';
export function verifyArchiveEnvelopeHistory({warm,cold,expected,archive_unchanged,source_closed}){
 assert.equal(archive_unchanged,true);assert.equal(source_closed,true);
 assert.equal(warm.recovery_opens,0);assert(Number.isSafeInteger(cold.recovery_opens)&&cold.recovery_opens>=1);
 const {evaluated_at_utc:before,...original}=warm.report,{evaluated_at_utc:after,...reopened}=cold.report;
 assert(BigInt(after)>=BigInt(before));assert.deepEqual(reopened,original);
 for(const result of [warm,cold]){
  assert.equal(result.effects,0);assert.equal(result.signs,0);const r=result.report;
  assert.equal(r.format,'purity-local-wallet-recovery-archive-history-v1');assert.equal(r.archive_id,expected.archive_id);assert.equal(r.wallet_id,expected.wallet_id);
  for(const flag of ['archive_authenticated','root_authenticated','recovery_only'])assert.equal(r[flag],true);
  for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[flag],false);
  assert.deepEqual(r.sessions.map(s=>s.session_id).sort(),[...expected.session_ids].sort());assert.deepEqual(r.session_rows.map(s=>s.key).sort(),[...expected.session_rows].sort());assert.deepEqual(r.sdk_rows.map(s=>s.key).sort(),[...expected.sdk_rows].sort());
  assert.equal(new Set(r.session_rows.map(s=>s.key)).size,r.session_rows.length);assert.equal(new Set(r.sdk_rows.map(s=>s.key)).size,r.sdk_rows.length);
  for(const key of ['unreviewed_session_rows','orphan_session_rows','unreviewed_sdk_rows'])assert.deepEqual(r[key],[]);
  assert(r.session_rows.every(s=>s.status==='verified'));assert(r.sdk_rows.every(s=>s.status==='verified'));
  const selected=r.sessions.find(s=>s.session_id===expected.target_session_id);assert(selected);assert.equal(selected.role,expected.role);
  for(const kind of expected.required_families)assert(r.session_rows.some(s=>s.kind===kind&&s.session_id===expected.target_session_id));
  for(const [kind,count] of Object.entries(expected.record_counts??{}))assert.equal(r.session_rows.filter(s=>s.kind===kind&&s.session_id===expected.target_session_id).length,count);
  const publicReport=JSON.stringify(r);for(const key of ['seed_hex','secret_hex','identity_key_hex','encryption_key_hex','key_hex','signed_context_json','ledger_json','signed_tx_hex','request_json'])assert(!publicReport.includes('"'+key+'"'));
 }
}

export function verifyWholeArchiveHistory(proof){
 verifyArchiveEnvelopeHistory(proof);const {warm,cold,expected}=proof;
 for(const {report:r}of [warm,cold]){
  const selected=r.sessions.find(s=>s.session_id===expected.target_session_id);assert(selected);assert.equal(selected.role,expected.role);assert.equal(selected.sdk_status,'verified');
  const journal=r.sdk_rows.find(s=>s.key===selected.sdk_namespace);assert(journal);assert.equal(journal.kind,'swap');assert.equal(journal.session_id,expected.target_session_id);assert.equal(journal.funding_released,expected.funding_released);
  for(const control of expected.controls)assert.equal(selected.funds_history.controls[control.kind]?.status,control.status);
  for(const disclosure of expected.disclosures){const saved=selected.funds_history.disclosures.filter(s=>s.kind===disclosure.kind&&s.txid===disclosure.txid);assert.equal(saved.length,1);assert.equal(saved[0].status,'completed');assert.equal(saved[0].sdk_transaction_reference,true);}
 }
}
