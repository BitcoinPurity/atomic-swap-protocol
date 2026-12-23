"""Exercise own-chain emergency refunds and recovery using Electrum."""
import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--leg', choices=['first', 'second'], required=True)
    parser.add_argument('--reverse', action='store_true')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--user-cli', action='store_true')
    mode.add_argument('--reactivate', action='store_true')
    mode.add_argument('--replacement', action='store_true')
    mode.add_argument('--replacement-cli', action='store_true')
    mode.add_argument('--funding-cancel', action='store_true')
    mode.add_argument('--funding-cancel-cli', action='store_true')
    mode.add_argument('--cancel-replacement', action='store_true')
    mode.add_argument('--cancel-replacement-cli', action='store_true')
    mode.add_argument('--cancel-reactivate', action='store_true')
    mode.add_argument('--first-redeem', action='store_true')
    mode.add_argument('--first-redeem-cli', action='store_true')
    parser.add_argument('--slow-recheck', action='store_true')
    parser.add_argument('--unknown-inputs', action='store_true')
    parser.add_argument('--multi-inputs', action='store_true')
    parser.add_argument('--ordinary-history', action='store_true')
    parser.add_argument('--mixed-refund-history', action='store_true')
    parser.add_argument('--mixed-cancel-history', action='store_true')
    parser.add_argument('--cpfp-before-cancel', action='store_true')
    parser.add_argument('--cancel-descendant-history', action='store_true')
    parser.add_argument('--recovery-authorization-checkpoints')
    parser.add_argument('--recovery-import-checkpoints')
    parser.add_argument('--recovery-initialization-checkpoints')
    parser.add_argument('--recovery-writer-checkpoints')
    parser.add_argument('--recovery-writer-races')
    parser.add_argument('--recovery-export-boundaries')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--ancestor-inputs', action='store_true')
    parser.add_argument('--report', required=True)
    parser.add_argument('--recovery-cli')
    parser.add_argument('--helper-dir')
    args = parser.parse_args()
    cli_mode = args.user_cli or args.first_redeem_cli or args.funding_cancel_cli or args.cancel_replacement_cli or args.replacement_cli
    if (args.recovery_cli or args.helper_dir) and not cli_mode:
        parser.error('--recovery-cli/--helper-dir requires --user-cli or another emergency CLI mode')
    if args.recovery_cli and not Path(args.recovery_cli).is_file():
        parser.error('--recovery-cli requires an existing CLI')
    helper_dir = Path(args.helper_dir or 'target/debug/examples').resolve()
    redeem_mode = args.first_redeem or args.first_redeem_cli
    if redeem_mode and args.leg != 'second':
        parser.error('--first-redeem requires --leg second (Participant journal)')
    if args.recovery_export_boundaries:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-export-boundaries requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_export_boundaries).is_file():
            parser.error('--recovery-export-boundaries requires an existing fault CLI')
    if args.recovery_writer_races:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-writer-races requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_writer_races).is_file():
            parser.error('--recovery-writer-races requires an existing fault CLI')
    if args.recovery_writer_checkpoints:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-writer-checkpoints requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_writer_checkpoints).is_file():
            parser.error('--recovery-writer-checkpoints requires an existing fault CLI')
    if args.recovery_initialization_checkpoints:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-initialization-checkpoints requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_initialization_checkpoints).is_file():
            parser.error('--recovery-initialization-checkpoints requires an existing fault CLI')
    if args.recovery_import_checkpoints:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-import-checkpoints requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_import_checkpoints).is_file():
            parser.error('--recovery-import-checkpoints requires an existing fault CLI')
    if args.recovery_authorization_checkpoints:
        if not (args.mixed_cancel_history and args.cpfp_before_cancel):
            parser.error('--recovery-authorization-checkpoints requires --mixed-cancel-history --cpfp-before-cancel')
        if not Path(args.recovery_authorization_checkpoints).is_file():
            parser.error('fault CLI must exist')
    if args.cancel_descendant_history and not args.mixed_cancel_history:
        parser.error('--cancel-descendant-history requires --mixed-cancel-history')
    if args.cancel_descendant_history and args.cpfp_before_cancel:
        parser.error('--cancel-descendant-history excludes --cpfp-before-cancel')
    if args.cpfp_before_cancel and not args.mixed_cancel_history:
        parser.error('--cpfp-before-cancel requires --mixed-cancel-history')
    if args.mixed_cancel_history and not args.cancel_reactivate:
        parser.error('--mixed-cancel-history requires --cancel-reactivate')
    if args.mixed_cancel_history and (args.ordinary_history or args.unknown_inputs or args.multi_inputs or args.mixed_refund_history):
        parser.error('--mixed-cancel-history excludes other history selectors')
    if args.mixed_cancel_history and Path(args.report).exists():
        parser.error('mixed cancel report must be new')
    if args.mixed_refund_history and not args.reactivate:
        parser.error('--mixed-refund-history requires --reactivate')
    if args.mixed_refund_history and Path(args.report).exists():
        parser.error('mixed refund report must be new')
    if args.keep_failure and not (args.mixed_refund_history or args.mixed_cancel_history or cli_mode):
        parser.error('--keep-failure requires a mixed history or emergency CLI mode')
    if args.ancestor_inputs and not args.multi_inputs:
        parser.error('--ancestor-inputs requires --multi-inputs')
    if args.ordinary_history and not args.cancel_reactivate:
        parser.error('--ordinary-history requires --cancel-reactivate')
    if args.multi_inputs and not (args.unknown_inputs and args.cancel_reactivate):
        parser.error('--multi-inputs requires --cancel-reactivate --unknown-inputs')
    if args.unknown_inputs and not args.cancel_reactivate:
        parser.error('--unknown-inputs requires --cancel-reactivate')
    if args.slow_recheck and not (args.replacement or args.first_redeem or args.funding_cancel or args.cancel_replacement):
        parser.error('--slow-recheck requires --replacement, --first-redeem, --funding-cancel or --cancel-replacement')
    if Path(args.report).exists():
        parser.error('emergency refund report must be new')
    names = ['regtest_agreement_fixture','regtest_funding_preparation']
    if redeem_mode:
        names.append('regtest_emergency_first_redeem')
        if args.first_redeem:
            names.append('regtest_recovery_authorization')
    elif args.funding_cancel or args.funding_cancel_cli or args.cancel_replacement or args.cancel_replacement_cli or args.cancel_reactivate:
        names.extend(('regtest_emergency_funding_cancel','regtest_emergency_refund'))
        if args.cpfp_before_cancel:
            names.append(f'regtest_stage_{args.leg}_funding')
    elif args.mixed_refund_history:
        names.extend(('regtest_emergency_refund','regtest_observed_spend'))
    elif args.reactivate:
        names.extend(('regtest_emergency_refund','regtest_recovery_authorization'))
    elif not (args.user_cli or args.replacement_cli):
        names.append('regtest_emergency_refund')
    for name in names:
        if not (helper_dir/name).is_file():
            parser.error(f'--helper-dir missing {name}')
    from emergency_refund_cli import run
    run(args, helper_dir)

if __name__ == '__main__':
    main()
