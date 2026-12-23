import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_negotiation import validate_browser_negotiation


class BrowserNegotiationTests(unittest.TestCase):
    def setUp(self):
        self.context={'order':{'event_id':'1'*64,'author_pubkey':'a'*64},'take':{'event_id':'2'*64,'author_pubkey':'b'*64},'accept':{'event_id':'3'*64,'payload':{'trade_id':'4'*64,'agreement_id':'5'*64,'settlement':{'initiator_party':'maker'}}}}
        self.context.update(now_utc='100',asset_limits={});self.context['accept']['payload']['reservation_deadline']='300'
        self.value={'format':'purity-browser-core-negotiation-v1','order_id':'1'*64,'take_id':'2'*64,'accept_id':'3'*64,'trade_id':'4'*64,'agreement_id':'5'*64,'discovery':{'maker_relays':2,'taker_relays':2,'order_seen':True},'actors':{}}
        for name,role in [('maker','Initiator'),('taker','Participant')]:
            self.value['actors'][name]={'actor_pubkey':self.context['order' if name=='maker' else 'take']['author_pubkey'],'source_id':self.context['order' if name=='maker' else 'take']['event_id'],'role':role,'ready_before':False,'funding_before':False,'secret_exposure_before':False,'recovery_only_before':False,'private_transport':['accepted','accepted'],'peer_received':[1,0],'binding_preserved':True,'ready_delivery':['accepted','accepted'],'ready_received':[1,0],'funding_notice_delivery':['accepted','accepted'],'funding_notice_received':[1,0],'peer_ready':True,'peer_notice_txid':'6'*64 if name=='maker' else '7'*64}
        self.core={'firstFunding':{'txid':'7'*64},'secondFunding':{'txid':'6'*64}}
        for a in self.value['actors'].values():a['context_json']=json.dumps({**self.context,'now_utc':'101'})

    def test_first_funding_fee_mode_does_not_invent_participant_funding(self):
        self.value['actors']['maker'].update(peer_notice_txid=None,funding_notice_received=[])
        self.value['actors']['taker'].update(funding_notice_delivery=[])
        validate_browser_negotiation(self.context,self.value,self.core,first_funding_only=True)
        for change in [lambda v:v['actors']['maker'].update(peer_notice_txid='6'*64),lambda v:v['actors']['taker'].update(funding_notice_delivery=['accepted','accepted']),lambda v:v['actors']['maker'].update(binding_preserved=False)]:
            value=copy.deepcopy(self.value);change(value)
            with self.assertRaises(ValueError):validate_browser_negotiation(self.context,value,self.core,first_funding_only=True)

    def test_valid_complete_negotiation_binding_and_private_controls(self):
        validate_browser_negotiation(self.context,self.value,self.core)

    def test_missing_or_changed_id_role_source_delivery_or_permissions_rejected(self):
        mutations=[lambda v:v.update(order_id='8'*64),lambda v:v['actors'].pop('taker'),lambda v:v['actors']['maker'].update(role='Participant'),lambda v:v['actors']['taker'].update(source_id='1'*64),lambda v:v['actors']['maker'].update(funding_before=True),lambda v:v['actors']['maker'].update(private_transport=['unknown','accepted']),lambda v:v['actors']['taker'].update(ready_received=[0,0]),lambda v:v['actors']['taker'].update(peer_notice_txid='9'*64),lambda v:v['actors']['maker'].update(binding_preserved=False),lambda v:v['discovery'].update(order_seen=False),lambda v:v.update(extra=True)]
        for mutate in mutations:
            value=copy.deepcopy(self.value);mutate(value)
            with self.assertRaises(ValueError):validate_browser_negotiation(self.context,value,self.core)

    def test_taker_initiator_changes_roles_and_peer_chain_binding(self):
        self.context['accept']['payload']['settlement']['initiator_party']='taker'
        self.value['actors']['maker'].update(role='Participant',peer_notice_txid='7'*64)
        self.value['actors']['taker'].update(role='Initiator',peer_notice_txid='6'*64)
        for a in self.value['actors'].values():a['context_json']=json.dumps({**self.context,'now_utc':'101'})
        validate_browser_negotiation(self.context,self.value,self.core)
