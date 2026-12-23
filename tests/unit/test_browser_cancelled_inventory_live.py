import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_cancelled_inventory_live import validate_result


class BrowserCancelledInventoryResultTests(unittest.TestCase):
    def setUp(self):
        order = {'event_id': '1' * 64, 'author_pubkey': '2' * 64, 'payload': {'amount': '100'}}
        take = {'event_id': '3' * 64, 'author_pubkey': '4' * 64}
        terms = {'trade_id': '6' * 64, 'initiator_party': 'maker', 'first': {'chain_profile': '8' * 64}, 'second': {'chain_profile': '9' * 64}}
        accept = {'event_id': '5' * 64, 'payload': {'trade_id': terms['trade_id'], 'agreement_id': '7' * 64, 'fill_amount': '50', 'settlement': terms}}
        context = {'order': order, 'take': take, 'accept': accept, 'asset_limits': {}}
        self.fixture = {'candidates': [{'leg': n, 'context': context, 'core': {'txid': ('a' if n == 'first' else 'b') * 64}} for n in ['first', 'second']],
            'contracts': {n: {'chain_profile': terms[n]['chain_profile'], 'script_pubkey': '0020' + ('c' if n == 'first' else 'd') * 64} for n in ['first', 'second']}}
        self.core = {'cancel': {'txid': 'e' * 64, 'wtxid': 'f' * 64, 'block_hash': 'a1' * 32, 'height': '102', 'confirmations': '1', 'not_global_finality': True},
            **{stage: {n: {'tip_hash': ('a1' if n == 'first' and stage == 'before' else str(i + offset) * 2) * 32, 'tip_height': str(102 + offset)} for n, i in [('first', 1), ('second', 2)]} for stage, offset in [('before', 0), ('after', 1)]}}
        before = {'format': 'purity-browser-maker-ledger-v1', 'order_id': order['event_id'], 'maker_pubkey': order['author_pubkey'],
            'order_json': json.dumps(order), 'asset_limits_json': '{}', 'entries': [{'kind': 'Accept', 'take_json': json.dumps(take), 'accept_json': json.dumps(accept)}],
            'remaining_amount': '100', 'reserved_amount': '50', 'available_amount': '50', 'closed': False}
        flags = {k: False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']}
        record = {'format': 'purity-browser-inventory-resolution-v1', 'context': 'ab' * 32, 'body': {'kind': 'browser-maker-inventory-resolution-v1', 'resolution': 'CancelConfirmed',
            'order_id': order['event_id'], 'take_id': take['event_id'], 'accept_event_id': accept['event_id'], 'trade_id': terms['trade_id'], 'agreement_id': accept['payload']['agreement_id'],
            'context_json': json.dumps(context), 'keys': {'identity_pubkey': order['author_pubkey']}, 'binding': {'order_revision': '1', 'swap_revision': '7'},
            'review': {'format': 'purity-browser-cancellation-review-v1', 'decision': 'passes_declared_cancellation_assumptions', 'leg': 'first', 'profile': terms['first']['chain_profile'],
                'original_txid': 'a' * 64, 'cancel_txid': 'e' * 64, 'cancel_wtxid': 'f' * 64, 'cancel_block': self.core['cancel']['block_hash'], 'cancel_height': '102',
                'confirmations': '1', 'chainwork_delta': '0' * 63 + '2', 'reorg_history': 'verified_supplied_recorded_paths', 'history_scope': 'supplied_records_only',
                'policy': {'chain': {'min_confirmations': '1', 'min_chainwork_delta': '2', 'max_recent_reorg_depth': '0', 'max_age': '30'}, 'max_clock_uncertainty': '0', 'clock_uncertainty_seconds': '0', 'recent_reorg_depth': '0'}, 'recorded_history_digest': 'cd' * 32, 'verified_reorg_floor': '0', 'unanchored_spend_count': '0', **flags}}}
        after = copy.deepcopy(before); after.update(reserved_amount='0', available_amount='100'); after['entries'].append({'kind': 'Resolution', 'record_json': json.dumps(record), 'recorded_at_utc': '1800000000'})
        decision = {'format': 'purity-browser-inventory-commit-v1', 'context': record['context'], 'trade_id': terms['trade_id'], 'order_revision': '2', 'swap_revision': '8', 'duplicate': False, **flags, 'inventory_release_authorized': True}
        observations = {stage: {'round': str(i + 1), 'legs': {n: {**self.fixture['contracts'][n], **self.core[stage][n], 'known_output_count': 0, 'known_spend_count': 0, 'match_count': 0, 'error': None, 'reorg_seen': False} for n in ['first', 'second']}} for i, stage in enumerate(['before', 'after'])}
        self.result = {'format': 'purity-browser-core-cancelled-inventory-v1', 'role': 'Initiator', 'leg': 'first', 'source_order_revision': '1', 'result_order_revision': '2', 'source_swap_revision': '7', 'result_swap_revision': '8',
            'before_ledger_json': json.dumps(before), 'ledger_json': json.dumps(after), 'checkpoint_ledger_json': json.dumps(after), 'confirmed': self.core['cancel'], 'decision': decision,
            'cold_swap_revision': '10', 'duplicate': {**decision, 'swap_revision': '10', 'duplicate': True, 'inventory_release_authorized': False}, 'proof_requests': 1, 'approval_requests': 1,
            'source_history_preserved': True, 'source_watch_preserved': True, 'cold_history_preserved': True, 'state': {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True, 'funding_released': True, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': True},
            'observations': observations, 'peer_observations': copy.deepcopy(observations), 'uploads': ['funding_preflight', 'broadcast', 'funding_preflight', 'broadcast']}

    def test_tls_release_requires_both_original_and_imported_obligations(self):
        tls={'frontend':'https://127.0.0.1:18443','relays':['wss://127.0.0.1:19001/ws','wss://127.0.0.1:19002/ws'],'chains':['https://127.0.0.1:19101/v1/query','https://127.0.0.1:19102/v1/query']}
        self.fixture.update(tls=tls,chains=[{'config':{'endpoint':e}} for e in tls['chains']])
        hosts=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org'];origins=sorted([tls['frontend'],*[e.removesuffix('/v1/query') for e in tls['chains']]])
        self.result['tls_evidence']={'format':'purity-browser-normal-tls-v1','normal_verification':True,'secure_context':True,'frontend':tls['frontend'],'https_chain_endpoints':tls['chains'],'wss_relay_endpoints':tls['relays'],'security':{'issuer':'Purity isolated browser test CA','protocol':'TLS 1.3','subjectName':'localhost'},'actors':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':sorted(tls['relays']),'unexpected_egress':0} for r in ['Initiator','Participant']},'recovery_contexts':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':[],'unexpected_egress':0} for r in ['Initiator','Participant']}}
        flags=['source_isolated','import_isolated','watch_isolated','source_history_preserved','watch_history_preserved','outbox_preserved','checkpoint_preserved','state_preserved','watch_continued','ordinary_mutation_rejected']
        self.result['tls_recovery']={'format':'purity-browser-refund-tls-import-v1','actors':{r:{**{k:True for k in flags},'raw_uploads':0} for r in ['Initiator','Participant']}}
        validate_result(self.fixture,self.result,self.core)
        for change in [lambda v:v.pop('tls_evidence'),lambda v:v.pop('tls_recovery'),lambda v:v['tls_recovery']['actors']['Initiator'].update(raw_uploads=1),lambda v:v['tls_recovery']['actors']['Participant'].update(watch_continued=False),lambda v:v['tls_recovery']['actors']['Initiator'].update(checkpoint_preserved=False),lambda v:v['tls_recovery']['actors'].pop('Participant'),lambda v:v['tls_evidence']['actors']['Participant'].update(allowed_ws_urls=[]),lambda v:v['tls_evidence']['recovery_contexts']['Initiator'].update(blocked_http_hosts=[])]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):validate_result(self.fixture,value,self.core)

    def test_positive_confirmed_input_conflict_releases_only_the_exact_reservation(self):
        validate_result(self.fixture, self.result, self.core)
        result = copy.deepcopy(self.result); result['uploads'].insert(0, 'funding_preflight'); validate_result(self.fixture, result, self.core)

    def test_foreign_or_unconfirmed_cancel_and_incomplete_history_are_rejected(self):
        for field, value in [('cancel_txid', 'aa' * 32), ('cancel_wtxid', 'bb' * 32), ('original_txid', 'ff' * 32), ('profile', 'ee' * 32), ('confirmations', '0'), ('verified_reorg_floor', '1'), ('unanchored_spend_count', '1'), ('history_scope', 'caller_claim'), ('inventory_release_authorized', True), ('policy', {'chain': {'max_age': '120'}})]:
            result = copy.deepcopy(self.result); ledger = json.loads(result['ledger_json']); record = json.loads(ledger['entries'][-1]['record_json']); record['body']['review'][field] = value; ledger['entries'][-1]['record_json'] = json.dumps(record); result['ledger_json'] = result['checkpoint_ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)

    def test_lost_history_stopped_watch_or_new_funds_permission_is_rejected(self):
        changes = [lambda r: r['peer_observations']['after'].update(round='1'), lambda r: r['peer_observations']['after']['legs']['second'].update(error='stopped'), lambda r: r.update(source_history_preserved=False), lambda r: r.update(cold_history_preserved=False), lambda r: r.update(proof_requests=True), lambda r: r.update(cold_swap_revision='7'), lambda r: r['duplicate'].update(swap_revision='8'),
            lambda r: r['state'].update(secret_exposure_possible=True), lambda r: r['decision'].update(broadcast_authorized=True), lambda r: r['duplicate'].update(inventory_release_authorized=True),
            lambda r: r['observations']['after'].update(round='1'), lambda r: r['observations']['after']['legs']['first'].update(tip_height='102'), lambda r: r['observations']['before']['legs']['first'].update(known_output_count=1), lambda r: r['observations']['before']['legs']['first'].update(tip_height='101')]
        for change in changes:
            result = copy.deepcopy(self.result); change(result)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)

    def test_result_amount_checkpoint_or_predecessor_counter_cannot_be_substituted(self):
        for field in ['remaining_amount', 'reserved_amount', 'available_amount']:
            result = copy.deepcopy(self.result); ledger = json.loads(result['ledger_json']); ledger[field] = '1'; result['ledger_json'] = result['checkpoint_ledger_json'] = json.dumps(ledger)
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)
        for field in ['result_order_revision', 'result_swap_revision', 'checkpoint_ledger_json']:
            result = copy.deepcopy(self.result); result[field] = '1'
            with self.assertRaises(ValueError): validate_result(self.fixture, result, self.core)


if __name__ == '__main__':
    unittest.main()
