"""Continuous opt-in negotiation and independent READY against real regtest nodes."""
import argparse
import json
import subprocess
from pathlib import Path



def negotiate(binary, path, config, command):
    path.write_text(json.dumps({**config, 'command': command}))
    result = subprocess.run([binary, '--config', str(path)], text=True,
                            capture_output=True, timeout=40, check=True)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bitcoin')
    parser.add_argument('--purity')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--native-secret', action='store_true')
    parser.add_argument('--native-stale-recovery', action='store_true')
    parser.add_argument('--native-unspent-recovery', action='store_true')
    parser.add_argument('--native-secret-checkpoint', action='store_true')
    parser.add_argument('--native-reveal-checkpoint', action='store_true')
    parser.add_argument('--native-funding-checkpoint', action='store_true')
    parser.add_argument('--native-funding-sign-checkpoint', action='store_true')
    parser.add_argument('--prepare-funding', action='store_true')
    parser.add_argument('--checkpoint-funding-notice', action='store_true')
    parser.add_argument('--native-funding-notice-dispatch', action='store_true')
    parser.add_argument('--checkpoint-funding-notice-intake', choices=['first','second'])
    parser.add_argument('--notice-creator', default='target/debug/examples/regtest_control_creation')
    parser.add_argument('--notice-dispatcher', default='target/debug/examples/regtest_control_checkpoint')
    parser.add_argument('--settle', action='store_true')
    parser.add_argument('--stall-before-reveal', choices=['first','second'])
    parser.add_argument('--stall-refund-cli', default='target/debug/purity_swap_regtest_recovery')
    parser.add_argument('--late-first-redeem', choices=['equal', 'mature'])
    parser.add_argument('--refund-first', choices=['always', 'never'])
    parser.add_argument('--protective-refund-cli')
    parser.add_argument('--protective-refund-pinning', action='store_true')
    parser.add_argument('--protective-refund-persistent-pinning', action='store_true')
    parser.add_argument('--protective-refund-affordable-descendant', action='store_true')
    parser.add_argument('--protective-refund-dispatch-faults', action='store_true')
    parser.add_argument('--first-redeem-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--inventory-resolution', action='store_true')
    parser.add_argument('--settled-inventory-checkpoint', action='store_true')
    parser.add_argument('--native-inventory-checkpoint', action='store_true')
    parser.add_argument('--fault-agent', default='target/native-fault/debug/purity_swap_regtest_agent')
    parser.add_argument('--unreleased-inventory', action='store_true')
    parser.add_argument('--unreleased-inventory-checkpoint', action='store_true')
    parser.add_argument('--inventory-checkpoint-helper', default='target/debug/examples/regtest_unreleased_inventory_checkpoint')
    parser.add_argument('--refund-inventory', action='store_true')
    parser.add_argument('--funded-abort', action='store_true')
    parser.add_argument('--refund-inventory-checkpoint', action='store_true')
    parser.add_argument('--settlement-checkpoint-helper', default='target/debug/examples/regtest_settlement_inventory_checkpoint')
    parser.add_argument('--cancel-inventory', action='store_true')
    parser.add_argument('--cancel-inventory-checkpoint', action='store_true')
    parser.add_argument('--cancel-checkpoint-helper', default='target/debug/examples/regtest_cancel_inventory_checkpoint')
    parser.add_argument('--cancel-late-refund', action='store_true')
    parser.add_argument('--cancel-counterparty-refund', action='store_true')
    parser.add_argument('--buy', action='store_true')
    parser.add_argument('--inventory-reorg-leg', choices=['first', 'second'])
    parser.add_argument('--restore-review', action='store_true')
    parser.add_argument('--recovery-cli')
    parser.add_argument('--recovery-helper', default='target/debug/examples/regtest_recovery_authorization')
    parser.add_argument('--funding-probe', default='target/debug/examples/regtest_native_funding_probe')
    parser.add_argument('--report', required=True)
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--negotiator', default='target/debug/purity_swap_regtest_negotiator')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    args = parser.parse_args()
    if args.stall_before_reveal:
        if not (args.native_secret and args.prepare_funding and args.settle):
            parser.error('--stall-before-reveal requires --native-secret --prepare-funding --settle')
        if any([args.refund_first,args.late_first_redeem,args.native_stale_recovery,args.native_unspent_recovery,
                args.native_secret_checkpoint,args.native_reveal_checkpoint,args.native_funding_checkpoint,
                args.native_funding_sign_checkpoint,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
                args.checkpoint_funding_notice_intake,args.inventory_resolution,args.settled_inventory_checkpoint,
                args.native_inventory_checkpoint,args.unreleased_inventory,args.unreleased_inventory_checkpoint,
                args.refund_inventory,args.funded_abort,args.refund_inventory_checkpoint,args.cancel_inventory,
                args.cancel_inventory_checkpoint,args.cancel_late_refund,args.cancel_counterparty_refund,
                args.inventory_reorg_leg,args.restore_review,args.recovery_cli,args.buy]):
            parser.error('--stall-before-reveal runs separately from other financial/recovery modes')
        if Path(args.report).exists():parser.error('native stalled reveal report must be new')
    if args.protective_refund_persistent_pinning:
        if not (args.protective_refund_cli and args.refund_first=='always'):
            parser.error('--protective-refund-persistent-pinning requires --protective-refund-cli --refund-first always')
        if any([args.protective_refund_pinning,args.protective_refund_affordable_descendant,args.protective_refund_dispatch_faults]):
            parser.error('--protective-refund-persistent-pinning runs separately from reset/affordable/fault scenarios')
    if args.protective_refund_dispatch_faults:
        if not (args.protective_refund_cli and args.refund_first=='always'):
            parser.error('--protective-refund-dispatch-faults requires --protective-refund-cli --refund-first always')
        if args.protective_refund_pinning or args.protective_refund_affordable_descendant:
            parser.error('--protective-refund-dispatch-faults runs separately from descendant scenarios')
    if args.protective_refund_affordable_descendant and not args.protective_refund_pinning:
        parser.error('--protective-refund-affordable-descendant requires --protective-refund-pinning')
    if args.protective_refund_pinning and not (args.protective_refund_cli and args.refund_first=='always'):
        parser.error('--protective-refund-pinning requires --protective-refund-cli --refund-first always')
    if args.protective_refund_cli and not args.refund_first:
        parser.error('--protective-refund-cli requires --refund-first')
    if args.refund_first:
        if not (args.native_secret and args.prepare_funding and args.settle):
            parser.error('--refund-first requires --native-secret --prepare-funding --settle')
        if any([args.late_first_redeem,args.native_stale_recovery,args.native_unspent_recovery,args.native_secret_checkpoint,
                args.native_reveal_checkpoint,args.native_funding_checkpoint,args.native_funding_sign_checkpoint,
                args.checkpoint_funding_notice,args.native_funding_notice_dispatch,args.checkpoint_funding_notice_intake,
                args.inventory_resolution,args.settled_inventory_checkpoint,args.native_inventory_checkpoint,
                args.unreleased_inventory,args.unreleased_inventory_checkpoint,args.refund_inventory,args.funded_abort,
                args.refund_inventory_checkpoint,args.cancel_inventory,args.cancel_inventory_checkpoint,
                args.cancel_late_refund,args.cancel_counterparty_refund,args.inventory_reorg_leg,
                args.restore_review,args.recovery_cli,args.buy]):
            parser.error('--refund-first runs separately from other financial/recovery modes')
        if args.refund_first=='never' and args.reverse:
            parser.error('--refund-first never targets Bitcoin Purity first; Bitcoin Core 31 has no disabling fixture')
        if Path(args.report).exists():parser.error('native refund competition report must be new')
    if args.late_first_redeem:
        if not (args.native_secret and args.prepare_funding and args.settle):
            parser.error('--late-first-redeem requires --native-secret --prepare-funding --settle')
        if any([args.native_stale_recovery,args.native_unspent_recovery,args.native_secret_checkpoint,
                args.native_reveal_checkpoint,args.native_funding_checkpoint,args.native_funding_sign_checkpoint,
                args.checkpoint_funding_notice,args.native_funding_notice_dispatch,args.checkpoint_funding_notice_intake,
                args.inventory_resolution,args.settled_inventory_checkpoint,args.native_inventory_checkpoint,
                args.unreleased_inventory,args.unreleased_inventory_checkpoint,args.refund_inventory,args.funded_abort,
                args.refund_inventory_checkpoint,args.cancel_inventory,args.cancel_inventory_checkpoint,
                args.cancel_late_refund,args.cancel_counterparty_refund,args.inventory_reorg_leg,
                args.restore_review,args.recovery_cli,args.buy]):
            parser.error('--late-first-redeem runs separately from other financial/recovery modes')
        if Path(args.report).exists():parser.error('native late redeem report must be new')
    if args.funded_abort and not args.refund_inventory:
        parser.error('--funded-abort requires --refund-inventory')
    if args.native_unspent_recovery and not args.native_stale_recovery:
        parser.error('--native-unspent-recovery requires --native-stale-recovery')
    if args.native_stale_recovery:
        if not (args.native_secret and args.prepare_funding and args.settle):
            parser.error('--native-stale-recovery requires --native-secret --prepare-funding --settle')
        if any([args.restore_review,args.recovery_cli,args.inventory_resolution,args.inventory_reorg_leg,
                args.native_secret_checkpoint,args.native_reveal_checkpoint,args.native_funding_checkpoint,
                args.native_funding_sign_checkpoint,args.unreleased_inventory,args.refund_inventory,args.cancel_inventory,
                args.native_inventory_checkpoint,args.settled_inventory_checkpoint,args.refund_inventory_checkpoint,
                args.cancel_inventory_checkpoint,args.unreleased_inventory_checkpoint,args.cancel_late_refund,
                args.cancel_counterparty_refund,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
                args.checkpoint_funding_notice_intake,args.buy]):
            parser.error('--native-stale-recovery runs separately from other recovery, control and fault modes')
        if Path(args.report).exists():parser.error('native stale recovery report must be new')
    if args.native_funding_sign_checkpoint:
        if not (args.native_secret and args.prepare_funding):
            parser.error('--native-funding-sign-checkpoint requires --native-secret --prepare-funding')
        if any([args.native_funding_checkpoint,args.settle,args.native_reveal_checkpoint,args.native_secret_checkpoint,
                args.inventory_resolution,args.restore_review,args.unreleased_inventory,args.refund_inventory,
                args.cancel_inventory,args.buy,args.native_inventory_checkpoint,args.settled_inventory_checkpoint,
                args.refund_inventory_checkpoint,args.cancel_inventory_checkpoint,args.unreleased_inventory_checkpoint,
                args.cancel_late_refund,args.cancel_counterparty_refund,args.checkpoint_funding_notice,
                args.native_funding_notice_dispatch,args.checkpoint_funding_notice_intake,args.inventory_reorg_leg,args.recovery_cli]):
            parser.error('--native-funding-sign-checkpoint runs separately from settlement, inventory, control and recovery modes')
        if Path(args.report).exists():parser.error('native funding signing report must be new')
    if args.native_funding_checkpoint:
        if not (args.native_secret and args.prepare_funding):
            parser.error('--native-funding-checkpoint requires --native-secret --prepare-funding')
        if any([args.settle,args.native_reveal_checkpoint,args.native_secret_checkpoint,args.inventory_resolution,
                args.restore_review,args.unreleased_inventory,args.refund_inventory,args.cancel_inventory,args.buy,
                args.native_inventory_checkpoint,args.settled_inventory_checkpoint,args.refund_inventory_checkpoint,
                args.cancel_inventory_checkpoint,args.unreleased_inventory_checkpoint,args.cancel_late_refund,
                args.cancel_counterparty_refund,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
                args.checkpoint_funding_notice_intake,args.inventory_reorg_leg,args.recovery_cli]):
            parser.error('--native-funding-checkpoint runs separately from settlement, inventory, control and recovery modes')
        if Path(args.report).exists():
            parser.error('native funding report must be new')
    if args.native_reveal_checkpoint:
        if not (args.native_secret and args.prepare_funding and args.settle):
            parser.error('--native-reveal-checkpoint requires --native-secret --prepare-funding --settle')
        if any([args.native_secret_checkpoint,args.inventory_resolution,args.restore_review,
                args.unreleased_inventory,args.refund_inventory,args.cancel_inventory,args.buy,
                args.native_inventory_checkpoint,args.settled_inventory_checkpoint,args.refund_inventory_checkpoint,
                args.cancel_inventory_checkpoint,args.unreleased_inventory_checkpoint,args.cancel_late_refund,
                args.cancel_counterparty_refund,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
                args.checkpoint_funding_notice_intake,args.inventory_reorg_leg,args.recovery_cli]):
            parser.error('--native-reveal-checkpoint runs separately from inventory, control and recovery modes')
        if Path(args.report).exists():
            parser.error('native reveal report must be new')
    if args.native_secret_checkpoint:
        if not args.native_secret:
            parser.error('--native-secret-checkpoint requires --native-secret')
        if any([args.prepare_funding,args.settle,args.inventory_resolution,args.restore_review,
                args.unreleased_inventory,args.refund_inventory,args.cancel_inventory,args.buy,
                args.native_inventory_checkpoint,args.settled_inventory_checkpoint,args.refund_inventory_checkpoint,
                args.cancel_inventory_checkpoint,args.unreleased_inventory_checkpoint,args.cancel_late_refund,
                args.cancel_counterparty_refund,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
                args.checkpoint_funding_notice_intake,args.inventory_reorg_leg,args.recovery_cli]):
            parser.error('--native-secret-checkpoint runs separately from funds, control and recovery modes')
        if Path(args.report).exists():
            parser.error('native secret report must be new')
    if args.native_inventory_checkpoint and not any([args.settled_inventory_checkpoint, args.refund_inventory_checkpoint, args.cancel_inventory_checkpoint, args.unreleased_inventory_checkpoint]):
        parser.error('--native-inventory-checkpoint requires an inventory checkpoint source')
    if args.settled_inventory_checkpoint and not args.inventory_resolution:
        parser.error('--settled-inventory-checkpoint requires --inventory-resolution')
    if args.refund_inventory_checkpoint and not args.refund_inventory:
        parser.error('--refund-inventory-checkpoint requires --refund-inventory')
    if args.cancel_inventory_checkpoint and not args.cancel_inventory:
        parser.error('--cancel-inventory-checkpoint requires --cancel-inventory')
    if args.unreleased_inventory_checkpoint and not args.unreleased_inventory:
        parser.error('--unreleased-inventory-checkpoint requires --unreleased-inventory')
    if args.cancel_counterparty_refund and not (args.reverse and args.cancel_late_refund):
        parser.error('--cancel-counterparty-refund requires --reverse --cancel-late-refund')
    if args.cancel_late_refund and not args.cancel_inventory:
        parser.error('--cancel-late-refund requires --cancel-inventory')
    if args.cancel_inventory and not (args.native_secret and args.prepare_funding):
        parser.error('--cancel-inventory requires --native-secret --prepare-funding')
    if args.cancel_inventory and any([args.settle,args.inventory_resolution,args.restore_review,
            args.unreleased_inventory,args.refund_inventory,args.checkpoint_funding_notice,
            args.native_funding_notice_dispatch,args.checkpoint_funding_notice_intake,args.inventory_reorg_leg]):
        parser.error('--cancel-inventory runs separately from other funds and recovery modes')
    if args.buy and not args.cancel_inventory:
        parser.error('--buy requires --cancel-inventory')
    if args.refund_inventory and not (args.native_secret and args.prepare_funding):
        parser.error('--refund-inventory requires --native-secret --prepare-funding')
    if args.refund_inventory and any([args.settle,args.inventory_resolution,args.restore_review,
            args.unreleased_inventory,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
            args.checkpoint_funding_notice_intake]):
        parser.error('--refund-inventory runs separately from other funds and recovery modes')
    if args.unreleased_inventory and not args.native_secret:
        parser.error('--unreleased-inventory requires --native-secret')
    if args.unreleased_inventory and any([args.prepare_funding,args.settle,args.restore_review,
            args.inventory_resolution,args.checkpoint_funding_notice,args.native_funding_notice_dispatch,
            args.checkpoint_funding_notice_intake]):
        parser.error('--unreleased-inventory runs separately from funds and recovery modes')
    if args.native_funding_notice_dispatch and not args.prepare_funding:
        parser.error('--native-funding-notice-dispatch requires --prepare-funding')
    if args.native_funding_notice_dispatch and any([args.settle,args.checkpoint_funding_notice,
        args.checkpoint_funding_notice_intake,args.inventory_resolution,args.restore_review]):
        parser.error('--native-funding-notice-dispatch must run separately from settlement and checkpoint modes')
    if args.prepare_funding and not args.native_secret:
        parser.error('--prepare-funding requires --native-secret')
    if args.checkpoint_funding_notice and not args.prepare_funding:
        parser.error('--checkpoint-funding-notice requires --prepare-funding')
    if args.checkpoint_funding_notice and args.settle:
        parser.error('--checkpoint-funding-notice must run separately from settlement')
    if args.checkpoint_funding_notice_intake and not args.prepare_funding:
        parser.error('--checkpoint-funding-notice-intake requires --prepare-funding')
    if args.checkpoint_funding_notice_intake and (args.settle or args.checkpoint_funding_notice):
        parser.error('--checkpoint-funding-notice-intake must run separately from settlement and creation')
    if args.settle and not args.prepare_funding:
        parser.error('--settle requires --prepare-funding')
    if args.restore_review and not args.settle:
        parser.error('--restore-review requires --settle')
    if args.inventory_resolution and not args.settle:
        parser.error('--inventory-resolution requires --settle')
    if args.inventory_reorg_leg and not (args.inventory_resolution or args.refund_inventory):
        parser.error('--inventory-reorg-leg requires --inventory-resolution')
    if args.recovery_cli and not args.restore_review:
        parser.error('--recovery-cli requires --restore-review')
    if args.stall_before_reveal:
        from native_stalled_reveal import run
        run(args)
        return
    if args.late_first_redeem or (args.refund_first and not any((args.protective_refund_pinning,
            args.protective_refund_persistent_pinning,args.protective_refund_dispatch_faults,
            args.protective_refund_affordable_descendant))):
        from native_refund_competition import run
        run(args)
        return
    if args.native_funding_notice_dispatch:
        from funding_notice_checkpoint import run_electrum
        run_electrum(args)
        return
    parser.error('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')


if __name__ == '__main__':
    main()
