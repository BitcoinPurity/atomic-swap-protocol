import contextlib
import copy
import importlib.util
import io
import types
import unittest
from pathlib import Path


class OwnedCoreTlsContract(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest/browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('owned_core_tls_driver', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self):
        tls = dict(frontend='https://127.0.0.1:18443',
                   chains=['https://127.0.0.1:19001/v1/query', 'https://127.0.0.1:19002/v1/query'],
                   relays=['wss://127.0.0.1:19003/ws', 'wss://127.0.0.1:19004/ws'],
                   control='https://127.0.0.1:19005/control')
        hosts = ['api.purity.org', 'matcher.purity.org', 'orders.purity.org', 'swap.purity.org']
        actors = {}
        for party in ['maker', 'taker']:
            origins = [tls['frontend'], *[p.removesuffix('/v1/query') for p in tls['chains']]]
            if party == 'maker':
                origins.append(tls['control'].removesuffix('/control'))
            actors[party] = dict(secure_context=True,
                                 security=dict(issuer='Purity isolated browser test CA',
                                               subjectName='localhost', protocol='TLS 1.3'),
                                 network=dict(blocked_http_hosts=hosts[:], blocked_ws_hosts=hosts[:],
                                              allowed_http_origins=sorted(origins),
                                              allowed_ws_urls=sorted(tls['relays']), unexpected_egress=0))
        fixture = dict(tls=tls, chains=[dict(endpoint=p) for p in tls['chains']], control=tls['control'])
        value = dict(format='purity-owned-core-tls-v1', normal_verification=True,
                     frontend=tls['frontend'], chain_endpoints=tls['chains'][:],
                     relay_endpoints=tls['relays'][:], control_endpoint=tls['control'], actors=actors)
        return fixture, value

    def test_both_independent_wallets_and_all_tls_endpoints_are_bound(self):
        fixture, value = self.fixture()
        before = copy.deepcopy([fixture, value])
        self.load().verify_core_tls_evidence(fixture, value)
        self.assertEqual([fixture, value], before)

    def test_http_or_plain_websocket_cannot_be_accepted_as_tls(self):
        for field in ['frontend', 'chains', 'relays', 'control']:
            fixture, value = self.fixture()
            if isinstance(fixture['tls'][field], list):
                fixture['tls'][field][0] = fixture['tls'][field][0].replace('https:', 'http:').replace('wss:', 'ws:')
            else:
                fixture['tls'][field] = fixture['tls'][field].replace('https:', 'http:')
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_chain_relay_and_control_rebinding_are_rejected(self):
        for field in ['chain_endpoints', 'relay_endpoints', 'control_endpoint', 'frontend']:
            fixture, value = self.fixture()
            if isinstance(value[field], list):
                value[field].reverse()
            else:
                value[field] = value[field].replace('127.0.0.1', 'localhost')
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_collapsed_independent_chain_or_relay_services_are_rejected(self):
        for field in ['chains', 'relays']:
            fixture, value = self.fixture()
            fixture['tls'][field][1] = fixture['tls'][field][0]
            value['chain_endpoints' if field == 'chains' else 'relay_endpoints'][:] = fixture['tls'][field]
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_non_loopback_credentials_queries_and_fragments_are_rejected(self):
        for endpoint in ['https://example.invalid:19005/control', 'https://user@127.0.0.1:19005/control',
                         'https://127.0.0.1:19005/control?x=1', 'https://127.0.0.1:19005/control#x']:
            fixture, value = self.fixture()
            fixture['tls']['control'] = fixture['control'] = value['control_endpoint'] = endpoint
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_missing_or_unsafe_actor_network_proof_is_rejected(self):
        for party in ['maker', 'taker']:
            for field in ['blocked_http_hosts', 'blocked_ws_hosts', 'allowed_http_origins', 'allowed_ws_urls']:
                fixture, value = self.fixture()
                value['actors'][party]['network'][field].pop()
                with self.subTest(party=party, field=field), self.assertRaises(ValueError):
                    self.load().verify_core_tls_evidence(fixture, value)
            fixture, value = self.fixture()
            del value['actors'][party]
            with self.subTest(party=party), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_unexpected_egress_must_be_the_integer_zero(self):
        for egress in [False, True, 1, '0']:
            fixture, value = self.fixture()
            value['actors']['maker']['network']['unexpected_egress'] = egress
            with self.subTest(egress=egress), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_both_certificate_identities_and_protocol_are_required(self):
        for party in ['maker', 'taker']:
            for field, wrong in [('issuer', 'other CA'), ('subjectName', 'other.invalid'), ('protocol', 'TLS 1.1')]:
                fixture, value = self.fixture()
                value['actors'][party]['security'][field] = wrong
                with self.subTest(party=party, field=field), self.assertRaises(ValueError):
                    self.load().verify_core_tls_evidence(fixture, value)

    def test_actual_secure_context_and_normal_verification_are_boolean_true(self):
        for wrong in [False, 1, 'true', None]:
            for field in ['normal_verification', 'secure_context']:
                fixture, value = self.fixture()
                if field == 'normal_verification':
                    value[field] = wrong
                else:
                    value['actors']['taker'][field] = wrong
                with self.subTest(field=field, wrong=wrong), self.assertRaises(ValueError):
                    self.load().verify_core_tls_evidence(fixture, value)

    def test_ordinary_fixture_and_public_proof_must_not_disagree(self):
        for field in ['control', 'chains']:
            fixture, value = self.fixture()
            if field == 'control':
                fixture[field] = 'http://127.0.0.1:19005/control'
            else:
                fixture[field][0]['endpoint'] = 'http://127.0.0.1:19001/v1/query'
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)

    def test_unknown_or_missing_public_fields_are_rejected(self):
        for key in ['format', 'actors', 'normal_verification']:
            fixture, value = self.fixture()
            del value[key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load().verify_core_tls_evidence(fixture, value)
        fixture, value = self.fixture()
        value['raw_transaction'] = 'unit-placeholder'
        with self.assertRaises(ValueError):
            self.load().verify_core_tls_evidence(fixture, value)

    def test_explicit_tls_requires_owned_chromium_market_mode(self):
        args = ['--bitcoin', 'unit-btc', '--purity', 'unit-pur', '--directory', 'unit-output',
                '--side', 'SELL', '--initiator', 'maker', '--market-ui', '--swap', '--tls']
        parsed = self.load().parse_args(args)
        self.assertTrue(parsed.tls)
        self.assertEqual(parsed.browser, 'chromium')
        for extra in [['--browser', 'firefox'], ['--browser', 'webkit'], ['--peer-browser', 'firefox']]:
            with self.subTest(extra=extra), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.load().parse_args(args + extra)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.load().parse_args([x for x in args if x != '--market-ui'])

    def test_legacy_http_does_not_implicitly_enable_tls(self):
        args = ['--bitcoin', 'unit-btc', '--purity', 'unit-pur', '--directory', 'unit-output',
                '--side', 'BUY', '--initiator', 'taker']
        self.assertFalse(self.load().parse_args(args).tls)


if __name__ == '__main__':
    unittest.main()
