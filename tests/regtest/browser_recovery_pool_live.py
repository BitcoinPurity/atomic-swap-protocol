"""Read-only browser recovery against two local Electrum script indexes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time

from electrum_fixture import ElectrumFixture, chain_access, prepare_funding, wire_hash


def digest(domain, value):
    tag = hashlib.sha256(domain.encode()).digest()
    encoded = json.dumps(value, separators=(',', ':'), sort_keys=True).encode()
    return hashlib.sha256(tag + tag + encoded).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--directory', required=True)
    parser.add_argument('--script-observation', action='store_true')
    parser.add_argument('--candidate-observation', action='store_true')
    args = parser.parse_args()
    root = Path(args.directory).resolve()
    root.mkdir(mode=0o700)
    results = []
    clock = int(time.time())
    for marker, name in enumerate(('bitcoin', 'purity'), 1):
        with ElectrumFixture(name, root, clock, marker) as chain:
            locktime = clock + 7200
            contract, _, confirmed = prepare_funding(chain, args.helper, locktime)
            _, _, pending = prepare_funding(chain, args.helper, locktime)
            _, _, unpublished = prepare_funding(chain, args.helper, locktime)
            _, _, unrelated = prepare_funding(chain, args.helper, locktime + 1)
            assert unrelated.outputs[0][0] != contract['script_pubkey']
            assert chain.query('blockchain.transaction.broadcast', confirmed.raw) == confirmed.txid
            position = chain.confirm(confirmed.txid)
            assert chain.query('blockchain.transaction.broadcast', unrelated.raw) == unrelated.txid
            script = contract['script_pubkey']
            profile = json.loads(chain.profile_path.read_text())
            with chain_access(args.chain_access, chain.configuration) as endpoint:
                config_path = root / f'{name}-config.json'
                config_path.write_text(json.dumps({
                    'endpoint': endpoint, 'profile_json': json.dumps(profile),
                    'expected_profile_id': digest('Purity/ChainProfile/v1', profile),
                    'max_age_seconds': '30', 'timeout_ms': 15000, 'max_headers': 12,
                }))
                for populated in (False, True):
                    if populated:
                        assert chain.query('blockchain.transaction.broadcast', pending.raw) == pending.txid
                    before = chain.broadcast_calls
                    output = root / f'{name}-{int(populated)}.json'
                    request = {'script': script, 'observe_script': args.script_observation or args.candidate_observation}
                    if args.candidate_observation:
                        request['candidates'] = [
                            {'action_id': 'funding:' + tx.txid, 'kind': 'BROADCAST_FUNDING',
                             'txid': tx.txid, 'raw_hex': tx.raw}
                            for tx in (confirmed, pending, unpublished)
                        ]
                    process = subprocess.run(['node', 'tests/regtest/browser_recovery_pool_probe.mjs',
                                              str(config_path), str(output)],
                                             input=json.dumps(request), text=True, capture_output=True, timeout=60)
                    assert process.returncode == 0, process.stderr
                    result = json.loads(output.read_text())
                    pool = result['pool']
                    assert pool['source'] == 'electrum_script_mempool' and pool['script_pubkey'] == script
                    assert pool['txids'] == ([pending.txid] if populated else [])
                    assert pool['wtxids'] == ([wire_hash(pending.raw)] if populated else [])
                    assert result['tip']['source'] == 'electrum' and result['immutable'] is True
                    assert pool['tip_hash'] == result['tip']['tip_hash'] == chain.configuration['expected_tip_hash']
                    assert all(channel['op'] in {'tip', 'electrum_positions', 'electrum_script_mempool',
                                                  'electrum_script_history', 'electrum_script_transaction'}
                               and 'raw' not in channel for channel in result['requests'])
                    assert chain.broadcast_calls == before
                    if request['observe_script']:
                        observed = result['script_observation']
                        expected = [{'txid': confirmed.txid, 'vout': '0', 'amount_sat': str(confirmed.outputs[0][1]),
                                     'script_pubkey': script, 'creation_height': str(position['height']),
                                     'creation_block_hash': position['block_hash'], 'confirmations': '1',
                                     'is_coinbase': False, 'chain_status': 'no_confirmed_spend', 'spend': None}]
                        assert observed['confirmed']['matches'] == expected
                        assert [row['txid'] for row in observed['mempool_matches']] == pool['txids']
                        assert observed['mempool']['pool'] == pool and not observed['recovery_reactivated']
                    if args.candidate_observation:
                        recovery = result['candidate_observation']
                        scan = recovery['candidate_scan']
                        assert [row['status']['state'] for row in scan['candidates']] == [
                            'confirmed', 'local_mempool_hint' if populated else 'not_observed', 'not_observed']
                        assert scan['pool_transactions_supplied'] == str(int(populated))
                        assert scan['candidates'][0]['status'] == {
                            'state': 'confirmed', 'block_hash': position['block_hash'],
                            'height': str(position['height']), 'confirmations': '1'}
                        for row, saved in zip(scan['candidates'], request['candidates'], strict=True):
                            assert row['txid'] == saved['txid'] and row['wtxid'] == wire_hash(saved['raw_hex'])
                            assert row['candidate_digest'] == digest('Purity/LocalRecoveryCandidate/v1', {
                                'type': saved['kind'], 'txid': saved['txid'], 'raw_hex': saved['raw_hex']})
                        assert all(recovery[key] is False for key in ('funds_authorized', 'broadcast_authorized',
                                                                      'secret_exposure_authorized', 'recovery_reactivated'))
                    results.append({'chain': name, 'populated': populated, 'scoped_txids': pool['txids'],
                                    'recovery_reactivated': False, 'no_browser_broadcast': True})
    (root / 'report.json').write_text(json.dumps({'status': 'passed', 'source': 'electrum', 'results': results}, indent=2) + '\n')
    print('Four scoped recovery reads passed through the Electrum gateway.')


if __name__ == '__main__':
    main()
