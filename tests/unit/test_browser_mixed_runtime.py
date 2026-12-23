import ast
import copy
import contextlib
import io
import importlib.util
import itertools
import json
import tempfile
import unittest
from pathlib import Path


class MixedBrowserRuntimeEvidence(unittest.TestCase):
    driver = Path(__file__).parents[1] / 'regtest/browser_wallet_funding_live.py'
    capabilities = ['secure_context', 'web_crypto', 'indexed_db', 'web_locks', 'websocket', 'native_wallet']

    def load(self):
        spec = importlib.util.spec_from_file_location('mixed_browser_driver', self.driver)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def runtime(self, engine):
        return dict(engine=engine, version='1.2.3', user_agent='unit/' + engine,
                    **{field: True for field in self.capabilities})

    def verify(self, primary, peer=None, engine='chromium', peer_engine=None):
        return self.load().verify_browser_runtime_pair(primary, peer, engine, peer_engine)

    def test_all_six_ordered_engine_pairs_preserve_original_records(self):
        for engine, peer_engine in itertools.permutations(['chromium', 'firefox', 'webkit'], 2):
            primary, peer = self.runtime(engine), self.runtime(peer_engine)
            original = copy.deepcopy([primary, peer])
            self.verify(primary, peer, engine, peer_engine)
            self.assertEqual([primary, peer], original)

    def test_legacy_single_engine_mode_remains_valid(self):
        for engine in ['chromium', 'firefox', 'webkit']:
            self.verify(self.runtime(engine), engine=engine)

    def test_peer_evidence_is_required_when_a_peer_engine_is_selected(self):
        with self.assertRaises(ValueError):
            self.verify(self.runtime('chromium'), peer_engine='firefox')

    def test_unrequested_peer_evidence_cannot_change_legacy_mode(self):
        with self.assertRaises(ValueError):
            self.verify(self.runtime('chromium'), self.runtime('firefox'))

    def test_same_engine_pair_does_not_count_as_mixed(self):
        with self.assertRaises(ValueError):
            self.verify(self.runtime('chromium'), self.runtime('chromium'), peer_engine='chromium')

    def test_swapped_roles_or_an_incorrect_peer_engine_are_rejected(self):
        for primary, peer in [(self.runtime('firefox'), self.runtime('chromium')),
                              (self.runtime('chromium'), self.runtime('webkit'))]:
            with self.subTest(peer=peer['engine']), self.assertRaises(ValueError):
                self.verify(primary, peer, peer_engine='firefox')

    def test_unknown_primary_and_peer_engines_fail_before_accepting_records(self):
        for engine, peer in [('unknown', 'firefox'), ('chromium', 'unknown')]:
            with self.subTest(engine=engine, peer=peer), self.assertRaises(ValueError):
                self.verify(self.runtime(engine), self.runtime(peer), engine, peer)

    def test_every_runtime_field_is_required_on_both_sides(self):
        original = [self.runtime('chromium'), self.runtime('firefox')]
        for index in [0, 1]:
            for field in original[index]:
                records = copy.deepcopy(original)
                del records[index][field]
                with self.subTest(index=index, field=field), self.assertRaises(ValueError):
                    self.verify(*records, peer_engine='firefox')

    def test_capabilities_must_be_true_booleans_on_both_sides(self):
        for index, field, value in itertools.product([0, 1], self.capabilities, [False, 0, 1, 'true', None]):
            records = [self.runtime('chromium'), self.runtime('firefox')]
            records[index][field] = value
            with self.subTest(index=index, field=field, value=value), self.assertRaises(ValueError):
                self.verify(*records, peer_engine='firefox')

    def test_version_and_user_agent_are_nonempty_strings(self):
        for index, field, value in itertools.product([0, 1], ['version', 'user_agent'], ['', ' ', None, 1, True]):
            records = [self.runtime('chromium'), self.runtime('firefox')]
            records[index][field] = value
            with self.subTest(index=index, field=field), self.assertRaises(ValueError):
                self.verify(*records, peer_engine='firefox')

    def test_private_and_unknown_fields_cannot_enter_public_runtime_evidence(self):
        for index, field in itertools.product([0, 1], ['private_key', 'secret_hex', 'future']):
            records = [self.runtime('chromium'), self.runtime('firefox')]
            records[index][field] = 'public-unit-placeholder'
            with self.subTest(index=index, field=field), self.assertRaises(ValueError):
                self.verify(*records, peer_engine='firefox')

    def test_default_check_explicitly_runs_the_runtime_evidence_oracle(self):
        scripts = json.loads(Path('package.json').read_text())['scripts']
        self.assertIn('npm run test:fixtures', scripts['check'])
        self.assertIn('test_browser_mixed_runtime.py', scripts['test:fixtures'])

    def arguments(self, *flags):
        return ['--bitcoin', '/unit/bitcoin', '--purity', '/unit/purity',
                '--directory', '/unit/output', '--side', 'SELL', '--initiator', 'maker', *flags]

    def test_cli_supports_all_mixed_pair_side_role_and_settlement_mappings(self):
        parse = self.load().parse_args
        for first, second in itertools.permutations(['chromium', 'firefox', 'webkit'], 2):
            for side, role, mode in itertools.product(['BUY', 'SELL'], ['maker', 'taker'], ['--swap', '--refund']):
                args = parse(self.arguments('--browser', first, '--peer-browser', second,
                                            '--side', side, '--initiator', role, '--market-ui',
                                            '--inventory-ui', mode))
                self.assertEqual((args.browser, args.peer_browser, args.side, args.initiator),
                                 (first, second, side, role))

    def test_legacy_cli_has_no_peer_override(self):
        for engine in ['chromium', 'firefox', 'webkit']:
            args = self.load().parse_args(self.arguments('--browser', engine, '--swap'))
            self.assertIsNone(args.peer_browser)

    def test_cli_rejects_same_engine_peer_before_node_startup(self):
        for engine in ['chromium', 'firefox', 'webkit']:
            with self.subTest(engine=engine), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.load().parse_args(self.arguments('--browser', engine, '--peer-browser', engine,
                                                       '--market-ui', '--swap'))

    def test_cli_requires_independent_market_ui_for_a_peer_browser(self):
        for mode in [['--swap'], ['--refund'], ['--fee-kind', 'CPFP']]:
            with self.subTest(mode=mode), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.load().parse_args(self.arguments('--peer-browser', 'firefox', *mode))

    def test_cli_rejects_unknown_peer_engine(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.load().parse_args(self.arguments('--peer-browser', 'unknown', '--market-ui', '--swap'))

    def test_peer_selection_cannot_bypass_existing_receipt_requirements(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.load().parse_args(self.arguments('--peer-browser', 'firefox', '--market-ui',
                                                  '--swap', '--receipt-ui'))
