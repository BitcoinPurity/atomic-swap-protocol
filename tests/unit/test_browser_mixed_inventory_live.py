import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import browser_control_live as driver


class BrowserMixedInventoryTests(unittest.TestCase):
    def fixture(self, redeem_leg='first', party='maker'):
        context = {'order': {'event_id': 'a'*64, 'author_pubkey': 'b'*64, 'payload': {'amount': '100'}},
            'take': {'event_id': 'c'*64, 'author_pubkey': '9'*64}, 'asset_limits': {},
            'accept': {'event_id': 'd'*64, 'payload': {'agreement_id': 'e'*64, 'fill_amount': '100',
                'settlement': {'trade_id': 'f'*64, 'initiator_party': party,
                    **{leg: {'refund_locktime': '500000001', 'chain_profile': str(i)*64} for i, leg in enumerate(['first', 'second'], 1)}}}}}
        fixture = {'mixed_redeem_leg': redeem_leg, 'candidates': [{'context': context, 'core': {'txid': str(i)*64}} for i in [1, 2]]}
        core = {'mature_refunds': {leg: {'locktime': '500000001', 'tip_mtp': '500000002'} for leg in ['first', 'second']}}
        ledger = {'order_id': 'a'*64, 'maker_pubkey': 'b'*64, 'order_json': json.dumps(context['order']),
            'asset_limits_json': '{}', 'remaining_amount': '100', 'reserved_amount': '100', 'available_amount': '0',
            'entries': [{'kind': 'Accept', 'take_json': json.dumps(context['take']), 'accept_json': json.dumps(context['accept'])}]}
        legs = {}
        for i, leg in enumerate(['first', 'second'], 1):
            branch = 'redeem' if leg == redeem_leg else 'refund'
            core[f'confirm_{leg}_funding'] = {'txid': str(i)*64, 'wtxid': '3'*64, 'block_hash': '4'*64, 'height': '103', 'confirmations': '1'}
            core[f'confirm_{leg}_{branch}'] = {'txid': str(i+4)*64, 'wtxid': '7'*64, 'block_hash': '8'*64, 'height': '110', 'confirmations': '1'}
            legs[leg] = {'trade_id': 'f'*64, 'agreement_id': 'e'*64, 'accept_event_id': 'd'*64,
                'profile': context['accept']['payload']['settlement'][leg]['chain_profile'], 'leg': leg,
                'outpoint_txid': str(i)*64, 'outpoint_vout': '0', 'status': 'confirmed_spent',
                'spend': {**core[f'confirm_{leg}_{branch}'], 'branch': branch, 'agreed_payment': True, 'secret_publicly_observed': branch == 'redeem'},
                **{flag: False for flag in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated']}}
        inventory = {'format': 'purity-browser-core-mixed-inventory-v1', 'role': 'Initiator' if party == 'maker' else 'Participant',
            'before_ledger_json': json.dumps(ledger), 'ledger_json': json.dumps(ledger), 'source_order_revision': '1', 'result_order_revision': '1',
            'proof_requests': 0, 'approval_requests': 0, 'network_sends': 0, 'rejected_attempts': 2,
            **{flag: True for flag in ['order_recovery_only', 'swap_recovery_only', 'swap_unchanged', 'checkpoint_absent', 'cold_ledger_preserved', 'cold_history_preserved', 'private_sender_rejected']}}
        actors = {role: {'legs': copy.deepcopy(legs), 'settlement_rejected': True, 'settlement_callback_count': 0,
            'journal_review_rejected': True, 'journal_unchanged': True, 'cold_history_preserved': True,
            'recovery_only': True, 'paused': True} for role in ['Initiator', 'Participant']}
        for role, actor in actors.items():
            maker = (role == 'Initiator') == (party == 'maker')
            for observed in actor['legs'].values():
                observed['local_author_pubkey'] = context['order' if maker else 'take']['author_pubkey']
        result = {'firstFunding': core['confirm_first_funding'], 'secondFunding': core['confirm_second_funding'],
            'maturity': core['mature_refunds'], 'spends': {leg: core[f'confirm_{leg}_{"redeem" if leg == redeem_leg else "refund"}'] for leg in ['first', 'second']},
            'actors': actors, 'inventory_result': inventory, 'limits': []}
        return fixture, result, core

    def test_tls_mixed_requires_fresh_isolated_imports_and_official_denial(self):
        fixture,result,core=self.fixture();tls={'frontend':'https://127.0.0.1:18443','relays':['wss://127.0.0.1:19001/ws','wss://127.0.0.1:19002/ws'],'chains':['https://127.0.0.1:19101/v1/query','https://127.0.0.1:19102/v1/query']};fixture.update(tls=tls,chains=[{'config':{'endpoint':e}} for e in tls['chains']])
        hosts=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org'];origins=sorted([tls['frontend'],*[e.removesuffix('/v1/query') for e in tls['chains']]])
        result['tls_evidence']={'format':'purity-browser-normal-tls-v1','normal_verification':True,'secure_context':True,'frontend':tls['frontend'],'https_chain_endpoints':tls['chains'],'wss_relay_endpoints':tls['relays'],'security':{'issuer':'Purity isolated browser test CA','protocol':'TLS 1.3','subjectName':'localhost'},'actors':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':sorted(tls['relays']),'unexpected_egress':0} for r in ['Initiator','Participant']},'recovery_contexts':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':[],'unexpected_egress':0} for r in ['Initiator','Participant']}}
        result['tls_recovery']={'format':'purity-browser-refund-tls-import-v1','actors':{r:{'source_isolated':True,'import_isolated':True,'watch_isolated':True,'source_history_preserved':True,'watch_history_preserved':True,'outbox_preserved':True,'checkpoint_preserved':True,'state_preserved':True,'watch_continued':True,'ordinary_mutation_rejected':True,'raw_uploads':0} for r in ['Initiator','Participant']}}
        driver.validate_mixed_result(fixture,result,core)
        for change in [lambda r:r.pop('tls_evidence'),lambda r:r['tls_recovery']['actors']['Initiator'].update(raw_uploads=1),lambda r:r['tls_recovery']['actors']['Participant'].update(state_preserved=False),lambda r:r['tls_evidence']['actors']['Initiator'].update(blocked_ws_hosts=[])]:
            value=copy.deepcopy(result);change(value)
            with self.assertRaises(ValueError):driver.validate_mixed_result(fixture,value,core)

    def test_negotiated_mixed_preserves_source_and_private_control_binding(self):
        fixture,result,core=self.fixture();context=fixture['candidates'][0]['context'];context['now_utc']='100';context['accept']['payload'].update(trade_id='f'*64,reservation_deadline='200');fixture['negotiation']=True
        ledger=json.loads(result['inventory_result']['ledger_json']);ledger['entries'][0]['accept_json']=json.dumps(context['accept']);result['inventory_result'].update(ledger_json=json.dumps(ledger),before_ledger_json=json.dumps(ledger))
        result['negotiation']={'format':'purity-browser-core-negotiation-v1','order_id':'a'*64,'take_id':'c'*64,'accept_id':'d'*64,'trade_id':'f'*64,'agreement_id':'e'*64,'discovery':{'maker_relays':2,'taker_relays':2,'order_seen':True},'actors':{}}
        for party,role,peer in [('maker','Initiator','confirm_second_funding'),('taker','Participant','confirm_first_funding')]:
            own=context['order' if party=='maker' else 'take'];result['negotiation']['actors'][party]={'actor_pubkey':own['author_pubkey'],'source_id':own['event_id'],'role':role,'context_json':json.dumps({**context,'now_utc':'101'}),'ready_before':False,'funding_before':False,'secret_exposure_before':False,'recovery_only_before':False,'private_transport':['accepted','accepted'],'peer_received':[1,0],'binding_preserved':True,'ready_delivery':['accepted','accepted'],'ready_received':[1,0],'funding_notice_delivery':['accepted','accepted'],'funding_notice_received':[1,0],'peer_ready':True,'peer_notice_txid':core[peer]['txid']}
        driver.validate_mixed_result(fixture,result,core)
        for change in [lambda r:r.pop('negotiation'),lambda r:r['negotiation']['actors']['maker'].update(binding_preserved=False),lambda r:r['negotiation']['actors']['taker'].update(peer_notice_txid='0'*64)]:
            value=copy.deepcopy(result);change(value)
            with self.assertRaises(ValueError):driver.validate_mixed_result(fixture,value,core)

    def test_both_mixed_directions_keep_the_original_signed_reservation(self):
        for leg in ['first', 'second']:
            for party in ['maker', 'taker']:
                driver.validate_mixed_result(*self.fixture(leg, party))

    def test_false_terminal_or_changed_core_spender_and_source_are_rejected(self):
        for change in [lambda r: r['actors']['Initiator']['legs']['first']['spend'].update(branch='refund'),
                lambda r: r['actors']['Participant']['legs']['second']['spend'].update(txid='9'*64),
                lambda r: r['actors']['Participant']['legs']['first'].update(profile='9'*64),
                lambda r: r['actors']['Initiator']['legs']['first'].update(local_author_pubkey='0'*64),
                lambda r: r['inventory_result'].update(ledger_json='{}'),
                lambda r: r['inventory_result'].update(result_order_revision='2')]:
            fixture, result, core = self.fixture(); change(result)
            with self.assertRaises(ValueError): driver.validate_mixed_result(fixture, result, core)

    def test_approval_upload_checkpoint_and_nonboolean_evidence_are_rejected(self):
        for key, value in [('proof_requests', 1), ('approval_requests', 1), ('network_sends', 1),
                ('checkpoint_absent', False), ('swap_unchanged', 1), ('rejected_attempts', True)]:
            fixture, result, core = self.fixture(); result['inventory_result'][key] = value
            with self.assertRaises(ValueError): driver.validate_mixed_result(fixture, result, core)
        fixture, result, core = self.fixture(); result['actors']['Initiator']['legs']['first']['funds_authorized'] = True
        with self.assertRaises(ValueError): driver.validate_mixed_result(fixture, result, core)
