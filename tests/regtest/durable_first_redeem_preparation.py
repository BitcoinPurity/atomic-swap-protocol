"""User-local first-chain redemption after a real mempool secret observation."""
import argparse
import json
from pathlib import Path

from durable_second_redeem_dispatch import fixture_directory


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--bitcoin')
    parser.add_argument('--purity')
    parser.add_argument('--reverse',action='store_true')
    parser.add_argument('--supervised-broadcast-crash',action='store_true')
    parser.add_argument('--replacement-library',action='store_true')
    parser.add_argument('--replacement-agent',action='store_true')
    parser.add_argument('--replacement-eviction',action='store_true')
    parser.add_argument('--replacement-optin',action='store_true')
    parser.add_argument('--replacement-sign-confirm',action='store_true')
    parser.add_argument('--replacement-sign-expiry',action='store_true')
    parser.add_argument('--replacement-package',action='store_true')
    parser.add_argument('--replacement-package-growth',action='store_true')
    parser.add_argument('--replacement-dispatch-package',action='store_true')
    parser.add_argument('--replacement-clock-boundary',action='store_true')
    parser.add_argument('--replacement-crash',action='store_true')
    parser.add_argument('--cancel-helper',default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--initiator-quote',action='store_true')
    parser.add_argument('--initiator-agent',action='store_true')
    parser.add_argument('--bound-secret-missing',action='store_true')
    parser.add_argument('--initiator-exposure-crash',action='store_true')
    parser.add_argument('--source-outage',action='store_true')
    parser.add_argument('--post-sign-reorg',action='store_true')
    parser.add_argument('--crash-after-queue',action='store_true')
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--proof-helper',default='target/debug/examples/regtest_isolated_input_proof')
    parser.add_argument('--funding-preparation-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper',default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--watch-helper',default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--spend-helper',default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--agent',default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--report',required=True)
    parser.add_argument('--first-redeem-writer-race',choices=['before_request','accepted_response'])
    parser.add_argument('--first-redeem-live-writer',action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--keep-failure',action='store_true')
    parser.add_argument('--signer-boundary',action='store_true')
    parser.add_argument('--signer-boundary-replacement',action='store_true')
    parser.add_argument('--initiator-signer-boundary',action='store_true')
    parser.add_argument('--initiator-signer-boundary-replacement',action='store_true')
    parser.add_argument('--lineage-observation',choices=['error','kill','fenced','fenced-loss'])
    parser.add_argument('--lineage-observation-leg',choices=['first','second'],default='first')
    parser.add_argument('--lineage-observation-runner',choices=['dispatch','loop'],default='dispatch')
    args=parser.parse_args()
    if args.lineage_observation:
        if any([args.supervised_broadcast_crash,args.replacement_library,args.replacement_agent,
                args.replacement_eviction,args.replacement_optin,args.replacement_sign_confirm,
                args.replacement_sign_expiry,args.replacement_package,args.replacement_package_growth,
                args.replacement_dispatch_package,args.replacement_clock_boundary,args.replacement_crash,
                args.initiator_quote,args.initiator_agent,args.bound_secret_missing,args.initiator_exposure_crash,
                args.source_outage,args.post_sign_reorg,args.crash_after_queue,args.first_redeem_writer_race,
                args.first_redeem_live_writer,args.recovery_probe_cli,args.signer_boundary,
                args.signer_boundary_replacement,args.initiator_signer_boundary,args.initiator_signer_boundary_replacement]):
            parser.error('lineage observation excludes other preparation/fault modes')
        if args.lineage_observation_runner=='loop' and args.lineage_observation!='fenced':
            parser.error('lineage loop targets benign fenced confirmation')
        if Path(args.report).exists():parser.error('lineage observation report must be new')
    elif args.lineage_observation_leg!='first' or args.lineage_observation_runner!='dispatch':
        parser.error('lineage leg/runner requires --lineage-observation')
    if args.initiator_signer_boundary_replacement and not args.initiator_signer_boundary:
        parser.error('--initiator-signer-boundary-replacement requires --initiator-signer-boundary')
    if args.initiator_signer_boundary:
        if not args.initiator_quote:
            parser.error('--initiator-signer-boundary requires --initiator-quote')
        if any([args.supervised_broadcast_crash,args.replacement_library,args.replacement_agent,
                args.replacement_eviction,args.replacement_optin,args.replacement_sign_confirm,
                args.replacement_sign_expiry,args.replacement_package,args.replacement_package_growth,
                args.replacement_dispatch_package,args.replacement_clock_boundary,args.replacement_crash,
                args.initiator_agent,args.bound_secret_missing,args.initiator_exposure_crash,
                args.source_outage,args.post_sign_reorg,args.crash_after_queue,args.first_redeem_writer_race,
                args.first_redeem_live_writer,args.recovery_probe_cli,args.signer_boundary,
                args.signer_boundary_replacement]):
            parser.error('--initiator-signer-boundary excludes other preparation/fault modes')
        if Path(args.report).exists():parser.error('initiator signer boundary report must be new')
    if args.signer_boundary and any([args.supervised_broadcast_crash,args.replacement_library,
            args.replacement_agent,args.replacement_eviction,args.replacement_optin,
            args.replacement_sign_confirm,args.replacement_sign_expiry,args.replacement_package,
            args.replacement_package_growth,args.replacement_dispatch_package,args.replacement_clock_boundary,
            args.replacement_crash,args.initiator_quote,args.initiator_agent,args.bound_secret_missing,
            args.initiator_exposure_crash,args.source_outage,args.post_sign_reorg,args.crash_after_queue,
            args.first_redeem_writer_race,args.first_redeem_live_writer,args.recovery_probe_cli]):
        parser.error('--signer-boundary excludes other preparation/fault modes')
    if args.signer_boundary_replacement and not args.signer_boundary:
        parser.error('--signer-boundary-replacement requires --signer-boundary')
    if args.signer_boundary and Path(args.report).exists():
        parser.error('signer boundary report must be new')
    if args.first_redeem_live_writer and not args.first_redeem_writer_race:
        parser.error('participant writer race required for live writer mode')
    if args.first_redeem_writer_race:
        if not args.recovery_probe_cli or not Path(args.recovery_probe_cli).is_file() or any([
                args.supervised_broadcast_crash,args.replacement_library,args.replacement_agent,args.replacement_eviction,
                args.replacement_optin,args.replacement_sign_confirm,args.replacement_sign_expiry,args.replacement_package,
                args.replacement_package_growth,args.replacement_dispatch_package,args.replacement_clock_boundary,
                args.replacement_crash,args.initiator_quote,args.initiator_agent,args.bound_secret_missing,
                args.initiator_exposure_crash,args.source_outage,args.post_sign_reorg,args.crash_after_queue]):
            parser.error('participant writer race requires exclusive original redeem and existing probe CLI')
        if Path(args.report).exists():parser.error('participant writer race report must be new')
    elif args.recovery_probe_cli or (args.keep_failure and not (args.signer_boundary or args.initiator_signer_boundary or args.lineage_observation or args.post_sign_reorg)):
        parser.error('participant writer race required for probe CLI or failure retention')
    if args.post_sign_reorg:
        if any((args.source_outage,args.crash_after_queue,args.initiator_quote,args.replacement_library,
                args.replacement_agent,args.supervised_broadcast_crash)):
            parser.error('post-sign reorg requires normal first-redeem preparation')
        if Path(args.report).exists():parser.error('post-sign reorg report must be new')
    if args.signer_boundary or args.initiator_signer_boundary or args.first_redeem_writer_race or args.post_sign_reorg:
        from guarded_secret_reveal import exercise
        args.notice_helper=args.stage_helper
        args.stage_helper=args.funding_preparation_helper
        args.broadcast_crash=False
        with fixture_directory(args.keep_failure,'purity-electrum-redeem-') as temporary:
            report=exercise(args,Path(temporary))
            target=Path(args.report)
            target.parent.mkdir(parents=True,exist_ok=True)
            with target.open('x') as file:
                json.dump(report,file,indent=2)
                file.write('\n')
        print(json.dumps({'status':report['status'],'source':report['source'],'scope':report['scope'],
                          'reverse':args.reverse}))
        return
    parser.error('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')


if __name__ == '__main__':
    main()
