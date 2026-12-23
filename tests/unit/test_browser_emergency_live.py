import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_refund_live import validate_emergency_staging


def tagged(domain, value):
    t=hashlib.sha256(domain.encode()).digest()
    return hashlib.sha256(t+t+json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()


class EmergencyEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.params={'fee_sat':'1000','local_fee_cap':'1000','local_min_net_amount':'90000'}
        request={**self.params,'signature_hex':'signature'}
        self.case={'leg':'first','actor':'actor','context':{'accept':{'payload':{'agreement_id':'agreement','settlement':{'trade_id':'trade','first':{'refund_locktime':'1000'}}}}},'refund':{'request':request,'expected':{'txid':'refund','raw':'refund-raw'}}}
        original={'trade_id':'trade','agreement_id':'agreement','state':{'recovery_only':False},'private_material':{'kept':'private-placeholder'},'runtime':{'kept':'pause'},'outbox':[{'kept':'outbox'}]}
        origin={'format':'purity-browser-recovery-origin-v1','source_revision':'1','source_epoch':'2','state_digest':tagged('Purity/LocalRecoveryState/v1',original)}
        before=copy.deepcopy(original);before['state']['recovery_only']=True;before['private_material']['recovery_origin']=origin
        plan={'prepared_at_utc':'100','expires_at_utc':'130','parameters_json':json.dumps(self.params),'template':{'branch':'refund','txid':'refund','unsigned_tx_hex':'unsigned'},'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        record={'request_json':json.dumps(request),'prepared_at_utc':'100','tip_mtp':'1001','txid':'refund','signed_tx_hex':'refund-raw','unsigned_tx_hex':'unsigned','funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False}
        review={'kind':'purity-browser-emergency-refund-v1','trade_id':'trade','agreement_id':'agreement','local_author_pubkey':'actor','leg':'first','origin':origin,'journal_revision':'2','writer_epoch':'2','nonce':'a1'*32,'state_digest':tagged('Purity/LocalRecoveryState/v1',before),'plan':plan,'reviewed_at_utc':'100','expires_at_utc':'130'}
        candidate={'body':{'review':review,'record':record},'context':tagged('Purity/BrowserEmergencyRefund/v1',review),'raw_hex':'refund-raw','txid':'refund'}
        after=copy.deepcopy(before);after['private_material']['emergency_refunds']=[candidate]
        self.evidence={'before':{'snapshot':before,'revision':'2'},'after':{'snapshot':after,'revision':'3'},'reopened':{'snapshot':copy.deepcopy(after),'revision':'3'},'candidate':candidate,'approvals':['STAGE_EMERGENCY_REFUND'],'fresh_signature_calls':1}

    def test_exact_fresh_isolated_candidate_and_unchanged_history(self):
        validate_emergency_staging(self.case,self.evidence)

    def test_digest_signature_calls_and_state_history_are_not_optional(self):
        mutations=[lambda v:v.update(fresh_signature_calls=0),lambda v:v.update(approvals=[]),lambda v:v['candidate'].update(context='00'*32),lambda v:v['candidate']['body']['review'].update(state_digest='00'*32),lambda v:v['after']['snapshot']['outbox'].clear(),lambda v:v['after']['snapshot']['state'].update(recovery_only=False),lambda v:v['reopened']['snapshot']['private_material'].pop('emergency_refunds')]
        for mutate in mutations:
            v=copy.deepcopy(self.evidence);mutate(v)
            with self.assertRaises(ValueError):validate_emergency_staging(self.case,v)

    def test_rehashed_tampering_cannot_change_origin_amount_branch_deadline_or_candidate(self):
        mutations=[lambda v:v['candidate']['body']['review'].update(journal_revision='0'),lambda v:v['candidate']['body']['review'].update(nonce='bad'),lambda v:v['candidate']['body']['review']['plan'].update(funds_authorized=True),lambda v:v['candidate']['body']['review']['plan']['template'].update(branch='redeem'),lambda v:v['candidate']['body']['record'].update(prepared_at_utc='131'),lambda v:v['candidate'].update(raw_hex='wrong'),lambda v:v['candidate']['body']['review'].update(local_author_pubkey='wrong')]
        for mutate in mutations:
            v=copy.deepcopy(self.evidence);mutate(v);review=v['candidate']['body']['review'];v['candidate']['context']=tagged('Purity/BrowserEmergencyRefund/v1',review)
            with self.assertRaises(ValueError):validate_emergency_staging(self.case,v)

    def test_measurement_count_and_revision_are_canonical_not_boolean_or_padded(self):
        for mutate in [lambda v:v.update(fresh_signature_calls=True),lambda v:v['after'].update(revision='03')]:
            v=copy.deepcopy(self.evidence);mutate(v)
            with self.assertRaises(ValueError):validate_emergency_staging(self.case,v)

    def late_evidence(self):
        case=copy.deepcopy(self.case);case['late_funding_enabled']=True;e=copy.deepcopy(self.evidence);original=copy.deepcopy(e['before']['snapshot']);original['state']['recovery_only']=False;del original['private_material']['recovery_origin']
        origin=e['before']['snapshot']['private_material']['recovery_origin'];origin['source_revision']='17';e['before']['revision']='18';e['after']['revision']=e['reopened']['revision']='19'
        e['origin_source']={'snapshot':original,'revision':'17','epoch':'2'};review=e['candidate']['body']['review'];review['origin']=copy.deepcopy(origin);review['journal_revision']='18';review['state_digest']=tagged('Purity/LocalRecoveryState/v1',e['before']['snapshot']);e['candidate']['context']=tagged('Purity/BrowserEmergencyRefund/v1',review)
        e['after']['snapshot']=copy.deepcopy(e['before']['snapshot']);e['after']['snapshot']['private_material']['emergency_refunds']=[e['candidate']];e['reopened']['snapshot']=copy.deepcopy(e['after']['snapshot']);return case,e

    def test_late_refund_origin_binds_actual_pre_abort_snapshot_and_counters(self):
        case,e=self.late_evidence();validate_emergency_staging(case,e)

    def test_late_origin_source_cannot_be_omitted_or_fabricated_from_current_snapshot(self):
        case,e=self.late_evidence()
        for change in [lambda v:v.pop('origin_source'),lambda v:v['origin_source'].update(revision='18'),lambda v:v['origin_source'].update(epoch='3'),lambda v:v['origin_source']['snapshot']['private_material'].update(kept='other'),lambda v:v['origin_source']['snapshot']['state'].update(recovery_only=True),lambda v:v['origin_source']['snapshot'].update(agreement_id='other')]:
            value=copy.deepcopy(e);change(value)
            with self.assertRaises(ValueError):validate_emergency_staging(case,value)
