"""Review two regtest wallet transfers through the static UI and Electrum gateways."""
import argparse
import base64
from contextlib import ExitStack
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
from threading import Thread
import time

from browser_fee_observation import browser_fee_fixture
from browser_runtime import resolve_browser_runtime
from electrum_fixture import ElectrumFixture, IndexedTransaction, chain_access, run_public_fixture


class FundingControl(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', self.server.origin)
        self.send_header('Access-Control-Allow-Headers', 'content-type')
        self.end_headers()

    def do_POST(self):
        try:
            assert self.path == '/fund' and self.server.result is None
            length = int(self.headers['Content-Length'])
            assert 0 < length <= 512
            request = json.loads(self.rfile.read(length))
            assert set(request) == {'bitcoin_address', 'purity_address'}
            result = {'locators': {}, 'transfers': {}}
            for chain in self.server.chains:
                root_id = chain.coinbases[1]
                root = chain.transactions[root_id]
                signed = run_public_fixture(self.server.helper, operation='wallet-transfer', source=root.raw,
                                            address=request[chain.chain + '_address'])
                txid, script = signed['txid'], signed['script_pubkey']
                tx = IndexedTransaction(txid, signed['raw'], ((script, signed['amount']),
                                        (root.outputs[0][0], signed['change'])), ((root_id, 0),))
                chain.transactions[txid] = tx
                assert chain.query('blockchain.transaction.broadcast', tx.raw) == txid
                position = chain.confirm(txid)
                height = str(position['height'])
                result['locators'][chain.chain] = [{
                    'root_height': '1', 'root_vout': '0', 'outpoint_txid': txid, 'outpoint_vout': '0',
                    'steps': [{'txid': txid, 'height': height, 'next_output_vout': '0'}],
                }]
                result['transfers'][chain.chain] = {
                    'txid': txid, 'height': height, 'block_hash': position['block_hash'], 'vout': '0',
                    'script_pubkey': script, 'root_height': '1', 'amount': str(signed['amount']),
                }
            self.server.result = result
            payload = json.dumps(result).encode()
            self.send_response(200)
        except (AssertionError, KeyError, ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            self.server.failed = True
            payload = b'{"error":"wallet fixture funding failed"}'
            self.send_response(500)
        self.send_header('Access-Control-Allow-Origin', self.server.origin)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(payload)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True, type=Path)
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    args = parser.parse_args()
    directory = args.directory.resolve()
    directory.mkdir(mode=0o700)
    source_files = [
        'web/src/wallet-balance.ts', 'web/src/local-wallet.ts', 'web/src/trading.ts',
        'web/src/trading-settings.ts', 'web/src/chain-backend.ts', 'web/trading.html', 'web/style.css',
        'tests/regtest/browser_wallet_balance_live.py', 'tests/regtest/browser_wallet_balance.spec.mjs',
        'tests/regtest/browser_wallet_balance.config.mjs', 'tests/regtest/electrum_fixture.py',
        'tests/regtest/browser_fee_observation.py', 'tests/regtest/browser_runtime.py', 'playwright.config.mjs',
        'package-lock.json', 'Cargo.lock', 'bindings/wasm/src/wallet.rs', 'swap/core/examples/regtest_fixture.rs',
    ]
    artifact_files = [
        'web/dist/wallet-balance.js', 'web/dist/local-wallet.js', 'web/dist/trading.js',
        'web/dist/chain-backend.js', 'web/wasm/purity_wasm.js', 'web/wasm/purity_wasm_bg.wasm',
    ]
    executable = resolve_browser_runtime('chromium')[0]
    programs = {'chain_access': args.chain_access, 'fixture_signer': args.helper, 'chromium': executable}
    digest = lambda path: hashlib.sha256(Path(path).read_bytes()).hexdigest()
    inputs = {
        'source_sha256': {p: digest(p) for p in source_files},
        'artifact_sha256': {p: digest(p) for p in artifact_files},
        'program_sha256': {name: digest(path) for name, path in programs.items()},
    }
    (directory / 'inputs.json').write_text(json.dumps(inputs, indent=2) + '\n')
    with socket.socket() as address:
        address.bind(('127.0.0.1', 0))
        origin = f'http://127.0.0.1:{address.getsockname()[1]}'
    with ExitStack() as resources:
        chains, fixture_chains = [], []
        clock = int(time.time())
        owner_script = run_public_fixture(args.helper, operation='script', locktime=clock + 7200)['owner_script_pubkey']
        for marker, name in enumerate(('bitcoin', 'purity'), 1):
            chain = resources.enter_context(ElectrumFixture(name, directory, clock, marker))
            chain.index_coinbase(1, owner_script, 5_000_000_000)
            endpoint = resources.enter_context(chain_access(args.chain_access, chain.configuration, origin=origin))
            config = browser_fee_fixture(chain.profile_path)
            fixture_chains.append({'chain': name, 'profile': json.loads(config['profile_json']),
                                   'profile_id': config['expected_profile_id'], 'endpoint': endpoint})
            chains.append(chain)
        server = resources.enter_context(HTTPServer(('127.0.0.1', 0), FundingControl))
        server.chains = chains
        server.origin = origin
        server.helper = args.helper
        server.result = None
        server.failed = False
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            fixture = directory / 'fixture.json'
            fixture.write_text(json.dumps({
                'chains': fixture_chains, 'origin': origin, 'control': f'http://127.0.0.1:{server.server_port}/fund',
                'screenshots': {kind: str(directory / f'{kind}.png') for kind in ('desktop', 'narrow')},
            }, indent=2) + '\n')
            env = {**os.environ, 'PURITY_WALLET_BALANCE_FIXTURE': str(fixture),
                   'PURITY_CHROMIUM_EXECUTABLE': executable, 'PLAYWRIGHT_JSON_OUTPUT_NAME': str(directory / 'chrome.json')}
            with (directory / 'chrome.log').open('w') as log:
                subprocess.run(['node_modules/.bin/playwright', 'test', '--config',
                               'tests/regtest/browser_wallet_balance.config.mjs', '--reporter=json'],
                               env=env, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=180)
            chrome = json.loads((directory / 'chrome.json').read_text())
            stats = chrome['stats']
            assert stats['expected'] == 1 and stats['skipped'] == stats['unexpected'] == stats['flaky'] == 0
            assert server.result and not server.failed
            proofs = [json.loads(base64.b64decode(attachment['body']))
                      for suite in chrome['suites'] for spec in suite['specs'] for test in spec['tests']
                      for result in test['results'] for attachment in result['attachments']
                      if result['status'] == 'passed' and attachment['name'] == 'wallet-electrum-balance']
            assert len(proofs) == 1
            proof = proofs[0]
            assert proof['source_verified'] and proof['locked_clears'] and proof['transfers'] == server.result['transfers']
            assert all(proof[k] is False for k in ['funds_authorized', 'signing_authorized', 'broadcast_authorized'])
            assert all(digest(n) == h for g in ['source_sha256', 'artifact_sha256'] for n, h in inputs[g].items())
            assert all(digest(programs[n]) == h for n, h in inputs['program_sha256'].items())
            assert all(chain.broadcast_calls == 1 for chain in chains)
            (directory / 'report.json').write_text(json.dumps({
                'scope': 'Chromium wallet balance and isolated input ancestry with dual Electrum fixtures',
                'status': 'passed', 'source': 'electrum', 'chrome_stats': stats, 'proof': proof,
            }, indent=2) + '\n')
        finally:
            server.shutdown()
            thread.join(timeout=5)
    print('Chromium wallet balance and both Electrum ancestry paths passed.', flush=True)


if __name__ == '__main__':
    main()
