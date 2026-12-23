import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_chain_live import validate_fee_policy_results

class FeePolicyEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.expected={name:{'source':'core_fee_policy_hint','requested_blocks':'6','tip_hash':name,'tip_height':'103','tip_mtp':'1800000000','tip_chainwork':'work',
            'mempool_min_sat_per_kvb':'1000','relay_min_sat_per_kvb':'100','estimate':None,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False} for name in ['bitcoin','purity']}
        self.fixture={'fee_policy_expected':self.expected}
        self.results=[{'chain':name,'hint':copy.deepcopy(hint),'frozen':True,'requests':[{'op':'tip'},{'op':'header','hash':'public'},{'op':'fee_policy','blocks':'6'},{'op':'tip'}]} for name,hint in self.expected.items()]
    def test_both_real_chain_fee_results_are_required(self):
        validate_fee_policy_results(self.fixture,self.results)
        for values in [[],self.results[:1],self.results+[self.results[0]]]:
            with self.assertRaisesRegex(ValueError,'coverage'):validate_fee_policy_results(self.fixture,values)
    def test_exact_core_rates_tip_and_unavailable_estimate_are_required(self):
        for field in self.expected['bitcoin']:
            values=copy.deepcopy(self.results);values[0]['hint'][field]='wrong'
            with self.assertRaises(ValueError):validate_fee_policy_results(self.fixture,values)
        for v in ['01000',1000,'2100000000000001']:
            values=copy.deepcopy(self.results);values[0]['hint']['mempool_min_sat_per_kvb']=v
            with self.assertRaises(ValueError):validate_fee_policy_results(self.fixture,values)
    def test_raw_or_secret_requests_and_missing_fixed_target_are_rejected(self):
        for request in [{'op':'fee_policy','blocks':'6','raw':'00'},{'op':'fee_policy','blocks':'6','secret_hex':'00'},{'op':'funding_preflight','raw':'00'},{'op':'fee_policy','blocks':'06'}]:
            values=copy.deepcopy(self.results);values[0]['requests'][2]=request
            with self.assertRaisesRegex(ValueError,'request'):validate_fee_policy_results(self.fixture,values)
    def test_strict_false_flags_and_immutable_results_are_required(self):
        for flag in ['funds_authorized','broadcast_authorized','secret_exposure_authorized']:
            for v in [True,0,None]:
                values=copy.deepcopy(self.results);values[0]['hint'][flag]=v
                with self.assertRaises(ValueError):validate_fee_policy_results(self.fixture,values)
        values=copy.deepcopy(self.results);values[0]['frozen']=False
        with self.assertRaises(ValueError):validate_fee_policy_results(self.fixture,values)
