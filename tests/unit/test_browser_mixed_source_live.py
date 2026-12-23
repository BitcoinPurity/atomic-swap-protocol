import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
import browser_chain_live as live


class MixedSourceImportTests(unittest.TestCase):
    def test_complete_imported_source_is_read_only_and_role_bound(self):
        check=getattr(live,'validate_mixed_source_import',None);self.assertTrue(callable(check))
        context={'order':{'author_pubkey':'a'*64},'take':{'author_pubkey':'b'*64},'accept':{'payload':{'trade_id':'c'*64,'agreement_id':'d'*64,'settlement':{'initiator_party':'maker'}}}}
        flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized']
        value={'format':'purity-browser-mixed-source-import-v1','actors':{}}
        for role,actor in [('Initiator','a'*64),('Participant','b'*64)]:
            value['actors'][role]={'format':'purity-browser-journal-settlement-review-v1','role':role,'local_author_pubkey':actor,'trade_id':'c'*64,'agreement_id':'d'*64,'journal_revision':'7','writer_epoch':'3','state_digest':'e'*64,'source_digest':'f'*64,'outcome':'redeemed','snapshot_unchanged':True,'history_legs':['first','second'],'checkpoint_present':role=='Initiator','family_keys':sorted(['frozen_funding','negotiation_binding','local_public_receipts','private_peer_ready','private_relay_attempt_'+'1'*64,*(['first_reveal_exposure','queued_first_redeem'] if role=='Initiator' else ['participant_redeems'])]),**{k:False for k in flags}}
        check(context,value)
        for mutate in [lambda v:v['actors'].pop('Participant'),lambda v:v['actors']['Initiator'].update(snapshot_unchanged=False),lambda v:v['actors']['Participant'].update(role='Initiator'),lambda v:v['actors']['Initiator'].update(checkpoint_present=False),lambda v:v['actors']['Initiator'].update(source_digest=''),lambda v:v['actors']['Participant'].update(family_keys=['frozen_funding']),lambda v:v['actors']['Initiator'].update(funds_authorized=True),lambda v:v['actors']['Participant'].update(trade_id='e'*64),lambda v:v['actors']['Initiator'].update(family_keys=['z'*129]),lambda v:v['actors']['Participant'].update(journal_revision='18446744073709551616')]:
            bad=copy.deepcopy(value);mutate(bad)
            with self.assertRaises(ValueError):check(context,bad)


if __name__=='__main__':unittest.main()
