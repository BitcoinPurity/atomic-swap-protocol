import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from second_redeem_signer_boundary import verify_report


class SecondRedeemSignerBoundaryTests(unittest.TestCase):
    def test_initiator_signer_selector_requires_quote_and_excludes_other_modes(self):
        root=Path(__file__).resolve().parents[2]
        base=[sys.executable,'tests/regtest/durable_first_redeem_preparation.py',
            '--bitcoin','/missing-bitcoin','--purity','/missing-purity',
            '--report','/tmp/unused-second-redeem-boundary.json']
        cases=[(['--initiator-signer-boundary'], '--initiator-signer-boundary requires --initiator-quote'),
            (['--initiator-signer-boundary-replacement'],
             '--initiator-signer-boundary-replacement requires --initiator-signer-boundary')]
        for mode in ['--initiator-agent','--initiator-exposure-crash','--source-outage',
                     '--post-sign-reorg','--crash-after-queue','--replacement-library','--signer-boundary']:
            cases.append((['--initiator-quote','--initiator-signer-boundary',mode],
                '--initiator-signer-boundary excludes other preparation/fault modes'))
        for flags,message in cases:
            result=subprocess.run(base+flags,cwd=root,capture_output=True,text=True,timeout=15)
            with self.subTest(flags=flags):
                self.assertEqual(result.returncode,2)
                self.assertIn(message,result.stderr)

    def test_report_requires_exact_secret_and_preparation_boundaries(self):
        for replacement in [False,True]:
            valid={'status':'passed','scope':'initiator-second-redeem-signer-boundary-v1',
                'replacement':replacement,'cases':['refusal','wrong_key','wrong_signature','panic',
                'kill_after_signature','post_rpc_expiry'],
                'details':[{'mode':name,'result':{'error':'Binding(Contract)','signer_calls':1}}
                    for name in ['refusal','wrong_key','wrong_signature']]+
                    [{'mode':'panic','exit_code':101},{'mode':'kill_after_signature','exit_code':-9},
                     {'mode':'post_rpc_expiry','result':{'error':'Backend','signer_calls':1},
                      'delays':[{'method':'gettxout','elapsed_seconds':6.1,'same_confirmed_utxo':True}]}],
                'unchanged_failure_snapshots':5,'outbox_preserved':True,'mempools_preserved':True,
                'tips_preserved':True,'exposure_state_preserved':True,'preparation_preserved':True,
                'published_candidate_preserved':True,
                'risk_pause_legs':['second'] if replacement else ['first','second'],
                'revision_delta':1 if replacement else 2,
                'exposure_before':replacement,'exposure_after':replacement,
                'candidate_count_before':int(replacement),'candidate_count_after':int(replacement),
                'preparation_before':replacement,'preparation_after':replacement,
                'broadcast_calls':0,'preflight_calls':0,
                'rpc_counter_before':{'broadcast':0,'preflight':0},
                'rpc_counter_after':{'broadcast':0,'preflight':0},
                'post_sign_rpc_delay_seconds':6.1,'max_quote_age_seconds':5}
            verify_report(valid)
            for key,value in [('outbox_preserved',False),('mempools_preserved',False),
                ('tips_preserved',False),('exposure_state_preserved',False),('preparation_preserved',False),
                ('published_candidate_preserved',False),('unchanged_failure_snapshots',4),
                ('risk_pause_legs',[]),('revision_delta',0),('exposure_after',not replacement),
                ('preparation_after',not replacement),('candidate_count_after',2),
                ('post_sign_rpc_delay_seconds',4),('broadcast_calls',1),('preflight_calls',1),
                ('rpc_counter_after',{'broadcast':1,'preflight':0})]:
                changed=copy.deepcopy(valid);changed[key]=value
                with self.subTest(replacement=replacement,key=key):
                    with self.assertRaises(AssertionError):verify_report(changed)
            changed=copy.deepcopy(valid);changed['details'][5]['result']['error']='Binding(Risk)'
            with self.assertRaises(AssertionError):verify_report(changed)
            changed=copy.deepcopy(valid);changed['details'][4]['exit_code']=0
            with self.assertRaises(AssertionError):verify_report(changed)
            changed=copy.deepcopy(valid);changed['details'][5]['delays'][0]['same_confirmed_utxo']=False
            with self.assertRaises(AssertionError):verify_report(changed)
