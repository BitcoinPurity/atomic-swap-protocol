import copy
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from browser_fee_observation import observe_browser_fee, browser_fee_fixture


class BrowserFeeObservationTests(unittest.TestCase):
    def setUp(self):
        self.config = {'expected_profile_id': 'aa' * 32, 'endpoint': 'http://127.0.0.1:1234/v1/query',
                       'profile_json': '{"chain":"bitcoin"}', 'max_age_seconds': '30'}
        position = {'hash': 'bb' * 32, 'height': '101', 'mtp': '1700000000',
                    'block_time': '1700000600', 'chainwork': '00' * 31 + 'cc'}
        self.quote = {'requested_blocks': '6', 'tip': position,
                      'estimate': {'blocks': '6', 'sat_per_kvb': '2000'}}
        self.response = {
            'hint': {'source': 'electrum_fee_quote', 'requested_blocks': '6', 'tip_hash': position['hash'],
                     'tip_height': position['height'], 'tip_mtp': position['mtp'], 'tip_chainwork': position['chainwork'],
                     'estimate': self.quote['estimate'], 'funds_authorized': False, 'broadcast_authorized': False,
                     'secret_exposure_authorized': False},
            'tip': {'profile': self.config['expected_profile_id'], 'chain': 'bitcoin',
                    'network': 'regtest', 'source': 'electrum', 'tip_hash': position['hash'],
                    'height': position['height'], 'mtp': position['mtp'], 'block_time': position['block_time'],
                    'chainwork': position['chainwork'], 'observed_at_utc': '1700000600', 'funds_authorized': False},
            'immutable': True,
            'requests': [{'op': 'electrum_fee', 'blocks': '6', 'expected_tip_hash': position['hash']}, {'op': 'tip'}],
        }

    def observe(self, response=None, quote=None):
        result = SimpleNamespace(returncode=0, stdout=json.dumps(self.response if response is None else response))
        with patch('browser_fee_observation.subprocess.run', return_value=result) as run:
            value = observe_browser_fee('/owned/node', self.config, self.quote if quote is None else quote)
            return value, run.call_args

    def test_compiled_reader_requests_only_a_fee_target(self):
        value, call = self.observe()
        self.assertEqual(value['hint']['estimate'], self.quote['estimate'])
        self.assertEqual(value['tip']['source'], 'electrum')
        self.assertEqual(json.loads(call.kwargs['input']), {'config': self.config, 'blocks': '6'})
        self.assertEqual(call.args[0][0], '/owned/node')
        self.assertTrue(call.args[0][1].endswith('/tests/regtest/browser_fee_probe.mjs'))

    def test_missing_estimate_and_false_permission_flags_are_preserved(self):
        value = copy.deepcopy(self.response)
        value['hint']['estimate'] = None
        self.assertIsNone(self.observe(value, {**self.quote, 'estimate': None})[0]['hint']['estimate'])
        for key, bad in [('estimate', {'blocks': '6', 'sat_per_kvb': '5000'}),
                         ('requested_blocks', '3'), ('funds_authorized', 0),
                         ('broadcast_authorized', True), ('secret_exposure_authorized', True),
                         ('source', 'core_mempool_package_hint')]:
            with self.subTest(key=key):
                value = copy.deepcopy(self.response)
                value['hint'][key] = bad
                with self.assertRaisesRegex(ValueError, '^invalid browser fee probe response$'):
                    self.observe(value)

    def test_foreign_or_moving_tip_and_missing_bracketing_are_rejected(self):
        for section, key, bad in [('tip', 'profile', 'cc' * 32), ('tip', 'height', '102'),
                                 ('tip', 'tip_hash', 'cc' * 32), ('tip', 'mtp', '1700000001'),
                                 ('tip', 'block_time', '1700000601'), ('tip', 'source', 'browser_header_proof'),
                                 ('hint', 'tip_chainwork', 'dd' * 32), ('hint', 'tip_hash', 'cc' * 32)]:
            with self.subTest(section=section, key=key):
                value = copy.deepcopy(self.response)
                value[section][key] = bad
                with self.assertRaisesRegex(ValueError, '^invalid browser fee probe response$'):
                    self.observe(value)
        value = copy.deepcopy(self.response)
        value['requests'].pop()
        with self.assertRaisesRegex(ValueError, '^invalid browser fee probe response$'):
            self.observe(value)

    def test_profiles_use_the_selected_regtest_anchor(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'profile.json'
            for chain, profile_id in [
                    ('bitcoin', '6c280f64562340f15a9cc9a583ee995ba2beef9131318cedbb2482634115b544'),
                    ('purity', '004a0f04d65da5d47f49870fd603858f4b891146bb55c3eba3e323d47b861d82')]:
                profile = {'profile_version': '1', 'chain': chain, 'network': 'regtest', 'runtime_enabled': True,
                           'identity': {'genesis_hash': '11' * 32, 'anchor_height': '1', 'anchor_hash': '22' * 32},
                           'decimals': '8', 'max_money': '2100000000000000',
                           'capabilities': ['bip113', 'bip34', 'cltv', 'p2wpkh', 'p2wsh', 'sha256']}
                path.write_text(json.dumps(profile))
                fixture = browser_fee_fixture(path)
                self.assertEqual(json.loads(fixture['profile_json']), profile)
                self.assertEqual(fixture['expected_profile_id'], profile_id)
                self.assertEqual(fixture['max_headers'], 12)

    def test_probe_failure_and_invalid_json_have_constant_errors(self):
        for result in [SimpleNamespace(returncode=1, stdout='', stderr='PRIVATE-MARKER'),
                       SimpleNamespace(returncode=0, stdout='PRIVATE-MARKER', stderr='')]:
            with self.subTest(result=result.returncode), patch('browser_fee_observation.subprocess.run', return_value=result):
                with self.assertRaisesRegex((ValueError, RuntimeError), '^(invalid browser fee probe response|browser fee probe failed)$'):
                    observe_browser_fee('/owned/node', self.config, self.quote)
        with patch('browser_fee_observation.subprocess.run', side_effect=UnicodeError('PRIVATE-MARKER')):
            with self.assertRaisesRegex(RuntimeError, '^browser fee probe failed$'):
                observe_browser_fee('/owned/node', self.config, self.quote)


if __name__ == '__main__':
    unittest.main()
