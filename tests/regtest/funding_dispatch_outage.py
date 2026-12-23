"""Exercise Electrum funding outages, ambiguous submissions, and confirmation changes."""
import argparse
from contextlib import ExitStack, contextmanager
import json
import os
import select
import subprocess
import tempfile
import time
from pathlib import Path

from checkpoint_matrix import read_public_trade_state
from electrum_fixture import (ElectrumFixture, funding_dispatch_request, observe_confirmation,
                              publish_guarded_funding, queue_guarded_funding,
                              run_public_fixture, wire_hash)
from funding_dispatch_reorg import replace_tip


class FundingIndex(ElectrumFixture):
    def __init__(self, *args):
        super().__init__(*args)
        self.transaction_read = None
        self.raw_reads = 0

    def answer(self, method, params):
        result = super().answer(method, params)
        if method == 'blockchain.transaction.get' and self.transaction_read is not None:
            txid, read = self.transaction_read
            if params == [txid]:
                self.raw_reads += 1
                return read(self.raw_reads, result)
        return result


@contextmanager
def dispatch_process(command, request, env):
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, env=env) as process:
        try:
            process.stdin.write(json.dumps(request))
            process.stdin.close()
            process.stdin = None
            yield process
        finally:
            if process.poll() is None:
                process.kill()


def alternate_witness(raw):
    result = subprocess.run(
        ['node', '--input-type=module', '-e', """
          import {readFileSync} from 'node:fs';
          import {highSFunding} from './tests/helpers/funding-witness.mjs';
          console.log(JSON.stringify(highSFunding(readFileSync(0, 'utf8'))));
        """], input=raw, text=True, capture_output=True, check=True, timeout=20,
    )
    return json.loads(result.stdout)


def exercise(args, root, leg, boundary):
    clock = int(time.time())
    anchor = clock-30
    with ExitStack() as stack:
        first = stack.enter_context(FundingIndex('purity', root, clock, 125))
        second = stack.enter_context(FundingIndex('bitcoin', root, clock, 126))
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
        for flag in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS'):
            env.pop(flag,None)
        subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True, timeout=30)
        for label, chain in (('first', first), ('second', second)):
            account = run_public_fixture(args.helper, env=env, operation='describe', leg=label)
            chain.index_coinbase(1, account['owner_script_pubkey'], 5_000_000_000)
        risk = {'max_own_amount':100_000_000, 'min_root_depth':101, 'min_first_confirmations':1,
                'min_first_chainwork_delta':1, 'max_fee_sat':1000, 'max_tip_age_seconds':30,
                'min_refund_headroom_seconds':300}
        policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        fields = {}
        own, binary = first, args.first_stage_helper
        if leg == 'second':
            parent, _, _ = publish_guarded_funding(root, first, second, 'first', policy, args.stage_helper, env)
            notice = run_public_fixture(args.helper, env=env, operation='first_notice',
                                        leg='first', txid=parent.txid, vout=0)
            fields['first_notice'] = notice['event']
            own, binary = second, args.second_stage_helper
        funding, paths = queue_guarded_funding(root, first, second, leg, policy, args.stage_helper, env, **fields)
        assert own.broadcast_calls == 0 and own.pending_txids == []
        original_wtxid = wire_hash(funding.raw)
        request = funding_dispatch_request(paths, first, second, funding, risk)
        command = [binary, '--public-regtest-fixtures']

        def packet(**fields):
            return {**request, 'observed_at_utc':int(time.time()), **fields}

        def invoke(operation='--dispatch', **fields):
            return subprocess.run(
                [*command, operation], input=json.dumps(packet(**fields)), env=env,
                text=True, capture_output=True, timeout=30,
            )

        def expect(status, operation='--dispatch'):
            result = invoke(operation)
            assert result.returncode == 0 and json.loads(result.stdout) == {'status':status}, (
                result.stdout, result.stderr,
            )

        def inspect(paused):
            state = run_public_fixture(args.cancel_helper, env=env, **paths,
                                       operation='inspect', agreement_at_utc=anchor+1)
            assert state['watch_reorg_pending'][leg] is paused, state
            assert state['frozen_funding_txid'] == funding.txid, state
            assert state['pending_funding_txids'] == [funding.txid], state
            return state

        report = {'leg':leg, 'boundary':boundary}
        if boundary == 'before_dispatch':
            marker = root/'release-dispatch'
            with dispatch_process([*command,'--dispatch'], packet(pause_before_dispatch_marker=str(marker)), env) as process:
                ready, _, _ = select.select([process.stdout], [], [], 15)
                assert ready and json.loads(process.stdout.readline())['status'] == 'ready_to_dispatch'
                own.available = False
                marker.touch()
                stdout, stderr = process.communicate(timeout=20)
                assert process.returncode != 0 and 'Backend' in stderr, (stdout, stderr)
            own.available = True
            inspect(True)
            expect('local_policy_rejected')
            assert own.broadcast_calls == 0 and own.pending_txids == []
            return {**report,'risk_paused':True,'broadcast_calls':0}

        if boundary == 'inside_writer_fence':
            hold = stack.enter_context(own.hold_broadcast(funding.txid, 'before_request'))
            with dispatch_process([*command,'--dispatch'], packet(), env) as process:
                try:
                    assert hold.reached.wait(15), 'original funding did not reach Electrum'
                    attempt = read_public_trade_state(paths['journal_path'])['electrum_funding_dispatch']
                    assert attempt['state'] == 'unknown' and attempt['txid'] == funding.txid, attempt
                    assert attempt['wtxid'] == original_wtxid and own.pending_txids == [], attempt
                finally:
                    hold.reject = True
                    hold.release.set()
                stdout, stderr = process.communicate(timeout=20)
                assert process.returncode == 0 and json.loads(stdout) == {'status':'broadcast_unknown'}, stderr
            inspect(False)
            assert read_public_trade_state(paths['journal_path'])['electrum_funding_dispatch'] == attempt
            # A new dispatch re-sends the identical transaction of the unknown attempt.
            expect('broadcast_unknown')
            assert own.broadcast_calls == 2 and own.pending_txids == []
            assert read_public_trade_state(paths['journal_path'])['electrum_funding_dispatch'] == attempt
            return {**report,'unknown_before_submission':True,'broadcast_calls':2}

        assert own.query('blockchain.transaction.broadcast', funding.raw) == funding.txid
        if boundary.startswith('malformed_'):
            alternate = alternate_witness(funding.raw)
            assert alternate['txid'] == funding.txid and alternate['wtxid'] != original_wtxid
            two_read_race = boundary == 'malformed_dispatch_witness'
            own.transaction_read = (funding.txid, lambda count, raw:
                                    alternate['raw'] if not two_read_race or count == 2 else raw)
            operation = '--reconcile-funding' if boundary == 'malformed_mempool_witness' else '--dispatch'
            failed = invoke(operation)
            error = 'Backend' if two_read_race else 'State'
            assert failed.returncode != 0 and error in failed.stderr, (failed.stdout, failed.stderr)
            assert own.raw_reads == 2
            own.transaction_read = None
            assert inspect(True)['funding_confirmation'] is None
            expect('local_policy_rejected')
            assert own.broadcast_calls == 1 and own.pending_txids == [funding.txid]
            return {**report,'risk_paused':True,'candidate_reads':own.raw_reads,'broadcast_calls':1}

        previous = observe_confirmation(own, funding, own.confirm(funding.txid))
        if boundary == 'crash_after_confirmed_observation':
            crashed = invoke(crash_after_state_commit_once=True, checkpoint_exit_phase='after_state_commit')
            assert crashed.returncode == 82 and json.loads(crashed.stdout) == {
                'fixture_checkpoint_exit':{'phase':'after_state_commit','ordinal':1},
            }, (crashed.stdout, crashed.stderr)
            assert inspect(False)['funding_confirmation']['block_hash'] == previous['block_hash']
            expect('confirmed')
            assert own.broadcast_calls == 1 and not own.pending_txids
            return {**report,'confirmation_recovered':True,'broadcast_calls':1}

        expect('confirmed')
        assert inspect(False)['funding_confirmation']['block_hash'] == previous['block_hash']
        if boundary == 'confirmed_then_missing':
            old_header = own.headers[-1]
            funding.height = None
            expect('reorg_pending')
            assert own.headers[-1] == old_header
        else:
            def move_on_read(count, raw):
                assert count == 1
                replace_tip(own, funding)
                return raw

            own.transaction_read = (funding.txid, move_on_read)
            failed = invoke()
            assert failed.returncode != 0 and 'Backend' in failed.stderr, (failed.stdout, failed.stderr)
            assert own.raw_reads == 1 and wire_hash(own.headers[-1]) != previous['block_hash']
            own.transaction_read = None
        assert inspect(True)['funding_confirmation']['block_hash'] == previous['block_hash']
        expect('local_policy_rejected')
        assert own.broadcast_calls == 1 and not own.pending_txids
        return {**report,'risk_paused':True,'retained_block':previous['block_hash'],'broadcast_calls':1}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--first-stage-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper', default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--report', default='target/funding-dispatch-outage-report.json', type=Path)
    boundaries = {'--malformed-only':'malformed_mempool_witness',
                  '--malformed-dispatch-only':'malformed_dispatch_witness',
                  '--malformed-initial-only':'malformed_initial_witness',
                  '--confirmation-race-only':'confirmed_then_missing',
                  '--confirmation-crash-only':'crash_after_confirmed_observation',
                  '--confirmation-reorg-only':'reorg_after_confirmed_observation'}
    selection = parser.add_mutually_exclusive_group()
    for option, boundary in boundaries.items():
        selection.add_argument(option, dest='boundary', action='store_const', const=boundary)
    args = parser.parse_args()
    cases = [args.boundary] if args.boundary else ['before_dispatch','inside_writer_fence', *boundaries.values()]
    with tempfile.TemporaryDirectory(prefix='purity-electrum-funding-dispatch-outage-') as temp:
        checks = []
        for boundary in cases:
            for leg in ('first','second'):
                directory = Path(temp)/boundary/leg
                directory.mkdir(parents=True)
                checks.append(exercise(args, directory, leg, boundary))
        report = {'status':'passed','source':'electrum','checks':checks}
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2)+'\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
