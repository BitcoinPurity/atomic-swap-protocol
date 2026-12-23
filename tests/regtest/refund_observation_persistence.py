"""Retain confirmed refund lineage across a failed or interrupted Electrum observation."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import time

from checkpoint_matrix import read_public_trade_state, snapshot
from durable_second_redeem_dispatch import fixture_directory
from electrum_fixture import (ElectrumFixture, IndexedTransaction, observe_confirmation,
                              publish_guarded_funding, run_public_fixture, script_hash, wire_hash)
from funding_dispatch_reorg import replace_tip


def exercise(args, root):
    now = int(time.time())
    anchor = now-30
    with ExitStack() as stack:
        purity = stack.enter_context(ElectrumFixture('purity', root, now, 137))
        bitcoin = stack.enter_context(ElectrumFixture('bitcoin', root, now, 138))
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        env.pop('PURITY_REGTEST_BUY_ORDER',None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,timeout=30,capture_output=True)
        first, second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
        agreement = json.loads((vectors/'events.json').read_text())[2]['event']['payload']['settlement']
        for leg, chain in (('first',first),('second',second)):
            account = run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
            chain.index_coinbase(1,account['owner_script_pubkey'],5_000_000_000)
        risk = {'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                'min_refund_headroom_seconds':300}
        policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        funding, _, paths = publish_guarded_funding(root,first,second,'first',policy,args.stage_helper,env)
        own = first
        if args.leg == 'second':
            notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=funding.txid,vout=0)
            funding, _, paths = publish_guarded_funding(root,first,second,'second',policy,args.stage_helper,
                                                        env,first_notice=notice['event'])
            own = second
        terms = agreement[args.leg]
        for _ in range(11):
            own.append_position(timestamp=int(terms['refund_locktime'])+1)
        quote = {'target_blocks':2,'max_fee_sat':1000,'min_fee_increment_sat':100,
                 'min_net_amount_sat':546,'max_quote_age_seconds':30}
        base = {**paths,'leg':args.leg,'refund':True,'agreement_at_utc':anchor+1,'backend':own.connection}

        def invoke(operation, **fields):
            packet = {**base,'operation':operation,'observed_at_utc':int(time.time()),**fields}
            return subprocess.run([args.spend_helper,'--public-regtest-fixtures'],
                                  input=json.dumps(packet),env=env,text=True,capture_output=True,timeout=25)

        def checked(result):
            assert result.returncode == 0, (result.stdout,result.stderr)
            return json.loads(result.stdout)

        old_result = checked(invoke('advance_refund_with_quote',quote_policy=quote))
        assert old_result['error'] is None and old_result['refund_attempts'] == old_result['signer_calls'] == 1, old_result
        own.estimate_sat_per_kvb = 5000
        new_result = checked(invoke('reprice_refund_with_quote',quote_policy=quote))
        assert new_result['error'] is None and new_result['refund_attempts'] == 2 and new_result['signer_calls'] == 1, new_result
        journal = paths['journal_path']
        checkpoint = paths['checkpoint_path']
        initial_state = read_public_trade_state(journal)
        assert not initial_state.get('refund_confirmed_blocks')
        old, latest = initial_state['refund_attempts']
        assert old['txid'] == old_result['txid'] and latest['txid'] == new_result['txid']
        assert int(latest['fee_sat']) > int(old['fee_sat'])
        for row in (old,latest):
            own.transactions[row['txid']] = IndexedTransaction(
                row['txid'],row['raw_hex'],((terms['refund_script'],int(terms['amount'])-int(row['fee_sat'])),),
                ((funding.txid,0),),
            )
        candidate = own.transactions[old['txid']]
        assert own.query('blockchain.transaction.broadcast',candidate.raw) == candidate.txid
        sends = own.broadcast_calls
        outbox = snapshot(journal,checkpoint)['outbox']
        approval = {'approved_txid':latest['txid'],'approved_wtxid':wire_hash(latest['raw_hex'])}
        def dispatch(**fields):
            return invoke('dispatch_refund',**approval,**fields)

        position = None
        if args.mode != 'fenced':
            position = observe_confirmation(own,candidate,own.confirm(candidate.txid))
        if args.mode in ('error','fenced-loss'):
            assert checked(dispatch())['status'] == 'confirmed'
        before = read_public_trade_state(journal)
        lost = args.mode == 'fenced-loss'
        outcomes = []
        if args.mode == 'kill':
            crash = dispatch(crash_after_state_commit_once=True,checkpoint_exit_phase='after_state_commit')
            assert crash.returncode == 82 and json.loads(crash.stdout) == {
                'fixture_checkpoint_exit':{'phase':'after_state_commit','ordinal':1},
            }, (crash.stdout,crash.stderr)
            interrupted = snapshot(journal,checkpoint)
            assert interrupted['pending'][1] == interrupted['actual_digest']
            assert interrupted['outbox'] == outbox
            assert read_public_trade_state(journal)['refund_confirmed_blocks'] == {old['txid']:position['block_hash']}
        elif args.mode == 'error':
            fault_injected = False

            def reject_old_transaction(method, params):
                nonlocal fault_injected
                if method == 'blockchain.transaction.get' and params == [old['txid']]:
                    fault_injected = True
                    raise ValueError('Electrum lost the indexed refund transaction')
            own.before_answer = reject_old_transaction
            failed = dispatch()
            own.before_answer = None
            assert fault_injected and failed.returncode != 0 and 'Backend' in failed.stderr, (failed.stdout,failed.stderr)
        else:
            changed = False
            contract = script_hash(funding.outputs[0][0])

            def change_after_history(method, params):
                nonlocal changed,position
                if not changed and method == 'blockchain.scripthash.listunspent' and params == [contract]:
                    changed = True
                    if lost:
                        replace_tip(own,candidate)
                        candidate.height = 0
                    else:
                        position = own.confirm(candidate.txid)

            own.before_answer = change_after_history
            if args.runner == 'dispatch':
                failed = dispatch()
                assert failed.returncode != 0 and 'Backend' in failed.stderr, (failed.stdout,failed.stderr)
                intermediate = read_public_trade_state(journal)
                assert intermediate.get('refund_confirmed_blocks') == before.get('refund_confirmed_blocks')
                assert intermediate['watch_reorg_pending'][args.leg] is True
            else:
                runner = {'loop':'run_refund_recovery_loop','agent':'run_refund_agent_from_journal',
                          'reprice':'run_refund_reprice_agent_from_journal'}[args.runner]
                result = checked(invoke(runner,max_cycles=2,interval_ms=1,max_fee_sat=1000,
                                        min_fee_increment_sat=100,fee_target_blocks=2))
                outcomes = result['statuses']
                expected = 'revalidation_required' if lost else 'confirmed'
                status = expected if args.runner == 'loop' else {'refund':expected}
                assert outcomes == ['backend_error',status], result
            own.before_answer = None
            assert changed and position is not None
        assert own.broadcast_calls == sends == 2
        result = checked(dispatch())
        assert result['status'] == ('revalidation_required' if lost else 'confirmed'), result
        recovered = read_public_trade_state(journal)
        assert recovered['refund_confirmed_blocks'] == {old['txid']:position['block_hash']}
        expected = initial_state
        expected['refund_confirmed_blocks'] = recovered['refund_confirmed_blocks']
        paused = args.mode != 'kill'
        if paused:
            expected['watch_reorg_pending'][args.leg] = True
        assert recovered == expected and snapshot(journal,checkpoint)['outbox'] == outbox
        assert own.pending_txids == ([old['txid']] if lost else [])
        if not lost:
            assert observe_confirmation(own,candidate,position)['wtxid'] == wire_hash(old['raw_hex'])
        assert own.broadcast_calls == sends
        return {'status':'passed','source':'electrum','leg':args.leg,'chain':own.chain,'mode':args.mode,
                'runner':args.runner,'candidate':old['txid'],'replacement':latest['txid'],'confirmation':position,
                'risk_pause':paused,'fault_window_broadcast_calls':0,'reopened':result['status'],'statuses':outcomes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--spend-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--leg', choices=['first','second'], default='first')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--mode', choices=['error','kill','fenced','fenced-loss'], default='error')
    parser.add_argument('--runner', choices=['dispatch','loop','agent','reprice'], default='dispatch')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    if args.runner != 'dispatch' and not args.mode.startswith('fenced'):
        parser.error('loop runners require fenced mode')
    if args.report.exists():
        parser.error('report must be new')
    with fixture_directory(args.keep_failure,prefix='purity-electrum-refund-observation-') as temp:
        report = exercise(args,Path(temp))
        args.report.parent.mkdir(parents=True,exist_ok=True)
        with args.report.open('x') as file:
            json.dump(report,file,indent=2)
            file.write('\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
