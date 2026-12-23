import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from cancel_signer_boundary import verify_report


class CancelSignerBoundaryTests(unittest.TestCase):
    def test_signer_selector_is_explicit_in_help(self):
        root=Path(__file__).resolve().parents[2]
        result=subprocess.run([sys.executable,'tests/regtest/cancel_quote_freshness.py','--help'],
            cwd=root,capture_output=True,text=True,timeout=15)
        self.assertEqual(result.returncode,0)
        self.assertIn('--signer-boundary',result.stdout)
        self.assertNotIn('--bitcoin',result.stdout)
        self.assertNotIn('--purity',result.stdout)

    def test_report_rejects_missing_boundaries_or_fund_changes(self):
        for replacement in [False,True]:
            valid={'scope':'cancel-signer-boundary-v1','status':'passed','replacement':replacement,
                'cases':['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry'],
                'details':[{'mode':name,'result':{'error':'Binding(Contract)','signer_calls':1}}
                    for name in ['refusal','wrong_key','wrong_signature']]+
                    [{'mode':'panic','exit_code':101},{'mode':'kill_after_signature','exit_code':-9},
                     {'mode':'post_rpc_expiry','result':{'error':'Binding(Risk)','signer_calls':1},
                      'delays':[{'method':'gettxout','elapsed_seconds':6.1,'same_input_utxo':True}]}],
                'unchanged_failure_snapshots':5,'outbox_preserved':True,'mempools_preserved':True,
                'tips_preserved':True,'exposure_state_preserved':True,'only_own_risk_pause_added':True,
                'revision_delta':1,'candidate_count_before':int(replacement),'candidate_count_after':int(replacement),
                'broadcast_calls':0,'preflight_calls':0,'rpc_counter_before':{'broadcast':0,'preflight':0},
                'rpc_counter_after':{'broadcast':0,'preflight':0},
                'post_sign_rpc_delay_seconds':6.1,'max_quote_age_seconds':5}
            verify_report(valid)
            for key,value in [('outbox_preserved',False),('mempools_preserved',False),('tips_preserved',False),
                ('exposure_state_preserved',False),('only_own_risk_pause_added',False),('revision_delta',2),
                ('unchanged_failure_snapshots',4),('candidate_count_after',2),('post_sign_rpc_delay_seconds',4),
                ('broadcast_calls',1),('rpc_counter_after',{'broadcast':1,'preflight':0})]:
                changed=copy.deepcopy(valid);changed[key]=value
                with self.subTest(replacement=replacement,key=key):
                    with self.assertRaises(AssertionError):verify_report(changed)
            changed=copy.deepcopy(valid);changed['details'][5]['result']['error']='Backend'
            with self.assertRaises(AssertionError):verify_report(changed)
            changed=copy.deepcopy(valid);changed['details'][4]['exit_code']=0
            with self.assertRaises(AssertionError):verify_report(changed)
