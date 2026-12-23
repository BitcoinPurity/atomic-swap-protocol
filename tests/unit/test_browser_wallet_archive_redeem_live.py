import copy
import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path


class ArchiveRedeemLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_archive_redeem_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path

    def fixture(self):
        hx = lambda n: f'{n:02x}' * 32
        terms = {'secret_hash': hx(1)}
        fundings = [{'chain': 'purity', 'txid': hx(2)}, {'chain': 'bitcoin', 'txid': hx(3)}]
        originals = [{'chain': 'bitcoin', 'txid': hx(4), 'wtxid': hx(5), 'block_hash': hx(6)}, {'chain': 'purity', 'txid': hx(7), 'wtxid': hx(8), 'block_hash': hx(9)}]
        recoveries = [{'chain': p['chain'], 'txid': hx(10+i), 'wtxid': hx(12+i), 'block_hash': hx(14+i), 'fee_sat': '1000', 'confirmations': '1', 'funding_txid': fundings[1-i]['txid']} for i, p in enumerate(originals)]
        rewinds = [{'chain': p['chain'], 'old_txid': p['txid'], 'old_block_hash': p['block_hash'], 'funding_txid': fundings[1-i]['txid'], 'restored_height': '102', 'restored_tip': hx(16+i), 'mempool_empty': True, 'funding_unspent': True, 'zero_peers': True} for i, p in enumerate(originals)]
        rows = []
        for i, role in enumerate(['Initiator', 'Participant']):
            source, recovery = (originals[1] if i == 0 else recoveries[0]), recoveries[i]
            rows.append({'role': role, 'leg': 'second' if i == 0 else 'first', 'chain': recovery['chain'], 'archive_id': hx(20+i), 'session_id': hx(22+i), 'candidate_context': hx(24+i), 'txid': recovery['txid'], 'wtxid': recovery['wtxid'], 'fee_sat': '1000', 'fresh_signatures': 1, 'pre_public_archive': True, 'source_locked': True, 'wallet_locked': True, 'cold_same': True, 'cold_no_signing': True, 'cold_no_raw': True, 'cold_no_epoch': True, 'source_offline': True, 'source_read_error_retained': True, 'known_secret_hash': terms['secret_hash'], 'knowledge_source_txid': source['txid'], 'knowledge_source_wtxid': source['wtxid'], 'knowledge_source_block_hash': source['block_hash'], 'raw_operations': ['funding_preflight', 'broadcast'], 'recovery_reactivated': False})
        return rows, recoveries, rewinds, originals, fundings, terms

    def test_owned_archived_public_knowledge_binds_real_reorg_redeems_and_cold_history(self):
        module, _ = self.load()
        module.verify_archive_redeem_evidence(*self.fixture())

    def test_archive_proof_rejects_wrong_secret_source_role_transaction_or_authority(self):
        module, _ = self.load()
        rows, *args = self.fixture()
        for bad in [[], rows[:1], list(reversed(rows)), [rows[0], rows[0]]]:
            with self.assertRaises(ValueError):
                module.verify_archive_redeem_evidence(bad, *args)
        for key, value in [('leg', 'first'), ('chain', 'purity'), ('known_secret_hash', 'ff'*32), ('knowledge_source_txid', 'ff'*32), ('knowledge_source_wtxid', 'ff'*32), ('knowledge_source_block_hash', 'ff'*32), ('txid', 'ff'*32), ('wtxid', 'ff'*32), ('fee_sat', '2000'), ('fresh_signatures', 0), ('pre_public_archive', False), ('source_locked', False), ('wallet_locked', False), ('cold_same', False), ('cold_no_signing', False), ('cold_no_raw', False), ('cold_no_epoch', False), ('source_offline', False), ('source_read_error_retained', False), ('raw_operations', ['broadcast']), ('recovery_reactivated', True), ('secret_hex', 'ff'*32)]:
            bad = copy.deepcopy(rows);bad[0][key] = value
            with self.assertRaises(ValueError, msg=key):
                module.verify_archive_redeem_evidence(bad, *args)
        for key in ['mempool_empty', 'funding_unspent', 'zero_peers']:
            values = list(self.fixture());values[2][0][key] = False
            with self.assertRaises(ValueError, msg=key):
                module.verify_archive_redeem_evidence(*values)

    def test_rewind_controller_only_accepts_next_known_public_target_after_original_swap(self):
        module, _ = self.load()
        _, recoveries, rewinds, originals, fundings, _ = self.fixture()
        q = {'op': 'rewind_archive_redeem', 'chain': originals[0]['chain'], 'txid': originals[0]['txid']}
        self.assertEqual(module.archive_rewind_request(q, fundings, originals, [], [])[0], originals[0])
        nextq = {**q, 'chain': originals[1]['chain'], 'txid': originals[1]['txid']}
        module.archive_rewind_request(nextq, fundings, originals, rewinds[:1], recoveries[:1])
        for bad in [{**q, 'raw': '00'}, {**q, 'txid': 'ff'*32}, {**q, 'chain': 'purity'}, {**q, 'op': 'broadcast'}]:
            with self.assertRaises(ValueError):
                module.archive_rewind_request(bad, fundings, originals, [], [])
        with self.assertRaises(ValueError):
            module.archive_rewind_request(q, fundings, originals[:1], [], [])
        with self.assertRaises(ValueError):
            module.archive_rewind_request(q, fundings, originals, rewinds[:1], [])
