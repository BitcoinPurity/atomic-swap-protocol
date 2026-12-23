import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_chain_live import validate_results, validate_watcher_result, validate_funding_results, validate_funding_review, validate_funding_freeze, validate_funding_policy


class BrowserChainLiveResultsTests(unittest.TestCase):
    def setUp(self):
        self.fixture = {'chains': [{'chain': chain, 'config': {'expected_profile_id': chain}, 'tip_hash': chain + '-tip',
            'root': {'txid': chain + '-root', 'height': '1', 'block_hash': chain + '-root-block', 'amount_sat': '5000000000', 'script_pubkey': chain + '-script'},
            'descendant': {'txid': chain + '-child', 'height': '102', 'block_hash': chain + '-block',
                'amount_sat': '4999900000', 'script_pubkey': chain + '-new-script'}} for chain in ['bitcoin', 'purity']]}
        self.results = []
        for chain in self.fixture['chains']:
            for kind in ['root', 'descendant']:
                target = chain[kind]
                self.results.append({'chain': chain['chain'], 'kind': kind,
                    'ancestry': {'intended_profile': chain['chain'],
                        'opposite_profile': 'purity' if chain['chain'] == 'bitcoin' else 'bitcoin',
                        'root_txid': chain['root']['txid'], 'outpoint_txid': target['txid'],
                        'amount_sat': target['amount_sat'], 'script_pubkey': target['script_pubkey'],
                        'utxo_status': 'unknown', 'funds_authorized': False},
                    'consumption': {'txid': target['txid'], 'amount_sat': target['amount_sat'],
                        'script_pubkey': target['script_pubkey'],
                        'chain_status': 'spent' if kind == 'root' else 'no_confirmed_spend',
                        'spend': {'txid': chain['descendant']['txid'], 'height': chain['descendant']['height'],
                            'block_hash': chain['descendant']['block_hash']} if kind == 'root' else None,
                        'mempool_status': 'unknown', 'funds_authorized': False},
                    'mempool_status': 'unknown', 'funds_authorized': False, 'frozen': True})
                self.results[-1]['discovery'] = {'profile': chain['chain'], 'tip_hash': chain['tip_hash'],
                    'start_height': '1', 'network': 'regtest', 'source': 'browser_header_proof',
                    'utxo_status': 'unknown', 'mempool_status': 'unknown', 'funds_authorized': False,
                    'matches': [{'txid': target['txid'], 'vout': '0', 'amount_sat': target['amount_sat'],
                        'script_pubkey': target['script_pubkey'], 'creation_height': target['height'],
                        'creation_block_hash': target['block_hash'], 'is_coinbase': kind == 'root',
                        'chain_status': self.results[-1]['consumption']['chain_status'],
                        'spend': copy.deepcopy(self.results[-1]['consumption']['spend'])}]}

    def test_requires_both_directions_root_and_descendant(self):
        validate_results(self.fixture, self.results)
        for result in [[], self.results[:-1], self.results + [self.results[0]]]:
            with self.assertRaisesRegex(ValueError, 'coverage'):
                validate_results(self.fixture, result)

    def test_refuses_provider_claims_of_money_authority(self):
        for field in ['ancestry', 'consumption', None]:
            for flag in [True, None, 0]:
                result = copy.deepcopy(self.results)
                (result[0] if field is None else result[0][field])['funds_authorized'] = flag
                with self.assertRaisesRegex(ValueError, 'authority'):
                    validate_results(self.fixture, result)

    def test_binds_amount_script_and_both_profiles(self):
        for field in ['amount_sat', 'script_pubkey', 'intended_profile', 'opposite_profile', 'root_txid', 'outpoint_txid']:
            result = copy.deepcopy(self.results); result[0]['ancestry'][field] = 'wrong'
            with self.assertRaisesRegex(ValueError, 'binding'):
                validate_results(self.fixture, result)

    def test_must_observe_actual_confirmed_spender(self):
        for field in ['txid', 'height', 'block_hash']:
            result = copy.deepcopy(self.results); result[0]['consumption']['spend'][field] = 'wrong'
            with self.assertRaisesRegex(ValueError, 'spend'):
                validate_results(self.fixture, result)
        result = copy.deepcopy(self.results); result[0]['consumption']['spend'] = None
        with self.assertRaisesRegex(ValueError, 'spend'):
            validate_results(self.fixture, result)

    def test_no_confirmed_spend_is_not_unspent(self):
        for field, value in [('mempool_status', 'unspent'), ('utxo_status', 'unspent')]:
            result = copy.deepcopy(self.results)
            if field == 'utxo_status': result[1]['ancestry'][field] = value
            else: result[1]['consumption'][field] = value
            with self.assertRaisesRegex(ValueError, 'unknown'):
                validate_results(self.fixture, result)

    def test_browser_result_cannot_hide_missing_immutability_or_swapped_coverage(self):
        result = copy.deepcopy(self.results); result[0]['frozen'] = False
        with self.assertRaisesRegex(ValueError, 'immutable'):
            validate_results(self.fixture, result)
        result = copy.deepcopy(self.results); result[0]['chain'] = 'purity'
        with self.assertRaisesRegex(ValueError, 'coverage'):
            validate_results(self.fixture, result)

    def test_script_discovery_is_required_and_bound_to_actual_output_and_spender(self):
        result = copy.deepcopy(self.results); del result[0]['discovery']
        with self.assertRaisesRegex(ValueError, 'discovery'):
            validate_results(self.fixture, result)
        for field in ['profile', 'tip_hash', 'start_height', 'network', 'source', 'utxo_status', 'mempool_status', 'funds_authorized']:
            result = copy.deepcopy(self.results); result[0]['discovery'][field] = 'wrong'
            with self.assertRaisesRegex(ValueError, 'discovery'):
                validate_results(self.fixture, result)
        for field in ['txid', 'vout', 'amount_sat', 'script_pubkey', 'creation_height', 'creation_block_hash', 'is_coinbase', 'chain_status', 'spend']:
            result = copy.deepcopy(self.results); result[0]['discovery']['matches'][0][field] = 'wrong'
            with self.assertRaisesRegex(ValueError, 'discovery'):
                validate_results(self.fixture, result)


class BrowserWatcherLiveResultsTests(unittest.TestCase):
    def setUp(self):
        self.fixture = {'chains': [{'config': {'expected_profile_id': name}, 'tip_hash': name + '-tip', 'tip_height': '102',
            'root': {'block_hash': name + '-root'}} for name in ['bitcoin', 'purity']]}
        state = {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True,
            'funding_released': False, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': False}
        legs = {name: {'chain_profile': profile, 'script_pubkey': name + '-script', 'birthday_height': '1', 'birthday_block_hash': profile + '-root',
            'error': None, 'reorg_seen': False, 'known_outputs': [], 'known_spends': [], 'last': {'profile': profile, 'start_height': '1',
                'tip_hash': profile + '-tip', 'tip_height': '102', 'matches': [], 'funds_authorized': False,
                'utxo_status': 'unknown', 'mempool_status': 'unknown', 'network': 'regtest', 'source': 'browser_header_proof'}} for name, profile in [('first', 'purity'), ('second', 'bitcoin')]}
        self.own = {'event_id': 'event', 'author_pubkey': 'actor', 'payload': {'trade_id': 'trade', 'agreement_id': 'agreement'}}
        self.peer = {'event_id': 'peer-event', 'author_pubkey': 'peer', 'payload': {'trade_id': 'trade', 'agreement_id': 'agreement', 'sender_role': 'Participant'}}
        import json
        action = {'action_id': 'event:READY', 'kind': 'READY', 'acknowledged': False, 'payload': {'inner_event_json': json.dumps(self.own)}}
        before = {'rounds': 3, 'installedBeforeReady': True, 'active': False, 'trade_id': 'trade', 'agreement_id': 'agreement', 'state': state,
            'runtime': {'watch': {'format': 'purity-browser-watch-v1', 'local_author_pubkey': 'actor', 'round': '3', 'paused': False, 'legs': legs},
                'control': {'funds_authorized': False, 'secret_exposure_authorized': False}, 'peer_ready_json': json.dumps(self.peer)}, 'outbox': [action]}
        after = copy.deepcopy(before); after.update(rounds=2, readyDenied=True); after['state']['recovery_only'] = True
        after['runtime']['watch'].update(round='5', paused=True)
        self.result = {'before': before, 'after': after, 'own': self.own, 'peer': self.peer,
            'settlement': {'trade_id': 'trade', 'first': {'chain_profile': 'purity'}, 'second': {'chain_profile': 'bitcoin'}}}

    def test_requires_observation_before_ready_and_multiple_rounds_on_both_sides_of_reload(self):
        validate_watcher_result(self.fixture, self.result)
        for path, value in [('rounds', 0), ('installedBeforeReady', False), ('active', True)]:
            result = copy.deepcopy(self.result); result['before'][path] = value
            with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
        result = copy.deepcopy(self.result); result['after']['readyDenied'] = False
        with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)

    def test_recovery_cannot_activate_funds_or_rewrite_the_pending_ready(self):
        for side in ['before', 'after']:
            for field in ['funding_released', 'secret_exposure_possible', 'settled']:
                result = copy.deepcopy(self.result); result[side]['state'][field] = True
                with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
        result = copy.deepcopy(self.result); result['after']['outbox'][0]['acknowledged'] = True
        with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
        result = copy.deepcopy(self.result); result['after']['state']['recovery_only'] = False
        with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)

    def test_peer_ready_must_remain_exact_and_durable_across_reload(self):
        validate_watcher_result(self.fixture, self.result)
        for side in ['before', 'after']:
            for value in [None, '{}', 'wrong']:
                result = copy.deepcopy(self.result); result[side]['runtime']['peer_ready_json'] = value
                with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
            result = copy.deepcopy(self.result); result[side]['state']['peer_ready'] = False
            with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
        result = copy.deepcopy(self.result); del result['peer']
        with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)

    def test_each_watch_must_bind_actual_profile_birthday_and_final_tip_without_money_authority(self):
        for side in ['before', 'after']:
            for field in ['chain_profile', 'birthday_block_hash', 'birthday_height', 'error', 'reorg_seen']:
                result = copy.deepcopy(self.result); result[side]['runtime']['watch']['legs']['first'][field] = 'wrong'
                with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)
            for field in ['profile', 'start_height', 'tip_hash', 'tip_height', 'matches', 'funds_authorized', 'utxo_status', 'mempool_status', 'network', 'source']:
                result = copy.deepcopy(self.result); result[side]['runtime']['watch']['legs']['second']['last'][field] = 'wrong'
                with self.assertRaises(ValueError): validate_watcher_result(self.fixture, result)

class BrowserFundingLiveResultsTests(unittest.TestCase):
    def setUp(self):
        self.fixture = {'funding_candidates': []}
        self.results = []
        for side in ['SELL', 'BUY']:
            for initiator in ['maker', 'taker']:
                for leg in ['first', 'second']:
                    core = {'signed_tx_hex': 'raw', 'unsigned_tx_hex': 'unsigned', 'txid': 'txid', 'wtxid': 'wtxid',
                        'vsize': '153', 'htlc_vout': '0', 'change_amount': '100000', 'fee_sat': '1000',
                        'trade_id': side + initiator, 'agreement_id': 'agreement', 'chain_profile': 'profile',
                        'asset_profile': 'asset', 'leg': leg}
                    self.fixture['funding_candidates'].append({'side': side, 'initiator': initiator, 'leg': leg,
                        'core': core, 'mempool_allowed': True, 'broadcast': False})
                    self.results.append({'side': side, 'initiator': initiator, 'leg': leg,
                        'final': {**core, 'funds_authorized': False, 'broadcast_authorized': False}})

    def test_requires_all_eight_role_side_leg_candidates(self):
        validate_funding_results(self.fixture, self.results)
        for result in [[], self.results[:-1], self.results + [self.results[0]]]:
            with self.assertRaises(ValueError): validate_funding_results(self.fixture, result)
        fixture = copy.deepcopy(self.fixture); fixture['funding_candidates'][0]['side'] = 'MARKET'
        with self.assertRaises(ValueError): validate_funding_results(fixture, self.results)

    def test_binds_exact_core_transaction_and_all_template_metadata(self):
        for field in self.fixture['funding_candidates'][0]['core']:
            result = copy.deepcopy(self.results); result[0]['final'][field] = 'wrong'
            with self.assertRaises(ValueError): validate_funding_results(self.fixture, result)

    def test_preflight_is_mandatory_and_never_funds_or_broadcast_authority(self):
        for field in ['funds_authorized', 'broadcast_authorized']:
            for flag in [True, None, 0]:
                result = copy.deepcopy(self.results); result[0]['final'][field] = flag
                with self.assertRaises(ValueError): validate_funding_results(self.fixture, result)
        for field, value in [('mempool_allowed', False), ('mempool_allowed', 1), ('broadcast', True), ('broadcast', 0)]:
            fixture = copy.deepcopy(self.fixture); fixture['funding_candidates'][0][field] = value
            with self.assertRaises(ValueError): validate_funding_results(fixture, self.results)


class BrowserFundingReviewLiveResultsTests(unittest.TestCase):
    def setUp(self):
        self.fixture = {'chains': [{'config': {'expected_profile_id': name}, 'tip_hash': name + '-tip', 'tip_height': height,
            'review_input': {'txid': name + '-root2', 'block_hash': name + '-root2-block'}} for name, height in [('purity', '103'), ('bitcoin', '102')]],
            'funding_review_case': {'context': {'accept': {'payload': {'agreement_id': 'agreement', 'settlement': {'trade_id': 'trade',
                'first': {'chain_profile': 'purity'}, 'second': {'chain_profile': 'bitcoin'}}}}},
                'request': {'policy': {'max_own_amount': '100000000'}, 'funding': {'leg': 'second', 'inputs': [{'txid': 'bitcoin-root2', 'vout': '0', 'amount': '5000000000', 'script_pubkey': 'script'}]},
                    'first_notice': {'event_id': 'notice'}},
                'first_funding': {'txid': 'first', 'vout': '0', 'height': '103', 'block_hash': 'block', 'confirmations': '1', 'chainwork_delta': '02'},
                'expected_second': {'txid': 'second', 'wtxid': 'second-witness'}}}
        self.result = {'decision': 'passes_declared_fixed_path_funding_assumptions', 'trade_id': 'trade', 'agreement_id': 'agreement',
            'leg': 'second', 'chain_profile': 'bitcoin', 'txid': 'second', 'wtxid': 'second-witness', 'funds_authorized': False, 'broadcast_authorized': False,
            'utxo_status': 'unknown', 'mempool_status': 'unknown', 'policy': {'max_own_amount': '100000000'},
            'first': {'chain_profile': 'purity', 'tip_hash': 'purity-tip', 'height': '103'}, 'second': {'chain_profile': 'bitcoin', 'tip_hash': 'bitcoin-tip', 'height': '102'},
            'first_funding': {**self.fixture['funding_review_case']['first_funding'], 'notice_id': 'notice'},
            'inputs': [{'outpoint_txid': 'bitcoin-root2', 'outpoint_vout': '0', 'amount_sat': '5000000000', 'script_pubkey': 'script',
                'intended_profile': 'bitcoin', 'opposite_profile': 'purity', 'intended_tip': 'bitcoin-tip', 'opposite_tip': 'purity-tip', 'root_height': '2',
                'root_txid': 'bitcoin-root2', 'intended_root_block': 'bitcoin-root2-block', 'opposite_root_block': 'purity-root2-block',
                'intended_root_depth': '101', 'opposite_root_depth': '102', 'funds_authorized': False, 'utxo_status': 'unknown'}]}

    def test_binds_both_actual_paths_candidate_and_confirmed_first_funding(self):
        validate_funding_review(self.fixture, self.result)
        for field in ['txid', 'wtxid', 'trade_id', 'agreement_id', 'chain_profile', 'leg', 'decision']:
            result = copy.deepcopy(self.result); result[field] = 'wrong'
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)
        for field in ['txid', 'vout', 'height', 'block_hash', 'confirmations', 'chainwork_delta', 'notice_id']:
            result = copy.deepcopy(self.result); result['first_funding'][field] = 'wrong'
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)

    def test_exact_input_isolation_and_local_policy_cannot_be_missing_or_changed(self):
        for field in self.result['inputs'][0]:
            result = copy.deepcopy(self.result); result['inputs'][0][field] = 'wrong'
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)
        for value in [[], self.result['inputs'] * 2]:
            result = copy.deepcopy(self.result); result['inputs'] = value
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)
        result = copy.deepcopy(self.result); result['policy'] = {}
        with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)

    def test_no_report_can_convert_conditional_evidence_into_money_or_broadcast_authority(self):
        for field in ['funds_authorized', 'broadcast_authorized', 'utxo_status', 'mempool_status']:
            result = copy.deepcopy(self.result); result[field] = True
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)
        for name in ['first', 'second']:
            result = copy.deepcopy(self.result); result[name]['tip_hash'] = 'wrong'
            with self.assertRaises(ValueError): validate_funding_review(self.fixture, result)


class BrowserFundingFreezeLiveResultsTests(unittest.TestCase):
    def setUp(self):
        BrowserFundingReviewLiveResultsTests.setUp(self)
        case=self.fixture['funding_review_case'];case['actor']='taker';case['context']['accept']['event_id']='accept'
        case['request']['candidate']={'signed_tx_hex':'signed','change_pubkey':'key'}
        case['request']['funding'].update(initiator_ready={'event_id':'maker-ready','author_pubkey':'maker'},participant_ready={'event_id':'taker-ready','author_pubkey':'taker'})
        case['request_json']=json.dumps(case['request'],separators=(',',':'))
        self.result.update(checked_at_utc='100',expires_at_utc='200')
        state={'role':'Participant','ready_sent':True,'peer_ready':True,'watch_installed':True,'funding_released':True,'secret_exposure_possible':False,'settled':False,'recovery_only':False}
        frozen={'format':'purity-browser-frozen-funding-v1','trade_id':'trade','agreement_id':'agreement','accept_event_id':'accept','local_author_pubkey':'taker',
            'leg':'second','chain_profile':'bitcoin','request_json':case['request_json'],'signed_tx_hex':'signed','txid':'second','wtxid':'second-witness',
            'review':self.result,'frozen_at_utc':'100','funds_authorized':False,'broadcast_authorized':False}
        before={'trade_id':'trade','agreement_id':'agreement','state':state,'private_material':{'frozen_funding':frozen},
            'runtime':{'control':{'state':copy.deepcopy(state)}},'outbox':[{'kind':'READY','payload':{'inner_event_json':json.dumps(case['request']['funding']['participant_ready'])},'acknowledged':False}]}
        after=copy.deepcopy(before);after['state']['recovery_only']=True;after['runtime']['control']['state']['recovery_only']=True
        self.freeze_result={'before':before,'after':after,'retry_unchanged':True,'restore_denied':True}

    def test_freeze_binds_exact_candidate_ready_and_current_native_review(self):
        validate_funding_freeze(self.fixture,self.freeze_result)
        for field in ['request_json','signed_tx_hex','txid','wtxid','local_author_pubkey','agreement_id','accept_event_id']:
            value=copy.deepcopy(self.freeze_result);value['before']['private_material']['frozen_funding'][field]='wrong'
            with self.assertRaises(ValueError):validate_funding_freeze(self.fixture,value)
        value=copy.deepcopy(self.freeze_result);value['before']['private_material']['frozen_funding']['review']['first_funding']['txid']='wrong'
        with self.assertRaises(ValueError):validate_funding_freeze(self.fixture,value)

    def test_freeze_cannot_claim_broadcast_or_erase_restart_obligations(self):
        for mutate in [lambda r:r['before']['private_material']['frozen_funding'].update(funds_authorized=True),lambda r:r['after']['state'].update(recovery_only=False),
            lambda r:r['after']['state'].update(funding_released=False),lambda r:r['after']['private_material'].clear(),lambda r:r.update(retry_unchanged=False),lambda r:r.update(restore_denied=False),
            lambda r:r['before']['outbox'].append({'kind':'BROADCAST_FUNDING'})]:
            value=copy.deepcopy(self.freeze_result);mutate(value)
            with self.assertRaises(ValueError):validate_funding_freeze(self.fixture,value)


if __name__ == '__main__':
    unittest.main()

class BrowserFundingPolicyLiveResultsTests(unittest.TestCase):
    def setUp(self):
        BrowserFundingReviewLiveResultsTests.setUp(self)
        case=self.fixture['funding_review_case'];case['expected_second']['vsize']='200';case['request']['funding']['fee_sat']='1000'
        self.result.update(vsize='200',fee_sat='1000',checked_at_utc='100',expires_at_utc='130')
        self.result['second'].update(chainwork='work')
        hint={'source':'core_policy_hint','txid':case['expected_second']['txid'],'wtxid':case['expected_second']['wtxid'],'vsize':'200','fee_sat':'1000',
            'tip_hash':self.result['second']['tip_hash'],'tip_height':self.result['second']['height'],'tip_chainwork':'work','requested_blocks':'6',
            'estimate':{'blocks':'6','sat_per_kvb':'1234'},'mempool_acceptance':'allowed','funds_authorized':False,'broadcast_authorized':False}
        self.value={'success':{'review':self.result,'node_hint':hint,'fee_policy':{'target_blocks':'6','min_sat_per_kvb':'1000','max_sat_per_kvb':'1000000','require_estimate':False},
            'effective_sat_per_kvb':'1234','required_fee_sat':'247','checked_at_utc':'100','expires_at_utc':'130','funds_authorized':False,'broadcast_authorized':False},
            'rejected_fee':True,'consumed':1,'broadcast':False}

    def test_exact_actual_candidate_tip_fee_and_refusal_are_required(self):
        validate_funding_policy(self.fixture,self.value)
        for field in ['txid','wtxid','vsize','fee_sat','tip_hash','tip_height','tip_chainwork','requested_blocks','mempool_acceptance','source']:
            value=copy.deepcopy(self.value);value['success']['node_hint'][field]='wrong'
            with self.assertRaises((AssertionError,ValueError)):validate_funding_policy(self.fixture,value)
        for key,value in [('consumed',2),('consumed',True),('rejected_fee',False),('broadcast',True)]:
            wrong=copy.deepcopy(self.value);wrong[key]=value
            with self.assertRaises(AssertionError):validate_funding_policy(self.fixture,wrong)

    def test_provider_permission_claims_and_fee_math_or_expiry_cannot_be_hidden(self):
        for section in ['node_hint',None]:
            for flag in ['funds_authorized','broadcast_authorized']:
                wrong=copy.deepcopy(self.value);(wrong['success'][section] if section else wrong['success'])[flag]=True
                with self.assertRaises(AssertionError):validate_funding_policy(self.fixture,wrong)
        for field,value in [('effective_sat_per_kvb','1000'),('required_fee_sat','200'),('checked_at_utc','131')]:
            wrong=copy.deepcopy(self.value);wrong['success'][field]=value
            with self.assertRaises(AssertionError):validate_funding_policy(self.fixture,wrong)
        wrong=copy.deepcopy(self.value);wrong['success']['node_hint']['estimate']={'blocks':'7','sat_per_kvb':'1234'}
        with self.assertRaises(AssertionError):validate_funding_policy(self.fixture,wrong)

    def test_missing_estimate_has_explicit_local_floor_without_granting_authority(self):
        value=copy.deepcopy(self.value);value['success']['node_hint']['estimate']=None;value['success'].update(effective_sat_per_kvb='1000',required_fee_sat='200')
        validate_funding_policy(self.fixture,value)

class BrowserFundingNativePreflightResultsTests(unittest.TestCase):
    def setUp(self):
        BrowserFundingLiveResultsTests.setUp(self)
        self.fixture['chains']=[{'config':{'expected_profile_id':'profile'},'tip_hash':'tip','tip_height':'102'}]
        self.hints=[]
        for c in self.fixture['funding_candidates']:
            core=c['core']
            self.hints.append({**{k:c[k] for k in ['side','initiator','leg']},'profile':'profile','hint':{
                **{k:core[k] for k in ['txid','wtxid','vsize','fee_sat']},'source':'core_policy_hint','tip_hash':'tip','tip_height':'102','tip_chainwork':'work',
                'requested_blocks':'6','estimate':None,'mempool_acceptance':'allowed','funds_authorized':False,'broadcast_authorized':False}})

    def test_native_http_preflight_requires_all_exact_role_side_leg_candidates(self):
        import browser_chain_live
        verify=getattr(browser_chain_live,'validate_native_preflights',None)
        self.assertTrue(callable(verify),'actual HTTP preflight evidence verifier required')
        verify(self.fixture,self.hints)
        for missing in [[],self.hints[:-1],self.hints+[self.hints[0]]]:
            with self.assertRaises(ValueError):verify(self.fixture,missing)
        for field in ['txid','wtxid','vsize','fee_sat','tip_hash','tip_height','mempool_acceptance','requested_blocks','source']:
            value=copy.deepcopy(self.hints);value[0]['hint'][field]='wrong'
            with self.assertRaises(ValueError):verify(self.fixture,value)

    def test_native_http_preflight_never_grants_money_or_broadcast_permissions(self):
        import browser_chain_live
        verify=getattr(browser_chain_live,'validate_native_preflights',None)
        self.assertTrue(callable(verify),'actual HTTP preflight evidence verifier required')
        for field in ['funds_authorized','broadcast_authorized']:
            for bad in [True,None,0]:
                value=copy.deepcopy(self.hints);value[0]['hint'][field]=bad
                with self.assertRaises(ValueError):verify(self.fixture,value)


class BrowserFundingDispatchLiveResultsTests(unittest.TestCase):
    def setUp(self):
        BrowserFundingFreezeLiveResultsTests.setUp(self)
        self.fixture['funding_review_case']['expected_second']['vsize']='200'
        self.fixture['funding_review_case']['request']['funding']['fee_sat']='1000'
        self.result.update(vsize='200',fee_sat='1000',checked_at_utc='100',expires_at_utc='130')
        self.result['second']['chainwork']='work'
        self.fixture['funding_review_case']['request_json']=json.dumps(self.fixture['funding_review_case']['request'],separators=(',',':'))
        before=self.freeze_result['before'];before['private_material']['frozen_funding']['request_json']=self.fixture['funding_review_case']['request_json']
        assessment={'review':self.result,'node_hint':{'source':'core_policy_hint','txid':'second','wtxid':'second-witness','vsize':'200','fee_sat':'1000',
            'tip_hash':self.result['second']['tip_hash'],'tip_height':self.result['second']['height'],'tip_chainwork':'work','requested_blocks':'6',
            'estimate':None,'mempool_acceptance':'allowed','funds_authorized':False,'broadcast_authorized':False},
            'fee_policy':{'target_blocks':'6','min_sat_per_kvb':'1000','max_sat_per_kvb':'1000000','require_estimate':False},
            'effective_sat_per_kvb':'1000','required_fee_sat':'200','checked_at_utc':'100','expires_at_utc':'130','funds_authorized':False,'broadcast_authorized':False}
        action={'action_id':'funding:second','kind':'BROADCAST_FUNDING','payload':{'type':'BROADCAST_FUNDING','txid':'second','raw_hex':'signed'},'acknowledged':False}
        before['outbox'].append(action)
        before['private_material']['queued_funding']={'format':'purity-browser-funding-queue-v1','action_id':'funding:second','writer_epoch':'1','queued_at_utc':'100','assessment':assessment}
        before['private_material']['funding_attempt_1']={'format':'purity-browser-funding-attempt-v1','index':'1','action_id':'funding:second','writer_epoch':'1','attempted_at_utc':'100','assessment':assessment}
        outcome={'state':'unknown','txid':'second'}
        before['runtime']['funding_deliveries']=[{'index':'1','observed_at_utc':'101','result':outcome}]
        after=copy.deepcopy(before);after['state']['recovery_only']=True;after['runtime']['control']['state']['recovery_only']=True
        tag=hashlib.sha256(b'Purity/LocalRecoveryState/v1').digest()
        after['private_material']['recovery_origin']={'format':'purity-browser-recovery-origin-v1','source_revision':'7','source_epoch':'1',
            'state_digest':hashlib.sha256(tag+tag+json.dumps(before,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()}
        self.dispatch={'before':before,'after':after,'revision':'7','epoch':'1','outcome':outcome,'approved_operations':['QUEUE_FUNDING','BROADCAST_FUNDING'],
            'restore_denied':True,'restore_approvals':0,'broadcast_requests':[{'op':'broadcast','raw':'signed'}],'forwarded_txid':'second'}
        self.dispatch['at_network']=copy.deepcopy(before);del self.dispatch['at_network']['runtime']['funding_deliveries']

    def verify(self,value):
        import browser_chain_live
        verify=getattr(browser_chain_live,'validate_funding_dispatch',None)
        self.assertTrue(callable(verify),'actual browser dispatch evidence verifier required')
        verify(self.fixture,value)

    def test_exact_pending_action_attempt_unknown_delivery_and_reload_are_required(self):
        self.verify(self.dispatch)
        mutations=[lambda r:r.update(forwarded_txid='wrong'),lambda r:r.update(approved_operations=['QUEUE_FUNDING']),
            lambda r:r['broadcast_requests'][0].update(raw='wrong'),lambda r:r['before']['outbox'][1].update(acknowledged=True),
            lambda r:r['before']['private_material']['funding_attempt_1'].update(action_id='wrong'),
            lambda r:r['before']['runtime']['funding_deliveries'][0]['result'].update(state='accepted'),
            lambda r:r['before']['private_material']['queued_funding']['assessment'].update(funds_authorized=True),
            lambda r:r['before']['private_material']['funding_attempt_1']['assessment']['node_hint'].update(vsize='1'),
            lambda r:r['after']['private_material'].pop('funding_attempt_1'),lambda r:r.update(restore_approvals=1),
            lambda r:r['after']['state'].update(recovery_only=False),lambda r:r['after']['outbox'].clear(),
            lambda r:r['before']['state'].update(secret_exposure_possible=True),lambda r:r['before']['state'].update(settled=True)]
        for mutate in mutations:
            value=copy.deepcopy(self.dispatch);mutate(value)
            with self.assertRaises((ValueError,AssertionError,KeyError)):self.verify(value)

    def test_sender_checkpoint_must_exist_before_node_receives_the_bytes(self):
        self.verify(self.dispatch)
        for mutate in [lambda r:r.pop('at_network'),lambda r:r['at_network']['private_material'].pop('funding_attempt_1'),
            lambda r:r['at_network']['outbox'].clear(),lambda r:r['at_network']['runtime'].update(funding_deliveries=[{'already':'sent'}])]:
            value=copy.deepcopy(self.dispatch);mutate(value)
            with self.assertRaises((ValueError,AssertionError,KeyError)):self.verify(value)

    def test_recovery_origin_requires_exact_source_revision_epoch_digest_and_original_material(self):
        self.verify(self.dispatch)
        for mutate in [lambda r:r['after']['private_material'].pop('recovery_origin'),
            lambda r:r['after']['private_material']['recovery_origin'].update(state_digest='00'*32),
            lambda r:r['after']['private_material']['recovery_origin'].update(source_revision='8'),
            lambda r:r['after']['private_material']['recovery_origin'].update(source_epoch='2'),
            lambda r:r['after']['private_material']['recovery_origin'].update(extra=True),
            lambda r:r['after']['private_material']['recovery_origin'].update(format='wrong'),
            lambda r:r.update(revision='0'),lambda r:r.update(epoch='01'),
            lambda r:r['after']['private_material'].pop('queued_funding')]:
            value=copy.deepcopy(self.dispatch);mutate(value)
            with self.assertRaises((ValueError,AssertionError,KeyError)):self.verify(value)

class BrowserFundingObservationLiveResultsTests(unittest.TestCase):
    def setUp(self):
        BrowserFundingDispatchLiveResultsTests.setUp(self)
        case=self.fixture['funding_review_case'];terms=case['context']['accept']['payload']['settlement'];accepted=case['context']['accept'];leg=terms['second'];leg['amount']='100000';case['expected_second']['script_pubkey']='htlc-script'
        self.core={'received_txid':'second','received_wtxid':'second-witness','vsize':'200','confirmed_block':'new-block','confirmed_height':'103','confirmations':'1','browser_second_broadcast':True,
            'original_confirmed_block':'old-block','original_confirmed_height':'103','removed_tip_hash':self.result['second']['tip_hash'],'removed_tip_height':'102','original_tip_chainwork':'work-1','removed_tip_chainwork':'work-0','tip_chainwork':'work-1','script_pubkey':'htlc-script'}
        before=copy.deepcopy(self.dispatch['after'])
        def observation(block):
            funding={'txid':'second','vout':'0','amount_sat':leg['amount'],'script_pubkey':case['expected_second']['script_pubkey'],'creation_height':'103','creation_block_hash':block,'is_coinbase':False,'confirmations':'1','chain_status':'no_confirmed_spend','spend':None,'confirmed_wtxid':'second-witness'}
            return {'format':'purity-browser-funding-observation-v1','trade_id':terms['trade_id'],'agreement_id':accepted['payload']['agreement_id'],'accept_event_id':accepted['event_id'],'local_author_pubkey':case['actor'],'leg':'second','txid':'second','wtxid':'second-witness','vout':'0','amount_sat':leg['amount'],'script_pubkey':funding['script_pubkey'],'status':'confirmed_no_confirmed_spend','funding':funding,
                'profile':leg['chain_profile'],'network':'regtest','source':'browser_header_proof','start_height':'1','tip_hash':block,'tip_height':'103','tip_chainwork':'work-1','observed_at_utc':'102','checked_at_utc':'102','expires_at_utc':'132','funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False,'mempool_status':'unknown','utxo_status':'unknown'}
        first=observation('old-block');second=observation('new-block');absent={**copy.deepcopy(first),'status':'not_observed','funding':None,'tip_hash':self.core['removed_tip_hash'],'tip_height':'102','tip_chainwork':'work-0'}
        history={};self.observation_result={'before':before,'stages':[],'broadcast_requests':self.dispatch['broadcast_requests']}
        for stage,obs in [('confirmed',first),('removed',absent),('reincluded',second),('reopened',second)]:
            snapshot=copy.deepcopy(before)
            if stage=='confirmed':history['funding_confirmation_1']={'format':'purity-browser-funding-confirmation-v1','observation':copy.deepcopy(obs)}
            if stage=='reincluded':history['funding_confirmation_2']={'format':'purity-browser-funding-confirmation-v1','observation':copy.deepcopy(obs)}
            snapshot['private_material'].update(copy.deepcopy(history));snapshot['runtime'].update(funding_observation=copy.deepcopy(obs),funding_observation_error=None,funding_confirmation_lost=stage!='confirmed')
            self.observation_result['stages'].append({'stage':stage,'snapshot':snapshot,'paused':True,'recovery_only':True,'denied':2,'approvals':0})

    def verify(self,value):
        import browser_chain_live
        verifier=getattr(browser_chain_live,'validate_funding_observation',None)
        self.assertTrue(callable(verifier),'actual Chrome inclusion rollback reinclusion verifier required')
        verifier(self.fixture,self.core,self.dispatch,value)

    def test_confirmed_witness_is_bound_to_core_separately_from_frozen_candidate(self):
        self.core['received_wtxid']='actual-confirmed-witness'
        value=copy.deepcopy(self.observation_result)
        for entry in value['stages']:
            for source in [entry['snapshot']['runtime']['funding_observation'], *[v['observation'] for k,v in entry['snapshot']['private_material'].items() if k.startswith('funding_confirmation_')]]:
                if source['funding'] is not None:source['funding']['confirmed_wtxid']=self.core['received_wtxid']
        self.verify(value)
        for changed in [None,'wrong']:
            bad=copy.deepcopy(value);funding=bad['stages'][0]['snapshot']['runtime']['funding_observation']['funding']
            if changed is None:funding.pop('confirmed_wtxid')
            else:funding['confirmed_wtxid']=changed
            with self.assertRaises((ValueError,AssertionError)):self.verify(bad)

    def test_confirmation_reorg_and_reopen_are_exact_and_keep_pending_history(self):
        self.verify(self.observation_result)
        for field in ['txid','wtxid','amount_sat','profile','tip_hash','tip_height','tip_chainwork','status','source','network','vout']:
            bad=copy.deepcopy(self.observation_result);bad['stages'][0]['snapshot']['runtime']['funding_observation'][field]='wrong'
            with self.assertRaises((ValueError,AssertionError)):self.verify(bad)
        for field in ['creation_block_hash','creation_height','confirmations','amount_sat','script_pubkey','chain_status']:
            bad=copy.deepcopy(self.observation_result);bad['stages'][0]['snapshot']['runtime']['funding_observation']['funding'][field]='wrong'
            with self.assertRaises((ValueError,AssertionError)):self.verify(bad)
        for mutate in [lambda r:r['stages'].pop(),lambda r:r['stages'][1]['snapshot']['runtime'].update(funding_confirmation_lost=False),lambda r:r['stages'][2]['snapshot']['private_material'].pop('funding_confirmation_1'),lambda r:r['stages'][3]['snapshot']['private_material']['funding_confirmation_2']['observation'].update(checked_at_utc='103'),lambda r:r['stages'][0]['snapshot']['private_material']['frozen_funding'].update(txid='wrong')]:
            bad=copy.deepcopy(self.observation_result);mutate(bad)
            with self.assertRaises((ValueError,AssertionError,KeyError)):self.verify(bad)

    def test_confirmations_do_not_acknowledge_send_reveal_settle_or_leave_recovery(self):
        self.verify(self.observation_result)
        mutations=[lambda r:r['broadcast_requests'].append(r['broadcast_requests'][0]),lambda r:r['stages'][0].update(approvals=1),lambda r:r['stages'][0].update(denied=1),lambda r:r['stages'][0].update(paused=False),lambda r:r['stages'][0]['snapshot']['outbox'][1].update(acknowledged=True),lambda r:r['stages'][0]['snapshot']['runtime']['funding_observation'].update(funds_authorized=True),lambda r:r['stages'][0]['snapshot']['state'].update(secret_exposure_possible=True),lambda r:r['stages'][0]['snapshot']['state'].update(settled=True),lambda r:r['stages'][0]['snapshot']['state'].update(recovery_only=False)]
        for mutate in mutations:
            bad=copy.deepcopy(self.observation_result);mutate(bad)
            with self.assertRaises((ValueError,AssertionError,KeyError)):self.verify(bad)

class BrowserPublicSecretLiveResultsTests(unittest.TestCase):
    def setUp(self):
        self.core={'txid':'spender','wtxid':'witness','raw_sha256':'raw-digest','secret_hash':'secret-hash','original_block':'old-spend-block','original_height':'104','parent_mtp':'100',
            'removed_tip':'fund-block','removed_height':'103','reincluded_block':'new-spend-block','reincluded_height':'104'}
        self.case={'context':{'accept':{'payload':{'settlement':{'secret_hash':'secret-hash'}}}},'expected_second':{'txid':'funding','wtxid':'funding-witness'}}
        self.result={'broadcast_count':1,'stages':[]}
        for stage in ['observed','removed','reincluded','reopened']:
            positive=stage!='removed';block='old-spend-block' if stage in ['observed','removed'] else 'new-spend-block'
            self.result['stages'].append({'stage':stage,'funding_status':'confirmed_spent' if positive else 'confirmed_no_confirmed_spend','public_secret_observed':True,
                'secret_matches':True,'source_binding':True,'raw_binding':True,'paused':True,'recovery_only':True,'settled':False,'secret_exposure_possible':False,
                'old_material_unchanged':True,'outbox_unchanged':True,'approvals':0,'denied':2,'spend_history_count':1 if stage in ['observed','removed'] else 2,
                'first_secret_digest':'a'*64,'first_spend_digest':'b'*64,
                'last_record':{'spending_txid':'spender','spending_wtxid':'witness','raw_sha256':'raw-digest','funding_txid':'funding','funding_wtxid':'funding-witness','source_block':block,'source_height':'104','spend_parent_mtp':'100','branch':'unknown','agreed_payment':False,'secret_hash':'secret-hash'}})

    def verify(self,result):
        import browser_chain_live
        verifier=getattr(browser_chain_live,'validate_public_secret',None)
        self.assertTrue(callable(verifier),'actual browser public-secret provenance verifier required')
        verifier(self.case,self.core,result)

    def test_core_bound_public_secret_history_and_reorg_reopen_are_required(self):
        self.verify(self.result)
        for key in ['spending_txid','spending_wtxid','raw_sha256','funding_txid','funding_wtxid','source_block','source_height','spend_parent_mtp','branch','secret_hash']:
            result=copy.deepcopy(self.result);result['stages'][0]['last_record'][key]='wrong'
            with self.assertRaises((ValueError,AssertionError)):self.verify(result)
        for mutate in [lambda r:r['stages'].pop(),lambda r:r['stages'][1].update(first_secret_digest='c'*64),lambda r:r['stages'][2].update(first_spend_digest='c'*64),lambda r:r['stages'][2].update(spend_history_count=1),lambda r:r['stages'][0].update(secret_matches=False),lambda r:r['stages'][0].update(source_binding=False),lambda r:r['stages'][0].update(raw_binding=False)]:
            result=copy.deepcopy(self.result);mutate(result)
            with self.assertRaises((ValueError,AssertionError)):self.verify(result)

    def test_public_secret_is_not_settlement_payment_approval_or_an_extra_send(self):
        self.verify(self.result)
        for mutate in [lambda r:r.update(broadcast_count=2),lambda r:r['stages'][0]['last_record'].update(agreed_payment=True),lambda r:r['stages'][0].update(settled=True),lambda r:r['stages'][0].update(recovery_only=False),lambda r:r['stages'][0].update(secret_exposure_possible=True),lambda r:r['stages'][0].update(approvals=1),lambda r:r['stages'][0].update(denied=1),lambda r:r['stages'][0].update(outbox_unchanged=False)]:
            result=copy.deepcopy(self.result);mutate(result)
            with self.assertRaises((ValueError,AssertionError)):self.verify(result)
