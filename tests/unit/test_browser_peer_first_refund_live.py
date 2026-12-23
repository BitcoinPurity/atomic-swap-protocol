import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import test_browser_cancelled_reorg_live as base
from browser_peer_first_refund import validate_peer_refund_result


class BrowserPeerFirstRefundResultTests(unittest.TestCase):
    def setUp(self):
        e = base.BrowserCancelledReorgResultTests(); e.setUp(); self.fixture, self.baseline, self.core = e.fixture, e.baseline, e.core
        self.fixture['candidates'][0]['context']['accept']['payload']['settlement']['initiator_party'] = 'taker'
        self.baseline['leg'] = 'second'; self.core['first'] = {'txid': 'a' * 64, 'confirmations': '1'}
        self.core['peer_mature'] = copy.deepcopy(self.core['mature']); self.core['peer_refund'] = copy.deepcopy(self.core['refund']); self.core['peer_final'] = copy.deepcopy(self.core['final'])
        self.result = copy.deepcopy(e.result); self.result['format'] = 'purity-browser-peer-first-refund-v1'
        for k in ['checkpoint', 'ledger_json', 'cold_initial']:
            self.result.pop(k)
        self.result.update(cold_initial=True, inventory_checkpoint_present=False, maker_checkpoint_unchanged=True, maker_ledger_unchanged=True, pause_history_preserved=True, source_state=copy.deepcopy(self.result['state']), source_watch=copy.deepcopy(self.baseline['peer_observations']['after']), source_maker_watch=copy.deepcopy(self.baseline['observations']['after']))

    def test_cold_taker_recovers_first_htlc_without_changing_maker_accounting(self):
        validate_peer_refund_result(self.fixture, self.baseline, self.result, self.core)
        self.result['source_watch']['round'] = '6'; self.result['watch']['round'] = '8'
        self.result['source_maker_watch']['round'] = '10'; self.result['peer_watch']['round'] = '11'
        validate_peer_refund_result(self.fixture, self.baseline, self.result, self.core)

    def test_foreign_leg_mtp_or_refund_amount_is_rejected(self):
        for change in [lambda r: r.update(leg='second'), lambda r: r.update(cold_initial=False), lambda r: r.update(inventory_checkpoint_present=True), lambda r: r['candidate']['body']['record'].update(fee_sat='999')]:
            r = copy.deepcopy(self.result); change(r)
            with self.assertRaises(ValueError): validate_peer_refund_result(self.fixture, self.baseline, r, self.core)
        for section, field, value in [('first', 'confirmations', '0'), ('peer_mature', 'tip_mtp', '1800007200'), ('peer_refund', 'input_txid', 'bb' * 32), ('peer_refund', 'output_script', '0014' + 'bb' * 20), ('peer_refund', 'confirmations', '0')]:
            c = copy.deepcopy(self.core); c[section][field] = value
            with self.assertRaises(ValueError): validate_peer_refund_result(self.fixture, self.baseline, self.result, c)

    def test_lost_history_secret_new_authority_or_missing_attempt_is_rejected(self):
        for change in [lambda r: r.update(maker_checkpoint_unchanged=False), lambda r: r.update(maker_ledger_unchanged=False), lambda r: r.update(old_material_preserved=False), lambda r: r.update(pause_history_preserved=False), lambda r: r['state'].update(secret_exposure_possible=True), lambda r: r['state'].update(recovery_only=1), lambda r: r.update(approvals=1), lambda r: r.update(attempts=True), lambda r: r.update(refund_query_legs=['second']), lambda r: r.update(raw_uploads=['broadcast'])]:
            r = copy.deepcopy(self.result); change(r)
            with self.assertRaises(ValueError): validate_peer_refund_result(self.fixture, self.baseline, r, self.core)

    def test_both_clients_must_continue_current_chain_observation(self):
        for change in [lambda r: r['watch'].update(round=r['source_watch']['round']), lambda r: r['peer_watch'].update(round=r['source_maker_watch']['round']), lambda r: r['watch']['legs']['first'].update(known_spend_count=0), lambda r: r['peer_watch']['legs']['second'].update(error='unavailable')]:
            r = copy.deepcopy(self.result); change(r)
            with self.assertRaises(ValueError): validate_peer_refund_result(self.fixture, self.baseline, r, self.core)


if __name__ == '__main__':
    unittest.main()
