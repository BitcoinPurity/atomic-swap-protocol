"""Exercise guarded CPFP dispatch and writer recovery on local Electrum indexes."""
import argparse
from pathlib import Path

from cpfp_runtime import fixture, run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--leg', choices=('first','second'), default='first')
    parser.add_argument('--broadcast-crash', action='store_true', dest='original_broadcast_crash')
    parser.add_argument('--supervised-broadcast-crash', action='store_true')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--cpfp-writer-race', choices=('before_request','accepted_response'))
    parser.add_argument('--cpfp-live-writer', action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--funding-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper', default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--report', type=Path, required=True)
    parser.set_defaults(replacement_broadcast_crash=False,malformed_observation=False,parent_confirmation_via_cpfp_only=False)
    args = parser.parse_args()
    if args.cpfp_live_writer and not args.cpfp_writer_race:
        parser.error('CPFP writer race required for live writer mode')
    if args.cpfp_writer_race:
        if args.original_broadcast_crash or args.supervised_broadcast_crash or not args.recovery_probe_cli or not Path(args.recovery_probe_cli).is_file():
            parser.error('CPFP writer race requires exclusive mode and existing recovery probe CLI')
        if args.report.exists():
            parser.error('CPFP writer race report must be new')
    elif args.recovery_probe_cli or args.keep_failure:
        parser.error('CPFP writer race required for probe CLI / keep-failure')
    if args.supervised_broadcast_crash and args.original_broadcast_crash:
        parser.error('supervised mode runs separately from manual broadcast crash')
    if args.report.exists():
        parser.error('report must be new')
    run(args)


if __name__=='__main__':
    main()
