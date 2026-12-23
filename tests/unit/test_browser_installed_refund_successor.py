import copy
import importlib.util
import unittest
from pathlib import Path


class InstalledRefundSuccessorEvidence(unittest.TestCase):
    def verify(self, evidence, originals):
        path = Path(__file__).parents[1] / 'regtest/browser_wallet_installed_refund_successor.py'
        spec = importlib.util.spec_from_file_location('installed_refund_successor', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.verify_installed_refund_successors(evidence, originals)

    def fixture(self):
        evidence, originals = [], []
        for i, role in enumerate(['Initiator', 'Participant']):
            original = {k: f'{i * 20 + n:064x}' for n, k in enumerate([
                'source_id', 'archive_id', 'wallet_id', 'session_id',
                'candidate_context', 'txid', 'wtxid'], 1)}
            original.update(role=role, chain=['bitcoin', 'purity'][i], fee_sat=str(1000 + i))
            row = dict(original, format='purity-installed-refund-successor-evidence-v1',
                       successor_id=f'{i * 20 + 10:064x}', recovery_rows=8, sdk_rows=2,
                       network_calls=0, exposed_funds_sign_calls=0, migration_approvals=1,
                       installation_approvals=1)
            row.update({k: True for k in [
                'source_packet_exact', 'recovery_rows_exact', 'sdk_rows_exact',
                'prior_packet_exact', 'fresh_context', 'sdk_target_empty',
                'successor_packet_exact', 'migration_completed', 'installation_completed',
                'original_history_exact', 'cold_history_exact', 'migrated_sdk_unchanged',
                'cold_sdk_unchanged', 'ordinary_wallet_blocked', 'recovery_only']})
            row.update({k: False for k in ['funds_authorized', 'signing_authorized',
                                         'broadcast_authorized', 'recovery_reactivated']})
            evidence.append(row)
            originals.append(original)
        return evidence, originals

    def test_complete_two_party_evidence_is_bound_by_identity_not_row_order(self):
        evidence, originals = self.fixture()
        self.verify(evidence, originals)
        self.verify(list(reversed(evidence)), originals)

    def test_missing_checks_or_changed_transaction_and_source_are_rejected(self):
        evidence, originals = self.fixture()
        for key in evidence[0]:
            with self.subTest(missing=key):
                changed = copy.deepcopy(evidence)
                del changed[0][key]
                with self.assertRaises(ValueError):
                    self.verify(changed, originals)
        for key in originals[0]:
            with self.subTest(changed=key):
                changed = copy.deepcopy(evidence)
                changed[0][key] = originals[1][key]
                with self.assertRaises(ValueError):
                    self.verify(changed, originals)

    def test_restore_checks_counters_and_authority_are_exact(self):
        evidence, originals = self.fixture()
        for key, value in evidence[0].items():
            if type(value) is bool:
                replacements = [not value, int(value)]
            elif type(value) is int:
                replacements = [True, -1, value + 1] if key not in ['recovery_rows', 'sdk_rows'] else [True, 0, -1]
            else:
                continue
            for replacement in replacements:
                with self.subTest(key=key, value=replacement):
                    changed = copy.deepcopy(evidence)
                    changed[0][key] = replacement
                    with self.assertRaises(ValueError):
                        self.verify(changed, originals)

    def test_missing_duplicate_or_private_evidence_is_rejected(self):
        evidence, originals = self.fixture()
        for changed in [None, [], evidence[:1], [evidence[0], evidence[0]],
                        [dict(evidence[0], secret_hex='00' * 32), evidence[1]],
                        [dict(evidence[0], successor_id=evidence[0]['source_id']), evidence[1]]]:
            with self.assertRaises(ValueError):
                self.verify(changed, originals)

    def test_successor_ids_are_distinct_from_each_other_and_both_sources(self):
        evidence, originals = self.fixture()
        for reused in [evidence[1]['successor_id'], originals[1]['source_id']]:
            with self.subTest(reused=reused), self.assertRaises(ValueError):
                self.verify([dict(evidence[0], successor_id=reused), evidence[1]], originals)
