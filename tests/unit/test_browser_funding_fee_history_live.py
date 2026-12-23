import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import browser_chain_live as live


class FundingFeeHistoryEvidence(unittest.TestCase):
    def setUp(self):
        self.candidate = {'core': {'trade_id': '11' * 32, 'agreement_id': '22' * 32},
                          'context': {'accept': {'payload': {'settlement': {'maker_pubkey': '33' * 32}}}}}
        flags = ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized',
                 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']
        summary = {'format': 'purity-browser-native-funding-fee-history-v1', 'role': 'Initiator',
                   'leg': 'first', **self.candidate['core'], 'local_author_pubkey': '33' * 32,
                   'journal_revision': '12', 'writer_epoch': '1', 'candidate_count': '2',
                   'attempt_count': '2', 'delivery_count': '2', 'history_digest': '44' * 32,
                   **{k: False for k in flags}}
        self.result = {'native_history': summary, 'native_reference': {'journal_revision': '12', 'writer_epoch': '1'},
                       'native_history_rejected_mutation': True, 'native_history_snapshot_unchanged': True,
                       'cold': {'native_history': {**summary, 'journal_revision': '13', 'writer_epoch': '2', 'history_digest': '55' * 32},
                                'native_reference': {'journal_revision': '13', 'writer_epoch': '2'},
                                'native_history_rejected_mutation': True, 'native_history_snapshot_unchanged': True}}

    def test_taker_initiator_history_is_bound_to_taker_identity(self):
        self.candidate['context']['accept']['payload']['settlement'].update(initiator_party='taker',taker_pubkey='66'*32)
        for item in [self.result,self.result['cold']]:item['native_history']['local_author_pubkey']='66'*32
        live.validate_funding_fee_history_evidence(self.candidate,self.result)
        self.result['cold']['native_history']['local_author_pubkey']='33'*32
        with self.assertRaises(ValueError):live.validate_funding_fee_history_evidence(self.candidate,self.result)

    def test_second_leg_participant_identity_is_opposite_initiator(self):
        self.candidate['leg']='second'
        terms=self.candidate['context']['accept']['payload']['settlement']
        terms['taker_pubkey']='66'*32
        for party,key in [('maker','66'*32),('taker','33'*32)]:
            terms['initiator_party']=party
            for item in [self.result,self.result['cold']]:item['native_history'].update(role='Participant',leg='second',local_author_pubkey=key)
            self.checker()(self.candidate,self.result)
            bad=copy.deepcopy(self.result);bad['cold']['native_history']['role']='Initiator'
            with self.assertRaises(ValueError):self.checker()(self.candidate,bad)

    def checker(self):
        check = getattr(live, 'validate_funding_fee_history_evidence', None)
        self.assertTrue(callable(check), 'independent actual funding fee history evidence checker required')
        return check

    def test_complete_hot_and_cold_public_summaries(self):
        self.checker()(self.candidate, self.result)

    def test_missing_identity_counts_permissions_and_unknown_fields_fail(self):
        check = self.checker()
        for cold in [False, True]:
            for key, value in [('trade_id', '66' * 32), ('local_author_pubkey', '77' * 32),
                               ('candidate_count', '1'), ('role', 'Participant'), ('leg', 'second'),
                               ('funds_authorized', True), ('writer_epoch', '0'),
                               ('history_digest', 'not a digest'), ('signed_tx_hex', '00')]:
                bad = copy.deepcopy(self.result)
                target = bad['cold'] if cold else bad
                target['native_history'][key] = value
                with self.subTest(cold=cold, key=key), self.assertRaises(ValueError):
                    check(self.candidate, bad)

    def test_counter_reference_immutability_and_cold_ordering_fail(self):
        check = self.checker()
        for mutate in [lambda r: r.update(native_history_rejected_mutation=False),
                       lambda r: r['cold'].update(native_history_snapshot_unchanged=False),
                       lambda r: r['native_reference'].update(journal_revision='11'),
                       lambda r: r['cold']['native_reference'].update(writer_epoch='1'),
                       lambda r: r['cold']['native_history'].update(history_digest='44' * 32)]:
            bad = copy.deepcopy(self.result)
            mutate(bad)
            with self.assertRaises(ValueError):
                check(self.candidate, bad)
