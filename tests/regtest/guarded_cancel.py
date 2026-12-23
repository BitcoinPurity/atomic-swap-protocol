"""Guard cancel recovery and conflicting confirmations against the selected Electrum index."""
import argparse
from contextlib import ExitStack, closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

from checkpoint_matrix import read_public_trade_state
from electrum_fixture import (ElectrumFixture, IndexedTransaction, observe_confirmation,
                              queue_guarded_funding, run_public_fixture, wire_hash)
from funding_dispatch_reorg import replace_tip
from guarded_two_leg import assert_checkpoint_refusals, copy_journal


def exercise(root, args, first, second, env, anchor):
    names = {label:run_public_fixture(args.helper, env=env, operation='describe', leg=label)
             for label in ('first','second')}
    for label, chain in (('first',first),('second',second)):
        chain.index_coinbase(1, names[label]['owner_script_pubkey'], 5_000_000_000)
    risk = {'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
            'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
            'min_refund_headroom_seconds':300}
    policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
    funding, paths = queue_guarded_funding(root, first, second, 'first', policy, args.stage_helper, env)
    assert first.broadcast_calls == 0 and first.pending_txids == []
    stale = root/'old-journal.sqlite'
    copy_journal(paths['journal_path'], stale)

    def invoke(packet):
        return subprocess.run([args.cancel_helper,'--public-regtest-fixtures'],
                              input=json.dumps(packet), env=env, text=True, capture_output=True, timeout=20)

    cutoff = int(json.loads(Path(env['PURITY_REGTEST_EVENTS_PATH']).read_text())[2]['event']['payload']
                 ['settlement']['deadlines']['first_funding_utc'])
    base = {**paths,'leg':'first','backend':first.connection,'observed_at_utc':cutoff,'agreement_at_utc':anchor+1}
    early = invoke({**base,'operation':'begin'})
    assert int(time.time()) < cutoff and early.returncode != 0 and 'State' in early.stderr, early.stderr
    while time.time() < cutoff:
        time.sleep(max(0, cutoff-time.time()))

    def call(operation, **fields):
        result = invoke({**base,'operation':operation,**fields})
        assert result.returncode == 0, (result.stdout, result.stderr)
        return json.loads(result.stdout)

    def counter(column):
        with closing(sqlite3.connect(f"file:{paths['journal_path']}?mode=ro", uri=True)) as database:
            if column == 'revision':
                return database.execute('SELECT revision FROM trades').fetchone()[0]
            return database.execute('SELECT epoch FROM writer_fence WHERE id=1').fetchone()[0]

    assert call('begin')['revision'] > 0
    queued = call('queue', fee_sat=7_000, max_fee_sat=10_000)
    assert queued['pending_cancel']
    saved = read_public_trade_state(paths['journal_path'])['funding_cancel']
    assert saved['txid'] == queued['txid'] and saved['original_txid'] == funding.txid
    owner = names['first']['owner_script_pubkey']
    total_input = sum(first.transactions[parent].outputs[index][1] for parent, index in funding.inputs)
    cancel = IndexedTransaction(saved['txid'], saved['raw_hex'], ((owner, total_input-7_000),), funding.inputs)
    first.transactions[cancel.txid] = cancel
    approval = {'approved_txid':cancel.txid,'approved_wtxid':wire_hash(cancel.raw)}
    epoch = counter('epoch')
    assert_checkpoint_refusals(invoke, {**base,'operation':'dispatch',**approval}, stale)
    assert counter('epoch') == epoch and first.broadcast_calls == 0 and not first.pending_txids

    def publish_and_confirm(candidate):
        assert first.query('blockchain.transaction.broadcast', candidate.raw) == candidate.txid
        return observe_confirmation(first, candidate, first.confirm(candidate.txid))

    def change_observation(operation, crash):
        revision = counter('revision')
        if crash:
            result = invoke({**base,'operation':operation,**approval,'crash_after_state_commit_once':True,
                             'checkpoint_exit_phase':'after_state_commit'})
            assert result.returncode == 82 and json.loads(result.stdout) == {
                'fixture_checkpoint_exit':{'phase':'after_state_commit','ordinal':1},
            }, (result.stdout, result.stderr)
        else:
            assert call(operation)['status'] == 'confirmed'
        assert counter('revision') == revision+1
        state = call('inspect')
        assert state['watch_reorg_pending']['first'] is True and state['pending_cancel'], state
        return state

    evidence = {'source':'electrum','stale_and_missing_checkpoints_rejected':True}
    if args.atomic_cancel_confirmation_crash or args.original_funding_reconfirmed:
        original = publish_and_confirm(funding)
        assert call('recover_once')['status'] == {'cancel':'original_confirmed_needs_refund'}
        stored = call('inspect')
        assert stored['original_confirmation']['block_hash'] == original['block_hash']
        assert stored['funding_confirmation'] is None and not stored['watch_reorg_pending']['first']
        replace_tip(first, funding)
        evidence['original_funding'] = original
        if args.atomic_cancel_confirmation_crash:
            confirmed = publish_and_confirm(cancel)
            state = change_observation('dispatch', True)
            assert state['cancel_confirmed_blocks'] == {cancel.txid:confirmed['block_hash']}, state
            assert state['original_confirmation'] == stored['original_confirmation']
            assert call('dispatch', **approval)['status'] == 'reorg_pending'
            evidence['cancel'] = confirmed
        else:
            confirmed = publish_and_confirm(funding)
            state = change_observation('reconcile_funding', args.funding_confirmation_crash)
            assert state['funding_confirmation']['block_hash'] == confirmed['block_hash']
            assert state['original_confirmation'] == stored['original_confirmation']
            assert call('reconcile_funding')['status'] == 'confirmed'
            assert call('dispatch', **approval)['status'] == 'original_confirmed_needs_refund'
            evidence['reconfirmed_funding'] = confirmed
        assert confirmed['block_hash'] != original['block_hash'] and first.broadcast_calls == 2
    elif args.cancel_first_funding_later:
        original = publish_and_confirm(cancel)
        assert call('dispatch', **approval)['status'] == 'cancel_confirmed'
        stored = call('inspect')
        assert stored['cancel_confirmed_blocks'] == {cancel.txid:original['block_hash']}
        assert not stored['watch_reorg_pending']['first']
        replace_tip(first, cancel)
        confirmed = publish_and_confirm(funding)
        state = change_observation('reconcile_funding', args.funding_confirmation_crash)
        assert state['cancel_confirmed_blocks'] == stored['cancel_confirmed_blocks']
        assert state['funding_confirmation']['block_hash'] == confirmed['block_hash']
        assert call('reconcile_funding')['status'] == 'confirmed'
        assert call('dispatch', **approval)['status'] == 'original_confirmed_needs_refund'
        assert first.broadcast_calls == 2
        evidence.update(cancel=original, late_funding=confirmed)
    else:
        refused = call('dispatch', **{**approval,'approved_wtxid':'ff'*32})
        assert refused['status'] == 'local_policy_rejected' and first.broadcast_calls == 0
        first.available = False
        failed = invoke({**base,'operation':'dispatch',**approval})
        assert failed.returncode != 0 and 'Backend' in failed.stderr and first.broadcast_calls == 0, failed.stderr
        first.available = True
        assert call('dispatch', **approval)['status'] == 'broadcast_accepted'
        assert call('dispatch', **approval)['status'] == 'cancel_in_mempool'
        assert first.pending_txids == [cancel.txid]
        evidence['cancel'] = observe_confirmation(first, cancel, first.confirm(cancel.txid))
        assert call('dispatch', **approval)['status'] == 'cancel_confirmed'
        replace_tip(first, cancel)
        assert call('dispatch', **approval)['status'] == 'reorg_pending'
        paused = call('inspect')
        assert paused['cancel_confirmed_blocks'] == {cancel.txid:evidence['cancel']['block_hash']}
        assert paused['watch_reorg_pending']['first'] and paused['pending_cancel']
        assert first.broadcast_calls == 1
        evidence['displaced_confirmation_preserved'] = True
    assert not first.pending_txids and second.broadcast_calls == 0
    return {'status':'passed',**evidence,'purity_broadcast_calls':first.broadcast_calls}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    races = parser.add_mutually_exclusive_group()
    races.add_argument('--atomic-cancel-confirmation-crash', action='store_true')
    races.add_argument('--cancel-first-funding-later', action='store_true')
    races.add_argument('--original-funding-reconfirmed', action='store_true')
    parser.add_argument('--funding-confirmation-crash', action='store_true')
    parser.add_argument('--report', default='target/guarded-cancel-report.json', type=Path)
    args = parser.parse_args()
    if args.funding_confirmation_crash and not (args.cancel_first_funding_later or args.original_funding_reconfirmed):
        parser.error('funding confirmation crash requires a funding confirmation race')
    with tempfile.TemporaryDirectory(prefix='purity-electrum-guarded-cancel-') as temp, ExitStack() as stack:
        root = Path(temp)
        now = int(time.time())
        anchor = now-255
        first = stack.enter_context(ElectrumFixture('purity', root, now, 133))
        second = stack.enter_context(ElectrumFixture('bitcoin', root, now, 134))
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_FUNDING_DEADLINE_OFFSETS':'274,282'}
        for flag in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS'):
            env.pop(flag,None)
        subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True, timeout=30)
        report = exercise(root, args, first, second, env, anchor)
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2)+'\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
