import copy
import unittest
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
import browser_refund_live as live

class ManagedRecoveryEvidence(unittest.TestCase):
    def setUp(self):
        origin={'state_digest':'origin'}
        refunds=[{'context':str(i),'txid':'refund'+str(i),'body':{'record':{'txid':'refund'+str(i),'wtxid':'w'+str(i),'signed_tx_hex':'raw'+str(i)}}} for i in range(2)]
        source={'trade_id':'trade','agreement_id':'agreement','state':{'recovery_only':True},'private_material':{'recovery_origin':origin,'emergency_refunds':refunds,'emergency_refund_deliveries':[{'result':'old'}]},'runtime':{'control':{'state':{'recovery_only':True}}},'outbox':[{'action_id':'old','acknowledged':True}]}
        active=copy.deepcopy(source);active['state']['recovery_only']=False;active['runtime']['control']['state']['recovery_only']=False
        record={'context':'authorization','body':{'origin':origin,'review':{'journal_revision':'9','preserved_state':source['state'],'chains':{'first':{'contract':{'outpoint_txid':'first','outpoint_vout':'0','status':'confirmed_no_confirmed_spend','funding':{'txid':'first','wtxid':'first-w','creation_block_hash':'first-block','confirmations':'7'}}},'second':{'contract':{'outpoint_txid':'second','outpoint_vout':'0','status':'confirmed_no_confirmed_spend','funding':{'txid':'second','wtxid':'second-w','creation_block_hash':'second-block','confirmations':'7'}}}}}}}
        active['private_material']['recovery_authorizations']=[record]
        entries=[]
        for r in refunds:
            entries.append({'source':'emergency','candidate_context':r['context'],'action_id':'refund:'+r['txid'],'txid':r['txid'],'wtxid':r['body']['record']['wtxid'],'authorization_context':'authorization'})
            active['outbox'].append({'action_id':'refund:'+r['txid'],'kind':'BROADCAST_REFUND','payload':{'type':'BROADCAST_REFUND','txid':r['txid'],'raw_hex':r['body']['record']['signed_tx_hex']},'acknowledged':False})
        active['private_material']['managed_refunds']={'format':'purity-browser-managed-refunds-v1','entries':entries}
        result={'format':'purity-browser-recovery-authorization-result-v1','context':'authorization','revision':'10','recovery_reactivated':True,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        self.case={'candidates':[{'core':{'txid':n,'wtxid':n+'-w'}} for n in ['first','second']]}
        self.core={'managed_contracts':{n:{'txid':n,'wtxid':n+'-w','block_hash':n+'-block','confirmations':'7'} for n in ['first','second']}}
        self.e={'before':{'snapshot':source,'revision':'9'},'after':{'snapshot':active,'revision':'10'},'authorization':result,'approvals':['APPROVE_RECOVERY'],'proof_requests':1}

    def test_exact_atomic_projection_preserves_old_ack_and_history(self):
        live.validate_managed_recovery(self.e,self.case,self.core)

    def test_missing_generation_old_ack_and_other_history_changes_are_rejected(self):
        changes=[lambda e:e['after']['snapshot']['private_material']['managed_refunds']['entries'].pop(),lambda e:e['after']['snapshot']['outbox'][0].update(acknowledged=False),lambda e:e['after']['snapshot']['private_material']['emergency_refund_deliveries'].clear(),lambda e:e['after']['snapshot']['state'].update(recovery_only=True),lambda e:e['after'].update(revision='11')]
        for change in changes:
            e=copy.deepcopy(self.e);change(e)
            with self.assertRaises(ValueError):live.validate_managed_recovery(e,self.case,self.core)

    def test_new_projection_cannot_change_raw_source_or_authority(self):
        changes=[lambda e:e['after']['snapshot']['outbox'][-1]['payload'].update(raw_hex='other'),lambda e:e['after']['snapshot']['private_material']['managed_refunds']['entries'][-1].update(authorization_context='other'),lambda e:e['authorization'].update(broadcast_authorized=True),lambda e:e.update(proof_requests=0),lambda e:e.update(approvals=[]),lambda e:e['after']['snapshot']['private_material']['recovery_authorizations'][0]['body']['review']['chains'].pop('second')]
        for change in changes:
            e=copy.deepcopy(self.e);change(e)
            with self.assertRaises(ValueError):live.validate_managed_recovery(e,self.case,self.core)

    def test_both_confirmed_contracts_must_match_the_actual_core_block_and_witness(self):
        for field in ['txid','wtxid','creation_block_hash','confirmations']:
            e=copy.deepcopy(self.e);e['after']['snapshot']['private_material']['recovery_authorizations'][0]['body']['review']['chains']['second']['contract']['funding'][field]='different'
            with self.assertRaises(ValueError):live.validate_managed_recovery(e,self.case,self.core)

    def test_raw_preflight_and_broadcast_each_have_new_approval_and_committed_attempt(self):
        live.validate_managed_raw_uploads([{'operation':op,'approved':True,'attempt_persisted':True} for op in ['funding_preflight','broadcast']])

    def test_premature_missing_or_repeated_raw_uploads_cannot_pass_the_gate(self):
        correct=[{'operation':op,'approved':True,'attempt_persisted':True} for op in ['funding_preflight','broadcast']]
        for change in [lambda v:v.clear(),lambda v:v[0].update(approved=False),lambda v:v[0].update(attempt_persisted=False),lambda v:v.append(v[0]),lambda v:v[0].update(approved=1),lambda v:v[0].update(operation='fee_policy')]:
            v=copy.deepcopy(correct);change(v)
            with self.assertRaises(ValueError):live.validate_managed_raw_uploads(v)
