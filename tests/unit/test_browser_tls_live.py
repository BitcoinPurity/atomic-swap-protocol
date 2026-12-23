import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from browser_tls_result import validate_browser_tls_result


class BrowserTlsResultTests(unittest.TestCase):
    def setUp(self):
        tls={'frontend':'https://127.0.0.1:18443','relays':['wss://127.0.0.1:19001/ws','wss://127.0.0.1:19002/ws'],'chains':['https://127.0.0.1:19101/v1/query','https://127.0.0.1:19102/v1/query']}
        self.fixture={'browser_swap_case':{'tls':tls},'chains':[{'config':{'endpoint':e}} for e in tls['chains']]}
        hosts=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org'];origins=[tls['frontend'],*[e.removesuffix('/v1/query') for e in tls['chains']]]
        self.value={'format':'purity-browser-normal-tls-v1','normal_verification':True,'secure_context':True,'frontend':tls['frontend'],'https_chain_endpoints':tls['chains'],'wss_relay_endpoints':tls['relays'],'security':{'issuer':'Purity isolated browser test CA','protocol':'TLS 1.3','subjectName':'localhost'},'actors':{r:{'blocked_http_hosts':hosts,'blocked_ws_hosts':hosts,'allowed_http_origins':sorted(origins),'allowed_ws_urls':sorted(tls['relays']),'unexpected_egress':0} for r in ['Initiator','Participant']}}

        self.value['recovery_contexts']={r:{**copy.deepcopy(a),'allowed_ws_urls':[]} for r,a in self.value['actors'].items()}

    def test_protective_tls_requires_post_action_isolated_imports(self):
        import browser_chain_live as live
        check=getattr(live,'validate_post_inventory_tls',None);self.assertTrue(callable(check))
        self.fixture['browser_swap_case'].update(post_inventory_redeem=True,negotiation=True,receipt_lifecycle=True)
        flags=['source_isolated','import_isolated','watch_isolated','source_history_preserved','watch_history_preserved','outbox_preserved','checkpoint_preserved','state_preserved','watch_continued','ordinary_mutation_rejected']
        values={'tls_evidence':self.value,'post_inventory_redeem':{'maker_ledger_observed_separately':True},'post_inventory_tls_recovery':{'format':'purity-browser-refund-tls-import-v1','actors':{r:{**{k:True for k in flags},'raw_uploads':0} for r in ['Initiator','Participant']}}}
        check(self.fixture,values)
        for change in [lambda v:v['post_inventory_redeem'].update(maker_ledger_observed_separately=False),lambda v:v.pop('post_inventory_redeem'),lambda v:v.pop('post_inventory_tls_recovery'),lambda v:v['post_inventory_tls_recovery']['actors']['Initiator'].update(raw_uploads=1),lambda v:v['post_inventory_tls_recovery']['actors']['Participant'].update(checkpoint_preserved=False),lambda v:v['post_inventory_tls_recovery']['actors']['Initiator'].update(state_preserved=False),lambda v:v['post_inventory_tls_recovery']['actors']['Participant'].update(watch_continued=False),lambda v:v['post_inventory_tls_recovery']['actors'].pop('Participant'),lambda v:v['tls_evidence']['recovery_contexts']['Initiator'].update(allowed_ws_urls=['wss://127.0.0.1:19001/ws'])]:
            bad=copy.deepcopy(values);change(bad)
            with self.assertRaises(ValueError):check(self.fixture,bad)

    def test_negotiated_fee_recovery_keeps_both_parties_isolated(self):
        import browser_chain_live as live
        flags=['source_isolated','import_isolated','watch_isolated','source_history_preserved','watch_history_preserved','outbox_preserved','checkpoint_preserved','state_preserved','watch_continued','ordinary_mutation_rejected']
        value={'format':'purity-browser-refund-tls-import-v1','actors':{r:{**{k:True for k in flags},'raw_uploads':0} for r in ['Initiator','Participant']}}
        live.validate_fee_tls_recovery(value,negotiated=True)
        for role in ['Initiator','Participant']:
            bad=copy.deepcopy(value);bad['actors'][role]['raw_uploads']=1
            with self.assertRaises(ValueError):live.validate_fee_tls_recovery(bad,negotiated=True)

    def test_fee_import_requires_no_reactivation_upload_or_history_change(self):
        import browser_chain_live as live
        check=getattr(live,'validate_fee_tls_recovery',None);self.assertTrue(callable(check))
        value={'format':'purity-browser-fee-tls-import-v1','isolated':True,'history_preserved':True,'outbox_preserved':True,'watch_continued':True,'ordinary_mutation_rejected':True,'raw_uploads':0}
        check(value)
        for change in [lambda v:v.update(isolated=False),lambda v:v.update(raw_uploads=1),lambda v:v.update(history_preserved=False),lambda v:v.update(watch_continued=False),lambda v:v.update(ordinary_mutation_rejected=False),lambda v:v.update(extra=True)]:
            bad=copy.deepcopy(value);change(bad)
            with self.assertRaises(ValueError):check(bad)

    def test_fee_only_tls_has_one_funder_and_no_relay_use(self):
        tls={**self.fixture['browser_swap_case']['tls'],'fee_only':True};fixture={'tls':tls,'chains':self.fixture['chains']};value=copy.deepcopy(self.value)
        value['actors']={'Initiator':{**value['actors']['Initiator'],'allowed_ws_urls':[]}};value['recovery_contexts']={'Initiator':value['recovery_contexts']['Initiator']}
        validate_browser_tls_result(fixture,value)
        for change in [lambda v:v['actors']['Initiator'].update(allowed_ws_urls=tls['relays']),lambda v:v['recovery_contexts']['Initiator'].update(blocked_http_hosts=[]),lambda v:v['actors'].update(Participant=copy.deepcopy(v['actors']['Initiator']))]:
            bad=copy.deepcopy(value);change(bad)
            with self.assertRaises(ValueError):validate_browser_tls_result(fixture,bad)

    def test_ready_exit_control_tls_binds_both_loss_relays(self):
        tls={**self.fixture['browser_swap_case']['tls'],'ready_exit':True,'fault_relays':['wss://127.0.0.1:19201/ws','wss://127.0.0.1:19202/ws']}
        fixture={'tls':tls,'chains':self.fixture['chains']};value=copy.deepcopy(self.value)
        value['actors']['Initiator']['allowed_ws_urls']=sorted(tls['relays']+tls['fault_relays'])
        validate_browser_tls_result(fixture,value)
        for role in ['Initiator','Participant']:
            broken=copy.deepcopy(value);broken['actors'][role]['allowed_ws_urls']=sorted(tls['relays']) if role=='Initiator' else sorted(tls['relays']+tls['fault_relays'])
            with self.assertRaises(ValueError):validate_browser_tls_result(fixture,broken)
        fixture['tls']['fault_relays'][0]='ws://127.0.0.1:19201/ws'
        with self.assertRaises(ValueError):validate_browser_tls_result(fixture,value)

    def test_recovery_contexts_must_also_block_official_services(self):
        value=copy.deepcopy(self.value);value['recovery_contexts']={r:{**copy.deepcopy(a),'allowed_ws_urls':[]} for r,a in value['actors'].items()}
        validate_browser_tls_result(self.fixture,value)
        for role in ['Initiator','Participant']:
            broken=copy.deepcopy(value);broken['recovery_contexts'][role]['blocked_http_hosts']=[]
            with self.assertRaises(ValueError):validate_browser_tls_result(self.fixture,broken)

    def test_exact_normal_tls_and_deny_official_transport(self):
        validate_browser_tls_result(self.fixture,self.value)

    def test_plaintext_bypass_missing_verification_or_official_egress_rejected(self):
        mutations=[lambda v:v.update(normal_verification=False),lambda v:v.update(secure_context=False),lambda v:v.update(frontend='http://127.0.0.1:18443'),lambda v:v['security'].update(protocol='TLS 1.0'),lambda v:v['actors']['Participant'].update(unexpected_egress=1),lambda v:v['actors']['Initiator'].update(blocked_http_hosts=[]),lambda v:v['actors']['Initiator'].update(allowed_ws_urls=['ws://127.0.0.1:18877/ws']),lambda v:v.update(extra=True),lambda v:v.pop('recovery_contexts')]
        for mutate in mutations:
            value=copy.deepcopy(self.value);mutate(value)
            with self.assertRaises(ValueError):validate_browser_tls_result(self.fixture,value)

    def test_each_chain_and_relay_is_required_and_not_one_canonical_service(self):
        for key in ['https_chain_endpoints','wss_relay_endpoints']:
            value=copy.deepcopy(self.value);value[key]=[value[key][0]]
            with self.assertRaises(ValueError):validate_browser_tls_result(self.fixture,value)
