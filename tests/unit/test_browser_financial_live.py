import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_chain_live import validate_browser_financial_result

class BrowserFinancialResultTests(unittest.TestCase):
    def setUp(self):
        self.candidates=[{'leg':leg,'core':{'txid':str(i)*64},'context':{'accept':{'payload':{'settlement':{'initiator_party':'maker'}}}}} for i,leg in [(1,'first'),(2,'second')]]
        self.fixture={'browser_swap_case':{'candidates':self.candidates}}
        self.core={}
        self.results={}
        for name,index in [('firstFunding',1),('secondFunding',2),('firstRedeem',3),('secondRedeem',4)]:
            self.results[name]={'state':'accepted','txid':str(index)*64}
            confirmed={'txid':str(index)*64,'wtxid':'a'*64,'height':'110','block_hash':'b'*64,'confirmations':'1'}
            self.core[name]=confirmed
            self.results[{'firstFunding':'firstConfirmed','secondFunding':'secondConfirmed','firstRedeem':'firstRedeemConfirmed','secondRedeem':'secondRedeemConfirmed'}[name]]=copy.deepcopy(confirmed)
        self.results['actors']={}
        for role,index,grants in [('Initiator',1,['QUEUE_FUNDING','BROADCAST_FUNDING','REVEAL_SECRET','BROADCAST_REDEEM']),('Participant',2,['QUEUE_FUNDING','BROADCAST_FUNDING','STAGE_PARTICIPANT_REDEEM','BROADCAST_PARTICIPANT_REDEEM'])]:
            self.results['actors'][role]={'state':{'role':role,'ready_sent':True,'peer_ready':True,'watch_installed':True,'funding_released':True,'secret_exposure_possible':role=='Initiator','settled':False,'recovery_only':False},'approvals':grants,'uploads':['funding_preflight','broadcast','funding_preflight','broadcast'],'frozen_txid':str(index)*64,'funding_attempt':True,'confirmation':True,'spend':True,'public_secret':True,'private_digest':'c'*64,'outbox_digest':'d'*64,'unacknowledged':True,'cold':{'recovery':True,'settled':False,'private_digest':'c'*64,'outbox_digest':'d'*64}}
            self.results['actors'][role]['imported']={'recovery':True,'settled':False,'private_digest':'c'*64,'outbox_digest':'d'*64,'activation_rejected':True,'network_sends':0}
            self.results['actors'][role]['contracts']=[{'leg':leg,'binding_type':'frozen' if (role=='Initiator')==(leg=='first') else 'notice','outpoint_txid':str(i)*64,'spending_txid':str(i+2)*64,'spending_wtxid':'a'*64,'status':'confirmed_spent','branch':'redeem','agreed_payment':True,'candidates':1,'recovery_reactivated':False} for i,leg in [(1,'first'),(2,'second')]]
            self.results['actors'][role]['joint_review']={'format':'purity-browser-recovery-review-v1','journal_revision':'20','writer_epoch':'1','state_digest':'c'*64,'chain_count':2,'new_trades_allowed':False,'recovery_reactivated':False}
            self.results['actors'][role]['recovery_approval']={'format':'purity-browser-recovery-approval-v1','context':'e'*64,'keys_verified':True,'chain_count':2,'journal_unchanged':True,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False,'recovery_reactivated':False}
            self.results['actors'][role]['recovery_authorization']={'format':'purity-browser-recovery-authorization-result-v1','context':'f'*64,'revision':'99','history_count':1,'origin_preserved':True,'outbox_preserved':True,'other_history_preserved':True,'control_restored':True,'cold_isolated':True,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False,'recovery_reactivated':True}
            self.results['actors'][role]['pool_contracts']=[{'leg':leg,'binding_type':'frozen' if (role=='Initiator')==(leg=='first') else 'notice','outpoint_txid':str(i)*64,'spending_txid':str(i+2)*64,'spending_wtxid':'a'*64,'branch':'redeem','agreed_payment':True,'secret_publicly_observed':True,'mempool_admission':'unverified_node_hint','recovery_reactivated':False} for i,leg in [(1,'first'),(2,'second')]]
        self.result={'results':self.results,'phase7_complete':False,'mainnet_enabled':False,'limits':['bounded test']}

    def test_current_runtime_cycle_with_confirmed_core_binding_is_accepted(self):
        validate_browser_financial_result(self.fixture,self.result,self.core)

    def test_incomplete_or_invented_financial_completion_is_rejected(self):
        mutations=[lambda r:r.update(phase7_complete=True),lambda r:r.update(mainnet_enabled=True),lambda r:r['results']['firstFunding'].update(state='unknown'),lambda r:r['results']['firstRedeemConfirmed'].update(confirmations='0'),lambda r:r['results']['secondConfirmed'].update(txid='9'*64),lambda r:r['results']['actors']['Participant']['state'].update(funding_released=False),lambda r:r['results']['actors']['Initiator']['state'].update(settled=True),lambda r:r['results']['actors']['Participant'].update(confirmation=False),lambda r:r['results']['actors']['Initiator'].update(approvals=['QUEUE_FUNDING']),lambda r:r['results']['actors']['Participant']['cold'].update(recovery=False),lambda r:r['results']['actors']['Participant']['cold'].update(private_digest='e'*64),lambda r:r['results']['actors']['Participant'].update(extra=True),lambda r:r['results'].update(extra=True),lambda r:r['results']['actors']['Initiator'].pop('imported'),lambda r:r['results']['actors']['Participant']['imported'].update(private_digest='e'*64),lambda r:r['results']['actors']['Participant']['imported'].update(activation_rejected=False),lambda r:r['results']['actors']['Participant']['imported'].update(network_sends=1)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value)
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_incomplete_or_mismatched_recovery_contract_evidence_is_rejected(self):
        mutations=[lambda a:a.pop('contracts'),lambda a:a.update(contracts=[]),lambda a:a['contracts'].reverse(),lambda a:a['contracts'][0].update(binding_type='notice'),lambda a:a['contracts'][1].update(outpoint_txid='9'*64),lambda a:a['contracts'][0].update(status='confirmed_spend_unchecked'),lambda a:a['contracts'][0].update(branch='unknown'),lambda a:a['contracts'][0].update(agreed_payment=1),lambda a:a['contracts'][0].update(candidates=True),lambda a:a['contracts'][0].update(recovery_reactivated=0),lambda a:a['contracts'][0].update(extra=True)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_incomplete_or_authorized_pool_contract_evidence_is_rejected(self):
        mutations=[lambda a:a.pop('pool_contracts'),lambda a:a.update(pool_contracts=[]),lambda a:a['pool_contracts'].reverse(),lambda a:a['pool_contracts'][0].update(spending_wtxid='9'*64),lambda a:a['pool_contracts'][0].update(agreed_payment=1),lambda a:a['pool_contracts'][0].update(secret_publicly_observed=False),lambda a:a['pool_contracts'][0].update(mempool_admission='confirmed'),lambda a:a['pool_contracts'][0].update(recovery_reactivated=0),lambda a:a['pool_contracts'][0].update(extra=True)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_invalid_joint_review_evidence_is_rejected(self):
        mutations=[lambda a:a.pop('joint_review'),lambda a:a['joint_review'].update(format='old'),lambda a:a['joint_review'].update(journal_revision='0'),lambda a:a['joint_review'].update(writer_epoch='01'),lambda a:a['joint_review'].update(state_digest='x'),lambda a:a['joint_review'].update(chain_count=True),lambda a:a['joint_review'].update(new_trades_allowed=0),lambda a:a['joint_review'].update(recovery_reactivated=True),lambda a:a['joint_review'].update(extra=True)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_invalid_recovery_approval_evidence_is_rejected(self):
        for mutate in [lambda a:a.pop('recovery_approval'),lambda a:a['recovery_approval'].update(context='x'),lambda a:a['recovery_approval'].update(chain_count=True),lambda a:a['recovery_approval'].update(keys_verified=1),lambda a:a['recovery_approval'].update(journal_unchanged=False),lambda a:a['recovery_approval'].update(funds_authorized=True),lambda a:a['recovery_approval'].update(broadcast_authorized=0),lambda a:a['recovery_approval'].update(secret_exposure_authorized=True),lambda a:a['recovery_approval'].update(recovery_reactivated=True),lambda a:a['recovery_approval'].update(extra=True)]:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)


    def test_invalid_protected_recovery_checkpoint_is_rejected(self):
        for key,value in [('context','x'),('revision','0'),('history_count',True),('origin_preserved',False),('outbox_preserved',False),('other_history_preserved',1),('control_restored',False),('cold_isolated',False),('new_trades_allowed',True),('funds_authorized',True),('broadcast_authorized',0),('secret_exposure_authorized',True),('recovery_reactivated',False)]:
            with self.subTest(key=key):
                candidate=copy.deepcopy(self.result);candidate['results']['actors']['Initiator']['recovery_authorization'][key]=value
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,candidate,self.core)

    def enable_unfunded_recovery(self):
        case=self.fixture['browser_swap_case'];case['unfunded_recovery']=True
        case['unfunded_tips']={leg:{'profile':str(i)*64,'tip_hash':'b'*64,'tip_height':'101','tip_mtp':'100','tip_chainwork':'0'*63+'a','script_pubkey':'0020'+str(i)*64,'start_height':'1','matches':0,'candidates':0,'pool_transactions':0} for i,leg in [(1,'first'),(2,'second')]}
        for role,a in self.results['actors'].items():
            a['recovery_authorization']['history_count']=2
            a['unfunded_recovery']={'format':'purity-browser-unfunded-continuation-evidence-v1','review_format':'purity-browser-unfunded-recovery-review-v1','authorization_context':('a' if role=='Initiator' else 'b')*64,'origin':{'format':'purity-browser-recovery-origin-v1','source_revision':'0','source_epoch':'1','state_digest':'d'*64},'source_isolated':True,'source_funding_released':False,'source_ready_sent':False,'origin_preserved':True,'history_preserved':True,'ordinary_activation_rejected':True,'proof_requests':1,'approval_requests':1,'history_count':1,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False,'recovery_reactivated':True,'observations':copy.deepcopy(case['unfunded_tips'])}

    def test_unfunded_cold_recovery_then_complete_funding_and_later_recovery(self):
        self.enable_unfunded_recovery()
        validate_browser_financial_result(self.fixture,self.result,self.core)

    def test_unfunded_source_and_protected_approval_must_not_be_invented(self):
        self.enable_unfunded_recovery()
        for mutate in [lambda a:a.pop('unfunded_recovery'),lambda a:a['unfunded_recovery']['origin'].update(source_revision='1'),lambda a:a['unfunded_recovery'].update(proof_requests=True),lambda a:a['unfunded_recovery'].update(approval_requests=0),lambda a:a['unfunded_recovery'].update(source_funding_released=True),lambda a:a['unfunded_recovery'].update(source_ready_sent=True),lambda a:a['unfunded_recovery'].update(ordinary_activation_rejected=False),lambda a:a['unfunded_recovery'].update(origin_preserved=False),lambda a:a['unfunded_recovery'].update(broadcast_authorized=True),lambda a:a['recovery_authorization'].update(history_count=1)]:
            value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
            with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_unfunded_review_binds_both_real_chain_tips_and_empty_script_pool(self):
        self.enable_unfunded_recovery()
        for mutate in [lambda u:u['observations'].pop('second'),lambda u:u['observations']['first'].update(tip_hash='e'*64),lambda u:u['observations']['first'].update(start_height='2'),lambda u:u['observations']['second'].update(matches=1),lambda u:u['observations']['second'].update(pool_transactions=False),lambda u:u.update(unknown=True)]:
            value=copy.deepcopy(self.result);mutate(value['results']['actors']['Participant']['unfunded_recovery'])
            with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)


    def enable_watch_resume(self):
        case=self.fixture['browser_swap_case'];case['watch_resume']=True
        case['watch_tips']={leg:{'profile':str(i)*64,'tip_hash':'b'*64,'tip_height':'110','tip_mtp':'100','tip_chainwork':'0'*63+'a','script_pubkey':'0020'+str(i)*64,'start_height':'1','matches':1,'pool_transactions':0,'funding_txid':str(i)*64,'creation_height':'110','creation_block_hash':'b'*64,'confirmations':'1'} for i,leg in [(1,'first'),(2,'second')]}
        for role,a in self.results['actors'].items():
            a['recovery_authorization']['history_count']=2
            a['watch_resume']={'format':'purity-browser-watch-continuation-evidence-v1','scope':'funded','authorization_context':('a' if role=='Initiator' else 'b')*64,'origin':{'format':'purity-browser-recovery-origin-v1','source_revision':'10','source_epoch':'1','state_digest':'d'*64},'source_revision':'12','result_revision':'13','source_epoch':'2','source_isolated':True,'source_paused':True,'source_ready_sent':True,'source_peer_ready':True,'source_funding_released':True,'watch_reactivated':True,'origin_preserved':True,'source_watch_preserved':True,'causes_preserved':True,'history_preserved':True,'ordinary_activation_rejected':True,'no_raw_upload':True,'resumed_active':True,'proof_requests':1,'approval_requests':1,'history_count':1,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False,'observations':copy.deepcopy(case['watch_tips'])}

    def test_watch_cold_recovery_then_redeem_and_later_mixed_authorization(self):
        self.enable_watch_resume()
        validate_browser_financial_result(self.fixture,self.result,self.core)

    def test_watch_resume_cannot_invent_source_or_action_permissions(self):
        self.enable_watch_resume()
        validate_browser_financial_result(self.fixture,self.result,self.core)
        for mutate in [lambda a:a.pop('watch_resume'),lambda a:a['watch_resume'].update(source_revision='0'),lambda a:a['watch_resume'].update(result_revision='12'),lambda a:a['watch_resume'].update(source_epoch='0'),lambda a:a['watch_resume'].update(proof_requests=True),lambda a:a['watch_resume'].update(source_paused=False),lambda a:a['watch_resume'].update(causes_preserved=False),lambda a:a['watch_resume'].update(no_raw_upload=False),lambda a:a['watch_resume'].update(resumed_active=False),lambda a:a['watch_resume'].update(broadcast_authorized=True),lambda a:a['watch_resume'].update(authorization_context='f'*64),lambda a:a['recovery_authorization'].update(history_count=1)]:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

    def test_watch_observations_bind_both_core_funding_and_full_script_range(self):
        self.enable_watch_resume()
        validate_browser_financial_result(self.fixture,self.result,self.core)
        for mutate in [lambda u:u['observations'].pop('second'),lambda u:u['observations']['first'].update(tip_hash='e'*64),lambda u:u['observations']['first'].update(start_height='2'),lambda u:u['observations']['second'].update(funding_txid='9'*64),lambda u:u['observations']['second'].update(matches=False),lambda u:u['observations']['second'].update(pool_transactions=True),lambda u:u.update(unknown=True)]:
            with self.subTest(mutate=mutate):
                value=copy.deepcopy(self.result);mutate(value['results']['actors']['Initiator']['watch_resume'])
                with self.assertRaises(ValueError):validate_browser_financial_result(self.fixture,value,self.core)

if __name__=='__main__':unittest.main()
