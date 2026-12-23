import copy
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_refund_live import validate_replacement_package

class ReplacementPackageEvidence(unittest.TestCase):
    def setUp(self):
        self.prior={'kind':'emergency','context':'44'*32,'txid':'11'*32,'wtxid':'22'*32,'raw_hex':'previous','fee_sat':'500','vsize':'132'}
        tip={'tip_hash':'33'*32,'tip_height':'108','tip_mtp':'1001','tip_chainwork':'00'*31+'0a','node_version':'290400','mempool_sequence':'8','rbf':'always'}
        self.hint={'source':'core_outpoint_hint','txid':'55'*32,'vout':'0',**tip,'chain_utxo':{'amount_sat':'100000','script_pubkey':'script','confirmations':'7','coinbase':False},'mempool_utxo':None,'spend':{'txid':'11'*32,'wtxid':'22'*32,'raw_hex':'previous'},'funds_authorized':False,'broadcast_authorized':False}
        self.package={'source':'core_mempool_package_hint','txid':'11'*32,**tip,'base_fee_sat':'500','package_fee_sat':'750','package_count':'2','funds_authorized':False,'broadcast_authorized':False}
        self.record={'fee_sat':'1000','vsize':'133'}
    def test_actual_descendant_cost_and_exact_conflict_permit_strict_improvement(self):
        validate_replacement_package(self.prior,self.hint,self.package,self.record,'100')
    def test_same_total_but_wrong_parent_or_snapshot_or_authority_is_not_evidence(self):
        for k,v in [('txid','66'*32),('base_fee_sat','400'),('mempool_sequence','9'),('tip_mtp','1002'),('node_version','310100'),('rbf','unknown'),('funds_authorized',True),('package_count','0'),('package_count','257'),('extra',True)]:
            h=copy.deepcopy(self.package);h[k]=v
            with self.assertRaises(ValueError):validate_replacement_package(self.prior,self.hint,h,self.record,'100')
    def test_unknown_raw_or_absent_confirmed_utxo_never_authorizes_replacement(self):
        for mutate in [lambda h:h['spend'].update(raw_hex='other'),lambda h:h.update(chain_utxo=None),lambda h:h.update(mempool_utxo=h['chain_utxo']),lambda h:h.update(rbf='unknown')]:
            h=copy.deepcopy(self.hint);mutate(h)
            with self.assertRaises(ValueError):validate_replacement_package(self.prior,h,self.package,self.record,'100')
    def test_package_increment_bounds_and_final_signed_fee_rate_are_enforced(self):
        for total,inc,size in [('950','100','133'),('750','0','133'),('0750','100','133'),('750','100','300'),('750','100','0')]:
            p=copy.deepcopy(self.package);p['package_fee_sat']=total;r={**self.record,'vsize':size}
            with self.assertRaises(ValueError):validate_replacement_package(self.prior,self.hint,p,r,inc)
