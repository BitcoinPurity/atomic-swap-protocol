import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_refund_live import validate_refund_result, validate_coverage


class BrowserRefundLiveTests(unittest.TestCase):
    def setUp(self):
        self.case = {'side': 'SELL', 'initiator': 'maker', 'leg': 'first', 'actor': 'actor',
            'context': {'accept': {'event_id': 'accept', 'payload': {'agreement_id': 'agreement', 'settlement': {
                'trade_id': 'trade', 'first': {'chain_profile': 'pur', 'refund_locktime': '1000'}}}}},
            'expected_funding': {'txid': 'funding', 'wtxid': 'funding-w', 'signed_tx_hex': 'funding-raw'},
            'refund': {'request': {'fee_sat': '1000', 'local_fee_cap': '2000', 'local_min_net_amount': '98000', 'signature_hex': 'sig'}, 'expected': {'txid': 'refund', 'raw': 'refund-raw'}}}
        record = {'format': 'purity-browser-refund-v1', 'frozen_funding_txid': 'funding', 'frozen_funding_wtxid': 'funding-w',
            'signed_tx_hex': 'refund-raw', 'txid': 'refund', 'wtxid': 'refund-w', 'tip_mtp': '1001',
            'request_json': json.dumps(self.case['refund']['request']), 'funds_authorized': False, 'broadcast_authorized': False,
            'secret_exposure_authorized': False, 'funding_observation': {'trade_id': 'trade', 'agreement_id': 'agreement',
                'accept_event_id': 'accept', 'local_author_pubkey': 'actor', 'leg': 'first', 'profile': 'pur',
                'txid': 'funding', 'wtxid': 'funding-w'}}
        action = {'action_id': 'refund:refund', 'kind': 'BROADCAST_REFUND', 'payload': {'type': 'BROADCAST_REFUND', 'txid': 'refund', 'raw_hex': 'refund-raw'}, 'acknowledged': False}
        state = {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True,
            'funding_released': True, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': False}
        self.before = {'trade_id': 'trade', 'agreement_id': 'agreement', 'state': state,
            'private_material': {'queued_refund': {'record': record}, 'refund_attempt_1': {'action_id': 'refund:refund', 'assessment': {'record': copy.deepcopy(record)}}},
            'runtime': {'refund_deliveries': [{'index': '1', 'result': {'state': 'accepted', 'txid': 'refund'}}]}, 'outbox': [action]}
        spend = {'branch': 'refund', 'agreed_payment': True, 'secret_hex': None, 'spending_txid': 'refund',
            'spending_wtxid': 'refund-w', 'spending_tx_hex': 'refund-raw', 'funding_observation': {'funding': {'spend': {'block_hash': 'block'}}}}
        confirmed = copy.deepcopy(self.before);confirmed['private_material']['funding_spend_1'] = spend
        confirmed['runtime']['funding_observation'] = {'status': 'confirmed_spent', 'funding': {'spend': {'txid': 'refund', 'block_hash': 'block'}}}
        removed = copy.deepcopy(confirmed);removed['runtime']['watch'] = {'paused': True};removed['state']['recovery_only'] = True
        removed['runtime']['funding_observation'] = {'status': 'confirmed_no_confirmed_spend'}
        reincluded = copy.deepcopy(confirmed);reincluded['state']['recovery_only'] = True;reincluded['private_material']['funding_spend_2'] = copy.deepcopy(spend)
        reincluded['private_material']['funding_spend_2']['funding_observation']['funding']['spend']['block_hash'] = 'new-block'
        reincluded['runtime']['funding_observation']['funding']['spend']['block_hash'] = 'new-block'
        reopened = copy.deepcopy(reincluded);reopened['state']['recovery_only'] = True
        self.result = {'initial_refund_raw_uploads': [{'operation':op,'approved':True,'attempt_persisted':True} for op in ['funding_preflight','broadcast']], 'before': self.before, 'confirmed': confirmed, 'removed': removed, 'reincluded': reincluded,
            'reopened': reopened, 'grants': ['QUEUE_FUNDING', 'BROADCAST_FUNDING', 'QUEUE_REFUND', 'BROADCAST_REFUND'], 'reopen_denied': True}
        self.core = {'funding_txid': 'funding', 'funding_wtxid': 'funding-w', 'refund_txid': 'refund', 'refund_wtxid': 'refund-w',
            'refund_raw': 'refund-raw', 'original_block': 'block', 'reincluded_block': 'new-block', 'refund_parent_mtp': '1001', 'utxo_spent': True}

        self.case['chains']=[{'chain':'purity','config':{'expected_profile_id':'pur'}}]
        output={'amount_sat':'100000','script_pubkey':'script','confirmations':'7','coinbase':False}
        hint={'source':'core_outpoint_hint','txid':'funding','vout':'0','tip_hash':'tip','tip_height':'7','tip_mtp':'1001','tip_chainwork':'work','node_version':'290400','mempool_sequence':'7','rbf':'unknown','chain_utxo':output,'mempool_utxo':output,'spend':None,'funds_authorized':False,'broadcast_authorized':False}
        self.case['context']['accept']['payload']['settlement']['first']['amount']='100000'
        obs=self.result['before']['private_material']['queued_refund']['record']['funding_observation']
        obs.update({'tip_hash':'tip','tip_height':'7','tip_chainwork':'work','funding':{'script_pubkey':'script','confirmations':'7'}})
        self.result['confirmed']['runtime']['funding_observation'].update({'tip_hash':'newtip','tip_height':'8','tip_chainwork':'newwork'})
        self.result['node_unspent']=copy.deepcopy(hint)
        self.result['node_mempool']={**copy.deepcopy(hint),'mempool_utxo':None,'spend':{'txid':'refund','wtxid':'refund-w','raw_hex':'refund-raw'},'mempool_sequence':'8'}
        self.result['node_confirmed']={**copy.deepcopy(hint),'tip_hash':'newtip','tip_height':'8','tip_chainwork':'newwork','chain_utxo':None,'mempool_utxo':None,'spend':None,'mempool_sequence':'9'}
        record=self.result['before']['private_material']['queued_refund']['record']
        record.update(unsigned_tx_hex='unsigned-refund',frozen_at_utc='100')
        self.case['context']['accept']['payload']['settlement']['first']['refund_pubkey']='refund-pubkey'
        params={k:v for k,v in self.case['refund']['request'].items() if k!='signature_hex'}
        self.result['unsigned_plan']={'format':'purity-browser-refund-plan-v1','frozen_funding_txid':'funding','frozen_funding_wtxid':'funding-w','frozen_at_utc':'100','parameters_json':json.dumps(params),
            'funding_observation':copy.deepcopy(record['funding_observation']),'tip_mtp':'1001','refund_locktime':'1000','spend_request_json':json.dumps({'leg':'first','branch':'refund','funding_txid':'funding','funding_vout':'0',**params}),
            'template':{'unsigned_tx_hex':'unsigned-refund','txid':'refund','branch':'refund','signing_pubkey':'refund-pubkey'},'prepared_at_utc':'100','expires_at_utc':'130','funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        self.core['unsigned_refund_txid']='refund'

        # Adding this data cannot change the other immutable ordinary snapshots.
        for name in ['confirmed','removed','reincluded','reopened']:
            self.result[name]['private_material']['queued_refund']=copy.deepcopy(self.result['before']['private_material']['queued_refund'])

    def test_outpoint_hints_are_bound_and_never_authorize(self):
        validate_refund_result(self.case,self.core,self.result)
        for name,field,value in [('node_unspent','funds_authorized',True),('node_mempool','spend',None),('node_confirmed','chain_utxo',self.result['node_unspent']['chain_utxo']),('node_unspent','tip_hash','wrong'),('node_unspent','mempool_sequence','00'),('node_mempool','node_version','0')]:
            bad=copy.deepcopy(self.result);bad[name][field]=value
            with self.subTest(name=name,field=field),self.assertRaises(ValueError):validate_refund_result(self.case,self.core,bad)

    def test_first_refund_raw_uploads_must_follow_approval_and_committed_attempt(self):
        for change in [lambda r:r.pop('initial_refund_raw_uploads'),lambda r:r['initial_refund_raw_uploads'][0].update(approved=False),lambda r:r['initial_refund_raw_uploads'][0].update(attempt_persisted=False),lambda r:r['initial_refund_raw_uploads'].reverse(),lambda r:r['initial_refund_raw_uploads'].append(r['initial_refund_raw_uploads'][0])]:
            bad=copy.deepcopy(self.result);change(bad)
            with self.assertRaises(ValueError):validate_refund_result(self.case,self.core,bad)

    def test_exact_bounded_success(self):
        validate_refund_result(self.case, self.core, self.result)

    def test_unsigned_plan_is_required_and_exactly_matches_the_actual_signed_refund(self):
        value=copy.deepcopy(self.result)
        core=copy.deepcopy(self.core)
        validate_refund_result(self.case,core,value)
        for mutate in [lambda r:r.pop('unsigned_plan'),lambda r:r['unsigned_plan'].update(funds_authorized=True),lambda r:r['unsigned_plan']['template'].update(branch='redeem'),
            lambda r:r['unsigned_plan']['template'].update(unsigned_tx_hex='wrong'),lambda r:r['unsigned_plan'].update(parameters_json='{}'),lambda r:r['unsigned_plan'].update(tip_mtp='1000'),
            lambda r:r['unsigned_plan'].update(signature_hex='forbidden'),lambda r:r['unsigned_plan']['template'].update(signing_pubkey='wrong'),lambda r:r['unsigned_plan'].update(expires_at_utc='131')]:
            bad=copy.deepcopy(value);mutate(bad)
            with self.assertRaises(ValueError):validate_refund_result(self.case,core,bad)

    def test_rejects_authority_settlement_and_exposure_claims(self):
        for name in ['before', 'confirmed', 'removed', 'reincluded', 'reopened']:
            for flag in ['settled', 'secret_exposure_possible']:
                bad = copy.deepcopy(self.result);bad[name]['state'][flag] = True
                with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)
        for flag in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized']:
            bad = copy.deepcopy(self.result);bad['before']['private_material']['queued_refund']['record'][flag] = True
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)

    def test_rejects_inexact_funding_refund_action_and_current_mtp(self):
        for field in ['frozen_funding_txid', 'frozen_funding_wtxid', 'txid', 'wtxid', 'signed_tx_hex', 'tip_mtp']:
            bad = copy.deepcopy(self.result);bad['before']['private_material']['queued_refund']['record'][field] = '1000' if field == 'tip_mtp' else 'wrong'
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)
        for field in ['raw_hex', 'txid', 'type']:
            bad = copy.deepcopy(self.result);bad['before']['outbox'][0]['payload'][field] = 'wrong'
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)

    def test_must_preserve_confirmed_history_across_reorg_and_reload(self):
        for name in ['removed', 'reincluded', 'reopened']:
            bad = copy.deepcopy(self.result);del bad[name]['private_material']['funding_spend_1']
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)
        for name in ['confirmed', 'reincluded']:
            bad = copy.deepcopy(self.result);bad[name]['runtime']['funding_observation']['funding']['spend']['block_hash'] = 'wrong'
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)

    def test_must_observe_actual_refund_without_secret_and_no_recovery_send(self):
        for field,value in [('branch', 'redeem'), ('agreed_payment', False), ('secret_hex', 'leaked'), ('spending_txid', 'wrong')]:
            bad = copy.deepcopy(self.result);bad['confirmed']['private_material']['funding_spend_1'][field] = value
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)
        for field,value in [('reopen_denied', False), ('grants', ['QUEUE_REFUND'])]:
            bad = copy.deepcopy(self.result);bad[field] = value
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)

    def test_actual_core_identity_and_strict_mtp_are_required(self):
        for field in ['funding_txid', 'funding_wtxid', 'refund_txid', 'refund_wtxid', 'refund_raw', 'refund_parent_mtp', 'utxo_spent']:
            bad = copy.deepcopy(self.core);bad[field] = False if field == 'utxo_spent' else '1000' if field == 'refund_parent_mtp' else 'wrong'
            with self.assertRaises(ValueError):validate_refund_result(self.case, bad, self.result)

    def test_reorg_is_already_recovery_only_and_reinclusion_cannot_clear_it(self):
        validate_refund_result(self.case, self.core, self.result)
        for name in ['removed', 'reincluded', 'reopened']:
            bad = copy.deepcopy(self.result);bad[name]['state']['recovery_only'] = False
            with self.assertRaises(ValueError):validate_refund_result(self.case, self.core, bad)

    def test_coverage_is_eight_unique_role_leg_combinations(self):
        results = [{'side': side, 'initiator': role, 'leg': leg} for side in ['BUY', 'SELL'] for role in ['maker', 'taker'] for leg in ['first', 'second']]
        validate_coverage(results)
        for invalid in [[], results[:-1], results + [results[0]], results[:-1] + [results[0]]]:
            with self.assertRaises(ValueError):validate_coverage(invalid)
