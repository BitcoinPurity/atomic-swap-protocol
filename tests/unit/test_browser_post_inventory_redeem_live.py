import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_post_inventory_redeem import validate_post_inventory_redeem


class PostInventoryRedeemTests(unittest.TestCase):
    def setUp(self):
        self.fixture={'browser_swap_case':{'post_inventory_redeem':True,'candidates':[{'context':{'accept':{'payload':{'settlement':{'initiator_party':'taker','first':{'amount':'100000','payout_script':'0014'+'aa'*20}}}}},'core':{'txid':'ab'*32}}]}}
        self.baseline={'inventory_result':{'ledger_json':'{"history":[]}'},'firstRedeemConfirmed':{'block_hash':'bc'*32}}
        self.core={'target':{'removed_block':'bc'*32,'removed_depth':'1','funding_txid':'ab'*32,'funding_confirmations':'2','pool_empty':True},'redeem':{'txid':'cd'*32,'wtxid':'dc'*32,'raw_hex':'01','input_txid':'ab'*32,'input_vout':'0','output_script':'0014'+'aa'*20,'output_amount':'99000','fee_sat':'1000','sequence':'4294967293','block_hash':'de'*32,'confirmations':'1'},'final':{'first':{'tip_hash':'de'*32,'tip_height':'104'},'second':{'tip_hash':'ef'*32,'tip_height':'104'}}}
        checkpoint={'format':'purity-browser-inventory-checkpoint-v1','ledger_json':self.baseline['inventory_result']['ledger_json']};state={'role':'Participant','recovery_only':True,'settled':False,'secret_exposure_possible':False}
        watch={'round':'5','legs':{n:{**v,'reorg_seen':n=='first','error':None,'known_output_count':1,'known_spend_count':1} for n,v in self.core['final'].items()}}
        self.result={'format':'purity-browser-post-inventory-redeem-v1','role':'Participant','cold_initial':True,'state':state,'source_state':copy.deepcopy(state),'checkpoint':checkpoint,'source_checkpoint':copy.deepcopy(checkpoint),'ledger_json':checkpoint['ledger_json'],'known_secret_preserved':True,'old_material_preserved':True,'outbox_preserved':True,'approvals':['STAGE_PARTICIPANT_REDEEM','BROADCAST_PARTICIPANT_REDEEM'],'signatures':1,'query_legs':['first'],'raw_uploads':['funding_preflight','broadcast'],'new_candidates':1,'new_attempts':1,'new_deliveries':1,'outcome':{'state':'accepted','txid':'cd'*32},'candidate':{'record':{'txid':'cd'*32,'wtxid':'dc'*32,'signed_tx_hex':'01','fee_sat':'1000','plan':{'target':{'funding_txid':'ab'*32,'funding_vout':'0'}}}},'confirmed':copy.deepcopy(self.core['redeem']),'watch':watch,'peer_watch':copy.deepcopy(watch),'source_watch':{'round':'1'},'source_peer_watch':{'round':'2'}}

    def test_current_first_redeem_keeps_cold_checkpoint_and_public_knowledge(self):
        validate_post_inventory_redeem(self.fixture,self.baseline,self.result,self.core)
        self.result['source_peer_watch']['round']='9';self.result['peer_watch']['round']='10'
        validate_post_inventory_redeem(self.fixture,self.baseline,self.result,self.core)

    def test_foreign_point_payment_or_missing_positive_target_is_rejected(self):
        for section,key,value in [('target','pool_empty',False),('target','funding_confirmations','0'),('redeem','input_txid','ff'*32),('redeem','output_amount','100000'),('redeem','sequence','4294967295'),('redeem','confirmations','0')]:
            c=copy.deepcopy(self.core);c[section][key]=value
            with self.assertRaises(ValueError):validate_post_inventory_redeem(self.fixture,self.baseline,self.result,c)

    def test_lost_secret_inventory_new_authority_or_unpersisted_upload_is_rejected(self):
        for change in [lambda r:r.update(known_secret_preserved=False),lambda r:r.update(ledger_json='{}'),lambda r:r['state'].update(recovery_only=False),lambda r:r.update(signatures=True),lambda r:r.update(new_attempts=0),lambda r:r.update(approvals=[]),lambda r:r.update(query_legs=['second']),lambda r:r.update(raw_uploads=['broadcast'])]:
            r=copy.deepcopy(self.result);change(r)
            with self.assertRaises(ValueError):validate_post_inventory_redeem(self.fixture,self.baseline,r,self.core)

    def test_both_watches_must_advance_and_retain_reorg(self):
        for change in [lambda r:r['watch'].update(round='1'),lambda r:r['peer_watch'].update(round='2'),lambda r:r['peer_watch']['legs']['first'].update(reorg_seen=False),lambda r:r['watch']['legs']['first'].update(known_spend_count=True),lambda r:r['watch']['legs']['second'].update(error='unavailable')]:
            r=copy.deepcopy(self.result);change(r)
            with self.assertRaises(ValueError):validate_post_inventory_redeem(self.fixture,self.baseline,r,self.core)


if __name__=='__main__':unittest.main()
