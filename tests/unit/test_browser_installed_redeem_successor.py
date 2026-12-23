import contextlib
import copy
import io
import importlib.util
import json
import unittest
from pathlib import Path


class InstalledRedeemSuccessorEvidence(unittest.TestCase):
    verifier_path = Path(__file__).parents[1] / 'regtest/browser_wallet_installed_redeem_successor.py'

    def verify(self, evidence, originals):
        spec = importlib.util.spec_from_file_location('installed_redeem_successor', self.verifier_path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.verify_installed_redeem_successors(evidence, originals)

    def fixture(self, first_chain='bitcoin'):
        evidence, originals = [], []
        second_chain = 'purity' if first_chain == 'bitcoin' else 'bitcoin'
        for i, role in enumerate(['Initiator', 'Participant']):
            original = {k: f'{i * 30 + n:064x}' for n, k in enumerate([
                'source_id', 'archive_id', 'wallet_id', 'installation_id', 'session_id',
                'candidate_context', 'txid', 'wtxid', 'knowledge_source_txid',
                'knowledge_source_wtxid', 'knowledge_source_block_hash'], 1)}
            original.update(role=role, leg='second' if i == 0 else 'first',
                            chain=second_chain if i == 0 else first_chain, fee_sat='1000',
                            known_secret_hash='aa' * 32)
            row = dict(original, format='purity-installed-redeem-successor-evidence-v1',
                       successor_id=f'{i * 30 + 20:064x}', recovery_rows=8, sdk_rows=2,
                       network_calls=0, exposed_funds_sign_calls=0, migration_approvals=1,
                       installation_approvals=1)
            row.update({k: True for k in [
                'source_packet_exact', 'recovery_rows_exact', 'sdk_rows_exact',
                'prior_packet_exact', 'fresh_context', 'sdk_target_empty',
                'successor_packet_exact', 'migration_completed', 'installation_completed',
                'original_history_exact', 'cold_history_exact', 'migrated_sdk_unchanged',
                'cold_sdk_unchanged', 'ordinary_wallet_blocked', 'recovery_only']})
            row.update({k: False for k in ['funds_authorized', 'signing_authorized',
                                         'broadcast_authorized', 'secret_exposure_authorized',
                                         'inventory_release_authorized', 'receipt_authorized',
                                         'source_latestness_verified', 'recovery_reactivated']})
            evidence.append(row)
            originals.append(original)
        return evidence, originals

    def test_complete_evidence_matches_original_by_identity_not_row_order(self):
        evidence, originals = self.fixture()
        self.verify(evidence, originals)
        self.verify(list(reversed(evidence)), originals)

    def test_either_chain_order_preserves_generic_roles(self):
        evidence, originals = self.fixture('purity')
        self.verify(evidence, list(reversed(originals)))

    def test_every_field_is_required_and_private_or_future_fields_are_rejected(self):
        evidence, originals = self.fixture()
        for key in evidence[0]:
            with self.subTest(missing=key):
                changed = copy.deepcopy(evidence)
                del changed[0][key]
                with self.assertRaises(ValueError):
                    self.verify(changed, originals)
        for key in ['secret_hex', 'raw_hex', 'signature_hex', 'future']:
            with self.subTest(extra=key), self.assertRaises(ValueError):
                self.verify([dict(evidence[0], **{key: '00' * 32}), evidence[1]], originals)

    def test_source_spend_and_public_knowledge_commitments_are_exact(self):
        evidence, originals = self.fixture()
        for key in originals[0]:
            with self.subTest(key=key):
                changed = copy.deepcopy(evidence)
                changed[0][key] = ('ff' * 32 if len(str(originals[0][key])) == 64
                                   else 'invalid')
                with self.assertRaises(ValueError):
                    self.verify(changed, originals)

    def test_restore_checks_and_zero_authority_are_strict_booleans(self):
        evidence, originals = self.fixture()
        for key, value in evidence[0].items():
            if type(value) is not bool:
                continue
            for replacement in [not value, int(value), None]:
                with self.subTest(key=key, replacement=replacement):
                    changed = copy.deepcopy(evidence)
                    changed[0][key] = replacement
                    with self.assertRaises(ValueError):
                        self.verify(changed, originals)

    def test_action_counters_and_row_counts_are_exact_safe_integers(self):
        evidence, originals = self.fixture()
        for key, value in evidence[0].items():
            if type(value) is not int:
                continue
            values = [True, -1, 0, 9007199254740992] if key in ['recovery_rows', 'sdk_rows'] else [True, -1, value + 1]
            for replacement in values:
                with self.subTest(key=key, replacement=replacement):
                    changed = copy.deepcopy(evidence)
                    changed[0][key] = replacement
                    with self.assertRaises(ValueError):
                        self.verify(changed, originals)

    def test_originals_do_not_allow_impossible_role_chain_leg_or_secret_pairs(self):
        evidence, originals = self.fixture()
        for key, value in [('role', 'Participant'), ('leg', 'first'),
                           ('chain', originals[1]['chain']), ('known_secret_hash', 'bb' * 32)]:
            with self.subTest(key=key):
                changed, source = copy.deepcopy(evidence), copy.deepcopy(originals)
                changed[0][key] = source[0][key] = value
                with self.assertRaises(ValueError):
                    self.verify(changed, source)
        for value in ['-1', '01000', '1.0', str(2**64), 1000, True]:
            with self.subTest(fee=value):
                changed, source = copy.deepcopy(evidence), copy.deepcopy(originals)
                changed[0]['fee_sat'] = source[0]['fee_sat'] = value
                with self.assertRaises(ValueError):
                    self.verify(changed, source)

    def test_missing_duplicate_reused_sources_and_successor_ids_are_rejected(self):
        evidence, originals = self.fixture()
        for changed in [None, [], evidence[:1], [evidence[0], evidence[0]],
                        [dict(evidence[0], successor_id=evidence[0]['source_id']), evidence[1]],
                        [dict(evidence[0], successor_id=evidence[1]['source_id']), evidence[1]],
                        [dict(evidence[0], successor_id=evidence[1]['successor_id']), evidence[1]]]:
            with self.assertRaises(ValueError):
                self.verify(changed, originals)
        for source in [None, [], originals[:1], [originals[0], originals[0]]]:
            with self.assertRaises(ValueError):
                self.verify(evidence, source)
        for key in ['source_id', 'wallet_id', 'session_id', 'installation_id']:
            changed, source = copy.deepcopy(evidence), copy.deepcopy(originals)
            changed[1][key] = source[1][key] = source[0][key]
            with self.subTest(reused=key), self.assertRaises(ValueError):
                self.verify(changed, source)

    def test_default_checks_run_redeem_successor_oracle(self):
        package = json.loads((Path(__file__).parents[2] / 'package.json').read_text())
        self.assertIn('test:recovery-fixtures', package['scripts']['check'])
        self.assertIn('test_browser_installed_redeem_successor.py', package['scripts']['test:recovery-fixtures'])

    def parse_driver(self, arguments):
        path = Path(__file__).parents[1] / 'regtest/browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('redeem_successor_driver', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.parse_args(['--bitcoin', '/unused/btc', '--purity', '/unused/pur',
                                  '--directory', '/unused/successor', '--side', 'SELL',
                                  '--initiator', 'maker', *arguments])

    def test_core_successor_mode_is_explicit_and_disabled_for_original_compatibility(self):
        self.assertFalse(self.parse_driver(['--installed-redeem']).installed_redeem_successor)

    def test_core_successor_mode_accepts_only_existing_installed_redeem_path(self):
        args = self.parse_driver(['--installed-redeem', '--installed-redeem-successor'])
        self.assertTrue(args.installed_redeem and args.installed_redeem_successor)

    def test_core_successor_mode_rejects_unrelated_paths_before_node_access(self):
        for arguments in [[], ['--refund'], ['--archive-redeem']]:
            with self.subTest(arguments=arguments):
                error = io.StringIO()
                with contextlib.redirect_stderr(error), self.assertRaises(SystemExit) as raised:
                    self.parse_driver([*arguments, '--installed-redeem-successor'])
                self.assertEqual(raised.exception.code, 2)
                self.assertIn('--installed-redeem-successor requires --installed-redeem', error.getvalue())
