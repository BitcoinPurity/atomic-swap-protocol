"""Exercise the native diagnostic executables against an indexed Electrum service."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import socketserver
import subprocess
import tempfile
import threading
import unittest

FIXTURE = json.loads((Path(__file__).resolve().parents[2] / 'test-vectors/browser-chain.json').read_text())
HEADERS = FIXTURE['proof']['headers']


def wire_hash(raw):
    return hashlib.sha256(hashlib.sha256(bytes.fromhex(raw)).digest()).digest()[::-1].hex()


TIP = wire_hash(HEADERS[-1])
PARENT = wire_hash(FIXTURE['transaction'])
PARENT_SCRIPT = '0014' + '11' * 20
FEE_METHODS = {'server.version', 'blockchain.headers.subscribe',
               'blockchain.block.header', 'blockchain.block.headers', 'blockchain.estimatefee'}
PACKAGE_METHODS = (FEE_METHODS - {'blockchain.estimatefee'}) | {
    'blockchain.scripthash.get_history', 'blockchain.transaction.get'}
PROBE = None
PACKAGE = None
HTLC_PROOF = None
ISOLATED_INPUT_PROOF = None


@contextmanager
def electrum(*, chain='bitcoin', fee=0.00001234, move_tip=False, wrong_anchor=False,
             package_height=0, bad_transaction=False, fee_error=False,
             headers=HEADERS, transaction=FIXTURE['transaction'], script=PARENT_SCRIPT,
             coinbase=None, unspent_value=None):
    calls = []
    profile = {**FIXTURE['profile'], 'chain': chain,
               'identity': {**FIXTURE['profile']['identity'], 'anchor_hash': wire_hash(headers[1])}}
    txid = wire_hash(transaction)
    coinbase_txid = wire_hash(coinbase) if coinbase else None

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            for raw in self.rfile:
                request = json.loads(raw)
                method = request['method']
                args = request['params']
                calls.append((method, args))
                error = None
                if method == 'server.version':
                    result = ['contract', '1.4']
                elif method == 'blockchain.headers.subscribe':
                    height = len(headers) - 1
                    if move_tip and any(name == 'blockchain.estimatefee' for name, _ in calls):
                        height -= 1
                    result = {'height': height, 'hex': headers[height]}
                elif method == 'blockchain.block.header':
                    result = headers[2 if wrong_anchor and args == [1] else args[0]]
                elif method == 'blockchain.block.headers':
                    page = headers[args[0]:args[0] + args[1]]
                    result = {'count': len(page), 'hex': ''.join(page)}
                elif method == 'blockchain.estimatefee' and args == [6]:
                    result = fee
                    if fee_error:
                        error = {'code': 1, 'message': 'DO_NOT_EMIT'}
                elif method == 'blockchain.scripthash.get_history':
                    script_hash = hashlib.sha256(bytes.fromhex(script)).digest()[::-1].hex()
                    if args != [script_hash]:
                        raise AssertionError('unexpected script')
                    result = [] if package_height is None else [{'tx_hash': txid, 'height': package_height}]
                elif method == 'blockchain.scripthash.listunspent':
                    script_hash = hashlib.sha256(bytes.fromhex(script)).digest()[::-1].hex()
                    if args != [script_hash]:
                        raise AssertionError('unexpected unspent script')
                    result = [] if unspent_value is None else [
                        {'tx_hash': txid, 'tx_pos': 0, 'height': package_height, 'value': unspent_value}]
                elif method == 'blockchain.transaction.id_from_pos' and args == [1, 0, False] and coinbase:
                    result = coinbase_txid
                elif method == 'blockchain.transaction.get' and args == [txid]:
                    result = '00' * 20 if bad_transaction else transaction
                elif method == 'blockchain.transaction.get' and args == [coinbase_txid] and coinbase:
                    result = coinbase
                else:
                    raise AssertionError('unexpected Electrum method')
                reply = {'id': request['id'], 'error': error} if error else {'id': request['id'], 'result': result}
                self.wfile.write((json.dumps(reply) + '\n').encode())

    with tempfile.TemporaryDirectory(prefix='purity-electrum-probe-') as directory:
        path = Path(directory) / 'profile.json'
        path.write_text(json.dumps(profile))
        canonical = json.dumps(profile, sort_keys=True, separators=(',', ':')).encode()
        tag = hashlib.sha256(b'Purity/ChainProfile/v1').digest()
        profile_id = hashlib.sha256(tag + tag + canonical).hexdigest()
        with socketserver.ThreadingTCPServer(('127.0.0.1', 0), Handler) as listener:
            thread = threading.Thread(target=listener.serve_forever)
            thread.start()
            try:
                config = {'electrum_url': f'tcp://127.0.0.1:{listener.server_address[1]}',
                          'profile_path': str(path), 'expected_tip_hash': wire_hash(headers[-1])}
                yield config, profile_id, calls
            finally:
                listener.shutdown()
                thread.join()


def fee_request(config):
    return {**config, 'schema': 'regtest-electrum-fee-probe-v1', 'target_blocks': 6}


def package_request(config):
    return {**config, 'txid': PARENT, 'script_pubkey': PARENT_SCRIPT}


def invoke(request, *, package=False):
    command = [str(PACKAGE), '--public-regtest-fixtures'] if package else [str(PROBE)]
    return subprocess.run(command, input=json.dumps(request), text=True,
                          capture_output=True, timeout=15)


class NativeProbeContract(unittest.TestCase):
    def test_selected_electrum_reports_a_stable_fee_for_both_chains(self):
        for chain in ['bitcoin', 'purity']:
            with self.subTest(chain=chain), electrum(chain=chain) as (config, profile, calls):
                result = invoke(fee_request(config))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), {
                    'schema': 'regtest-electrum-fee-probe-v1', 'source': 'electrum', 'chain': chain,
                    'profile': profile, 'tip_hash': TIP, 'tip_height': len(HEADERS) - 1,
                    'target_blocks': 6, 'sat_per_kvb': '1234',
                    'funds_authorized': False, 'broadcast_authorized': False,
                })
                self.assertEqual(calls.count(('blockchain.estimatefee', [6])), 1)
                self.assertLessEqual({name for name, _ in calls}, FEE_METHODS)

    def test_unknown_fee_stays_unknown(self):
        with electrum(fee=-1) as (config, _, calls):
            result = invoke(fee_request(config))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIsNone(json.loads(result.stdout)['sat_per_kvb'])
            self.assertLessEqual({name for name, _ in calls}, FEE_METHODS)

    def test_rejects_wrong_anchor_moving_tip_and_failed_fee(self):
        for flags in [{'wrong_anchor': True}, {'move_tip': True}, {'fee_error': True},
                      {'fee': 0}, {'fee': 0.000000001}]:
            with self.subTest(flags=flags), electrum(**flags) as (config, _, calls):
                result = invoke(fee_request(config))
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, '')
                self.assertEqual(result.stderr, 'native fee probe failed\n')
                if flags.get('wrong_anchor'):
                    self.assertNotIn(('blockchain.estimatefee', [6]), calls)
                self.assertLessEqual({name for name, _ in calls}, FEE_METHODS)

    def test_legacy_configuration_and_invalid_request_fail_before_network(self):
        with electrum() as (config, _, calls):
            for key, value in [('schema', 'owner-regtest-fee-probe-v2'),
                               ('electrum_url', 'http://127.0.0.1:18443'),
                               ('rpc_url', 'http://127.0.0.1:18443'), ('target_blocks', 0),
                               ('target_blocks', 6.0), ('fee_prediction', '5000')]:
                result = invoke({**fee_request(config), key: value})
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, '')
            self.assertEqual(calls, [])

    def test_indexed_parent_reports_location_and_unavailable_package_policy(self):
        for height, state in [(0, 'mempool'), (2, 'confirmed'), (None, 'not_found')]:
            with self.subTest(height=height), electrum(package_height=height) as (config, profile, calls):
                result = invoke(package_request(config), package=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), {
                    'source': 'electrum', 'profile': profile, 'tip_hash': TIP,
                    'tip_height': len(HEADERS) - 1, 'txid': PARENT, 'parent_state': state,
                    'package_fee_state': 'unsupported', 'replacement_admission': 'unsupported',
                    'funds_authorized': False, 'broadcast_authorized': False,
                })
                self.assertIn('blockchain.scripthash.get_history', {name for name, _ in calls})
                self.assertLessEqual({name for name, _ in calls}, PACKAGE_METHODS)

    def test_package_probe_rejects_candidates_wrong_tips_and_wrong_transaction_bytes(self):
        with electrum(bad_transaction=True) as (config, _, calls):
            result = invoke({**package_request(config), 'candidate_raw_hex': FIXTURE['transaction']},
                            package=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(calls, [])
            result = invoke(package_request(config), package=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, '')
        with electrum() as (config, _, calls):
            result = invoke({**package_request(config), 'expected_tip_hash': '11' * 32}, package=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, '')
            self.assertLessEqual({name for name, _ in calls}, PACKAGE_METHODS)


class NativeIndexedProofContract(unittest.TestCase):
    def test_htlc_checks_the_exact_service_output_and_refuses_retired_raw_input(self):
        script = '0020' + '22' * 32
        transaction = FIXTURE['transaction'].replace('16' + PARENT_SCRIPT, '22' + script)
        txid = wire_hash(transaction)
        with electrum(package_height=2, transaction=transaction, script=script,
                      unspent_value=1000) as (config, profile, calls):
            request = {**config, 'outpoint': txid + ':0', 'funding_wtxid': txid,
                       'amount_sat': 1000, 'script_pubkey': script}
            run = lambda body: subprocess.run([HTLC_PROOF], input=json.dumps(body),
                                              text=True, capture_output=True, timeout=15)
            rejected = run({**request, 'raw_block': '00'})
            self.assertNotEqual(rejected.returncode, 0)
            self.assertEqual(calls, [])
            result = run(request)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {
                'outpoint': request['outpoint'], 'block_hash': wire_hash(HEADERS[2]),
                'height': 2, 'confirmations': len(HEADERS)-2, 'profile': profile,
            })
            self.assertNotEqual(run({**request, 'amount_sat': 1001}).returncode, 0)
            self.assertLessEqual({name for name, _ in calls},
                                 PACKAGE_METHODS | {'blockchain.scripthash.listunspent'})

    def test_isolation_checks_both_electrum_roots_and_the_current_unspent_output(self):
        def headers(tag):
            return [HEADERS[0]] + [
                HEADERS[1][:136] + (1296688602 + i * 600).to_bytes(4, 'little').hex() +
                HEADERS[1][144:152] + (tag * 256 + i).to_bytes(4, 'little').hex()
                for i in range(1, 102)]
        def coinbase(tag):
            return ('0200000001' + '00' * 32 + 'ffffffff0251' + tag + 'ffffffff01' +
                    (5_000_000_000).to_bytes(8, 'little').hex() + '16' + PARENT_SCRIPT + '00000000')
        own_root = coinbase('01')
        root_txid = wire_hash(own_root)
        candidate = ('0200000001' + bytes.fromhex(root_txid)[::-1].hex() +
                     '0000000000fdffffff01e80300000000000016' + PARENT_SCRIPT + '00000000')
        with electrum(chain='bitcoin', headers=headers(1), transaction=own_root, coinbase=own_root,
                      package_height=1, unspent_value=5_000_000_000) as (own, profile, own_calls):
            with electrum(chain='purity', headers=headers(2), coinbase=coinbase('02')) as (other, _, other_calls):
                request = {'intended': own, 'opposite': other, 'candidate_raw': candidate}
                run = lambda body: subprocess.run([ISOLATED_INPUT_PROOF], input=json.dumps(body),
                                                  text=True, capture_output=True, timeout=15)
                self.assertNotEqual(run({**request, 'headers': HEADERS}).returncode, 0)
                self.assertEqual(own_calls + other_calls, [])
                result = run(request)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), {
                    'funding_txid': wire_hash(candidate), 'root_txid': root_txid,
                    'verified_root_depth': 101, 'intended_profile': profile,
                    'intended_tip': own['expected_tip_hash'], 'opposite_tip': other['expected_tip_hash'],
                })
                self.assertNotEqual(run({**request, 'opposite': own}).returncode, 0)
                self.assertLessEqual({name for name, _ in own_calls + other_calls}, PACKAGE_METHODS | {
                    'blockchain.transaction.id_from_pos', 'blockchain.scripthash.listunspent'})

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', type=Path, required=True)
    parser.add_argument('--package-probe', type=Path, required=True)
    parser.add_argument('--htlc-proof', type=Path)
    parser.add_argument('--isolated-input-proof', type=Path)
    parser.add_argument('--test', help='optional single test method')
    options = parser.parse_args()
    PROBE = options.probe.resolve(strict=True)
    PACKAGE = options.package_probe.resolve(strict=True)
    suite = (unittest.defaultTestLoader.loadTestsFromName(options.test, NativeProbeContract)
             if options.test else unittest.defaultTestLoader.loadTestsFromTestCase(NativeProbeContract))
    if bool(options.htlc_proof) != bool(options.isolated_input_proof):
        parser.error('provide both indexed proof executable paths')
    if options.htlc_proof:
        HTLC_PROOF = options.htlc_proof.resolve(strict=True)
        ISOLATED_INPUT_PROOF = options.isolated_input_proof.resolve(strict=True)
        if not options.test:
            suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(NativeIndexedProofContract))
    result = unittest.TextTestRunner().run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)
