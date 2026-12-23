import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_receipt_proof import validate_receipt_probe


class ReceiptProbeTests(unittest.TestCase):
    def setUp(self):
        terms={'trade_id':'a'*64,'order_id':'b'*64,'maker_pubkey':'c'*64,'taker_pubkey':'d'*64,'context':{'base_chain_profile':'e'*64},'first':{'chain_profile':'e'*64,'amount':'10000'},'second':{'chain_profile':'f'*64,'amount':'20000'}}
        context={'accept':{'payload':{'settlement':terms,'agreement_id':'1'*64}},'order':{'network_context':'2'*64,'payload':{'price':{'n':'3','d':'1'}}}};self.candidates=[{'context':context}]
        self.core={n+s:{'txid':str(i)*64,'height':'104','block_hash':'5'*64,'block_mtp':str(100+i)} for i,(n,s) in enumerate([(n,s) for n in ['first','second'] for s in ['Funding','Redeem']],1)}
        def leg(n):
            a,b=self.core[n+'Funding'],self.core[n+'Redeem'];return {'funding_txid':a['txid'],'funding_vout':'0','redeem_txid':b['txid'],'block_hash':b['block_hash'],'block_height':b['height'],'block_mtp':b['block_mtp']}
        body={'receipt_version':'1','trade_id':terms['trade_id'],'order_id':terms['order_id'],'agreement_id':'1'*64,'maker_pubkey':terms['maker_pubkey'],'taker_pubkey':terms['taker_pubkey'],'context':terms['context'],'base_amount':'10000','quote_amount':'20000','price':context['order']['payload']['price'],'first':leg('first'),'second':leg('second'),'settled_time_mtp':'104'}
        p={'format':'purity-browser-current-receipt-proof-v1','receipt_body':body,'receipt_id':'6'*64,'network_context':'2'*64,'local_author_pubkey':terms['maker_pubkey'],'journal_revision':'20','writer_epoch':'2','state_digest':'7'*64,'source_digest':'8'*64,'first_tip':'9'*64,'second_tip':'a'*64,'checked_at_utc':'120','expires_at_utc':'150',**{k:False for k in ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized']}}
        events=[{'author_pubkey':terms[k+'_pubkey'],'event_id':str(i)*64,'payload':{'receipt_id':p['receipt_id'],'receipt_body':body},'protocol':'purity-order','message_type':'TRADE_RECEIPT','network_context':'2'*64} for i,k in [(3,'maker'),(4,'taker')]]
        self.probe={'format':'purity-browser-core-current-receipt-v1','unchanged':True,'network_uploads':0,'proof':p,'pair':{**p,'format':'purity-browser-current-receipt-pair-v1','maker_event_id':'3'*64,'taker_event_id':'4'*64},'signed_events':events}

    def test_exact_current_claim_matches_core_and_signed_amounts(self):
        validate_receipt_probe(self.candidates,self.probe,self.core)

    def test_rewritten_body_source_counter_permission_or_clock_is_rejected(self):
        for mutate in [lambda p:p['proof']['receipt_body'].update(quote_amount='1'),lambda p:p['proof']['receipt_body']['first'].update(block_mtp='0'),lambda p:p['proof'].update(receipt_authorized=True),lambda p:p['proof'].update(journal_revision='0'),lambda p:p['proof'].update(expires_at_utc='151'),lambda p:p.update(network_uploads=True),lambda p:p.update(unchanged=False)]:
            p=copy.deepcopy(self.probe);mutate(p)
            with self.assertRaises(ValueError):validate_receipt_probe(self.candidates,p,self.core)

    def test_missing_duplicate_or_different_signed_party_is_rejected(self):
        for mutate in [lambda p:p.update(signed_events=[]),lambda p:p['signed_events'][1].update(author_pubkey='c'*64),lambda p:p['pair'].update(taker_event_id='3'*64),lambda p:p['signed_events'][1].update(message_type='RECEIPT_PROPOSE')]:
            p=copy.deepcopy(self.probe);mutate(p)
            with self.assertRaises(ValueError):validate_receipt_probe(self.candidates,p,self.core)

    def test_proof_clock_must_be_canonical_u64_text(self):
        for a,b in [(120,150),(True,2),("01","02"),("18446744073709551616","18446744073709551617")]:
            p=copy.deepcopy(self.probe)
            for v in [p['proof'],p['pair']]:v.update(checked_at_utc=a,expires_at_utc=b)
            with self.assertRaises(ValueError):validate_receipt_probe(self.candidates,p,self.core)
