"""Browser inventory release and continued observation through two Electrum gateways."""
import argparse
import base64
from contextlib import ExitStack
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
from threading import Thread
import time

from electrum_fixture import ElectrumFixture, chain_access, wire_hash
from relay_transport import nak_binary


def validate_result(fixture, result, chain_tips):
    try:
        expected = {'format', 'before_ledger_json', 'ledger_json', 'record_json', 'order_revision_before',
            'order_revision_after', 'swap_revision_before', 'swap_revision_after', 'state', 'observations',
            'proof_requests', 'approval_requests', 'money_uploads', 'source_history_preserved',
            'source_watch_preserved', 'cold_history_preserved', 'cold_duplicate', 'cold_inventory_authorized',
            'cold_funds_authorized'}
        context = fixture['context']; order, take, accept = [context[k] for k in ['order', 'take', 'accept']]
        if set(result) != expected or result['format'] not in ('purity-browser-core-unreleased-inventory-v1','purity-browser-electrum-unreleased-inventory-v1'):
            raise ValueError('unexpected unreleased evidence')
        for field, count in [('proof_requests', 1), ('approval_requests', 1), ('money_uploads', 0)]:
            if type(result[field]) is not int or result[field] != count:
                raise ValueError('missing independent approval or unexpected money upload')
        for field in ['source_history_preserved', 'source_watch_preserved', 'cold_history_preserved', 'cold_duplicate']:
            if result[field] is not True:
                raise ValueError('unreleased history was lost')
        if result['cold_inventory_authorized'] is not False or result['cold_funds_authorized'] is not False:
            raise ValueError('cold duplicate acquired authority')
        role = 'Initiator' if accept['payload']['settlement']['initiator_party'] == 'maker' else 'Participant'
        state = {**{k: True for k in ['ready_sent', 'peer_ready', 'watch_installed', 'recovery_only']},
            **{k: False for k in ['funding_released', 'secret_exposure_possible', 'settled']}, 'role': role}
        if result['state'] != state or any(type(result['state'][k]) is not bool for k in state if k != 'role'):
            raise ValueError('unreleased observation changed funds state')
        for scope in ['order', 'swap']:
            old, new = [result[scope + '_revision_' + stage] for stage in ['before', 'after']]
            if any(not isinstance(v, str) or not re.fullmatch('[1-9][0-9]{0,6}', v) or int(v) > 1048575 for v in [old, new]) or int(new) != int(old) + 1:
                raise ValueError('inventory was not one paired revision')
        before, after = [json.loads(result[k]) for k in ['before_ledger_json', 'ledger_json']]
        if set(before) != set(after) or before['format'] != 'purity-browser-maker-ledger-v1' or before['order_id'] != order['event_id'] or before['maker_pubkey'] != order['author_pubkey']:
            raise ValueError('wrong maker ledger')
        if json.loads(before['order_json']) != order or json.loads(before['asset_limits_json']) != context['asset_limits']:
            raise ValueError('ledger not bound to original context')
        if before['remaining_amount'] != order['payload']['amount'] or before['reserved_amount'] != accept['payload']['fill_amount'] or before['available_amount'] != str(int(before['remaining_amount']) - int(before['reserved_amount'])):
            raise ValueError('wrong original reservation')
        if len(before['entries']) != 1 or before['entries'][0]['kind'] != 'Accept' or json.loads(before['entries'][0]['take_json']) != take or json.loads(before['entries'][0]['accept_json']) != accept:
            raise ValueError('wrong original signed acceptance')
        if any(after[k] != before[k] for k in before if k not in ['entries', 'reserved_amount', 'available_amount']) or after['reserved_amount'] != '0' or after['available_amount'] != before['remaining_amount']:
            raise ValueError('unreleased resolution changed order amount')
        if len(after['entries']) != 2 or after['entries'][:-1] != before['entries'] or after['entries'][-1]['kind'] != 'Resolution' or after['entries'][-1]['record_json'] != result['record_json']:
            raise ValueError('inventory changed historical prefix')
        record = json.loads(result['record_json']); body = record['body']
        identifiers = {'kind': 'browser-maker-inventory-resolution-v1', 'resolution': 'UnreleasedAborted',
            'order_id': order['event_id'], 'take_id': take['event_id'], 'accept_event_id': accept['event_id'],
            'trade_id': accept['payload']['trade_id'], 'agreement_id': accept['payload']['agreement_id']}
        if record['format'] != 'purity-browser-inventory-resolution-v1' or any(body[k] != v for k, v in identifiers.items()) or json.loads(body['context_json']) != context:
            raise ValueError('inventory record detached from acceptance')
        observations = result['observations']
        if set(observations) != {'before', 'after'} or set(chain_tips) != {'before', 'after'}:
            raise ValueError('missing continued dual-chain observation')
        for stage in ['before', 'after']:
            observed = observations[stage]
            if set(observed) != {'round', 'legs'} or set(observed['legs']) != {'first', 'second'} or not re.fullmatch('(0|[1-9][0-9]*)', observed['round']):
                raise ValueError('wrong observation scope')
            for leg in ['first', 'second']:
                value = observed['legs'][leg]; contract = fixture['contracts'][leg]
                if set(value) != {*contract, 'tip_hash', 'tip_height', 'known_outputs', 'known_spends', 'matches', 'error', 'reorg_seen'} or any(value[k] != v for k, v in {**contract, **chain_tips[stage][leg]}.items()):
                    raise ValueError('watch is not at the exact observed tip and agreed script')
                if any(value[k] != [] for k in ['known_outputs', 'known_spends', 'matches']) or value['error'] is not None or value['reorg_seen'] is not False:
                    raise ValueError('unreleased watch contains funding or failed observations')
                if stage == 'after' and int(chain_tips[stage][leg]['tip_height']) <= int(chain_tips['before'][leg]['tip_height']):
                    raise ValueError('the chain did not advance after release')
        if int(observations['after']['round']) <= int(observations['before']['round']):
            raise ValueError('watch stopped at inventory release')
    except (KeyError, TypeError, IndexError, json.JSONDecodeError) as error:
        raise ValueError('malformed unreleased transcript') from error


class Advance(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        try:
            assert self.path == '/advance' and int(self.headers['Content-Length']) == 2
            assert json.loads(self.rfile.read(2)) == {} and not self.server.advanced
            result = {}
            for name, chain in self.server.chains.items():
                assert not chain.pending_txids
                chain.append_position()
                position = chain.query('blockchain.headers.subscribe')
                result[name] = {'tip_hash': wire_hash(position['hex']), 'tip_height': str(position['height'])}
            self.server.advanced = result; payload = json.dumps(result).encode(); self.send_response(200)
        except (AssertionError, OSError, ValueError, RuntimeError):
            self.server.failed = True; payload = b'{}'; self.send_response(500)
        self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(payload)))
        self.end_headers(); self.wfile.write(payload)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', required=True)
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--side', choices=['BUY', 'SELL'], default='SELL')
    parser.add_argument('--initiator', choices=['maker', 'taker'], default='maker')
    args = parser.parse_args(); directory = Path(args.directory).resolve(); directory.mkdir(mode=0o700)
    binaries = {n: str(Path(p).resolve()) for n, p in [('chain_access', args.chain_access), ('relay', nak_binary())]}
    if os.environ.get('PURITY_CHROMIUM_EXECUTABLE'):
        binaries['chromium'] = str(Path(os.environ['PURITY_CHROMIUM_EXECUTABLE']).resolve())
    digest = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
    sources = [p for p in subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z']).decode().split('\0')
        if p and Path(p).is_file() and (p.startswith(('tests/', 'swap/', 'order-protocol/', 'shared/', 'bindings/', 'web/src/', 'specs/', 'test-vectors/', 'tools/')) or p in ['Cargo.toml', 'Cargo.lock', 'package.json', 'package-lock.json', 'tsconfig.json', 'playwright.config.mjs', 'playwright.refund.config.mjs', 'web/index.html'])]
    artifacts = sorted(str(p) for root in ['web/dist', 'web/wasm', 'target/wasm-node'] for p in Path(root).glob('*') if p.is_file())
    inputs = {'source_sha256': {p: digest(p) for p in sources}, 'artifact_sha256': {p: digest(p) for p in artifacts}, 'binary_paths': binaries, 'binary_sha256': {n: digest(p) for n, p in binaries.items()}}
    (directory / 'inputs.json').write_text(json.dumps(inputs, indent=2) + '\n')
    with ExitStack() as stack:
        now = int(time.time())
        indexes = {name:stack.enter_context(ElectrumFixture(name,directory,now,marker))
                   for name,marker in [('bitcoin',181),('purity',182)]}
        chains, before = [], {}
        for name, chain in indexes.items():
            position = chain.query('blockchain.headers.subscribe')
            before[name] = {'tip_hash': wire_hash(position['hex']), 'tip_height': str(position['height'])}
            profile = json.loads(chain.profile_path.read_text())
            tag = hashlib.sha256(b'Purity/ChainProfile/v1').digest()
            profile_id = hashlib.sha256(tag + tag + json.dumps(profile,sort_keys=True,separators=(',',':')).encode()).hexdigest()
            endpoint = stack.enter_context(chain_access(binaries['chain_access'],chain.connection,
                                                       origin='http://127.0.0.1:18080'))
            chains.append({'chain':name,'config':{'profile_json':json.dumps(profile),
                'expected_profile_id':profile_id,'max_age_seconds':'120','timeout_ms':90000,
                'max_headers':128,'endpoint':endpoint}})
        server = stack.enter_context(HTTPServer(('127.0.0.1',0), Advance))
        server.chains, server.advanced, server.failed = indexes, {}, False
        thread = Thread(target=server.serve_forever,daemon=True)
        thread.start()
        stack.callback(thread.join,5)
        stack.callback(server.shutdown)
        fixture = {'chains': chains, 'control': f'http://127.0.0.1:{server.server_port}/advance', 'side': args.side, 'initiator': args.initiator}
        path = directory / 'fixture.json'; path.write_text(json.dumps(fixture) + '\n')
        with (directory / 'prepare.log').open('wb') as out:
            subprocess.run(['node', 'tests/regtest/browser_unreleased_fixture.mjs', str(path)], stdout=out, stderr=subprocess.STDOUT, check=True, timeout=120)
        fixture = json.loads(path.read_text()); env = {**os.environ, 'PURITY_NAK': binaries['relay'], 'PURITY_LIVE_UNRELEASED_FIXTURE': str(path), 'PLAYWRIGHT_JSON_OUTPUT_NAME': str(directory / 'chrome.json'), 'TMPDIR': str(directory)}
        with (directory / 'chrome.log').open('wb') as out:
            subprocess.run(['node_modules/.bin/playwright', 'test', '--config', 'tests/regtest/browser_unreleased.config.mjs', '--reporter=json'], env=env, stdout=out, stderr=subprocess.STDOUT, check=True, timeout=600)
        report = json.loads((directory / 'chrome.json').read_text()); stats = report['stats']
        assert stats['expected'] == 1 and stats['unexpected'] == stats['skipped'] == stats['flaky'] == 0
        evidence = [json.loads(base64.b64decode(a['body'])) for suite in report['suites'] for spec in suite['specs'] for test in spec['tests'] for result in test['results'] for a in result['attachments'] if a['name'] == 'browser-unreleased-evidence']
        assert len(evidence) == 1 and server.advanced and not server.failed
        mapping = {leg: next(c['chain'] for c in chains if c['config']['expected_profile_id'] == contract['chain_profile']) for leg, contract in fixture['contracts'].items()}
        chain_tips = {stage: {leg: source[chain] for leg, chain in mapping.items()} for stage, source in [('before', before), ('after', server.advanced)]}
        validate_result(fixture, evidence[0], chain_tips)
        assert all(not chain.pending_txids and chain.broadcast_calls==0 for chain in indexes.values())
        assert all(digest(p) == h for p, h in {**inputs['source_sha256'], **inputs['artifact_sha256']}.items())
        assert all(digest(binaries[n]) == h for n, h in inputs['binary_sha256'].items())
        result = {'status':'passed_bounded_subtask','source':'electrum_fixture','phase7_complete':False,'mainnet_enabled':False,
            'configuration':{'side':args.side,'initiator':args.initiator},'chain_observations':chain_tips,
            'electrum_methods':{name:sorted(set(chain.calls)) for name,chain in indexes.items()},
            'browser_evidence':evidence[0],**inputs}
        (directory/'report.json').write_text(json.dumps(result,indent=2)+'\n')
        print(f'browser Electrum unreleased reservation and continued watch passed ({args.side}/{args.initiator})')


if __name__ == '__main__':
    main()
