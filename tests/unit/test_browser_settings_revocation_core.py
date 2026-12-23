import copy
import importlib.util
import unittest
from pathlib import Path


class SettingsRevocationCoreEvidence(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest/browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('settings_revocation_core_driver', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self):
        rows, fundings, refunds = [], [], []
        for i, role in enumerate(['Initiator', 'Participant']):
            value = lambda n: f'{i * 20 + n:064x}'
            funding = dict(chain=['purity', 'bitcoin'][i], txid=value(1), wtxid=value(2))
            refund = dict(chain=funding['chain'], txid=value(3), wtxid=value(4), confirmations='1')
            row = dict(format='purity-core-settings-revocation-v1', role=role,
                       chain=funding['chain'], wallet_id=value(5), session_id=value(6),
                       funding_txid=funding['txid'], funding_wtxid=funding['wtxid'],
                       refund_txid=refund['txid'], refund_wtxid=refund['wtxid'],
                       field=['bitcoin-chain', 'purity-chain'][i],
                       before_history_hash=value(7), cancelled_history_hash=value(7),
                       cold_history_hash=value(7), signed_records=1,
                       cancelled_signed_records=1, cold_signed_records=1, raw_calls=0,
                       funding_released=True, secret_exposure_possible=False,
                       private_signer_counters_instrumented=False)
            row.update({k: True for k in ['pending_dialog_observed', 'dialog_revoked',
                'wallet_locked', 'watch_stopped', 'original_histories_equal',
                'cold_histories_equal', 'saved_settings_unchanged', 'no_new_raw',
                'reopened_original_journal', 'resumed_original_watch',
                'input_event_programmatic']})
            rows.append(row)
            fundings.append(funding)
            refunds.append(refund)
        return rows, fundings, refunds

    def test_mode_requires_actual_market_refund_inventory_path(self):
        parse = self.load().parse_args
        base = ['--bitcoin', 'btc', '--purity', 'pur', '--directory', 'out',
                '--side', 'BUY', '--initiator', 'maker', '--settings-revocation']
        for flags in [[], ['--refund'], ['--refund', '--market-ui'],
                      ['--swap', '--market-ui', '--inventory-ui']]:
            with self.assertRaises(SystemExit):
                parse(base + flags)
        args = parse(base + ['--refund', '--market-ui', '--inventory-ui'])
        self.assertTrue(args.settings_revocation)

    def test_both_roles_bind_original_core_fundings_and_real_refunds(self):
        verify = self.load().verify_settings_revocation_evidence
        rows, fundings, refunds = self.fixture()
        verify(rows, fundings, refunds)
        verify(list(reversed(rows)), fundings, list(reversed(refunds)))

    def test_missing_or_private_fields_cannot_substitute_for_funded_recovery(self):
        verify = self.load().verify_settings_revocation_evidence
        rows, fundings, refunds = self.fixture()
        for key in rows[0]:
            changed = copy.deepcopy(rows)
            del changed[0][key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify(changed, fundings, refunds)
        for changed in [None, [], rows[:1], [rows[0], rows[0]],
                        [dict(rows[0], raw_hex='00'), rows[1]]]:
            with self.assertRaises(ValueError):
                verify(changed, fundings, refunds)

    def test_transaction_bindings_history_and_counts_must_be_exact(self):
        verify = self.load().verify_settings_revocation_evidence
        rows, fundings, refunds = self.fixture()
        for key in ['funding_txid', 'funding_wtxid', 'refund_txid', 'refund_wtxid',
                    'cancelled_history_hash', 'cold_history_hash']:
            changed = copy.deepcopy(rows)
            changed[0][key] = rows[1][key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify(changed, fundings, refunds)
        for key in ['signed_records', 'cancelled_signed_records', 'cold_signed_records', 'raw_calls']:
            for value in [True, -1, rows[0][key] + 1]:
                changed = copy.deepcopy(rows)
                changed[0][key] = value
                with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                    verify(changed, fundings, refunds)

    def test_cancel_resume_and_monotonic_secret_flags_cannot_be_omitted(self):
        verify = self.load().verify_settings_revocation_evidence
        rows, fundings, refunds = self.fixture()
        for key, value in rows[0].items():
            if type(value) is bool:
                for replacement in [not value, int(value)]:
                    changed = copy.deepcopy(rows)
                    changed[0][key] = replacement
                    with self.subTest(key=key, value=replacement), self.assertRaises(ValueError):
                        verify(changed, fundings, refunds)
