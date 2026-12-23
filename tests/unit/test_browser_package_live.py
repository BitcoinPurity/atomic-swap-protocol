import copy
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_refund_live import validate_package_result

class BrowserPackageEvidence(unittest.TestCase):
    def setUp(self):
        self.case={'leg':'first','context':{'accept':{'payload':{'settlement':{'first':{'chain_profile':'pur','amount':'100000'}}}}},'chains':[{'chain':'purity','config':{'expected_profile_id':'pur'}}],'refund':{'expected':{'txid':'11'*32,'raw':'raw'}}}
        self.core={'package_child':{'txid':'22'*32,'raw_hex':'child-raw','input_txid':'11'*32,'input_vout':'0','fee_sat':'500','parent_base_fee_sat':'1000','package_base_fee_sat':'1500','count':'2','reported_modified_descendant_sat':'1400'}}
        tip={'tip_hash':'33'*32,'tip_height':'7','tip_mtp':'1001','tip_chainwork':'00'*31+'0a'}
        self.hint={'source':'core_mempool_package_hint','txid':'11'*32,**tip,'node_version':'290400','mempool_sequence':'8','rbf':'always','base_fee_sat':'1000','package_fee_sat':'1500','package_count':'2','funds_authorized':False,'broadcast_authorized':False}
        self.result={'refund_package_hint':self.hint,'node_mempool':{**tip,'mempool_sequence':'7','spend':{'txid':'11'*32,'raw_hex':'raw'}}}
    def test_exact_native_observation_matches_actual_parent_and_child_base_fees(self):
        validate_package_result(self.case,self.core,self.result)
    def test_priority_delta_is_never_the_real_package_budget(self):
        for mutate in [lambda x:x['refund_package_hint'].update(package_fee_sat='1400'),lambda x:x['refund_package_hint'].update(package_fee_sat='01400'),lambda x:x['refund_package_hint'].update(base_fee_sat='0'),lambda x:x['refund_package_hint'].update(package_count='3')]:
            r=copy.deepcopy(self.result);mutate(r)
            with self.assertRaises(ValueError):validate_package_result(self.case,self.core,r)
    def test_tip_identity_permissions_versions_and_unknown_fields_are_checked(self):
        for k,v in [('source','forged'),('txid','00'*32),('tip_hash','00'*32),('node_version','310100'),('mempool_sequence','0'),('funds_authorized',True),('extra','forbidden')]:
            r=copy.deepcopy(self.result);r['refund_package_hint'][k]=v
            with self.assertRaises(ValueError):validate_package_result(self.case,self.core,r)
    def test_missing_descendant_or_inconsistent_actual_fee_is_rejected(self):
        for mutate in [lambda c:c.pop('package_child'),lambda c:c['package_child'].update(fee_sat='400'),lambda c:c['package_child'].update(input_txid='00'*32),lambda c:c['package_child'].update(count='1')]:
            core=copy.deepcopy(self.core);mutate(core)
            with self.assertRaises(ValueError):validate_package_result(self.case,core,self.result)
