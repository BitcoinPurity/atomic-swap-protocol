import copy
import sys
import subprocess
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from recovery_isolation_dispatch import verify_report


class RecoveryIsolationReportTests(unittest.TestCase):
    def test_missing_candidates_and_money_success_cannot_count_as_isolation(self):
        valid={'recovery_only':True,'pending':0,'state_preserved':True,'source_preserved':True,
               'callback_calls':0,'candidates':{'funding':['11'*32],'refund':['22'*32]},
               'results':{'funding':'State','refund':'State'}}
        verify_report(valid,['refund'])
        cases=[]
        for field,value in [('recovery_only',False),('pending',1),('state_preserved',False),
                            ('source_preserved',False),('callback_calls',1)]:
            changed=copy.deepcopy(valid);changed[field]=value;cases.append(changed)
        for field,value in [('candidates',{'funding':['11'*32]}),('results',{'funding':'State'}),
                            ('results',{'funding':'State','refund':'broadcast_accepted'}),
                            ('results',{'funding':'State','refund':'Backend'})]:
            changed=copy.deepcopy(valid);changed[field]=value;cases.append(changed)
        for changed in cases:
            with self.subTest(changed=changed):
                with self.assertRaises(AssertionError): verify_report(changed,['refund'])
