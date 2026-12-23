"""A signed ABORT starts early recovery while original funding remains observable."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from electrum_fixture import run_public_fixture
from emergency_refund_cli import funded_refund


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--peer-abort', action='store_true')
    parser.add_argument('--leg', choices=['first', 'second'], default='first')
    parser.add_argument('--report', default='target/abort-cancel-runtime-report.json')
    parser.set_defaults(reverse=False)
    args = parser.parse_args()
    helper_dir = Path(args.cancel_helper).resolve().parent
    with tempfile.TemporaryDirectory(prefix='purity-abort-cancel-') as temp:
        root = Path(temp)
        with funded_refund(args, helper_dir, root, confirm_own=False, dispatch_own=True) as (
            own, _, funding, _, paths, _, _, _,
        ):
            events_path = root / 'vectors' / 'events.json'
            accept = json.loads(events_path.read_text())[2]['event']
            cutoff = int(accept['payload']['settlement']['deadlines'][f'{args.leg}_funding_utc'])
            env = {**os.environ, 'PURITY_REGTEST_EVENTS_PATH': str(events_path)}
            assert int(time.time()) < cutoff
            initial_sends = own.broadcast_calls

            def call(operation):
                try:
                    return run_public_fixture(args.cancel_helper, env=env, operation=operation, **paths,
                        leg=args.leg, backend=own.connection, observed_at_utc=int(time.time()),
                        agreement_at_utc=int(accept['created_at']), fee_sat=700, max_fee_sat=1000,
                        min_fee_increment_sat=100)
                except subprocess.CalledProcessError as error:
                    raise AssertionError((operation, error.stderr)) from error

            before = call('agent_step')
            assert before['status'] == {'recovery': {'funding': 'in_mempool'}}, before
            abort = call('stage_peer_abort' if args.peer_abort else 'stage_abort')
            assert abort['reason_code'] == 'USER_ABORT', abort
            phase = 'WAIT_INITIATOR_CONFIRMATIONS' if args.leg == 'first' else 'WAIT_PARTICIPANT_CONFIRMATIONS'
            assert abort['phase'] == phase, abort
            pending = call('agent_step')
            assert pending['status'] == before['status'] and not pending['pending_cancel'], pending
            assert own.transactions.pop(funding.txid) is funding
            requested = call('agent_step')
            assert requested['status'] == 'cancel_requested', requested
            inspected = call('inspect')
            record = inspected['funding_cancel_record']
            assert inspected['peer_abort_event_id' if args.peer_abort else 'local_abort_event_id'] == abort['abort_id']
            assert record['abort_event_id'] == abort['abort_id'] and record['funding_txid'] == funding.txid
            assert int(record['requested_at_utc']) < cutoff
            queued = call('agent_step')
            assert queued['status'] == {'queued': queued['txid']} and queued['pending_cancel'] is True, queued
            assert not own.pending_txids and own.broadcast_calls == initial_sends
            own.transactions[funding.txid] = funding
            position = own.confirm(funding.txid)
            late = call('agent_step')
            assert late['status'] == {'recovery': {'cancel': 'original_confirmed_needs_refund'}}, late
            confirmed = call('inspect')
            assert confirmed['original_confirmation']['original_txid'] == funding.txid
            assert confirmed['original_confirmation']['block_hash'] == position['block_hash']
            assert confirmed['funding_cancel_record'] == record and confirmed['pending_cancel'] is True
            own.headers.pop()
            funding.height = 0
            assert own.pending_txids == [funding.txid]
            reorg = call('agent_step')
            assert reorg['status'] == {'recovery': {'cancel': 'reorg_pending'}}, reorg
            after_reorg = call('inspect')
            assert after_reorg['watch_reorg_pending'][args.leg] is True
            assert after_reorg['original_confirmation'] == confirmed['original_confirmation']
            assert own.pending_txids == [funding.txid] and own.broadcast_calls == initial_sends
            report = {
                'source': 'electrum_fixture',
                'abort_event_id': abort['abort_id'],
                'abort_source': 'peer' if args.peer_abort else 'local',
                'abort_phase': abort['phase'],
                'abort_reason_code': abort['reason_code'],
                'funding_leg': args.leg,
                'original_funding_txid': funding.txid,
                'queued_cancel_txid': queued['txid'],
                'original_first_confirmation_block': position['block_hash'],
                'pending_original_continues_to_be_observed': True,
                'early_abort_cancel_requested': True,
                'abort_id_bound': True,
                'cancel_queued_without_broadcast': True,
                'late_original_requires_refund': True,
                'original_confirmation_persisted': True,
                'reorg_paused_without_cancel_broadcast': True,
            }
    target = Path(args.report)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('x') as output:
        output.write(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
