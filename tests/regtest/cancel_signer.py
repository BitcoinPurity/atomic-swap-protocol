"""Exercise signed cancellation and change CPFP with Bitcoin Core and Bitcoin Purity Electrum indexes."""
import argparse
import json
import tempfile
import time
from pathlib import Path

from electrum_fixture import (
    ElectrumFixture, FUNDING_CHANGE, IndexedTransaction, SOURCE_AMOUNT,
    chain_access, chain_access_query, prepare_funding, run_public_fixture, script_hash, wire_hash,
)


def observe(probe, chain, tx, script, expected):
    result = run_public_fixture(probe, **chain.configuration, txid=tx.txid, script_pubkey=script)
    assert result['source'] == 'electrum' and result['txid'] == tx.txid
    assert result['parent_state'] == expected and result['replacement_admission'] == 'unsupported'
    assert result['funds_authorized'] is False and result['broadcast_authorized'] is False
    if expected != 'not_found':
        assert chain.query('blockchain.transaction.get', tx.txid) == tx.raw


def reject_publication(chain, tx):
    try:
        chain.query('blockchain.transaction.broadcast', tx.raw)
    except RuntimeError:
        return
    raise AssertionError('fixture unexpectedly accepted the transaction')


def recover_by_cancellation(chain, helper, probe, locktime):
    contract, signed, funding = prepare_funding(chain, helper, locktime)
    script = contract['owner_script_pubkey']
    cancellation = IndexedTransaction(signed['cancel_txid'], signed['cancel_raw'],
                                      ((script, SOURCE_AMOUNT - 3_000),), funding.inputs)
    chain.transactions[cancellation.txid] = cancellation
    assert chain.query('blockchain.transaction.broadcast', funding.raw) == funding.txid
    observe(probe, chain, funding, contract['script_pubkey'], 'mempool')
    reject_publication(chain, cancellation)
    observe(probe, chain, funding, contract['script_pubkey'], 'mempool')
    chain.replacements[cancellation.txid] = funding.txid
    assert chain.query('blockchain.transaction.broadcast', cancellation.raw) == cancellation.txid
    observe(probe, chain, cancellation, script, 'mempool')
    position = chain.confirm(cancellation.txid)
    observe(probe, chain, cancellation, script, 'confirmed')
    observe(probe, chain, funding, contract['script_pubkey'], 'not_found')
    assert chain.query('blockchain.scripthash.listunspent', script_hash(contract['script_pubkey'])) == []
    assert {'tx_hash': cancellation.txid, 'tx_pos': 0, 'height': position['height'],
            'value': SOURCE_AMOUNT - 3_000} in chain.query('blockchain.scripthash.listunspent', script_hash(script))
    return {'original_txid': funding.txid, 'txid': cancellation.txid,
            'wtxid': wire_hash(cancellation.raw), **position}


def fund_with_cpfp(chain, helper, probe, gateway, locktime):
    contract, signed, funding = prepare_funding(chain, helper, locktime)
    script = contract['owner_script_pubkey']
    child = IndexedTransaction(signed['cpfp_txid'], signed['cpfp_raw'],
                               ((script, FUNDING_CHANGE - 3_000),), ((funding.txid, 1),))
    chain.transactions[child.txid] = child
    request = {'op': 'electrum_cpfp_broadcast', 'raw': child.raw, 'txid': child.txid,
               'wtxid': wire_hash(child.raw), 'parent_wtxid': wire_hash(funding.raw),
               'expected_tip_hash': chain.configuration['expected_tip_hash'], 'fee_sat': '3000'}
    count = chain.calls.count('blockchain.transaction.broadcast')
    with chain_access(gateway, chain.configuration) as endpoint:
        queries = len(chain.calls)
        assert chain_access_query(endpoint, op='block', hash=request['expected_tip_hash'])[0] == 400
        assert chain_access_query(endpoint, op='funding_preflight', raw=child.raw, fee_sat='3000', blocks='6')[0] == 400
        assert len(chain.calls) == queries
        assert chain_access_query(endpoint, **request)[0] == 502
        assert chain.calls.count('blockchain.transaction.broadcast') == count
        assert chain.query('blockchain.transaction.broadcast', funding.raw) == funding.txid
        assert chain_access_query(endpoint, **{**request, 'parent_wtxid': '00' * 32})[0] == 502
        assert chain_access_query(endpoint, **{**request, 'fee_sat': '3001'})[0] == 502
        tampered = bytearray.fromhex(child.raw)
        # Change the last DER byte, keeping the sighash byte and 33-byte public key.
        tampered[-40] ^= 1
        raw = tampered.hex()
        assert chain_access_query(endpoint, **{**request, 'raw': raw, 'wtxid': wire_hash(raw)})[0] == 502
        assert chain.calls.count('blockchain.transaction.broadcast') == count + 1
        status, body = chain_access_query(endpoint, **request)
        assert status == 200 and body['result'] == {'state': 'accepted', 'txid': child.txid}
        assert chain_access_query(endpoint, **request)[0] == 502
        assert chain.calls.count('blockchain.transaction.broadcast') == count + 2
    assert {'tx_hash': child.txid, 'height': -1} in chain.query('blockchain.scripthash.get_history', script_hash(script))
    observe(probe, chain, child, script, 'mempool')
    position = chain.confirm(funding.txid, child.txid)
    observe(probe, chain, funding, contract['script_pubkey'], 'confirmed')
    observe(probe, chain, child, script, 'confirmed')
    owner_unspent = chain.query('blockchain.scripthash.listunspent', script_hash(script))
    assert not any(row['tx_hash'] == funding.txid for row in owner_unspent)
    assert {'tx_hash': child.txid, 'tx_pos': 0, 'height': position['height'],
            'value': FUNDING_CHANGE - 3_000} in owner_unspent
    return {'funding_txid': funding.txid, 'child_txid': child.txid, 'child_wtxid': wire_hash(child.raw), **position}


def cancel_unspent_funding(chain, helper, probe, gateway, locktime):
    contract, signed, funding = prepare_funding(chain, helper, locktime)
    script = contract['owner_script_pubkey']
    candidate = IndexedTransaction(signed['cancel_txid'], signed['cancel_raw'],
                                   ((script, SOURCE_AMOUNT - 3_000),), funding.inputs)
    chain.transactions[candidate.txid] = candidate
    request = {'op': 'electrum_cancel_broadcast', 'raw': candidate.raw, 'txid': candidate.txid,
               'wtxid': wire_hash(candidate.raw), 'expected_tip_hash': chain.configuration['expected_tip_hash'],
               'fee_sat': '3000'}
    count = chain.calls.count('blockchain.transaction.broadcast')
    with chain_access(gateway, chain.configuration) as endpoint:
        assert chain_access_query(endpoint, **{**request, 'wtxid': '00' * 32})[0] == 400
        assert chain_access_query(endpoint, **{**request, 'fee_sat': '3001'})[0] == 502
        assert chain.calls.count('blockchain.transaction.broadcast') == count
        status, body = chain_access_query(endpoint, **request)
        assert status == 200 and body['result'] == {'state': 'accepted', 'txid': candidate.txid}
        assert chain_access_query(endpoint, **request)[0] == 502
        assert chain.calls.count('blockchain.transaction.broadcast') == count + 1
    position = chain.confirm(candidate.txid)
    observe(probe, chain, candidate, script, 'confirmed')
    return {'txid': candidate.txid, 'wtxid': request['wtxid'], **position}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--probe', default='target/debug/examples/regtest_package_observation')
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--report', default='target/cancel-signer-report.json')
    args = parser.parse_args()
    chains = {}
    with tempfile.TemporaryDirectory(prefix='purity-cancel-regtest-') as temp:
        clock = int(time.time())
        for marker, name in enumerate(('bitcoin', 'purity'), 1):
            with ElectrumFixture(name, temp, clock, marker) as chain:
                cancellation = recover_by_cancellation(chain, args.helper, args.probe, clock + 7200)
                cpfp = fund_with_cpfp(chain, args.helper, args.probe, args.chain_access, clock + 7200)
                unspent = cancel_unspent_funding(chain, args.helper, args.probe, args.chain_access, clock + 7200)
                chains[name] = {'cancellation': cancellation, 'cpfp': cpfp, 'unspent_cancellation': unspent,
                                'electrum_methods': sorted(set(chain.calls))}
    report = {'status': 'passed', 'source': 'electrum', 'mode': 'loopback protocol fixtures', 'chains': chains}
    destination = Path(args.report)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
