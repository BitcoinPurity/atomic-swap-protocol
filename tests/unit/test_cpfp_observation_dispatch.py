import copy
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from cpfp_fenced_observation import verify_report


class CpfpObservationTests(unittest.TestCase):
    def test_report_rejects_lost_facts_later_queries_and_money_effects(self):
        for mode in ['same-tip','same-tip-error','same-tip-kill','tip-confirm','tip-loss','loop']:
            v={'scope':'cpfp-fenced-observation-v1','status':'passed','mode':mode,'leg':'first',
                'fenced_observed':True,'complete_state_and_outbox_preserved':True,'old_history_preserved':True,
                'later_candidate_queries':2 if mode=='loop' else 0,'broadcast_calls':0,'preflight_calls':0,
                'risk_pause':mode.startswith('tip-'),'revision_delta':1,
                'boundary_status':None if mode.startswith('tip-') else 'older_confirmed' if mode=='loop' else 'revalidation_required',
                'boundary_error':'Backend' if mode.startswith('tip-') else None,
                'cycles':['revalidation_required','older_confirmed'] if mode=='loop' else [],
                'same_tip_confirmation_persisted':not mode.startswith('tip-'),
                'resumed_status':'reorg_pending' if mode=='tip-loss' else 'older_confirmed'}
            verify_report(v)
            for key,value in [('complete_state_and_outbox_preserved',False),('old_history_preserved',False),
                ('fenced_observed',False),('later_candidate_queries',3),('broadcast_calls',1),('preflight_calls',1),
                ('risk_pause',not v['risk_pause']),('revision_delta',0),('same_tip_confirmation_persisted',not v['same_tip_confirmation_persisted'])]:
                c=copy.deepcopy(v);c[key]=value
                with self.subTest(mode=mode,key=key):
                    with self.assertRaises(AssertionError):verify_report(c)
