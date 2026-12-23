import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import test_browser_cancelled_inventory_live as base
from browser_cancelled_reorg import validate_reorg_result


class BrowserCancelledReorgResultTests(unittest.TestCase):
    def setUp(self):
        e = base.BrowserCancelledInventoryResultTests(); e.setUp(); self.fixture, self.baseline, self.core = e.fixture, e.result, e.core
        terms = self.fixture['candidates'][0]['context']['accept']['payload']['settlement']; terms['first'].update(amount='100000', refund_script='0014' + 'aa' * 20, refund_locktime='1800007200')
        self.core.update(late={'funding_txid': 'a' * 64, 'cancel_block': self.core['cancel']['block_hash'], 'removed_depth': '2', 'height': '102', 'block_hash': 'ab' * 32},
            mature={'locktime': '1800007200', 'tip_mtp': '1800007201', 'confirmations': '7'},
            refund={'txid': 'ef' * 32, 'wtxid': 'fe' * 32, 'raw_hex': '01', 'input_txid': 'a' * 64, 'input_vout': '0', 'output_script': terms['first']['refund_script'], 'output_amount': '99000', 'locktime': '1800007200', 'sequence': '4294967293', 'confirmations': '1', 'height': '109', 'block_hash': 'ac' * 32})
        self.core['final'] = {'first': {'tip_hash': 'ac' * 32, 'tip_height': '109'}, 'second': self.core['after']['second']}
        watch = copy.deepcopy(self.baseline['observations']['after']); watch['round'] = '7'; watch['legs']['first'].update(**self.core['final']['first'], known_output_count=1, known_spend_count=1, reorg_seen=True)
        self.result = {'format': 'purity-browser-post-inventory-refund-v1', 'leg': 'first', 'cold_initial': True, 'checkpoint': {'format': 'purity-browser-inventory-checkpoint-v1', 'ledger_json': self.baseline['ledger_json']},
            'ledger_json': self.baseline['ledger_json'], 'old_material_preserved': True, 'outbox_preserved': True, 'state': self.baseline['state'], 'approvals': 2, 'signing_requests': 1, 'raw_uploads': ['funding_preflight', 'broadcast'],
            'candidate': {'txid': self.core['refund']['txid'], 'raw_hex': '01', 'context': 'ad' * 32, 'body': {'review': {'leg': 'first', 'plan': {'frozen_funding_txid': 'a' * 64, 'tip_mtp': '1800007201', 'refund_locktime': '1800007200'}}, 'record': {'txid': self.core['refund']['txid'], 'wtxid': self.core['refund']['wtxid'], 'fee_sat': '1000'}}},
            'attempt_context': 'ad' * 32, 'attempts': 1, 'deliveries': 1, 'dispatch': {'state': 'accepted', 'txid': self.core['refund']['txid']}, 'observation': {'state': 'observed_spend', 'txid': self.core['refund']['txid'], 'source': 'confirmed_proof', 'funds_authorized': False, 'broadcast_authorized': False},
            'pause_reasons': ['FUNDING_TERMINATED', 'RECOVERY_ISOLATION', 'CHAIN_REORG'], 'refund_query_legs': ['first'], 'watch': watch, 'peer_watch': copy.deepcopy(watch)}

    def test_current_original_htlc_refund_keeps_cold_inventory_quarantine(self):
        validate_reorg_result(self.fixture, self.baseline, self.result, self.core)
        self.baseline['observations']['after']['round'] = '7'; self.result['watch']['round'] = '14'
        validate_reorg_result(self.fixture, self.baseline, self.result, self.core)

    def test_stale_timelock_or_foreign_funding_outpoint_is_rejected(self):
        for field, value in [('tip_mtp', '1800007200'), ('confirmations', '0')]:
            core = copy.deepcopy(self.core); core['mature'][field] = value
            with self.assertRaises(ValueError): validate_reorg_result(self.fixture, self.baseline, self.result, core)
        for field, value in [('input_txid', 'bb' * 32), ('output_amount', '100000'), ('output_script', '0014' + 'bb' * 20), ('locktime', '1800007199'), ('sequence', '4294967295'), ('confirmations', '0')]:
            core = copy.deepcopy(self.core); core['refund'][field] = value
            with self.assertRaises(ValueError): validate_reorg_result(self.fixture, self.baseline, self.result, core)

    def test_new_inventory_or_funds_authority_lost_history_and_other_chain_dependency_are_rejected(self):
        for change in [lambda r: r.update(cold_initial=False), lambda r: r.update(ledger_json='{}'), lambda r: r.update(old_material_preserved=False), lambda r: r['state'].update(recovery_only=False), lambda r: r['state'].update(recovery_only=1), lambda r: r.update(approvals=True), lambda r: r.update(signing_requests=0), lambda r: r.update(attempt_context='00' * 32), lambda r: r.update(refund_query_legs=['second']), lambda r: r.update(raw_uploads=['broadcast']), lambda r: r['observation'].update(broadcast_authorized=True)]:
            r = copy.deepcopy(self.result); change(r)
            with self.assertRaises(ValueError): validate_reorg_result(self.fixture, self.baseline, r, self.core)

    def test_missing_reorg_or_stopped_peer_observation_is_rejected(self):
        for change in [lambda r: r['peer_watch'].update(round='2'), lambda r: r['watch']['legs']['first'].update(known_spend_count=True), lambda r: r.update(pause_reasons=['FUNDING_TERMINATED']), lambda r: r['watch']['legs']['first'].update(reorg_seen=False), lambda r: r['peer_watch']['legs']['first'].update(tip_height='108'), lambda r: r['peer_watch']['legs']['second'].update(error='failed')]:
            r = copy.deepcopy(self.result); change(r)
            with self.assertRaises(ValueError): validate_reorg_result(self.fixture, self.baseline, r, self.core)


if __name__ == '__main__':
    unittest.main()
