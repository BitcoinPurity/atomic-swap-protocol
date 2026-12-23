import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
import browser_refund_live as live

class RefundEvictionEvidence(unittest.TestCase):
    def setUp(self):
        self.case={'expected_funding':{'txid':'11'*32},'refund':{'expected':{'txid':'22'*32}},'leg':'first','context':{'accept':{'payload':{'settlement':{'first':{'amount':'100000'}}}}}}
        output={'amount_sat':'100000','script_pubkey':'0020'+'33'*32,'confirmations':'7','coinbase':False}
        self.core={'eviction':{'kind':'controlled-regtest-mempool-eviction-v1','funding_txid':'11'*32,'predecessor_txid':'22'*32,'tip_hash':'44'*32,'tip_height':'110','parent_removed':True,'child_removed':True,'pool_empty':True,'utxo':output}}
        record={'funding_observation':{'script_pubkey':output['script_pubkey'],'funding':{'confirmations':'7'}}}
        body={'admission':'unspent','package_hint':None,'node_hint':{'tip_hash':'44'*32,'tip_height':'110','chain_utxo':output,'mempool_utxo':output,'spend':None},'assessment':{'record':record}}
        self.result={'replacement_dispatch':{'after':{'snapshot':{'private_material':{'emergency_refund_attempts':[{'body':body}]}}}}}

    def test_exact_eviction_and_positive_unspent_admission(self):
        live.validate_eviction_result(self.case,self.core,self.result)

    def test_omitted_or_contradictory_eviction_and_admission_is_rejected(self):
        for field,value in [('parent_removed',False),('child_removed',False),('pool_empty',False),('funding_txid','55'*32),('tip_hash','55'*32),('utxo',None)]:
            core=copy.deepcopy(self.core);core['eviction'][field]=value
            with self.assertRaises(ValueError):live.validate_eviction_result(self.case,core,self.result)
        for field,value in [('admission','replacement'),('package_hint',{}),('admission',None)]:
            result=copy.deepcopy(self.result);result['replacement_dispatch']['after']['snapshot']['private_material']['emergency_refund_attempts'][0]['body'][field]=value
            with self.assertRaises(ValueError):live.validate_eviction_result(self.case,self.core,result)

    def test_noncanonical_or_malformed_eviction_tip_is_rejected(self):
        for field,value in [('tip_height','0110'),('tip_height',str(2**64)),('tip_hash','bad')]:
            core=copy.deepcopy(self.core);result=copy.deepcopy(self.result);core['eviction'][field]=value;result['replacement_dispatch']['after']['snapshot']['private_material']['emergency_refund_attempts'][0]['body']['node_hint'][field]=value
            with self.assertRaises(ValueError):live.validate_eviction_result(self.case,core,result)

    def test_controller_stage_sequence_includes_eviction_before_replacement(self):
        self.assertEqual(live.refund_control_stages(True,True,True),['prepare','mature','emergency_preflight','package','evict','replacement','confirm','remove','reinclude','finish'])
        self.assertEqual(live.refund_control_stages(True,True,False),['prepare','mature','emergency_preflight','package','replacement','confirm','remove','reinclude','finish'])
