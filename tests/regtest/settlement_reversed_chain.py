"""Exercise the signed Bitcoin Core-first and Bitcoin Purity-second settlement using Electrum."""
import argparse
import json
from pathlib import Path
import tempfile

from guarded_secret_reveal import exercise as exercise_redeem
from guarded_two_leg import exercise as exercise_refund


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', dest='spend_helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--agreement-helper', dest='helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--notice-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper', default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--watch-helper', default='target/debug/examples/regtest_watch_poll')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--refund', action='store_true')
    modes.add_argument('--durable-first-redeem', dest='first_redeem_reconcile', action='store_const',
                       const='durable_dispatch_first_redeem')
    modes.add_argument('--durable-recovery-cycle', dest='first_redeem_reconcile', action='store_const',
                       const='durable_recovery_cycle_first_redeem')
    parser.add_argument('--report', type=Path, default=Path('target/settlement-reversed-chain-report.json'))
    parser.set_defaults(reverse=True, broadcast_crash=True, first_redeem_reconcile='dispatch_first_redeem')
    args = parser.parse_args()
    if args.report.exists():
        parser.error('report must be new')
    with tempfile.TemporaryDirectory(prefix='purity-electrum-settlement-reversed-') as temp:
        if args.refund:
            report = exercise_refund(args, Path(temp))
            assert list(report['refunds'])==['second','first']
            assert all(leg['broadcast_crash_reconciled'] for leg in report['refunds'].values())
            report.update(scenario='reversed_timeout_refund', correct_backends_accepted=True, wrong_backend_rejected=True)
        else:
            report = exercise_redeem(args, Path(temp))
            report['scenario'] = 'reversed_redeem'
        assert report['chains']=={'first':'bitcoin','second':'purity'}
        assert report['broadcast_calls']=={'bitcoin':2,'purity':2}
    args.report.parent.mkdir(parents=True,exist_ok=True)
    with args.report.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps({'status':report['status'],'source':report['source'],'scenario':report['scenario'],
                      'chains':report['chains'],'first_redeem_reconciliation':report.get('first_redeem_reconciliation')}))


if __name__=='__main__':
    main()
