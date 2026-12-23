import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_post_inventory_initiator_redeem import validate_post_inventory_initiator_redeem


class PostInventoryInitiatorRedeemTests(unittest.TestCase):
    def setUp(self):
        terms = {'initiator_party': 'maker', 'second': {'amount': '100000', 'payout_script': '0014' + 'aa' * 20, 'chain_profile': 'ef' * 32}}
        self.fixture = {'browser_swap_case': {'post_inventory_initiator_redeem': True, 'candidates': [{}, {'context': {'accept': {'payload': {'settlement': terms}}}, 'core': {'txid': 'ab' * 32}}]}}
        self.baseline = {'inventory_result': {'ledger_json': '{"history":[]}'}, 'secondRedeemConfirmed': {'block_hash': 'bc' * 32}}
        self.core = {'target': {'removed_block': 'bc' * 32, 'removed_depth': '1', 'funding_txid': 'ab' * 32, 'funding_confirmations': '2', 'pool_empty': True},
                     'redeem': {'txid': 'cd' * 32, 'wtxid': 'dc' * 32, 'raw_hex': '01', 'input_txid': 'ab' * 32, 'input_vout': '0', 'output_script': '0014' + 'aa' * 20, 'output_amount': '99000', 'fee_sat': '1000', 'sequence': '4294967293', 'block_hash': 'de' * 32, 'confirmations': '1'},
                     'final': {'first': {'tip_hash': 'de' * 32, 'tip_height': '104'}, 'second': {'tip_hash': 'ef' * 32, 'tip_height': '104'}}}
        checkpoint = {'format': 'purity-browser-inventory-checkpoint-v1', 'ledger_json': self.baseline['inventory_result']['ledger_json']}
        state = {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True, 'funding_released': True, 'secret_exposure_possible': True, 'settled': False, 'recovery_only': True}
        watch = {'round': '5', 'legs': {n: {**v, 'reorg_seen': n == 'second', 'error': None, 'known_output_count': 1, 'known_spend_count': 1} for n, v in self.core['final'].items()}}
        record = {'format': 'purity-browser-initiator-redeem-v1', 'txid': 'cd' * 32, 'wtxid': 'dc' * 32, 'signed_tx_hex': '01', 'fee_sat': '1000',
                  'plan': {'format': 'purity-browser-initiator-redeem-plan-v1', 'target': {'funding_txid': 'ab' * 32, 'funding_vout': '0', 'chain_profile': terms['second']['chain_profile']}}}
        for v in [record, record['plan']]:
            v.update(funds_authorized=False, broadcast_authorized=False, secret_exposure_authorized=False)
        self.result = {'format': 'purity-browser-post-inventory-initiator-redeem-v1', 'role': 'Initiator', 'cold_initial': True, 'state': state, 'source_state': copy.deepcopy(state),
                       'checkpoint': checkpoint, 'source_checkpoint': copy.deepcopy(checkpoint), 'maker_checkpoint': copy.deepcopy(checkpoint), 'ledger_json': checkpoint['ledger_json'],
                       'known_secret_preserved': True, 'old_material_preserved': True, 'outbox_preserved': True, 'approvals': ['STAGE_INITIATOR_REDEEM', 'BROADCAST_INITIATOR_REDEEM'],
                       'signatures': 1, 'query_legs': ['second'], 'raw_uploads': ['funding_preflight', 'broadcast'], 'new_candidates': 1, 'new_attempts': 1, 'new_deliveries': 1,
                       'outcome': {'state': 'accepted', 'txid': 'cd' * 32}, 'candidate': {'record': record}, 'confirmed': copy.deepcopy(self.core['redeem']), 'watch': watch,
                       'peer_watch': copy.deepcopy(watch), 'source_watch': {'round': '1'}, 'source_peer_watch': {'round': '2'}}

    def test_both_party_mappings_preserve_the_maker_and_only_its_own_checkpoint(self):
        validate_post_inventory_initiator_redeem(self.fixture, self.baseline, self.result, self.core)
        self.fixture['browser_swap_case']['candidates'][1]['context']['accept']['payload']['settlement']['initiator_party'] = 'taker'
        self.result.update(checkpoint=None, source_checkpoint=None)
        validate_post_inventory_initiator_redeem(self.fixture, self.baseline, self.result, self.core)
        self.result['checkpoint'] = self.result['maker_checkpoint']
        with self.assertRaises(ValueError):
            validate_post_inventory_initiator_redeem(self.fixture, self.baseline, self.result, self.core)

    def test_wrong_native_role_profile_and_authority_are_rejected(self):
        for change in [lambda r: r['candidate']['record'].update(format='purity-browser-participant-redeem-v1'),
                       lambda r: r['candidate']['record']['plan'].update(format='purity-browser-participant-redeem-plan-v1'),
                       lambda r: r['candidate']['record']['plan']['target'].update(chain_profile='00' * 32),
                       lambda r: r['candidate']['record'].update(broadcast_authorized=True),
                       lambda r: r['candidate']['record']['plan'].update(secret_exposure_authorized=True)]:
            r = copy.deepcopy(self.result)
            change(r)
            with self.assertRaises(ValueError):
                validate_post_inventory_initiator_redeem(self.fixture, self.baseline, r, self.core)

    def test_current_target_and_actual_signed_spend_must_match_the_second_htlc(self):
        for section, key, value in [('target', 'pool_empty', False), ('target', 'funding_confirmations', '0'), ('redeem', 'input_txid', 'ff' * 32),
                                    ('redeem', 'output_amount', '100000'), ('redeem', 'sequence', '4294967295'), ('redeem', 'confirmations', '0')]:
            core = copy.deepcopy(self.core)
            core[section][key] = value
            with self.assertRaises(ValueError):
                validate_post_inventory_initiator_redeem(self.fixture, self.baseline, self.result, core)

    def test_checkpoint_knowledge_lineage_and_durable_attempt_remain_bound(self):
        for change in [lambda r: r.update(known_secret_preserved=False), lambda r: r.update(maker_checkpoint=None), lambda r: r.update(ledger_json='{}'),
                       lambda r: r['state'].update(recovery_only=False), lambda r: r.update(signatures=True), lambda r: r.update(new_attempts=0),
                       lambda r: r.update(approvals=[]), lambda r: r.update(query_legs=['first']), lambda r: r.update(raw_uploads=['broadcast'])]:
            r = copy.deepcopy(self.result)
            change(r)
            with self.assertRaises(ValueError):
                validate_post_inventory_initiator_redeem(self.fixture, self.baseline, r, self.core)

    def test_monotonic_flags_cannot_be_cleared_even_in_equal_state_copies(self):
        for field in ['ready_sent', 'peer_ready', 'watch_installed', 'funding_released', 'secret_exposure_possible']:
            r = copy.deepcopy(self.result)
            r['state'][field] = r['source_state'][field] = False
            with self.assertRaises(ValueError):
                validate_post_inventory_initiator_redeem(self.fixture, self.baseline, r, self.core)

    def test_both_watches_advance_and_preserve_the_second_chain_reorg(self):
        for change in [lambda r: r['watch'].update(round='1'), lambda r: r['peer_watch'].update(round='2'),
                       lambda r: r['peer_watch']['legs']['second'].update(reorg_seen=False), lambda r: r['watch']['legs']['first'].update(known_spend_count=True),
                       lambda r: r['watch']['legs']['second'].update(error='unavailable')]:
            r = copy.deepcopy(self.result)
            change(r)
            with self.assertRaises(ValueError):
                validate_post_inventory_initiator_redeem(self.fixture, self.baseline, r, self.core)


if __name__ == '__main__':
    unittest.main()
