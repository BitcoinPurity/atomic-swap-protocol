import copy
import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path


class ArchiveRefundLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_archive_refund_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path

    def fixture(self):
        rows, refunds = [], []
        for index, (role, leg, chain) in enumerate([('Initiator', 'first', 'purity'), ('Participant', 'second', 'bitcoin')]):
            txid, wtxid = str(index + 1) * 64, str(index + 3) * 64
            refunds.append({'chain': chain, 'txid': txid, 'wtxid': wtxid, 'fee_sat': '1000', 'confirmations': '1'})
            rows.append({'role': role, 'leg': leg, 'chain': chain, 'archive_id': str(index + 5) * 64, 'session_id': str(index + 7) * 64, 'candidate_context': f'{index + 9:x}' * 64, 'txid': txid, 'wtxid': wtxid, 'fee_sat': '1000', 'fresh_signatures': 1, 'boundary_signatures': 0, 'source_locked': True, 'wallet_locked': True, 'cold_same': True, 'cold_no_signing': True, 'cold_no_raw': True, 'cold_no_epoch': True, 'counterparty_offline': True, 'raw_operations': ['funding_preflight', 'broadcast'], 'recovery_reactivated': False})
        return rows, refunds

    def test_archived_both_owned_roles_bind_exact_core_refunds_and_cold_history(self):
        module, _ = self.load()
        rows, refunds = self.fixture()
        module.verify_archive_refund_evidence(rows, refunds)
        module.verify_archive_refund_evidence(list(reversed(rows)), refunds)

    def test_archive_evidence_rejects_missing_wrong_or_reactivated_recovery(self):
        module, _ = self.load()
        rows, refunds = self.fixture()
        for bad in [[], rows[:1], [rows[0], rows[0]]]:
            with self.assertRaises(ValueError):
                module.verify_archive_refund_evidence(bad, refunds)
        for field, value in [('leg', 'second'), ('txid', 'aa' * 32), ('chain', 'bitcoin'), ('wtxid', 'bb' * 32), ('fee_sat', '2000'), ('boundary_signatures', 1), ('fresh_signatures', 0), ('source_locked', False), ('wallet_locked', False), ('cold_same', False), ('cold_no_signing', False), ('cold_no_raw', False), ('cold_no_epoch', False), ('counterparty_offline', False), ('raw_operations', ['broadcast']), ('recovery_reactivated', True), ('private_key', 'forbidden')]:
            bad = copy.deepcopy(rows)
            bad[0][field] = value
            with self.assertRaises(ValueError, msg=field):
                module.verify_archive_refund_evidence(bad, refunds)
