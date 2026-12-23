"""Exercise the signed HTLC lifecycle against loopback Electrum services."""
import argparse, json, subprocess, tempfile, time
from contextlib import ExitStack
from pathlib import Path

from electrum_fixture import (
    ElectrumFixture, FUNDING_AMOUNT, IndexedTransaction, chain_access, chain_access_query,
    run_public_fixture, wire_hash,
)
from signed_two_leg import PUBLIC_PREIMAGE, publish_funding, run_direction

def helper(binary, **request):
    r=subprocess.run([binary,'--public-regtest-fixtures'],input=json.dumps(request),text=True,capture_output=True,check=True)
    return json.loads(r.stdout)

def refund_boundary(chain, helper, endpoint, locktime, funding, contract, position):
    script = contract['script_pubkey']
    fee = 2_000
    signed = run_public_fixture(helper, operation='spend', funding=funding.raw, vout=0,
                                locktime=locktime, destination=contract['owner_address'],
                                fee=fee, refund=True)
    refund = IndexedTransaction(signed['txid'], signed['raw'],
                                ((contract['owner_script_pubkey'], FUNDING_AMOUNT - fee),),
                                ((funding.txid, 0),))
    chain.transactions[refund.txid] = refund
    broadcast = {'op': 'electrum_refund_broadcast', 'txid': refund.txid, 'wtxid': wire_hash(refund.raw),
                 'raw': refund.raw, 'fee_sat': str(fee)}

    def submit(**query):
        return chain_access_query(endpoint, **{**broadcast, **query})

    def mtp():
        code, body = chain_access_query(endpoint, op='electrum_positions', heights=['1'],
                                       expected_tip_hash=chain.configuration['expected_tip_hash'])
        assert code == 200
        return int(body['result']['tip']['mtp'])

    initial_tip = chain.configuration['expected_tip_hash']
    calls_before = chain.calls.count('blockchain.transaction.broadcast')
    assert mtp() < locktime
    assert submit(expected_tip_hash=initial_tip)[0] == 502
    for _ in range(6):
        chain.append_position(locktime)
    assert mtp() == locktime
    assert submit(expected_tip_hash=chain.configuration['expected_tip_hash'])[0] == 502
    for _ in range(6):
        chain.append_position(locktime + 1)
    assert mtp() == locktime + 1
    current_tip = chain.configuration['expected_tip_hash']
    assert submit(expected_tip_hash=initial_tip)[0] == 502
    assert submit(expected_tip_hash=current_tip, wtxid='00' * 32)[0] == 400
    assert chain.calls.count('blockchain.transaction.broadcast') == calls_before
    code, body = submit(expected_tip_hash=current_tip)
    assert code == 200 and body['result'] == {'state': 'accepted', 'txid': refund.txid}
    assert chain.calls.count('blockchain.transaction.broadcast') == calls_before + 1
    refund_position = chain.confirm(refund.txid)
    code, body = chain_access_query(endpoint, op='electrum_outpoint', txid=funding.txid, vout='0',
                                   script_pubkey=script, expected_tip_hash=chain.configuration['expected_tip_hash'])
    outpoint = body['result']
    assert code == 200 and outpoint['available'] is False
    spender = outpoint['spender']
    assert spender['txid'] == refund.txid and spender['wtxid'] == wire_hash(refund.raw)
    assert spender['tx_hex'] == refund.raw
    assert spender['location']['status'] == 'confirmed' and spender['location']['height'] == str(refund_position['height'])
    assert int(outpoint['spend_parent_mtp']) == locktime + 1
    return {'funding': {'txid': funding.txid, **position},
            'refund': {'txid': refund.txid, **refund_position},
            'refund_locktime': locktime, 'spend_parent_mtp': locktime + 1}


def verify_redeem_after_reorg(chain, helper, endpoint, direction, locktime):
    first = direction['first']
    spent = chain.transactions[first['redeem']['txid']]
    height = len(chain.headers) - 1
    assert spent.height == height
    orphan = chain.headers.pop()
    spent.height = 0
    timestamp = int.from_bytes(bytes.fromhex(orphan[136:144]), 'little')
    chain.append_position(timestamp + 1)
    assert chain.configuration['expected_tip_hash'] != first['redeem']['block_hash']
    funding = chain.transactions[first['funding']['txid']]
    code, body = chain_access_query(endpoint, op='electrum_outpoint', txid=funding.txid, vout='0',
                                   script_pubkey=funding.outputs[0][0],
                                   expected_tip_hash=chain.configuration['expected_tip_hash'])
    assert code == 200 and body['result']['available'] is False
    observation = body['result']['spender']
    assert observation['location']['status'] == 'mempool' and observation['tx_hex'] == spent.raw
    verified = run_public_fixture(helper, operation='verify-redeem', raw=observation['tx_hex'],
                                  funding=funding.raw, vout=0, locktime=locktime)
    assert verified == {'txid': spent.txid, 'wtxid': wire_hash(spent.raw), 'preimage': PUBLIC_PREIMAGE}
    position = chain.confirm(spent.txid)
    assert position['block_hash'] != first['redeem']['block_hash']
    return {'txid': spent.txid, 'old_height': height, 'new_position': position}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--proof-helper', default='target/debug/examples/regtest_htlc_proof')
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--report', default='target/regtest-report.json')
    args = parser.parse_args()
    directions, refunds = {}, {}
    for ordering in [('purity', 'bitcoin'), ('bitcoin', 'purity')]:
        now = int(time.time())
        with tempfile.TemporaryDirectory(prefix='purity-htlc-electrum-') as directory, ExitStack() as stack:
            chains = [stack.enter_context(ElectrumFixture(chain, directory, now, offset))
                      for offset, chain in enumerate(ordering, 1)]
            direction = run_direction(*chains, args.helper, args.proof_helper, now)
            first = chains[0]
            with chain_access(args.chain_access, first.configuration) as endpoint:
                direction['redeem_reorg'] = verify_redeem_after_reorg(first, args.helper, endpoint, direction, now + 7200)
                locktime = now + 10_800
                funding = publish_funding(first, args.helper, args.proof_helper, locktime)
                refunds[first.chain] = refund_boundary(first, args.helper, endpoint, locktime, *funding)
            direction['first']['electrum_methods'] = sorted(set(first.calls))
            directions['-'.join(ordering)] = direction
    report = {'status': 'passed', 'source': 'electrum', 'mode': 'loopback protocol fixtures',
              'directions': directions, 'refunds': refunds}
    output = Path(args.report)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
