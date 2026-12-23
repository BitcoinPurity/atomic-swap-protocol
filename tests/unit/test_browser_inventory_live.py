import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import browser_control_live as driver
import browser_chain_live as financial


class BrowserInventoryResultTests(unittest.TestCase):
    def setUp(self):
        context = {'order': {'event_id': 'a' * 64, 'author_pubkey': 'b' * 64, 'payload': {'amount': '100'}},
            'take': {'event_id': 'c' * 64}, 'asset_limits': {'base_decimals': '8'},
            'accept': {'event_id': 'd' * 64, 'payload': {'agreement_id': 'e' * 64, 'fill_amount': '100',
                'settlement': {'trade_id': 'f' * 64, 'initiator_party': 'maker'}}}}
        self.fixture = {'candidates': [{'context': context, 'core': {'txid': str(i) * 64}} for i in [1, 2]]}
        self.core = {action: {'txid': str(i) * 64, 'wtxid': '5' * 64, 'block_hash': '6' * 64, 'confirmations': '1'}
            for action, i in [('confirm_first_refund', 3), ('confirm_second_refund', 4)]}
        before = {'order_id': context['order']['event_id'], 'maker_pubkey': context['order']['author_pubkey'],
            'order_json': json.dumps(context['order']), 'asset_limits_json': json.dumps(context['asset_limits']),
            'remaining_amount': '100', 'reserved_amount': '100', 'available_amount': '0',
            'entries': [{'kind': 'Accept', 'take_json': json.dumps(context['take']), 'accept_json': json.dumps(context['accept'])}]}
        review = {'format': 'purity-browser-settlement-review-v1', 'outcome': 'refunded', 'reorg_history': 'verified_supplied_recorded_paths',
            'history_scope': 'supplied_records_only', 'recorded_history_digest': '7' * 64,
            **{key: '0' for key in ['first_verified_reorg_floor', 'second_verified_reorg_floor', 'first_unanchored_spend_count', 'second_unanchored_spend_count']},
            **{key: False for key in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']}}
        for i, leg, action in [(0, 'first', 'confirm_first_refund'), (1, 'second', 'confirm_second_refund')]:
            review[leg] = {'outpoint_txid': self.fixture['candidates'][i]['core']['txid'], 'outpoint_vout': '0',
                'status': 'confirmed_spent', 'spend': {**self.core[action], 'branch': 'refund', 'agreed_payment': True, 'chainwork_delta': '0' * 63 + '2'}}
        body = {'resolution': 'RefundConfirmed', 'order_id': 'a' * 64, 'trade_id': 'f' * 64, 'agreement_id': 'e' * 64,
            'take_id': 'c' * 64, 'accept_event_id': 'd' * 64, 'context_json': json.dumps(context), 'keys': {'identity_pubkey': 'b' * 64},
            'binding': {'order_revision': '1', 'swap_revision': '20'}, 'review': review}
        after = copy.deepcopy(before); after.update(reserved_amount='0', available_amount='100')
        after['entries'].append({'kind': 'Resolution', 'record_json': json.dumps({'context': '8' * 64, 'body': body})})
        decision = {'format': 'purity-browser-inventory-commit-v1', 'context': '8' * 64, 'trade_id': 'f' * 64,
            'order_revision': '2', 'swap_revision': '21', 'duplicate': False, 'inventory_release_authorized': True,
            **{key: False for key in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'receipt_authorized']}}
        self.result = {'format': 'purity-browser-core-refund-inventory-v1', 'role': 'Initiator',
            'before_ledger_json': json.dumps(before), 'ledger_json': json.dumps(after), 'checkpoint_ledger_json': json.dumps(after),
            'source_order_revision': '1', 'result_order_revision': '2', 'source_swap_revision': '20', 'result_swap_revision': '21',
            'decision': decision, 'duplicate': {**decision, 'duplicate': True, 'inventory_release_authorized': False},
            'proof_requests': 1, 'approval_requests': 1, 'network_sends': 0,
            **{key: True for key in ['ordinary_funds_rejected', 'private_sender_rejected', 'order_recovery_only', 'swap_recovery_only',
                'source_private_history_preserved', 'source_outbox_preserved', 'cold_ledger_preserved', 'cold_checkpoint_preserved']}}

    def test_exact_refund_inventory_is_bound_to_core_and_original_acceptance(self):
        driver.validate_inventory_result(self.fixture, self.result, self.core)

    def test_wrong_source_counters_checkpoint_or_permission_is_rejected(self):
        for key, value in [('role', 'Participant'), ('result_order_revision', '3'), ('result_swap_revision', '20'),
                ('source_swap_revision', '020'), ('checkpoint_ledger_json', '{}'), ('proof_requests', True), ('approval_requests', 0),
                ('network_sends', 1), ('cold_checkpoint_preserved', False), ('source_private_history_preserved', False)]:
            with self.subTest(key=key):
                result = copy.deepcopy(self.result); result[key] = value
                with self.assertRaises(ValueError): driver.validate_inventory_result(self.fixture, result, self.core)
        for change in [lambda r: r['decision'].update(funds_authorized=True), lambda r: r['duplicate'].update(inventory_release_authorized=True)]:
            result = copy.deepcopy(self.result); change(result)
            with self.assertRaises(ValueError): driver.validate_inventory_result(self.fixture, result, self.core)

    def test_changed_signed_source_or_wrong_refund_cannot_release_inventory(self):
        for mutate in [lambda l: l.update(remaining_amount='0'), lambda l: l['entries'].pop(0),
                lambda l: l['entries'][0].update(accept_json='{}'), lambda l: l['entries'][-1].update(record_json=json.dumps({'body': {}}))]:
            result = copy.deepcopy(self.result); ledger = json.loads(result['ledger_json']); mutate(ledger)
            result['ledger_json'] = result['checkpoint_ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): driver.validate_inventory_result(self.fixture, result, self.core)
        result = copy.deepcopy(self.result); ledger = json.loads(result['ledger_json']); record = json.loads(ledger['entries'][-1]['record_json'])
        record['body']['review']['first']['spend']['txid'] = '9' * 64
        ledger['entries'][-1]['record_json'] = json.dumps(record); result['ledger_json'] = result['checkpoint_ledger_json'] = json.dumps(ledger)
        with self.assertRaises(ValueError): driver.validate_inventory_result(self.fixture, result, self.core)

    def settled_result(self, fill='100'):
        fixture = copy.deepcopy(self.fixture); context = fixture['candidates'][0]['context']
        context['accept']['payload']['fill_amount'] = fill
        fixture['candidates'][1]['context'] = copy.deepcopy(context)
        core = {'firstRedeem': copy.deepcopy(self.core['confirm_first_refund']), 'secondRedeem': copy.deepcopy(self.core['confirm_second_refund'])}
        result = copy.deepcopy(self.result); result['format'] = 'purity-browser-core-redeem-inventory-v1'
        before = json.loads(result['before_ledger_json']); after = json.loads(result['ledger_json'])
        before.update(reserved_amount=fill, available_amount=str(100-int(fill)))
        before['entries'][0]['accept_json'] = json.dumps(context['accept']); after['entries'][0] = copy.deepcopy(before['entries'][0])
        after.update(remaining_amount=str(100-int(fill)), available_amount=str(100-int(fill)))
        record = json.loads(after['entries'][-1]['record_json']); body = record['body']
        body['resolution'] = 'Settled'; body['context_json'] = json.dumps(context); body['review']['outcome'] = 'redeemed'
        for leg in ['first', 'second']: body['review'][leg]['spend'].update(branch='redeem', secret_publicly_observed=True)
        after['entries'][-1]['record_json'] = json.dumps(record)
        result['before_ledger_json'] = json.dumps(before); result['ledger_json'] = result['checkpoint_ledger_json'] = json.dumps(after)
        return fixture['candidates'], result, core

    def test_exact_settled_inventory_consumes_only_signed_fill(self):
        for fill in ['100', '50']:
            candidates, result, core = self.settled_result(fill)
            financial.validate_browser_settled_inventory(candidates, result, core)

    def test_settled_inventory_rejects_wrong_branch_secret_or_undebited_fill(self):
        candidates, result, core = self.settled_result()
        for change in [lambda l: l.update(remaining_amount='100'), lambda l: l.update(available_amount='100'),
                lambda l: l['entries'].pop(0)]:
            v = copy.deepcopy(result); ledger = json.loads(v['ledger_json']); change(ledger)
            v['ledger_json'] = v['checkpoint_ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): financial.validate_browser_settled_inventory(candidates, v, core)
        for change in [lambda b: b.update(resolution='RefundConfirmed'), lambda b: b['review'].update(outcome='refunded'),
                lambda b: b['review']['first']['spend'].update(secret_publicly_observed=False),
                lambda b: b['review']['second']['spend'].update(branch='refund'),
                lambda b: b['review']['first']['spend'].update(txid='9'*64)]:
            v = copy.deepcopy(result); ledger = json.loads(v['ledger_json']); record = json.loads(ledger['entries'][-1]['record_json']); change(record['body'])
            ledger['entries'][-1]['record_json'] = json.dumps(record); v['ledger_json'] = v['checkpoint_ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): financial.validate_browser_settled_inventory(candidates, v, core)

    def test_settled_inventory_rejects_partial_commit_or_new_retry_permission(self):
        candidates, result, core = self.settled_result()
        for change in [lambda r: r.update(checkpoint_ledger_json='{}'), lambda r: r.update(result_swap_revision='20'),
                lambda r: r.update(proof_requests=True), lambda r: r.update(approval_requests=0),
                lambda r: r['duplicate'].update(inventory_release_authorized=True), lambda r: r['decision'].update(receipt_authorized=True)]:
            v = copy.deepcopy(result); change(v)
            with self.assertRaises(ValueError): financial.validate_browser_settled_inventory(candidates, v, core)


if __name__ == '__main__': unittest.main()
