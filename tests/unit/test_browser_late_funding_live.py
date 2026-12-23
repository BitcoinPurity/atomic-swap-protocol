import copy
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
import browser_refund_live as live

class LateFundingEvidence(unittest.TestCase):
    def setUp(self):
        fund={'txid':'11'*32,'wtxid':'22'*32};deadlines={'first_funding_utc':'400','second_funding_utc':'800'}
        self.case={'leg':'first','expected_funding':fund,'context':{'accept':{'payload':{'settlement':{'deadlines':deadlines,'first':{'refund_locktime':'7200'}}}}}}
        initial={'state':{'recovery_only':True,'settled':False,'secret_exposure_possible':False,'funding_released':True,'ready_sent':True,'peer_ready':True,'watch_installed':True},'private_material':{'frozen_funding':fund,'queued_funding':{'action_id':'funding:'+fund['txid']},'funding_attempt_1':{'action_id':'funding:'+fund['txid']},'recovery_origin':{'state_digest':'origin'}},'runtime':{'watch':{'paused':True},'funding_deliveries':[{'result':{'state':'unknown','txid':fund['txid']}}]},'outbox':[{'kind':'BROADCAST_FUNDING','acknowledged':False}]}
        cold=copy.deepcopy(initial);cold['runtime']['funding_observation']={'status':'not_observed','funding':None,'tip_hash':'33'*32,'tip_height':'101'}
        confirmed=copy.deepcopy(initial);confirmed['runtime']['funding_observation']={'status':'confirmed_no_confirmed_spend','funding':{'txid':fund['txid'],'creation_block_hash':'44'*32}}
        self.core={'late_funding':{'kind':'controlled-late-funding-v1',**fund,'stalled_tip_hash':'33'*32,'stalled_tip_height':'101','stalled_mtp':'100','stalled_utc':'401','funding_deadline_utc':'400','initial_confirmations':'0','initial_mempool':True,'funding_block':'44'*32,'confirmed_block_time':'401','confirmation_mtp':'100'}}
        self.result={'late_recovery':{'initial':initial,'cold_unconfirmed':cold,'late_confirmed':confirmed,'mature':copy.deepcopy(confirmed),'unconfirmed_stage_denied':True,'immature_stage_denied':True,'ordinary_dispatch_denied':True,'closed_before_confirmation':True,'premature_grants':0,'premature_signatures':0,'peer_requests':0}}
        for name in ['before','confirmed','removed','reincluded','reopened']:self.result[name]=copy.deepcopy(initial)

    def test_exact_late_confirmation_lifecycle(self):
        live.validate_late_funding_lifecycle(self.case,self.core,self.result)

    def test_current_controller_orders_stall_and_late_confirmation_before_maturity(self):
        self.assertEqual(live.refund_control_stages(False,False,False,True),['prepare','stall','late_confirm','mature','emergency_preflight','confirm','remove','reinclude','finish'])

    def test_no_cold_reactivation_early_signing_or_peer_dependency(self):
        for change in [lambda r:r['late_recovery'].update(unconfirmed_stage_denied=False),lambda r:r['late_recovery'].update(immature_stage_denied=False),lambda r:r['late_recovery'].update(ordinary_dispatch_denied=False),lambda r:r['late_recovery'].update(closed_before_confirmation=False),lambda r:r['late_recovery'].update(premature_grants=1),lambda r:r['late_recovery'].update(premature_signatures=1),lambda r:r['late_recovery'].update(peer_requests=1),lambda r:r['reopened']['state'].update(recovery_only=False),lambda r:r['before']['state'].update(settled=True)]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):live.validate_late_funding_lifecycle(self.case,self.core,value)

    def test_original_unknown_attempt_bytes_and_outbox_are_preserved(self):
        for change in [lambda r:r['confirmed']['private_material']['funding_attempt_1'].update(action_id='other'),lambda r:r['reopened']['outbox'][0].update(acknowledged=True),lambda r:r['late_recovery']['cold_unconfirmed']['runtime']['funding_deliveries'][0]['result'].update(state='accepted'),lambda r:r['reopened']['private_material'].update(recovery_authorizations=[{}]),lambda r:r['removed']['private_material']['recovery_origin'].update(state_digest='other')]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):live.validate_late_funding_lifecycle(self.case,self.core,value)

    def test_absence_does_not_establish_never_funded_and_clocks_do_not_establish_maturity(self):
        for change in [lambda c:c['late_funding'].update(initial_confirmations='1'),lambda c:c['late_funding'].update(initial_mempool=False),lambda c:c['late_funding'].update(confirmed_block_time='400'),lambda c:c['late_funding'].update(stalled_utc='399'),lambda c:c['late_funding'].update(confirmation_mtp='7201'),lambda c:c['late_funding'].update(txid='55'*32),lambda c:c['late_funding'].update(stalled_tip_height='0101')]:
            value=copy.deepcopy(self.core);change(value)
            with self.assertRaises(ValueError):live.validate_late_funding_lifecycle(self.case,value,self.result)

    def test_unconfirmed_and_confirmed_observations_bind_exact_core_path(self):
        for change in [lambda r:r['late_recovery']['cold_unconfirmed']['runtime']['funding_observation'].update(status='confirmed_no_confirmed_spend'),lambda r:r['late_recovery']['cold_unconfirmed']['runtime']['funding_observation'].update(tip_hash='55'*32),lambda r:r['late_recovery']['late_confirmed']['runtime']['funding_observation']['funding'].update(creation_block_hash='55'*32)]:
            value=copy.deepcopy(self.result);change(value)
            with self.assertRaises(ValueError):live.validate_late_funding_lifecycle(self.case,self.core,value)
