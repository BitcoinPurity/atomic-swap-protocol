import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_ready_exit import validate_ready_exit


class ReadyExitTests(unittest.TestCase):
    def setUp(self):
        self.context={'order':{'event_id':'1'*64,'author_pubkey':'a'*64,'payload':{'amount':'100'}},'take':{'event_id':'2'*64,'author_pubkey':'b'*64},'accept':{'event_id':'3'*64,'payload':{'fill_amount':'100','settlement':{'initiator_party':'maker','first':{'refund_locktime':'300'}}}}}
        self.fixture={'candidates':[{'context':self.context,'core':{'txid':'4'*64}}]}
        fund={'txid':'4'*64,'block_hash':'5'*64,'height':'102','confirmations':'1'};refund={'txid':'6'*64,'block_hash':'7'*64,'height':'109','confirmations':'1'}
        self.core={'confirm_first_funding':fund,'mature_refunds':{'first':{'locktime':'300','tip_mtp':'301'}},'confirm_first_refund':refund}
        self.result={'format':'purity-browser-core-ready-exit-v1','firstFunding':fund,'maturity':self.core['mature_refunds'],'firstRefund':refund,'ready_expires_at':'200','drop_count':2,'negotiation_bound':True,'actors':{},'inventory':{'maker_role':'Initiator','released':False,'proof_requests':0,'approval_requests':0,'ledger_preserved':True},'limits':['regtest']}
        ledger={'order_id':self.context['order']['event_id'],'maker_pubkey':self.context['order']['author_pubkey'],'order_json':json.dumps(self.context['order']),'asset_limits_json':'{}','remaining_amount':'100','reserved_amount':'100','available_amount':'0','entries':[{'kind':'Accept','take_json':json.dumps(self.context['take']),'accept_json':json.dumps(self.context['accept'])}]}
        self.context['asset_limits']={};self.result['inventory'].update(before_ledger_json=json.dumps(ledger),ledger_json=json.dumps(ledger))
        for role,party in [('Initiator','maker'),('Participant','taker')]:
            state={'role':role,'ready_sent':True,'peer_ready':role=='Initiator','watch_installed':True,'funding_released':role=='Initiator','secret_exposure_possible':False,'settled':False,'recovery_only':False}
            views={}
            for i,name in enumerate(['before_expiry','after_expiry','after_abort','final']):
                views[name]={'state':{**state,'recovery_only':i>=2},'paused':i>=2,'round':str(i+1),'observed_at_utc':'199' if i==0 else '201','first_output_txid':fund['txid'],'first_output_block':fund['block_hash'],'first_output_height':fund['height'],'first_spend_txid':refund['txid'] if name=='final' else None,'second_output_count':0,'second_spend_count':0,'observation_error':False,'reorg_seen':False}
            self.result['actors'][role]={'actor_pubkey':self.context['order' if party=='maker' else 'take']['author_pubkey'],'ready_delivery':['unknown','unknown'] if role=='Initiator' else ['accepted','accepted'],'ready_received':[1,0] if role=='Initiator' else [0,0],'expired_republish_denied':True,'abort_delivery':['accepted','accepted'],'views':views,'participant_funding_denied':role=='Participant','approvals':['QUEUE_FUNDING','BROADCAST_FUNDING','STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'] if role=='Initiator' else [],'signatures':1 if role=='Initiator' else 0,'uploads':['funding_preflight','broadcast','funding_preflight','broadcast'] if role=='Initiator' else [],'history_preserved':True,'outbox_preserved':True,'binding_preserved':True,'cold_isolated':True,'cold_watch_continued':True,'import_isolated':True,'import_history_preserved':True,'import_network_sends':0}

    def test_exact_missing_ready_expired_observation_and_refund(self):
        validate_ready_exit(self.fixture,self.result,self.core)

    def test_lost_obligation_or_false_funding_refund_inventory_claim_rejected(self):
        mutations=[lambda v:v.update(drop_count=1),lambda v:v.update(negotiation_bound=False),lambda v:v['actors']['Participant']['views']['after_expiry']['state'].update(peer_ready=True),lambda v:v['actors']['Participant']['views']['final'].update(first_spend_txid='f'*64),lambda v:v['actors']['Initiator']['views']['after_abort'].update(round='1'),lambda v:v['actors']['Participant'].update(uploads=['broadcast']),lambda v:v['actors']['Participant'].update(participant_funding_denied=False),lambda v:v['actors']['Initiator'].update(expired_republish_denied=False),lambda v:v['actors']['Initiator'].update(cold_watch_continued=False),lambda v:v['inventory'].update(released=True),lambda v:v.update(extra=True),lambda v:v['inventory'].update(ledger_json='{}'),lambda v:v['inventory'].update(before_ledger_json=json.dumps({**json.loads(v['inventory']['before_ledger_json']),'reserved_amount':'0'}))]
        for change in mutations:
            v=copy.deepcopy(self.result);change(v)
            with self.assertRaises(ValueError):validate_ready_exit(self.fixture,v,self.core)

    def test_late_first_confirmation_retains_released_inventory_and_cold_watch(self):
        self.test_never_funded_maker_releases_only_its_reservation()
        self.fixture['late_first_funding']=True
        fund=self.core['confirm_first_funding'];fund['height']='103';fund['wtxid']='8'*64;fund['observed_at_utc']='202'
        held={'format':'purity-regtest-held-first-funding-v1','txid':fund['txid'],'wtxid':fund['wtxid'],'confirmations':'0','mempool_present':True,'tip_hash':'9'*64,'tip_height':'102','observed_at_utc':'199'}
        self.core['hold_first_funding']=held
        self.result['lateFunding']={'held':held,'released_at_utc':'201','confirmed_at_utc':'202','checkpoint_preserved':True,'ledger_preserved':True}
        for a in self.result['actors'].values():
            views=a['views']
            for name in ['before_expiry','after_expiry','after_abort']:
                views[name].update(first_output_count=0,first_output_txid=None,first_output_block=None,first_output_height=None)
            views['after_release']=copy.deepcopy(views['after_abort']);views['after_release']['round']='4'
            views['late_confirmed']={**copy.deepcopy(views['final']),'round':'5','observed_at_utc':'203','first_spend_txid':None,'first_output_count':1}
            views['final'].update(round='6',observed_at_utc='204',first_output_count=1,first_output_height=fund['height'])
            views['late_confirmed']['first_output_height']=fund['height']
        validate_ready_exit(self.fixture,self.result,self.core)
        for change in [lambda v:v.pop('lateFunding'),lambda v:v['lateFunding'].update(checkpoint_preserved=False),lambda v:v['lateFunding'].update(ledger_preserved=False),lambda v:v['lateFunding'].update(released_at_utc='203'),lambda v:v['lateFunding']['held'].update(confirmations='1'),lambda v:v['actors']['Participant']['views']['after_release'].update(first_output_count=1),lambda v:v['actors']['Participant']['views']['late_confirmed'].update(first_output_txid='f'*64),lambda v:v['actors']['Initiator']['views'].pop('late_confirmed')]:
            bad=copy.deepcopy(self.result);change(bad)
            with self.assertRaises(ValueError):validate_ready_exit(self.fixture,bad,self.core)

    def test_never_funded_maker_releases_only_its_reservation(self):
        self.context['accept']['payload']['settlement']['initiator_party']='taker'
        self.result['actors']['Initiator']['actor_pubkey']=self.context['take']['author_pubkey'];self.result['actors']['Participant']['actor_pubkey']=self.context['order']['author_pubkey']
        self.result['inventory'].update(maker_role='Participant',released=True,proof_requests=1,approval_requests=1)
        before=json.loads(self.result['inventory']['before_ledger_json']);before['entries'][0]['accept_json']=json.dumps(self.context['accept']);after={**before,'reserved_amount':'0','available_amount':'100','entries':[*before['entries'],{'kind':'Resolution','record_json':json.dumps({'body':{'resolution':'UnreleasedAborted'}})}]}
        self.result['inventory'].update(before_ledger_json=json.dumps(before),ledger_json=json.dumps(after))
        validate_ready_exit(self.fixture,self.result,self.core)
