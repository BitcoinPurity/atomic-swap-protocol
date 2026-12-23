import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from redeem_observation_persistence import verify_report


class RedeemObservationTests(unittest.TestCase):
    def test_observation_selector_excludes_other_fault_modes(self):
        root=Path(__file__).resolve().parents[2]
        base=[sys.executable,'tests/regtest/durable_first_redeem_preparation.py',
            '--bitcoin','/missing-bitcoin','--purity','/missing-purity',
            '--lineage-observation','error','--report','/tmp/unused-redeem-observation.json']
        for mode in ['--signer-boundary','--initiator-signer-boundary','--replacement-library',
                     '--post-sign-reorg','--initiator-agent','--source-outage']:
            result=subprocess.run(base+[mode],cwd=root,capture_output=True,text=True,timeout=15)
            with self.subTest(mode=mode):
                self.assertEqual(result.returncode,2)
                self.assertIn('lineage observation excludes other preparation/fault modes',result.stderr)

    def test_report_requires_persisted_facts_before_later_queries(self):
        for mode in ['error','kill','fenced','fenced-loss']:
            valid={'scope':'redeem-lineage-observation-persistence-v1','status':'passed','mode':mode,'leg':'second',
                'runner':'dispatch','confirmed_fact_preserved':True,'complete_state_and_outbox_preserved':True,
                'secret_and_source_preserved':True,'old_candidate_preserved':True,
                'fault_window_broadcast_calls':0,'risk_pause':mode in ['error','fenced-loss'],
                'exit_code':-9 if mode=='kill' else 1 if mode in ['error','fenced-loss'] else 0,
                'revision_delta':2 if mode=='error' else 1,'fenced_latest_queries':0,
                'resumed_status':'older_candidate_in_mempool' if mode=='fenced-loss' else 'confirmed',
                'boundary_status':'revalidation_required' if mode=='fenced' else None,
                'fenced_transition_observed':mode.startswith('fenced'),'loop_statuses':[]}
            verify_report(valid)
            for key,value in [('confirmed_fact_preserved',False),('complete_state_and_outbox_preserved',False),
                ('secret_and_source_preserved',False),('old_candidate_preserved',False),
                ('fault_window_broadcast_calls',1),('risk_pause',not valid['risk_pause']),('revision_delta',0)]:
                changed=copy.deepcopy(valid);changed[key]=value
                with self.subTest(mode=mode,key=key):
                    with self.assertRaises(AssertionError):verify_report(changed)
            if mode.startswith('fenced'):
                changed=copy.deepcopy(valid);changed['fenced_latest_queries']=1
                with self.assertRaises(AssertionError):verify_report(changed)
            if mode=='fenced':
                changed=copy.deepcopy(valid);changed['boundary_status']='confirmed'
                with self.assertRaises(AssertionError):verify_report(changed)
                loop=copy.deepcopy(valid);loop.update(runner='loop',fenced_latest_queries=2,
                    loop_statuses=['revalidation_required','confirmed'])
                verify_report(loop)
                loop['loop_statuses']=['confirmed']
                with self.assertRaises(AssertionError):verify_report(loop)
