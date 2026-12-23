import copy
import sys
import subprocess
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from recovery_candidate_authorization import verify_report


class RecoveryCandidateAuthorizationTests(unittest.TestCase):
    def test_approval_must_preserve_scope_and_have_no_money_effect(self):
        valid={'status':'passed','candidate_classes':['funding','second_redeem'],
               'refusals':['deny','wrong_context','eof','wrong_key'],
               'approved':True,'history_preserved':True,'risk_preserved':True,
               'signatures_verified':3,'reauthorization_replay_rejected':True,
               'source_preserved':True,'money_rpcs':0,'quote_calls':0,
               'new_trades_allowed':False}
        verify_report(valid,['funding','second_redeem'])
        for field,value in [('approved',False),('history_preserved',False),('risk_preserved',False),
                ('signatures_verified',0),('reauthorization_replay_rejected',False),
                ('source_preserved',False),('money_rpcs',1),('quote_calls',1),
                ('new_trades_allowed',True),('refusals',['deny']),('candidate_classes',['funding'])]:
            changed=copy.deepcopy(valid);changed[field]=value
            with self.subTest(field=field):
                with self.assertRaises(AssertionError):verify_report(changed,['funding','second_redeem'])
