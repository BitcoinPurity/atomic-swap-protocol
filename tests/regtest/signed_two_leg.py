"""Exercise signed funding and both redeems using two loopback Electrum indexes."""
import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import subprocess
import tempfile
import time

from electrum_fixture import (
    ElectrumFixture, FUNDING_AMOUNT, IndexedTransaction, prepare_funding, script_hash,
    run_public_fixture, wire_hash,
)

PUBLIC_PREIMAGE = '07' * 32


def verify_first_funding(connection, proof_helper, txid, script_pubkey, amount_sat,
                         observed_at_utc=None, *, witness_id=None):
    if not isinstance(connection, dict) or observed_at_utc is not None:
        raise RuntimeError('the HTLC diagnostic requires a pinned Electrum connection')
    request = {**connection, 'outpoint': f'{txid}:0', 'funding_wtxid': witness_id,
               'script_pubkey': script_pubkey, 'amount_sat': amount_sat}
    result = subprocess.run([proof_helper], input=json.dumps(request), text=True,
                            capture_output=True, timeout=15)
    if result.returncode:
        raise RuntimeError(f'Electrum HTLC output review failed: {result.stderr.strip()}')
    return json.loads(result.stdout)


def publish_funding(chain, helper, proof_helper, locktime):
    contract, _, funding = prepare_funding(chain, helper, locktime)
    assert chain.query('blockchain.transaction.broadcast', funding.raw) == funding.txid
    position = chain.confirm(funding.txid)
    proof = verify_first_funding(chain.configuration, proof_helper, funding.txid,
                                 contract['script_pubkey'], FUNDING_AMOUNT,
                                 witness_id=wire_hash(funding.raw))
    assert proof['outpoint'] == f'{funding.txid}:0'
    assert proof['height'] == position['height'] and proof['block_hash'] == position['block_hash']
    assert proof['confirmations'] == 1
    return funding, contract, position


def redeem(chain, helper, funding, contract, locktime, preimage=None):
    spend_request = {'funding': chain.query('blockchain.transaction.get', funding.txid),
                     'vout': 0, 'locktime': locktime}
    authorization = {} if preimage is None else {'preimage': preimage}
    signed = run_public_fixture(helper, operation='spend', **spend_request, **authorization,
                          destination=contract['owner_address'], fee=2000, refund=False)
    candidate = IndexedTransaction(signed['txid'], signed['raw'],
                                   ((contract['owner_script_pubkey'], FUNDING_AMOUNT-2000),),
                                   ((funding.txid, 0),))
    chain.transactions[candidate.txid] = candidate
    assert chain.query('blockchain.transaction.broadcast', candidate.raw) == candidate.txid
    key = script_hash(contract['script_pubkey'])
    assert {'tx_hash': candidate.txid, 'height': 0} in chain.query('blockchain.scripthash.get_history', key)
    observed = chain.query('blockchain.transaction.get', candidate.txid)
    verified = run_public_fixture(helper, operation='verify-redeem', raw=observed, **spend_request)
    assert verified == {'txid': candidate.txid, 'wtxid': wire_hash(candidate.raw), 'preimage': PUBLIC_PREIMAGE}
    position = chain.confirm(candidate.txid)
    assert {'tx_hash': candidate.txid, 'height': position['height']} in chain.query('blockchain.scripthash.get_history', key)
    assert chain.query('blockchain.scripthash.listunspent', key) == []
    return {'txid': candidate.txid, 'wtxid': verified['wtxid'], **position}, verified['preimage']


def run_direction(first, second, helper, proof_helper, now):
    first_funding, first_contract, first_position = publish_funding(first, helper, proof_helper, now+7200)
    second_funding, second_contract, second_position = publish_funding(second, helper, proof_helper, now+3600)
    second_redeem, public_preimage = redeem(second, helper, second_funding, second_contract, now+3600)
    first_redeem, _ = redeem(first, helper, first_funding, first_contract, now+7200, public_preimage)
    return {
        'first': {'chain': first.chain, 'funding': {'txid': first_funding.txid, **first_position},
                  'redeem': first_redeem, 'electrum_methods': sorted(set(first.calls))},
        'second': {'chain': second.chain, 'funding': {'txid': second_funding.txid, **second_position},
                   'redeem': second_redeem, 'electrum_methods': sorted(set(second.calls))},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--proof-helper', default='target/debug/examples/regtest_htlc_proof')
    parser.add_argument('--report', default='target/signed-two-leg-report.json')
    args = parser.parse_args()
    cases = {}
    for ordering in [('purity', 'bitcoin'), ('bitcoin', 'purity')]:
        now = int(time.time())
        with tempfile.TemporaryDirectory(prefix='purity-signed-electrum-') as directory, ExitStack() as stack:
            chains = [stack.enter_context(ElectrumFixture(chain, directory, now, offset))
                      for offset, chain in enumerate(ordering, 1)]
            cases['-'.join(ordering)] = run_direction(*chains, args.helper, args.proof_helper, now)
    report = {'status': 'passed', 'source': 'electrum', 'mode': 'loopback protocol fixtures',
              'directions': cases}
    path = Path(args.report)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
