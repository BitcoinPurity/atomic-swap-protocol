import copy
import hashlib
import json
import unittest
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_refund_live import validate_emergency_dispatch

def tagged(domain,value):
    tag=hashlib.sha256(domain.encode()).digest()
    return hashlib.sha256(tag+tag+json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()

class EmergencyDispatchEvidence(unittest.TestCase):
    def setUp(self):
        self.case={'leg':'first','actor':'actor','context':{'accept':{'payload':{'settlement':{'trade_id':'trade','first':{'refund_locktime':'100'}},'agreement_id':'agreement'}}},'refund':{'expected':{'txid':'refund','raw':'raw'}}}
        candidate={'context':'stage','raw_hex':'raw','txid':'refund','body':{'record':{'request_json':'request'},'review':{}}}
        self.snapshot={'trade_id':'trade','agreement_id':'agreement','state':{'recovery_only':True},'private_material':{'recovery_origin':{'state_digest':'origin'},'emergency_refunds':[candidate]},'runtime':{},'outbox':[]}
        record={'signed_tx_hex':'raw','txid':'refund','request_json':'request','tip_mtp':'101','fee_sat':'1000','vsize':'150','funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        assessment={'record':record,'checked_at_utc':'110','expires_at_utc':'140','required_fee_sat':'150','effective_sat_per_kvb':'1000','fee_policy':{'target_blocks':'6','min_sat_per_kvb':'1000','max_sat_per_kvb':'10000','require_estimate':False},'node_hint':{'source':'core_policy_hint','mempool_acceptance':'allowed','funds_authorized':False,'broadcast_authorized':False},'funds_authorized':False,'broadcast_authorized':False}
        review={'kind':'purity-browser-emergency-refund-dispatch-v1','trade_id':'trade','agreement_id':'agreement','candidate_context':'stage','txid':'refund','journal_revision':'3','writer_epoch':'2','origin':self.snapshot['private_material']['recovery_origin'],'state_digest':tagged('Purity/LocalRecoveryState/v1',self.snapshot),'nonce':'11'*32,'max_fee_sat':'1500','assessment':assessment,'node_hint':{'spend':None,'chain_utxo':{'amount_sat':'100000'},'mempool_utxo':{'amount_sat':'100000'},'funds_authorized':False,'broadcast_authorized':False},'reviewed_at_utc':'110','expires_at_utc':'140'}
        context=tagged('Purity/BrowserEmergencyRefundDispatch/v1',review);result={'state':'accepted','txid':'refund'}
        after=copy.deepcopy(self.snapshot);after['private_material'].update(emergency_refund_attempts=[{'body':review,'context':context}],emergency_refund_deliveries=[{'attempt_context':context,'observed_at_utc':'110','result':result}])
        self.evidence={'before':{'snapshot':self.snapshot,'revision':'3'},'after':{'snapshot':after,'revision':'5'},'reopened':{'snapshot':copy.deepcopy(after),'revision':'5'},'approvals':['BROADCAST_EMERGENCY_REFUND'],'result':result}

    def test_exact_approved_attempt_delivery_and_cold_history(self):
        validate_emergency_dispatch(self.case,self.evidence)

    def test_active_managed_refund_uses_ordinary_approval_and_exact_persisted_attempt(self):
        case=copy.deepcopy(self.case);case['managed_recovery_enabled']=True
        e=copy.deepcopy(self.evidence);e['before']['snapshot']['state']['recovery_only']=False
        e['after']['snapshot']['state']['recovery_only']=False;e['approvals']=['BROADCAST_REFUND']
        attempt=e['after']['snapshot']['private_material']['emergency_refund_attempts'][0]
        attempt['body']['state_digest']=tagged('Purity/LocalRecoveryState/v1',e['before']['snapshot'])
        attempt['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',attempt['body'])
        e['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=attempt['context']
        e['persisted']=copy.deepcopy(e['after']);del e['reopened']
        validate_emergency_dispatch(case,e,managed=True)

    def test_managed_mode_does_not_relabel_an_isolated_emergency_dispatch(self):
        case=copy.deepcopy(self.case);case['managed_recovery_enabled']=True
        e=copy.deepcopy(self.evidence);e['persisted']=e.pop('reopened')
        with self.assertRaises(ValueError):validate_emergency_dispatch(case,e,managed=True)

    def test_scope_approval_outcome_and_plain_state_tampering_is_rejected(self):
        changes=[lambda e:e.update(approvals=[]),lambda e:e['after']['snapshot']['state'].update(recovery_only=False),lambda e:e['reopened']['snapshot']['private_material'].pop('emergency_refund_attempts'),lambda e:e['result'].update(state='unknown'),lambda e:e['after'].update(revision='05'),lambda e:e['after']['snapshot']['private_material']['emergency_refund_attempts'][0].update(context='wrong')]
        for change in changes:
            e=copy.deepcopy(self.evidence);change(e)
            with self.assertRaises(ValueError):validate_emergency_dispatch(self.case,e)

    def test_rehashed_cap_maturity_fee_nonce_and_reference_tampering_is_rejected(self):
        changes=[lambda b:b.update(max_fee_sat='999'),lambda b:b.update(nonce='bad'),lambda b:b.update(candidate_context='wrong'),lambda b:b.update(state_digest='00'*32),lambda b:b['assessment']['record'].update(tip_mtp='100'),lambda b:b['assessment'].update(required_fee_sat='1001'),lambda b:b['node_hint'].update(mempool_utxo=None),lambda b:b.update(expires_at_utc='141')]
        for change in changes:
            e=copy.deepcopy(self.evidence);attempt=e['after']['snapshot']['private_material']['emergency_refund_attempts'][0];change(attempt['body']);attempt['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',attempt['body']);e['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=attempt['context'];e['reopened']['snapshot']=copy.deepcopy(e['after']['snapshot'])
            with self.assertRaises(ValueError):validate_emergency_dispatch(self.case,e)

    def test_explicit_unspent_admission_preserves_legacy_evidence(self):
        e=copy.deepcopy(self.evidence);a=e['after']['snapshot']['private_material']['emergency_refund_attempts'][0];a['body']['admission']='unspent';a['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',a['body']);e['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=a['context'];e['reopened']['snapshot']=copy.deepcopy(e['after']['snapshot'])
        validate_emergency_dispatch(self.case,e)

    def test_explicit_null_unknown_or_conflicting_admission_is_rejected(self):
        for admission in [None,'other','replacement']:
            e=copy.deepcopy(self.evidence);a=e['after']['snapshot']['private_material']['emergency_refund_attempts'][0];a['body']['admission']=admission;a['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',a['body']);e['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=a['context'];e['reopened']['snapshot']=copy.deepcopy(e['after']['snapshot'])
            with self.assertRaises(ValueError):validate_emergency_dispatch(self.case,e)

    def test_no_raw_fee_history_binds_current_tip_and_includes_both_minimum_rates(self):
        e=copy.deepcopy(self.evidence);a=e['after']['snapshot']['private_material']['emergency_refund_attempts'][0];assessment=a['body']['assessment'];record=assessment['record']
        record['funding_observation']={'tip_hash':'tip','tip_height':'7','tip_chainwork':'work'}
        assessment['node_hint']={'source':'core_fee_policy_hint','requested_blocks':'6','tip_hash':'tip','tip_height':'7','tip_mtp':'101','tip_chainwork':'work','mempool_min_sat_per_kvb':'1000','relay_min_sat_per_kvb':'3000','estimate':None,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        assessment.update(effective_sat_per_kvb='3000',required_fee_sat='450')
        a['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',a['body']);e['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=a['context'];e['reopened']['snapshot']=copy.deepcopy(e['after']['snapshot'])
        validate_emergency_dispatch(self.case,e)
        for change in [lambda h:h.update(mempool_acceptance='allowed'),lambda h:h.update(tip_hash='other'),lambda h:h.update(tip_mtp='100'),lambda h:h.update(relay_min_sat_per_kvb='01'),lambda h:h.update(mempool_min_sat_per_kvb='10001'),lambda h:h.update(secret_exposure_authorized=True)]:
            v=copy.deepcopy(e);a=v['after']['snapshot']['private_material']['emergency_refund_attempts'][0];change(a['body']['assessment']['node_hint']);a['context']=tagged('Purity/BrowserEmergencyRefundDispatch/v1',a['body']);v['after']['snapshot']['private_material']['emergency_refund_deliveries'][0]['attempt_context']=a['context'];v['reopened']['snapshot']=copy.deepcopy(v['after']['snapshot'])
            with self.assertRaises(ValueError):validate_emergency_dispatch(self.case,v)
