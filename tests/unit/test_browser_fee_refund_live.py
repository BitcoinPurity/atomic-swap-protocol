import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
import browser_chain_live as live


class FeeColdFirstRefund(unittest.TestCase):
    def setUp(self):
        self.first={'core':{'txid':'1'*64},'context':{'accept':{'payload':{'settlement':{'first':{'refund_locktime':'100','amount':'10000','refund_script':'0014'+'3'*40}}}}}}
        self.core={'txid':'2'*64,'funding_txid':'1'*64,'locktime':'100','fee_sat':'1000','refund_script':'0014'+'3'*40,'net_amount':'9000','confirmations':'1'}
        self.value={'format':'purity-browser-fee-cold-first-refund-v1','role':'Initiator','first_funding_txid':'1'*64,'refund_txid':'2'*64,'cold_initial':True,'source_history_preserved':True,'outbox_preserved':True,'state_isolated':True,'peer_history_preserved':True,'early':{'denied':True,'approvals':0,'signatures':0,'uploads':0,'candidate_absent':True},'approvals':['STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'],'signatures':1,'query_legs':['first'],'uploads':['funding_preflight','broadcast'],'new_candidates':1,'new_attempts':1,'new_deliveries':1,'attempt_bound':True,'delivery_bound':True,'secret_exposure_possible':False,'settled':False,'checkpoint_absent':True,'outcome':'accepted','maturity':{'locktime':'100','tip_mtp':'101'}}

    def test_live_funded_tab_takeover_preserves_lock_boundary_and_epoch(self):
        v={'format':'purity-browser-live-tab-takeover-v1','held_pending_before_close':True,'entered_before_close':False,'owner_closed':True,'source_history_preserved':True,'outbox_preserved':True,'funding_retained':True,'origin_bound':True,'recovery_only':True,'ordinary_mutation_rejected':True,'refusal_unchanged':True,'raw_uploads':0,'old_epoch':'2','old_revision':'10','new_epoch':'3','new_revision':'11'}
        live.validate_fee_tab_takeover(v)
        for key,wrong in [('held_pending_before_close',False),('entered_before_close',True),('owner_closed',False),('source_history_preserved',False),('origin_bound',False),('ordinary_mutation_rejected',False),('raw_uploads',1),('new_epoch','2'),('new_revision','10')]:
            with self.assertRaises(ValueError):live.validate_fee_tab_takeover({**v,key:wrong})

    def test_actual_restore_checkpoint_requires_known_reference_and_stale_refusal(self):
        v={'format':'purity-browser-restore-checkpoint-evidence-v1','checkpoints_distinct':True,'stale_rejected':True,'stale_before_commit':0,'latest_imported':True,'latest_history_preserved':True,'latest_outbox_preserved':True,'latest_counter_bound':True,'latest_isolated':True,'unknown_old_imported':True,'unknown_old_history_preserved':True,'unknown_old_isolated':True,'ordinary_activation_rejected':True,'read_only_watch':True,'old_missing_latest_refunds':True,'latest_candidate_count':'2','raw_uploads':0}
        live.validate_fee_restore_checkpoint(v)
        for key,wrong in [('stale_rejected',False),('stale_before_commit',1),('latest_history_preserved',False),('latest_counter_bound',False),('unknown_old_isolated',False),('ordinary_activation_rejected',False),('raw_uploads',1),('latest_candidate_count','1')]:
            with self.assertRaises(ValueError):live.validate_fee_restore_checkpoint({**v,key:wrong})

    def test_complete_cold_first_refund(self):
        live.validate_fee_cold_first_refund(self.first,self.value,self.core)

    def test_replacement_keeps_exact_two_stage_counts_and_default_strict(self):
        v=copy.deepcopy(self.value)
        v.update(approvals=v['approvals']+['STAGE_REFUND_REPLACEMENT','BROADCAST_REFUND_REPLACEMENT'],signatures=2,new_candidates=2,new_attempts=2,new_deliveries=2,uploads=v['uploads']*2)
        live.validate_fee_cold_first_refund(self.first,v,self.core,replacement=True)
        with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,v,self.core)
        v['new_attempts']=1
        with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,v,self.core,replacement=True)

    def test_refund_replacement_previous_new_core_and_budget_binding(self):
        self.first['context']['accept']['payload']['settlement']['first']['fee_cap']='1000'
        value={'format':'purity-browser-fee-refund-replacement-v1','leg':'first','prior_txid':'3'*64,'replacement_txid':'2'*64,'prior_fee_sat':'500','fee_sat':'1000','fee_cap':'1000','min_fee_increment_sat':'500','prior_preserved':True,'predecessor_bound':True,'distinct_context':True,'new_attempt_bound':True,'new_delivery_bound':True,'rbf':'always','package_fee_sat':'500','package_count':'1'}
        core={'prior_txid':'3'*64,'txid':'2'*64,'prior_fee_sat':'500','fee_sat':'1000','parent_removed':True}
        live.validate_fee_refund_replacement(self.first,value,core)
        for key,wrong in [('prior_txid','4'*64),('fee_cap','2000'),('prior_preserved',False),('predecessor_bound',False),('rbf','unknown'),('package_fee_sat','499'),('new_attempt_bound',False)]:
            v={**value,key:wrong}
            with self.assertRaises(ValueError):live.validate_fee_refund_replacement(self.first,v,core)
        with self.assertRaises(ValueError):live.validate_fee_refund_replacement(self.first,value,{**core,'parent_removed':False})

    def test_mtp_exact_boundary_and_funding_binding_are_refused(self):
        for change in [lambda v:v['maturity'].update(tip_mtp='100'),lambda v:v.update(first_funding_txid='4'*64),lambda v:v.update(refund_txid='4'*64)]:
            v=copy.deepcopy(self.value);change(v)
            with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,v,self.core)

    def test_source_attempt_signer_and_target_scope_are_mandatory(self):
        for key,value in [('source_history_preserved',False),('peer_history_preserved',False),('attempt_bound',False),('delivery_bound',False),('query_legs',['second']),('uploads',['refund_preflight','broadcast']),('signatures',0),('new_attempts',0),('secret_exposure_possible',True),('checkpoint_absent',False)]:
            v=copy.deepcopy(self.value);v[key]=value
            with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,v,self.core)
        v=copy.deepcopy(self.value);v['early']['signatures']=1
        with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,v,self.core)

    def test_core_refund_amount_script_lock_and_confirmations_are_bound(self):
        for key,value in [('fee_sat','2000'),('net_amount','8000'),('refund_script','00'),('locktime','101'),('confirmations','0'),('funding_txid','4'*64)]:
            core={**self.core,key:value}
            with self.assertRaises(ValueError):live.validate_fee_cold_first_refund(self.first,self.value,core)
