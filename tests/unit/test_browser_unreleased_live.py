import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_unreleased_live import validate_result


class BrowserUnreleasedResultTests(unittest.TestCase):
    def setUp(self):
        order = {'event_id': '1' * 64, 'author_pubkey': '2' * 64, 'payload': {'amount': '100'}}
        take = {'event_id': '3' * 64, 'author_pubkey': '4' * 64}
        accept = {'event_id': '5' * 64, 'payload': {'trade_id': '6' * 64, 'agreement_id': '7' * 64,
            'fill_amount': '50', 'settlement': {'initiator_party': 'maker'}}}
        self.fixture = {'context': {'order': order, 'take': take, 'accept': accept, 'asset_limits': {}},
            'contracts': {n: {'chain_profile': str(i) * 64, 'script_pubkey': '0020' + f'{i + 2:x}' * 64,
                'birthday_height': '1', 'birthday_block_hash': f'{i + 4:x}' * 64} for n, i in [('first', 8), ('second', 9)]}}
        before = {'format': 'purity-browser-maker-ledger-v1', 'order_id': order['event_id'], 'maker_pubkey': order['author_pubkey'],
            'order_json': json.dumps(order), 'asset_limits_json': '{}', 'entries': [{'kind': 'Accept',
                'take_json': json.dumps(take), 'accept_json': json.dumps(accept)}], 'remaining_amount': '100',
            'reserved_amount': '50', 'available_amount': '50', 'closed': False}
        record = {'format': 'purity-browser-inventory-resolution-v1', 'body': {'kind': 'browser-maker-inventory-resolution-v1',
            'resolution': 'UnreleasedAborted', 'order_id': order['event_id'], 'take_id': take['event_id'],
            'accept_event_id': accept['event_id'], 'trade_id': accept['payload']['trade_id'],
            'agreement_id': accept['payload']['agreement_id'], 'context_json': json.dumps(self.fixture['context'])}}
        after = copy.deepcopy(before); after.update(reserved_amount='0', available_amount='100')
        after['entries'].append({'kind': 'Resolution', 'record_json': json.dumps(record), 'recorded_at_utc': '1800000000'})
        self.core = {stage: {n: {'tip_hash': str(i + offset) * 64, 'tip_height': str(101 + offset)}
            for n, i in [('first', 1), ('second', 2)]} for stage, offset in [('before', 0), ('after', 1)]}
        observed = {stage: {'round': str(offset + 1), 'legs': {n: {**contract, **self.core[stage][n],
            'known_outputs': [], 'known_spends': [], 'matches': [], 'error': None, 'reorg_seen': False}
            for n, contract in self.fixture['contracts'].items()}} for stage, offset in [('before', 0), ('after', 1)]}
        self.result = {'format': 'purity-browser-core-unreleased-inventory-v1', 'before_ledger_json': json.dumps(before),
            'ledger_json': json.dumps(after), 'record_json': json.dumps(record), 'order_revision_before': '1',
            'order_revision_after': '2', 'swap_revision_before': '4', 'swap_revision_after': '5',
            'state': {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True,
                'funding_released': False, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': True},
            'observations': observed, 'proof_requests': 1, 'approval_requests': 1, 'money_uploads': 0,
            'source_history_preserved': True, 'source_watch_preserved': True, 'cold_history_preserved': True,
            'cold_duplicate': True, 'cold_inventory_authorized': False, 'cold_funds_authorized': False}

    def test_exact_acceptance_releases_only_reservation_and_follows_both_actual_tips(self):
        validate_result(self.fixture, self.result, self.core)
        fixture = copy.deepcopy(self.fixture); result = copy.deepcopy(self.result)
        fixture['context']['accept']['payload']['settlement']['initiator_party'] = 'taker'
        for name in ['before_ledger_json', 'ledger_json']:
            ledger = json.loads(result[name]); ledger['entries'][0]['accept_json'] = json.dumps(fixture['context']['accept'])
            if name == 'ledger_json':
                record = json.loads(result['record_json']); record['body']['context_json'] = json.dumps(fixture['context'])
                result['record_json'] = json.dumps(record); ledger['entries'][-1]['record_json'] = result['record_json']
            result[name] = json.dumps(ledger)
        result['state']['role'] = 'Participant'
        validate_result(fixture, result, self.core)

    def test_changed_ledger_prefix_amount_or_record_identity_is_rejected(self):
        for name, mutate in [('remaining_amount', '99'), ('reserved_amount', '1'), ('available_amount', '99'), ('order_id', '9' * 64)]:
            result = copy.deepcopy(self.result); ledger = json.loads(result['ledger_json']); ledger[name] = mutate
            result['ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)
        for field in ['trade_id', 'agreement_id', 'accept_event_id', 'take_id', 'order_id', 'resolution']:
            result = copy.deepcopy(self.result); record = json.loads(result['record_json']); record['body'][field] = 'wrong'
            result['record_json'] = json.dumps(record)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)

    def test_stale_observation_authority_or_lost_history_is_rejected(self):
        changes = [lambda r: r['observations']['after']['legs']['first'].update(tip_hash='f' * 64),
            lambda r: r['observations']['after']['legs']['second'].update(tip_height='101'),
            lambda r: r['observations']['after'].update(round='1'),
            lambda r: r['observations']['after']['legs']['second'].update(known_outputs=[{}]),
            lambda r: r['observations']['before']['legs']['first'].update(error='CHAIN_READ_FAILED'),
            lambda r: r['state'].update(funding_released=True), lambda r: r['state'].update(secret_exposure_possible=True),
            lambda r: r.update(source_history_preserved=False), lambda r: r.update(source_watch_preserved=False),
            lambda r: r.update(cold_history_preserved=False), lambda r: r.update(cold_inventory_authorized=True),
            lambda r: r.update(money_uploads=1), lambda r: r.update(proof_requests=True)]
        for change in changes:
            result = copy.deepcopy(self.result); change(result)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)


if __name__ == '__main__':
    unittest.main()
