import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const modes = ['exact_source', 'claim_flag', 'without_flag', 'without_revision', 'without_pending', 'without_markers'];
let imports = 0, refusals = 0, wrongKeys = 0;
const reports = [];
assert(process.argv.length > 2);
for (const path of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(path));
  const refund = report.reactivation === true;
  const probes = report.recovery_import_provenance;
  assert.equal(probes.length, refund ? 5 : 2);
  for (const [index, probe] of probes.entries()) {
    assert.equal(probe.wrong_key_rejected, true);
    assert.equal(probe.wrong_key_empty, true);
    assert.equal(probe.authenticated_import_exact, true);
    assert.equal(probe.authenticated_pending, 0);
    assert.equal(probe.source_preserved, true);
    assert(probe.approval_fields.includes(refund ? 'emergency_refunds' : 'emergency_first_redeem'));
    if (index > 0) assert(probe.approval_fields.includes('recovery_authorizations'));
    assert.deepEqual(probe.claims.map(claim => claim.mode), modes);
    for (const claim of probe.claims) {
      assert.equal(claim.rejected, true);
      assert.equal(claim.target_empty, true);
      assert.equal(claim.pending, 0);
      refusals++;
    }
    imports++;
    wrongKeys++;
  }
  if (refund) {
    assert.equal(report.peer_electrum_reconnected ?? report.other_chain_restarted, true);
    assert.deepEqual(report.phases.map(phase => phase.phase), ['unbroadcast', 'mempool', 'confirmed', 'confirmed_reimport']);
    for (const phase of report.phases) {
      assert.equal(phase.approved.result.status, 'authorized');
      assert.equal(phase.projected.recovery_only, false);
      assert.deepEqual(phase.projected.records, [report.record]);
    }
  } else {
    const authorization = report.full_authorization_after_peer_reconnect ?? report.full_authorization_after_other_node_restart;
    assert.equal(authorization.status, 'authorized');
    assert.equal(report.activated.recovery_only, false);
    assert.deepEqual(report.activated.record, report.candidate.record);
    assert.deepEqual(report.activated.queued, report.candidate.queued);
  }
  reports.push({path, leg: report.leg ?? 'Participant', reverse: report.reverse, probes: probes.length, assertions: 'passed'});
}
console.log(JSON.stringify({reports, authenticated_import_controls: imports,
  plaintext_restore_rejections: refusals, wrong_backup_key_rejections: wrongKeys}));
