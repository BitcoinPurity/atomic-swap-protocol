"""Reject cancellation quotes expiring during the final Electrum read."""
import argparse
import json
import os
import subprocess
import time
from pathlib import Path

from checkpoint_matrix import journal_rows
from durable_second_redeem_dispatch import fixture_directory
from electrum_fixture import run_public_fixture
from emergency_funding_cancel import index_cancel
from emergency_refund_cli import funded_refund


def snapshot(path):
    rows, actions = journal_rows(path)
    script = """
import {decryptXChaCha} from './tests/regtest/checkpoint_crypto.mjs';
let text=''; for await (const b of process.stdin) text+=b;
const [rows,actions]=JSON.parse(text),key=Buffer.alloc(32,42);
const open=(label,sealed)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(label)),Buffer.from(sealed,'hex')));
console.log(JSON.stringify({trades:rows.map(([id,revision,sealed])=>[id,revision,open(['state',id,revision],sealed)]),
 outbox:actions.map(([trade,id,sealed,sent])=>[trade,id,open(['action',trade,id],sealed),sent])}));
"""
    result = subprocess.run(['node', '--input-type=module', '-e', script],
                            input=json.dumps([rows, actions]), capture_output=True,
                            text=True, timeout=30, check=True)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--leg', choices=['first', 'second'], default='first')
    parser.add_argument('--replacement', action='store_true')
    parser.add_argument('--signer-boundary', action='store_true')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--report', required=True)
    parser.set_defaults(reverse=False)
    args = parser.parse_args()
    target = Path(args.report)
    if target.exists():
        parser.error('report must be new')
    helper_dir = Path(args.cancel_helper).resolve().parent
    from cancel_signer_boundary import exercise, verify_report

    with fixture_directory(args.keep_failure, prefix='purity-cancel-electrum-quote-') as temp:
        root = Path(temp)
        with funded_refund(args, helper_dir, root, confirm_own=False, dispatch_own=True) as (
            own, opposite, funding, _, paths, _, _, _,
        ):
            events_path = root / 'vectors' / 'events.json'
            accept = json.loads(events_path.read_text())[2]['event']
            env = {**os.environ, 'PURITY_REGTEST_EVENTS_PATH': str(events_path)}
            base = {**paths, 'leg': args.leg, 'backend': own.connection,
                    'observed_at_utc': int(time.time()), 'agreement_at_utc': int(accept['created_at'])}
            policy = {'target_blocks': 2, 'max_fee_sat': 1000, 'min_fee_increment_sat': 100,
                      'min_net_amount_sat': 546, 'max_quote_age_seconds': 30}
            assert run_public_fixture(args.cancel_helper, env=env, **base, operation='reconcile_funding')['status']=='in_mempool'
            assert own.transactions.pop(funding.txid) is funding
            run_public_fixture(args.cancel_helper, env=env, **base, operation='stage_abort')
            requested = run_public_fixture(args.cancel_helper, env=env, **base, operation='agent_step')
            assert requested['status'] == 'cancel_requested', requested
            first_cancel = None
            if args.replacement:
                initial = run_public_fixture(args.cancel_helper, env=env, **base,
                    operation='prepare_cancel_with_quote', quote_policy=policy)
                assert initial['error'] is None and 'queued' in initial['status'], initial
                state = snapshot(base['journal_path'])['trades'][0][2]
                first_cancel = index_cancel(own, funding, state['funding_cancel'], state['frozen_funding'])
                first_cancel.height = 0
                observed = run_public_fixture(args.cancel_helper, env=env, **base,
                    operation='reprice_cancel_with_quote', quote_policy=policy, panic_on_signer=True)
                assert observed['error'] is None and observed['signer_calls']==0, observed
                first_cancel.height = None
                own.estimate_sat_per_kvb = 6_000
            report = exercise(root, args.cancel_helper, base, policy, own, opposite, funding.txid,
                              first_cancel, env, all_signer_cases=args.signer_boundary)
            verify_report(report)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('x') as output:
            json.dump(report, output, indent=2)
            output.write('\n')
        print(json.dumps({'status': report['status'], 'source': report['source'], 'scope': report['scope'],
                          'leg': args.leg, 'replacement': args.replacement, 'cases': len(report['cases'])}))


if __name__ == '__main__':
    main()
