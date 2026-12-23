import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from cpfp_signer_boundary import verify_report


class CpfpSignerBoundaryTests(unittest.TestCase):
    def test_report_requires_all_actual_boundaries_and_no_money_effects(self):
        valid={'status':'passed','cases':['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry'],
               'unchanged_failure_snapshots':5,'outbox_preserved':True,'mempool_preserved':True,
               'tips_preserved':True,'only_own_risk_pause_added':True,'broadcast_calls':0,
               'preflight_calls':0,'expiry_signer_calls':1,'post_sign_rpc_delay_seconds':6.1,
               'max_quote_age_seconds':5,'candidate_count_before':1,'candidate_count_after':1,
               'rpc_counter_before':{'broadcast':1,'preflight':0},
               'rpc_counter_after':{'broadcast':1,'preflight':0}}
        verify_report(valid)
        for key,value in [('cases',['refusal']),('unchanged_failure_snapshots',4),
            ('outbox_preserved',False),('mempool_preserved',False),('tips_preserved',False),
            ('only_own_risk_pause_added',False),('broadcast_calls',1),('preflight_calls',1),
            ('expiry_signer_calls',0),('post_sign_rpc_delay_seconds',4),('candidate_count_after',2),
            ('rpc_counter_after',{'broadcast':2,'preflight':0})]:
            changed=copy.deepcopy(valid);changed[key]=value
            with self.subTest(key=key):
                with self.assertRaises(AssertionError):verify_report(changed)
