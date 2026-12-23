import copy
import sys
import os
import json
import subprocess
import tempfile
from pathlib import Path
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_post_refund_reorg import validate_post_refund_reorg


class PostRefundReorgTests(unittest.TestCase):
    def setUp(self):
        terms={'initiator_party':'maker','first':{'amount':'100000','refund_locktime':'1700000001','refund_script':'0014'+'11'*20},'second':{'amount':'200000','refund_locktime':'1700000000','refund_script':'0014'+'22'*20}}
        self.fixture={'post_refund_reorg':True,'candidates':[{'context':{'accept':{'payload':{'settlement':terms}}},'core':{'txid':n*64}} for n in ['a','b']]}
        self.baseline={'inventory_result':{'ledger_json':'{"entries":[1,2]}'},'InitiatorRefund':{'block_hash':'c'*64},'ParticipantRefund':{'block_hash':'d'*64}}
        self.core={'targets':{},'refunds':{},'final':{n:{'tip_hash':k*64,'tip_height':'112'} for n,k in [('first','e'),('second','f')]}};self.result={'format':'purity-browser-post-refund-reorg-v1','ledger_json':self.baseline['inventory_result']['ledger_json'],'actors':{}}
        checkpoint={'format':'purity-browser-inventory-checkpoint-v1','ledger_json':self.result['ledger_json']}
        for i,(role,n) in enumerate([('Initiator','first'),('Participant','second')]):
            leg=terms[n];fund=self.fixture['candidates'][i]['core']['txid'];refund={'txid':str(i+1)*64,'wtxid':str(i+2)*64,'raw_hex':'01','input_txid':fund,'input_vout':'0','output_script':leg['refund_script'],'output_amount':str(int(leg['amount'])-2000),'fee_sat':'2000','locktime':leg['refund_locktime'],'sequence':'4294967293','confirmations':'1'}
            self.core['targets'][n]={'funding_txid':fund,'funding_confirmations':'8','removed_block':self.baseline[role+'Refund']['block_hash'],'removed_depth':'1','pool_empty':True,'tip_mtp':'1700000002','locktime':leg['refund_locktime']};self.core['refunds'][n]=refund
            state={'role':role,'recovery_only':True,'settled':False};watch={'round':'5','legs':{leg:{**tip,'reorg_seen':True,'error':None,'known_output_count':1,'known_spend_count':1} for leg,tip in self.core['final'].items()}}
            self.result['actors'][role]={'leg':n,'cold_initial':True,'state':state,'source_state':copy.deepcopy(state),'checkpoint':checkpoint if i==0 else None,'source_checkpoint':checkpoint if i==0 else None,'old_material_preserved':True,'outbox_preserved':True,'public_secret':False,'approvals':['STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'],'signatures':1,'new_candidates':1,'new_attempts':1,'new_deliveries':1,'query_legs':[n],'raw_uploads':['funding_preflight','broadcast'],'candidate':{'context':'9'*64,'txid':refund['txid'],'raw_hex':'01','body':{'record':{'txid':refund['txid'],'wtxid':refund['wtxid'],'fee_sat':'2000'},'review':{'leg':n,'plan':{'frozen_funding_txid':fund,'tip_mtp':'1700000002','refund_locktime':leg['refund_locktime']}}}},'attempt_candidate_context':'9'*64,'dispatch_context':'8'*64,'delivery_attempt_context':'8'*64,'outcome':{'state':'accepted','txid':refund['txid']},'confirmed':copy.deepcopy(refund),'watch':watch,'source_watch':{'round':'1'}}

    def test_isolated_fee_budget_is_signed_before_funding_and_defaults_stay_stable(self):
        root=Path(__file__).resolve().parents[2]
        env={k:v for k,v in os.environ.items() if not k.startswith(('PURITY_REGTEST_','PURITY_VECTOR_'))}
        with tempfile.TemporaryDirectory() as d:
            r=subprocess.run(['node','tools/generate_vectors.mjs'],cwd=root,env={**env,'PURITY_VECTOR_OUTPUT_DIR':d},capture_output=True)
            self.assertEqual(r.returncode,0)
            self.assertEqual((Path(d)/'events.json').read_bytes(),(root/'test-vectors/events.json').read_bytes())
            r=subprocess.run(['node','tools/generate_vectors.mjs'],cwd=root,env={**env,'PURITY_VECTOR_OUTPUT_DIR':d,'PURITY_REGTEST_SWAP_FEE_CAP':'2000'},capture_output=True)
            self.assertEqual(r.returncode,0)
            events=[v['event'] for v in json.loads((Path(d)/'events.json').read_text())]
            take=next(e for e in events if e['message_type']=='TAKE');accept=next(e for e in events if e['message_type']=='ACCEPT')
            self.assertTrue(all(f['max_fee']=='2000' for f in take['payload']['constraints']['fees']))
            for n in ['first','second']:
                leg=accept['payload']['settlement'][n];self.assertEqual(leg['fee_cap'],'2000');self.assertEqual(leg['min_net_amount'],str(int(leg['amount'])-2000))
            for cap in ['0','02000','10001']:
                r=subprocess.run(['node','tools/generate_vectors.mjs'],cwd=root,env={**env,'PURITY_VECTOR_OUTPUT_DIR':d,'PURITY_REGTEST_SWAP_FEE_CAP':cap},capture_output=True)
                self.assertNotEqual(r.returncode,0)

    def test_both_original_htlcs_refund_after_reorg_without_inventory_change(self):
        validate_post_refund_reorg(self.fixture,self.baseline,self.result,self.core)

    def test_wrong_root_or_nonmature_current_target_refused(self):
        for change in [lambda c:c['targets']['first'].update(pool_empty=False),lambda c:c['targets']['second'].update(funding_confirmations='0'),lambda c:c['targets']['second'].update(tip_mtp='1700000000'),lambda c:c['refunds']['first'].update(input_txid='0'*64),lambda c:c['refunds']['second'].update(output_amount='200000')]:
            c=copy.deepcopy(self.core);change(c)
            with self.assertRaises(ValueError):validate_post_refund_reorg(self.fixture,self.baseline,self.result,c)

    def test_checkpoint_history_or_new_permission_change_refused(self):
        for change in [lambda r:r.update(ledger_json='{}'),lambda r:r['actors']['Initiator'].update(checkpoint=None),lambda r:r['actors']['Participant'].update(old_material_preserved=False),lambda r:r['actors']['Initiator']['state'].update(recovery_only=False),lambda r:r['actors']['Participant'].update(public_secret=True)]:
            r=copy.deepcopy(self.result);change(r)
            with self.assertRaises(ValueError):validate_post_refund_reorg(self.fixture,self.baseline,r,self.core)

    def test_missing_approval_attempt_own_query_or_continuing_watch_refused(self):
        for change in [lambda a:a.update(signatures=True),lambda a:a.update(new_attempts=0),lambda a:a.update(delivery_attempt_context='0'*64),lambda a:a.update(approvals=[]),lambda a:a.update(query_legs=['first']),lambda a:a['watch'].update(round='1'),lambda a:a['watch']['legs']['second'].update(reorg_seen=False)]:
            r=copy.deepcopy(self.result);change(r['actors']['Participant'])
            with self.assertRaises(ValueError):validate_post_refund_reorg(self.fixture,self.baseline,r,self.core)


if __name__=='__main__':unittest.main()
