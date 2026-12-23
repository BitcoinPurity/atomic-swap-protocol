import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_control_live import validate_result, validate_settlement_reviews


class BrowserControlResultTests(unittest.TestCase):
    def setUp(self):
        self.fixture = {'candidates': [{'leg': leg, 'core': {'txid': str(i) * 64}, 'context': {'accept': {'payload': {'settlement': {leg: {'refund_locktime': str(i * 100)}}}}}} for leg, i in [('first', 1), ('second', 2)]]}
        self.core = {name: {'txid': str(i) * 64, 'wtxid': 'a' * 64, 'block_hash': 'b' * 64, 'height': '110', 'confirmations': '1'} for name, i in [('confirm_first_funding', 1), ('confirm_second_funding', 2), ('confirm_first_refund', 3), ('confirm_second_refund', 4)]}
        self.core['mature_refunds'] = {leg: {'locktime': str(i * 100), 'tip_mtp': str(i * 100 + 1)} for leg, i in [('first', 1), ('second', 2)]}
        self.result = {name: copy.deepcopy(self.core[action]) for name, action in [('firstFunding', 'confirm_first_funding'), ('secondFunding', 'confirm_second_funding'), ('InitiatorRefund', 'confirm_first_refund'), ('ParticipantRefund', 'confirm_second_refund'), ('maturity', 'mature_refunds')]}
        self.result['actors'] = {role: {'role': role, 'paused': True, 'state': {'role': role, 'ready_sent': True, 'peer_ready': True, 'watch_installed': True, 'funding_released': True, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': True}, 'refund_count': 1, 'attempt_count': 1, 'receipt_retained': True, 'outbox_retained': True, 'public_secret': False, 'approvals': ['QUEUE_FUNDING', 'BROADCAST_FUNDING', 'STAGE_EMERGENCY_REFUND', 'BROADCAST_EMERGENCY_REFUND'], 'uploads': ['funding_preflight', 'broadcast', 'funding_preflight', 'broadcast']} for role in ['Initiator', 'Participant']}
        self.result['limits'] = ['isolated regtest only']

    def test_live_negotiation_refund_requires_bound_source_and_peer_notices(self):
        context={'order':{'event_id':'a'*64,'author_pubkey':'1'*64},'take':{'event_id':'b'*64,'author_pubkey':'2'*64},'accept':{'event_id':'c'*64,'payload':{'trade_id':'d'*64,'agreement_id':'e'*64,'reservation_deadline':'200','settlement':{'trade_id':'d'*64,'initiator_party':'maker','first':{'refund_locktime':'100'},'second':{'refund_locktime':'200'}}}},'asset_limits':{},'now_utc':'100'}
        for candidate in self.fixture['candidates']:candidate['context']=context
        self.fixture['negotiation']=True
        self.result['negotiation']={'format':'purity-browser-core-negotiation-v1','order_id':context['order']['event_id'],'take_id':context['take']['event_id'],'accept_id':context['accept']['event_id'],'trade_id':'d'*64,'agreement_id':'e'*64,'discovery':{'maker_relays':2,'taker_relays':2,'order_seen':True},'actors':{}}
        for party,role,peer in [('maker','Initiator','confirm_second_funding'),('taker','Participant','confirm_first_funding')]:
            own=context['order' if party=='maker' else 'take'];self.result['negotiation']['actors'][party]={'actor_pubkey':own['author_pubkey'],'source_id':own['event_id'],'role':role,'context_json':json.dumps({**context,'now_utc':'101'}),'ready_before':False,'funding_before':False,'secret_exposure_before':False,'recovery_only_before':False,'private_transport':['accepted','accepted'],'peer_received':[1,0],'binding_preserved':True,'ready_delivery':['accepted','accepted'],'ready_received':[1,0],'funding_notice_delivery':['accepted','accepted'],'funding_notice_received':[1,0],'peer_ready':True,'peer_notice_txid':self.core[peer]['txid']}
        validate_result(self.fixture,self.result,self.core)
        for change in [lambda v:v.pop('negotiation'),lambda v:v['negotiation']['actors']['maker'].update(binding_preserved=False),lambda v:v['negotiation']['actors']['taker'].update(peer_notice_txid='f'*64),lambda v:v['negotiation']['actors']['maker'].update(ready_received=[0,0])]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):validate_result(self.fixture,value,self.core)

    def test_refund_tls_requires_both_independent_import_observations_and_preservation(self):
        tls={'frontend':'https://127.0.0.1:18443','relays':['wss://127.0.0.1:19001/ws','wss://127.0.0.1:19002/ws'],'chains':['https://127.0.0.1:19101/v1/query','https://127.0.0.1:19102/v1/query']}
        self.fixture['tls']=tls;self.fixture['chains']=[{'config':{'endpoint':e}} for e in tls['chains']]
        hosts=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org'];origins=sorted([tls['frontend'],*[e.removesuffix('/v1/query') for e in tls['chains']]])
        self.result['tls_evidence']={'format':'purity-browser-normal-tls-v1','normal_verification':True,'secure_context':True,'frontend':tls['frontend'],'https_chain_endpoints':tls['chains'],'wss_relay_endpoints':tls['relays'],'security':{'issuer':'Purity isolated browser test CA','protocol':'TLS 1.3','subjectName':'localhost'},'actors':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':sorted(tls['relays']),'unexpected_egress':0} for r in ['Initiator','Participant']},'recovery_contexts':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':origins,'allowed_ws_urls':[],'unexpected_egress':0} for r in ['Initiator','Participant']}}
        self.result['tls_recovery']={'format':'purity-browser-refund-tls-import-v1','actors':{r:{'source_isolated':True,'import_isolated':True,'watch_isolated':True,'source_history_preserved':True,'watch_history_preserved':True,'outbox_preserved':True,'checkpoint_preserved':True,'state_preserved':True,'watch_continued':True,'ordinary_mutation_rejected':True,'raw_uploads':0} for r in ['Initiator','Participant']}}
        validate_result(self.fixture,self.result,self.core)
        for change in [lambda v:v.pop('tls_evidence'),lambda v:v.pop('tls_recovery'),lambda v:v.update(tls_recovery=None),lambda v:v['tls_recovery']['actors']['Participant'].update(watch_continued=False),lambda v:v['tls_recovery']['actors']['Initiator'].update(raw_uploads=1),lambda v:v['tls_recovery']['actors']['Initiator'].update(checkpoint_preserved=False),lambda v:v['tls_recovery']['actors']['Initiator'].update(state_preserved=False),lambda v:v['tls_recovery']['actors']['Initiator'].update(source_history_preserved=False),lambda v:v['tls_recovery']['actors'].pop('Participant'),lambda v:v['tls_evidence']['recovery_contexts']['Participant'].update(blocked_http_hosts=[])]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):validate_result(self.fixture,value,self.core)

    def test_both_funded_parties_keep_observation_isolation_and_refund(self):
        validate_result(self.fixture, self.result, self.core)

    def test_mismatched_refund_or_funding_chain_results_are_rejected(self):
        for mutate in [lambda v: v['firstFunding'].update(txid='9' * 64), lambda v: v['ParticipantRefund'].update(confirmations='0'), lambda v: v.pop('InitiatorRefund')]:
            value = copy.deepcopy(self.result); mutate(value)
            with self.assertRaises(ValueError):
                validate_result(self.fixture, value, self.core)

    def test_mtp_must_strictly_exceed_each_agreed_lock(self):
        core = copy.deepcopy(self.core); result = copy.deepcopy(self.result)
        for value in [core['mature_refunds']['first'], result['maturity']['first']]:
            value['tip_mtp'] = value['locktime']
        with self.assertRaises(ValueError):
            validate_result(self.fixture, result, core)

    def test_receipt_cannot_claim_resumption_finality_or_secret_revelation(self):
        for change in [lambda a: a.update(paused=False), lambda a: a.update(receipt_retained=False), lambda a: a.update(public_secret=True), lambda a: a.update(attempt_count=True), lambda a: a['state'].update(settled=True), lambda a: a['state'].update(recovery_only=False), lambda a: a.update(approvals=['QUEUE_FUNDING'])]:
            value = copy.deepcopy(self.result); change(value['actors']['Participant'])
            with self.assertRaises(ValueError):
                validate_result(self.fixture, value, self.core)

    def test_settlement_review_matches_both_exact_core_refunds_without_releasing_inventory(self):
        reviews = self.settlement_reviews()
        validate_settlement_reviews(self.fixture, reviews, self.core)

    def settlement_reviews(self):
        review = {'format': 'purity-browser-settlement-review-v1', 'outcome': 'refunded', 'reorg_history': 'caller_must_verify',
            **{k: False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']}}
        for leg, action, index in [('first', 'confirm_first_refund', 0), ('second', 'confirm_second_refund', 1)]:
            chain = self.core[action]
            review[leg] = {'outpoint_txid': self.fixture['candidates'][index]['core']['txid'], 'outpoint_vout': '0', 'status': 'confirmed_spent',
                'spend': {'txid': chain['txid'], 'wtxid': chain['wtxid'], 'block_hash': chain['block_hash'], 'confirmations': '1', 'branch': 'refund', 'agreed_payment': True, 'chainwork_delta': '0' * 63 + '2'}}
        return {role: {'reviewed': copy.deepcopy(review), 'rejected_policy_cases': 2, 'journal_unchanged': True} for role in ['Initiator', 'Participant']}

    def test_settlement_review_rejects_missing_pair_wrong_spend_work_or_permissions(self):
        for change in [lambda v: v.pop('Participant'), lambda v: v['Initiator'].update(journal_unchanged=False), lambda v: v['Participant'].update(rejected_policy_cases=1), lambda v: v['Initiator']['reviewed'].update(inventory_release_authorized=True), lambda v: v['Participant']['reviewed']['first']['spend'].update(txid='f' * 64), lambda v: v['Participant']['reviewed']['second']['spend'].update(branch='redeem'), lambda v: v['Initiator']['reviewed']['first']['spend'].update(chainwork_delta='0' * 64)]:
            value = self.settlement_reviews(); change(value)
            with self.assertRaises(ValueError):
                validate_settlement_reviews(self.fixture, value, self.core)


    def test_recorded_history_review_requires_native_digest_floors_scope_and_same_spends(self):
        reviews = self.settlement_reviews()
        for entry in reviews.values():
            entry['history_reviewed'] = {**copy.deepcopy(entry['reviewed']), 'reorg_history': 'verified_supplied_recorded_paths',
                'recorded_history_digest': 'c' * 64, 'first_verified_reorg_floor': '0', 'second_verified_reorg_floor': '0',
                'first_unanchored_spend_count': '0', 'second_unanchored_spend_count': '0', 'history_scope': 'supplied_records_only'}
            entry['history_record_count'] = 2
        for entry in reviews.values():
            entry['reviewed']['first']['checked_at_utc'] = '1800000000'
            entry['history_reviewed']['first']['checked_at_utc'] = '1800000001'
        validate_settlement_reviews(self.fixture, reviews, self.core)
        for change in [lambda e: e['history_reviewed'].update(recorded_history_digest='bad'), lambda e: e['history_reviewed'].update(first_verified_reorg_floor='1'), lambda e: e['history_reviewed'].update(history_scope='all_records'), lambda e: e.update(history_record_count=0), lambda e: e['history_reviewed']['second']['spend'].update(txid='f' * 64), lambda e: e['history_reviewed'].update(inventory_release_authorized=True)]:
            value = copy.deepcopy(reviews); change(value['Initiator'])
            with self.assertRaises(ValueError):
                validate_settlement_reviews(self.fixture, value, self.core)

    def test_complete_journal_review_binds_source_identity_history_and_read_only_scope(self):
        context = self.fixture['candidates'][0]['context']
        context.update(order={'author_pubkey': '5' * 64}, take={'author_pubkey': '6' * 64})
        context['accept']['payload'].update(agreement_id='e' * 64)
        context['accept']['payload']['settlement'].update(trade_id='d' * 64, initiator_party='maker')
        reviews = self.settlement_reviews()
        for role, entry in reviews.items():
            for leg in ['first', 'second']:
                entry['reviewed'][leg].update(binding_type='notice', notice_event_id='7' * 64, observed_at_utc='1800000000', checked_at_utc='1800000000', expires_at_utc='1800000120')
            assessment = {**copy.deepcopy(entry['reviewed']), 'reorg_history': 'verified_supplied_recorded_paths',
                'recorded_history_digest': 'c' * 64, 'first_verified_reorg_floor': '0', 'second_verified_reorg_floor': '0',
                'first_unanchored_spend_count': '0', 'second_unanchored_spend_count': '0', 'history_scope': 'supplied_records_only'}
            for leg in ['first', 'second']:
                assessment[leg].update(observed_at_utc='1800000001', checked_at_utc='1800000001', expires_at_utc='1800000121')
            assessment['first' if role == 'Initiator' else 'second'].update(binding_type='frozen', notice_event_id=None)
            history = {leg: {'anchors': [{'spending_txid': assessment[leg]['spend']['txid'], 'spending_block': 'b' * 64, 'spending_height': '110',
                'tip': {'tip_hash': 'a' * 64, 'tip_height': '110', 'tip_chainwork': '0' * 63 + '2', 'observed_at_utc': '1800000000'}}],
                'prior_tip': None, 'prior_tips': [{'tip_hash': 'a' * 64, 'tip_height': '110', 'tip_chainwork': '0' * 63 + '2', 'observed_at_utc': '1800000000'}],
                'prior_reorg_depth': '0', 'observation_fault': False, 'unanchored_spend_count': '0'} for leg in ['first', 'second']}
            entry['journal_reviewed'] = {'format': 'purity-browser-journal-settlement-review-v1', 'trade_id': 'd' * 64, 'agreement_id': 'e' * 64,
                'local_author_pubkey': ('5' if role == 'Initiator' else '6') * 64, 'journal_revision': '10', 'writer_epoch': '1', 'state_digest': '9' * 64,
                'source_digest': '8' * 64, 'checked_at_utc': '1800000000', 'expires_at_utc': '1800000030', 'history': history, 'assessment': assessment,
                **{k: False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']}}
            entry['journal_source_binding'] = {'journal_revision': '10', 'writer_epoch': '1', 'state_digest': '9' * 64}
        validate_settlement_reviews(self.fixture, reviews, self.core)
        for change in [lambda e: e['journal_reviewed'].update(source_digest='bad'), lambda e: e['journal_reviewed'].update(local_author_pubkey='0' * 64),
                lambda e: e['journal_reviewed'].update(journal_revision='11'), lambda e: e['journal_reviewed'].update(inventory_release_authorized=True),
                lambda e: e['journal_reviewed'].update(expires_at_utc='1800000031'), lambda e: e['journal_reviewed']['history']['first'].update(anchors=[]),
                lambda e: e['journal_reviewed']['history']['second'].update(observation_fault=True), lambda e: e['journal_reviewed']['assessment']['first']['spend'].update(txid='f' * 64),
                lambda e: e['journal_reviewed']['assessment']['first'].update(binding_type='notice'), lambda e: e['journal_reviewed']['assessment']['second'].update(notice_event_id='0' * 64),
                lambda e: e['journal_reviewed']['assessment']['first'].update(expires_at_utc='1800000999')]:
            value = copy.deepcopy(reviews); change(value['Initiator'])
            with self.assertRaises(ValueError):
                validate_settlement_reviews(self.fixture, value, self.core)


if __name__ == '__main__':
    unittest.main()
