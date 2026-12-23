import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from first_redeem_signer_boundary import verify_report


class FirstRedeemSignerBoundaryTests(unittest.TestCase):
    def test_signer_boundary_excludes_other_preparation_and_fault_modes(self):
        root=Path(__file__).resolve().parents[2]
        for mode in ['--post-sign-reorg','--crash-after-queue','--source-outage',
                     '--replacement-library','--initiator-quote','--initiator-agent']:
            result=subprocess.run([sys.executable,'tests/regtest/durable_first_redeem_preparation.py',
                '--bitcoin','/missing-bitcoin','--purity','/missing-purity','--signer-boundary',
                mode,'--report','/tmp/unused-first-redeem-boundary.json'],
                cwd=root,capture_output=True,text=True,timeout=15)
            with self.subTest(mode=mode):
                self.assertEqual(result.returncode,2)
                self.assertIn('--signer-boundary excludes other preparation/fault modes',result.stderr)
        result=subprocess.run([sys.executable,'tests/regtest/durable_first_redeem_preparation.py',
            '--bitcoin','/missing-bitcoin','--purity','/missing-purity',
            '--signer-boundary-replacement','--report','/tmp/unused-first-redeem-boundary.json'],
            cwd=root,capture_output=True,text=True,timeout=15)
        self.assertEqual(result.returncode,2)
        self.assertIn('--signer-boundary-replacement requires --signer-boundary',result.stderr)

    def test_report_requires_exact_results_and_preserved_public_secret_source(self):
        valid={'status':'passed','scope':'participant-first-redeem-signer-boundary-v1',
            'replacement':True,'cases':['refusal','wrong_key','wrong_signature','panic',
            'kill_after_signature','post_rpc_expiry'],
            'details':[{'mode':name,'result':{'error':'Binding(Contract)','signer_calls':1}}
                       for name in ['refusal','wrong_key','wrong_signature']]+
                      [{'mode':'panic','exit_code':101},{'mode':'kill_after_signature','exit_code':-9},
                       {'mode':'post_rpc_expiry','result':{'error':'Backend','signer_calls':1},
                        'delays':[{'method':'gettxout','elapsed_seconds':6.1,'same_confirmed_utxo':True}]}],
            'unchanged_failure_snapshots':5,'outbox_preserved':True,'mempools_preserved':True,
            'tips_preserved':True,'observed_secret_preserved':True,'source_transaction_preserved':True,
            'only_first_chain_risk_pause_added':True,'broadcast_calls':0,'preflight_calls':0,
            'rpc_counter_before':{'broadcast':0,'preflight':0},
            'rpc_counter_after':{'broadcast':0,'preflight':0},'post_sign_rpc_delay_seconds':6.1,
            'max_quote_age_seconds':5,'candidate_count_before':1,'candidate_count_after':1}
        verify_report(valid)
        for key,value in [('cases',['refusal']),('outbox_preserved',False),('mempools_preserved',False),
            ('tips_preserved',False),('observed_secret_preserved',False),
            ('source_transaction_preserved',False),('only_first_chain_risk_pause_added',False),
            ('unchanged_failure_snapshots',4),('candidate_count_after',2),('candidate_count_before',0),
            ('post_sign_rpc_delay_seconds',4),('broadcast_calls',1),('preflight_calls',1),
            ('rpc_counter_after',{'broadcast':1,'preflight':0})]:
            changed=copy.deepcopy(valid);changed[key]=value
            with self.subTest(key=key):
                with self.assertRaises(AssertionError):verify_report(changed)
        for index,key,value in [(0,'error','LocalPolicy'),(1,'signer_calls',0),
                                (2,'error',None),(5,'error','Binding(Risk)')]:
            changed=copy.deepcopy(valid);changed['details'][index]['result'][key]=value
            with self.subTest(index=index,key=key):
                with self.assertRaises(AssertionError):verify_report(changed)
        changed=copy.deepcopy(valid);changed['details'][4]['exit_code']=0
        with self.assertRaises(AssertionError):verify_report(changed)
        changed=copy.deepcopy(valid);changed['details'][5]['delays'][0]['same_confirmed_utxo']=False
        with self.assertRaises(AssertionError):verify_report(changed)
