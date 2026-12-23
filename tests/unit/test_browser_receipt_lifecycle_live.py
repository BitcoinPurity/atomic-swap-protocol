import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_receipt_lifecycle import validate_receipt_lifecycle
import test_browser_receipt_live as receipt_fixture


class ReceiptLifecycleTests(unittest.TestCase):
    def setUp(self):
        fixture=receipt_fixture.ReceiptProbeTests();fixture.setUp();self.candidates=fixture.candidates;self.candidates[0]['context']['accept']['payload']['settlement']['initiator_party']='maker';self.core=fixture.core;probe=fixture.probe
        self.value={'format':'purity-browser-core-receipt-lifecycle-v1','actors':{}}
        flags={k:False for k in ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized']}
        for role,index in [('Initiator',0),('Participant',1)]:
            pub=copy.deepcopy(probe['signed_events'][index]);peer=probe['signed_events'][1-index];own='maker' if index==0 else 'taker'
            pair={**probe['pair'],'format':'purity-browser-saved-public-receipt-pair-v1','local_author_pubkey':pub['author_pubkey']}
            self.value['actors'][role]={'actor_pubkey':pub['author_pubkey'],'public_event':pub,'private_event':{**pub,'protocol':'purity-swap','message_type':'RECEIPT_PROPOSE','payload':{'trade_id':'a'*64,'agreement_id':'1'*64,**pub['payload']}},'peer_public_event_id':peer['event_id'],'pair':pair,'counts':{'private_approvals':1,'public_consents':1,'publication_approvals':1,'private_signatures':1,'public_signatures':1},'default_denials':{'private_send':True,'private_receive':True,'public_send':True,'public_receive':True},'private_statuses':['accepted','accepted'],'public_statuses':['accepted','accepted'],'private_received':[1,0],'public_received':[1,0],'peer_private_count':1,'peer_public_count':1,'public_source_count':2,'fund_uploads_before':2,'fund_uploads_after':2,'funds_state_unchanged':True,'funds_outbox_unchanged':True,'prior_private_preserved':True,'receipt_reuse_unchanged':True,'flags':flags,'cold_denials':{k:True for k in ['sign','send','receive','pair']},'import_denials':{k:True for k in ['sign','send','receive','pair']}}

    def test_valid_independent_dual_party_lifecycle(self):
        validate_receipt_lifecycle(self.candidates,self.value,self.core)

    def test_changed_chain_identity_price_counts_permissions_or_funds_are_rejected(self):
        for change in [lambda a:a['pair']['receipt_body']['first'].update(redeem_txid='f'*64),lambda a:a['pair']['receipt_body'].update(quote_amount='1'),lambda a:a['public_event'].update(author_pubkey='f'*64),lambda a:a['counts'].update(public_consents=2),lambda a:a['flags'].update(funds_authorized=True),lambda a:a.update(fund_uploads_after=3),lambda a:a.update(funds_outbox_unchanged=False),lambda a:a['public_statuses'].__setitem__(1,'unknown'),lambda a:a.update(public_source_count=1),lambda a:a['default_denials'].update(public_send=False),lambda a:a['cold_denials'].update(sign=False),lambda a:a['import_denials'].update(send=False)]:
            value=copy.deepcopy(self.value);change(value['actors']['Initiator'])
            with self.assertRaises(ValueError):validate_receipt_lifecycle(self.candidates,value,self.core)

    def test_no_missing_or_duplicate_party_or_unknown_fields(self):
        for change in [lambda v:v['actors'].pop('Participant'),lambda v:v['actors']['Participant'].update(actor_pubkey='c'*64),lambda v:v.update(extra=True),lambda v:v['actors']['Initiator'].update(extra=True)]:
            value=copy.deepcopy(self.value);change(value)
            with self.assertRaises(ValueError):validate_receipt_lifecycle(self.candidates,value,self.core)
