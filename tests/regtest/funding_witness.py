"""Check exact confirmed witness identity, funding signatures and Electrum refund maturity."""
import argparse
import json
from pathlib import Path
import subprocess
import time

from electrum_fixture import ElectrumFixture, FUNDING_AMOUNT, chain_access, prepare_funding, wire_hash
from htlc_cycle import refund_boundary
from signed_two_leg import verify_first_funding


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_fixture')
    parser.add_argument('--proof-helper', default='target/debug/examples/regtest_htlc_proof')
    parser.add_argument('--chain-access', default='target/debug/purity-chain-access')
    parser.add_argument('--directory', required=True, type=Path)
    args = parser.parse_args()
    args.directory.mkdir(mode=0o700)
    clock = int(time.time())
    rows = []
    for marker, name in enumerate(('bitcoin', 'purity'), 1):
        with ElectrumFixture(name, args.directory, clock, marker) as chain:
            locktime = clock + 7200
            contract, _, funding = prepare_funding(chain, args.helper, locktime)
            point = funding.inputs[0]
            script, amount = chain.transactions[point[0]].outputs[point[1]]
            request = {'raw': funding.raw, 'txid': funding.txid, 'prevout': {
                'amount_sat': str(amount), 'script_pubkey': script, 'txid': point[0], 'vout': str(point[1])}}
            transform = subprocess.run(['node', '--input-type=module', '-e', """
              import assert from 'node:assert/strict';
              import {readFileSync} from 'node:fs';
              import {highSFunding} from './tests/helpers/funding-witness.mjs';
              import {verifyFunding} from './tests/regtest/verify_funding_preparation.mjs';
              const {raw,txid,prevout}=JSON.parse(readFileSync(0,'utf8'));
              const variant=highSFunding(raw);
              assert.equal(variant.txid,txid);
              const saved=raw_hex=>({frozen_funding:{raw_hex,txid,prevouts:[prevout]},
                funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:txid}});
              const policy={fixedFee:1000n,feeCap:1000n};
              assert.equal(verifyFunding(saved(raw),100000n,null,policy),1000);
              assert.equal(verifyFunding(saved(variant.raw),100000n,null,{...policy,allowHighS:true}),1000);
              assert.throws(()=>verifyFunding(saved(variant.raw),100000n,null,policy),/funding signature/);
              const changed=Buffer.from(variant.raw,'hex');
              changed[changed.length-40]^=1;
              assert.throws(()=>verifyFunding(saved(changed.toString('hex')),100000n,null,
                {...policy,allowHighS:true}),/funding signature/);
              console.log(JSON.stringify(variant));
            """], input=json.dumps(request), capture_output=True, text=True, timeout=15, check=True)
            variant = json.loads(transform.stdout)
            original_wtxid = wire_hash(funding.raw)
            chain.append_position()
            funding.raw = variant['raw']
            funding.height = len(chain.headers) - 1
            position = {'height': funding.height, 'block_hash': chain.configuration['expected_tip_hash']}
            assert chain.query('blockchain.transaction.get', funding.txid) == variant['raw']
            assert variant['wtxid'] != original_wtxid
            proof = verify_first_funding(chain.configuration, args.proof_helper, funding.txid,
                                         contract['script_pubkey'], FUNDING_AMOUNT, witness_id=variant['wtxid'])
            assert proof['outpoint'] == f'{funding.txid}:0'
            try:
                verify_first_funding(chain.configuration, args.proof_helper, funding.txid,
                                     contract['script_pubkey'], FUNDING_AMOUNT, witness_id=original_wtxid)
            except RuntimeError:
                pass
            else:
                raise AssertionError('wrong witness accepted for indexed funding')
            with chain_access(args.chain_access, chain.configuration) as endpoint:
                refund = refund_boundary(chain, args.helper, endpoint, locktime, funding, contract, position)
            rows.append({'chain': name, 'txid': funding.txid, 'original_wtxid': original_wtxid,
                         'confirmed_wtxid': variant['wtxid'], 'invalid_witness_rejected_locally': True,
                         'refund': refund, 'electrum_methods': sorted(set(chain.calls))})
    report = {'status': 'passed', 'source': 'electrum', 'mode': 'loopback protocol fixtures',
              'chains': rows, 'mainnet_enabled': False}
    (args.directory / 'public-summary.json').write_text(json.dumps(report, indent=2) + '\n')
    print('Both indexed witness variants and refunds passed through Electrum fixtures.')


if __name__ == '__main__':
    main()
