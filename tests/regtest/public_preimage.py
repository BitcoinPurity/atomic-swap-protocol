"""Observe independently signed second-leg spends through the selected Electrum index."""
import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from electrum_fixture import ElectrumFixture, IndexedTransaction, run_public_fixture, wire_hash


def main(variants=('sequence','outputs','input_index','single','none','anyonecanpay'), *, report_name='report.json'):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', default='target/debug/examples/regtest_public_preimage')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--directory', required=True, type=Path)
    args = parser.parse_args()
    root = args.directory.resolve()
    root.mkdir(mode=0o700)
    inputs = [Path(args.probe), Path(args.helper), Path(__file__),
              Path(__file__).with_name('electrum_fixture.py'), Path(__file__).with_name('adversarial_redeem.mjs'),
              Path(__file__).with_name('verify_funding_preparation.mjs'), Path('tools/generate_vectors.mjs')]
    input_hashes = {str(path): hashlib.sha256(path.read_bytes()).hexdigest() for path in inputs}
    cases = []
    clock = int(time.time())
    with ExitStack() as resources:
        chains = {name: resources.enter_context(ElectrumFixture(name, root, clock, marker))
                  for marker, name in enumerate(('bitcoin', 'purity'), 1)}
        for name, chain in chains.items():
            events = root / (name + '-events')
            events.mkdir(mode=0o700)
            env = {**os.environ, 'PURITY_VECTOR_OUTPUT_DIR': str(events), 'PURITY_REGTEST_PROFILE_DIR': str(root),
                   'PURITY_REGTEST_ANCHOR_UTC': str(clock - 100),
                   'PURITY_REGTEST_REVERSE_LEGS': '1' if name == 'purity' else '0'}
            for variable in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_QUOTE_AMOUNT','PURITY_SIGNET_VECTOR_PROFILES'):
                env.pop(variable, None)
            if 'large' in variants:
                env['PURITY_REGTEST_QUOTE_AMOUNT']='100000000'
            subprocess.run(['node', 'tools/generate_vectors.mjs'], env=env, capture_output=True, check=True, timeout=15)
            env['PURITY_REGTEST_EVENTS_PATH'] = str(events / 'events.json')
            description = run_public_fixture(args.probe, env=env, operation='describe')
            details = run_public_fixture(args.helper, env=env, operation='describe', leg='second')
            assert description['chain'] == details['chain'] == name
            contract = description['script_pubkey']
            assert contract == details['script_pubkey']
            amount = int(details['amount_sat'])
            owner_script = details['owner_script_pubkey']
            source_amount = 5_000_000_000
            change = source_amount - amount - 1000

            for height, variant in enumerate(variants, 1):
                root_id = chain.index_coinbase(height, owner_script, source_amount)
                coinbase = chain.transactions[root_id]
                signed = run_public_fixture(args.helper, env=env, operation='funding', leg='second',
                                            source=coinbase.raw, source_vout=0)
                funding = IndexedTransaction(signed['funding_txid'], signed['funding_raw'],
                                             ((contract, amount), (owner_script, change)), ((root_id, 0),))
                chain.transactions[funding.txid] = funding
                assert chain.query('blockchain.transaction.broadcast', funding.raw) == funding.txid
                funding_position = chain.confirm(funding.txid)

                extra = None
                points = ((funding.txid, 0),)
                if variant == 'input_index':
                    extra = {'txid': funding.txid, 'vout': 1, 'amount_sat': str(change),
                             'script_pubkey': owner_script}
                    points = ((funding.txid, 1), *points)
                built = subprocess.run(['node', 'tests/regtest/adversarial_redeem.mjs', '--public-regtest-fixtures'],
                                       input=json.dumps({'terms': description['terms'], 'txid': funding.txid,
                                                         'vout': 0, 'variant': variant, 'extra': extra}),
                                       capture_output=True, text=True, check=True, timeout=15)
                tx = json.loads(built.stdout)
                assert tx['htlc_input_index'] == (1 if extra else 0)
                if variant == 'large':
                    assert len(tx['outputs'])==1000 and len(tx['raw_hex'])>32768
                spend = IndexedTransaction(tx['txid'], tx['raw_hex'], tuple(map(tuple, tx['outputs'])), points)
                chain.transactions[spend.txid] = spend
                assert chain.query('blockchain.transaction.broadcast', spend.raw) == spend.txid
                assert chain.query('blockchain.transaction.get', spend.txid) == spend.raw

                request = {'operation': 'observe', 'outpoint': f'{funding.txid}:0', **chain.connection}
                expected = {'observed': True, 'source_txid': spend.txid,
                            'secret_hash': description['terms']['secret_hash'], 'settlement_authorized': False}
                mempool = run_public_fixture(args.probe, env=env, **request)
                assert mempool == expected, (name, variant, mempool)
                if variant in ('sequence','large'):
                    original = spend.raw
                    spend.raw = tx['wrong_preimage_raw']
                    try:
                        denied = run_public_fixture(args.probe, env=env, **request)
                        assert denied['observed'] is False and denied['settlement_authorized'] is False
                    finally:
                        spend.raw = original
                    other = chains['purity' if name == 'bitcoin' else 'bitcoin']
                    foreign = run_public_fixture(args.probe, env=env, **{**request, **other.connection})
                    assert foreign == {'observed': False, 'error': 'Backend', 'settlement_authorized': False}

                spend_position = chain.confirm(spend.txid)
                confirmed = run_public_fixture(args.probe, env=env, **request)
                assert confirmed == expected, (name, variant, confirmed)
                cases.append({'chain': name, 'variant': variant, 'txid': spend.txid, 'wtxid': wire_hash(spend.raw),
                              'htlc_input_index': tx['htlc_input_index'], 'sighash_type': tx['sighash_type'],
                              'outputs':len(spend.outputs),'raw_bytes':len(spend.raw)//2,
                              'funding_position': funding_position, 'spend_position': spend_position,
                              'mempool': mempool, 'confirmed': confirmed})

        methods = {name: sorted(set(chain.calls)) for name, chain in chains.items()}
    assert all(hashlib.sha256(path.read_bytes()).hexdigest() == input_hashes[str(path)] for path in inputs)
    report = {'status': 'passed', 'source': 'electrum', 'mode': 'loopback protocol fixtures', 'cases': cases,
              'electrum_methods': methods, 'mainnet_enabled': False, 'input_sha256': input_hashes}
    (root / report_name).write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'status': 'passed', 'source': 'electrum', 'redeem_variants': len(cases)}))


if __name__ == '__main__':
    main()
