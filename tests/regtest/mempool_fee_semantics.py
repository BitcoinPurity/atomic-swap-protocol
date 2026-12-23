"""Economic fees from signed Electrum fixtures and historical priority calculations."""
import argparse
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import time

from cancel_signer import fund_with_cpfp
from browser_fee_observation import browser_fee_fixture, observe_browser_fee
from electrum_fixture import ElectrumFixture, chain_access, chain_access_query


def coins_to_sats(value, *, signed=False):
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal, str)):
        raise ValueError('invalid monetary value')
    try:
        coins = Decimal(str(value))
        sats = coins * 100_000_000
        if not sats.is_finite() or sats != sats.to_integral_value():
            raise ValueError('non-integral monetary value')
        amount = int(sats)
    except (InvalidOperation, OverflowError) as error:
        raise ValueError('invalid monetary value') from error
    if not (-2_100_000_000_000_000 if signed else 0) <= amount <= 2_100_000_000_000_000:
        raise ValueError('monetary value out of range')
    return amount


def economic_fee_sat(transaction, prevouts):
    inputs = transaction['vin']
    outputs = transaction['vout']
    if not inputs or not outputs:
        raise ValueError('missing transaction inputs or outputs')
    seen, input_sat = set(), 0
    for entry in inputs:
        key = (entry['txid'], entry['vout'])
        if key in seen:
            raise ValueError('duplicate input')
        seen.add(key)
        previous = prevouts.get(key)
        if previous is None:
            raise ValueError('missing prevout')
        if previous['scriptPubKey']['type'] not in ('witness_v0_keyhash', 'witness_v0_scripthash'):
            raise ValueError('input is not native SegWit v0')
        input_sat += coins_to_sats(previous['value'])
    output_sat = sum(coins_to_sats(entry['value']) for entry in outputs)
    if input_sat > 2_100_000_000_000_000 or not 0 < input_sat - output_sat <= 2_100_000_000_000_000:
        raise ValueError('invalid economic fee')
    return input_sat - output_sat


def summarize_package(parent_id, parent, descendants, economic_fees):
    ids = [parent_id, *descendants]
    for txid in ids:
        if (not isinstance(txid, str) or len(txid) != 64
                or any(c not in '0123456789abcdef' for c in txid)):
            raise ValueError('invalid transaction identity')
    if len(set(ids)) != len(ids):
        raise ValueError('duplicate transaction identity')
    count = parent['descendantcount']
    if type(count) is not int or not 1 <= count <= 256 or count != len(ids):
        raise ValueError('descendant coverage mismatch')
    if set(economic_fees) != set(ids):
        raise ValueError('economic transaction coverage mismatch')
    base_total, modified_total = 0, 0
    for txid, entry in [(parent_id, parent), *descendants.items()]:
        base = coins_to_sats(entry['fees']['base'])
        if type(economic_fees[txid]) is not int or base <= 0 or base != economic_fees[txid]:
            raise ValueError('RPC base fee does not match transaction economics')
        base_total += base
        modified_total += coins_to_sats(entry['fees']['modified'], signed=True)
    aggregate = coins_to_sats(parent['fees']['descendant'], signed=True)
    if aggregate != modified_total:
        raise ValueError('modified aggregate mismatch')
    if base_total > 2_100_000_000_000_000:
        raise ValueError('economic package fee out of range')
    parent_base = economic_fees[parent_id]
    return {'parent_base_fee_sat': parent_base,
            'economic_package_fee_sat': base_total,
            'modified_package_fee_sat': aggregate,
            'descendant_count': count,
            'legacy_parser_prediction_sat': aggregate if aggregate >= parent_base else None,
            'native_observation_ran': False}



def collect_chain(chain, helper, probe, gateway, locktime):
    observation = fund_with_cpfp(chain, helper, probe, gateway, locktime)
    parent_id, child_id = observation['funding_txid'], observation['child_txid']
    economic = {}
    for txid in (parent_id, child_id):
        transaction = chain.transactions[txid]
        previous = {}
        for point in transaction.inputs:
            script, amount = chain.transactions[point[0]].outputs[point[1]]
            assert script.startswith('0014') and len(script) == 44
            previous[point] = {'value': Decimal(amount) / 100_000_000, 'scriptPubKey': {'type': 'witness_v0_keyhash'}}
        tx = {'vin': [{'txid': prev_id, 'vout': vout} for prev_id, vout in transaction.inputs],
              'vout': [{'value': Decimal(amount) / 100_000_000} for _, amount in transaction.outputs]}
        economic[txid] = economic_fee_sat(tx, previous)

    assert economic == {parent_id: 1000, child_id: 3000}
    rows = []
    for target, txid in (('parent', parent_id), ('child', child_id)):
        for delta in (0, 2000, -100, -1500, -10000):
            fees = {key: {'base': Decimal(amount) / 100_000_000,
                          'modified': Decimal(amount + (delta if key == txid else 0)) / 100_000_000}
                    for key, amount in economic.items()}
            fees[parent_id]['descendant'] = Decimal(sum(economic.values()) + delta) / 100_000_000
            package = summarize_package(parent_id, {'fees': fees[parent_id], 'descendantcount': 2},
                                        {child_id: {'fees': fees[child_id]}}, economic)
            assert package['economic_package_fee_sat'] == 4000
            assert package['modified_package_fee_sat'] == 4000 + delta
            rows.append({'priority_target': target, 'modeled_delta_sat': delta, 'package': package})
    return {'chain': chain.chain, 'source': 'electrum', 'cpfp': observation, 'rows': rows,
            'electrum_methods': sorted(set(chain.calls))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True, type=Path)
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--probe', default='target/debug/examples/regtest_package_observation')
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--browser-chain-access')
    parser.add_argument('--browser-node', default='node')
    args = parser.parse_args()
    args.directory.mkdir(mode=0o700)
    results = []
    clock = int(time.time())
    for marker, name in enumerate(('bitcoin', 'purity'), 1):
        with ElectrumFixture(name, args.directory, clock, marker) as chain:
            result = collect_chain(chain, args.helper, args.probe, args.chain_access, clock + 7200)
            if args.browser_chain_access:
                with chain_access(args.browser_chain_access, chain.configuration) as endpoint:
                    config = {**browser_fee_fixture(chain.profile_path), 'endpoint': endpoint}
                    estimates = []
                    for rate in (chain.estimate_sat_per_kvb, None):
                        chain.estimate_sat_per_kvb = rate
                        status, envelope = chain_access_query(endpoint, op='electrum_fee', blocks='6',
                                                             expected_tip_hash=chain.configuration['expected_tip_hash'])
                        assert status == 200 and envelope['profile'] == config['expected_profile_id']
                        quote = envelope['result']
                        assert quote['estimate'] == (None if rate is None else {'blocks': '6', 'sat_per_kvb': str(rate)})
                        estimates.append(observe_browser_fee(args.browser_node, config, quote))
                    result['browser_fee_estimates'] = estimates
                    result['electrum_methods'] = sorted(set(chain.calls))
            results.append(result)
    report = {'schema': 'electrum-regtest-fee-semantics-v1', 'chains': results, 'mainnet_enabled': False}
    path = args.directory / 'fee-semantics.json'
    path.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'chains': len(results), 'rows': sum(len(row['rows']) for row in results),
                      'cpfp_children_confirmed': 2, 'source': 'electrum'}))


if __name__ == '__main__':
    main()
