"""Keep the cancellation risk pause and both candidate histories across Electrum reorgs."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import time

from checkpoint_matrix import read_public_trade_state, snapshot
from durable_second_redeem_dispatch import fixture_directory
from electrum_fixture import (ElectrumFixture, IndexedTransaction, observe_confirmation, publish_guarded_funding,
                              queue_guarded_funding, run_public_fixture, wire_hash)
from funding_dispatch_reorg import replace_tip


def exercise(args, root):
    now = int(time.time())
    anchor = now-255
    with ExitStack() as stack:
        first = stack.enter_context(ElectrumFixture('purity',root,now,141))
        second = stack.enter_context(ElectrumFixture('bitcoin',root,now,142))
        vectors = root/'vectors'
        vectors.mkdir()
        events = vectors/'events.json'
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(events),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_FUNDING_DEADLINE_OFFSETS':'274,282'}
        for flag in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS'):
            env.pop(flag,None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=30)
        terms = json.loads(events.read_text())[2]['event']['payload']['settlement']
        descriptions = {leg:run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
                        for leg in ('first','second')}
        for leg,chain in (('first',first),('second',second)):
            chain.index_coinbase(1,descriptions[leg]['owner_script_pubkey'],5_000_000_000)
        risk = {'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                'min_refund_headroom_seconds':300}
        policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        fields = {}
        own = first
        if args.leg == 'second':
            parent, _, _ = publish_guarded_funding(root,first,second,'first',policy,args.stage_helper,env)
            notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=parent.txid,vout=0)
            fields['first_notice'] = notice['event']
            own = second
        funding, paths = queue_guarded_funding(root,first,second,args.leg,policy,args.stage_helper,env,**fields)
        journal = paths['journal_path']
        checkpoint = paths['checkpoint_path']
        cutoff = int(terms['deadlines'][f'{args.leg}_funding_utc'])
        assert int(time.time()) < cutoff
        while time.time() < cutoff:
            time.sleep(max(0,cutoff-time.time()))
        base = {**paths,'leg':args.leg,'agreement_at_utc':anchor+1,'observed_at_utc':cutoff,'backend':own.connection}

        def call(operation, **fields):
            return run_public_fixture(args.cancel_helper,env=env,**base,operation=operation,**fields)

        call('begin')
        queued = [call('queue',fee_sat=fee,max_fee_sat=15_000) for fee in (5_000,7_000)]
        assert all(item['pending_cancel'] for item in queued)
        saved = read_public_trade_state(journal)
        older, latest = saved['funding_cancel'], saved['funding_cancel_replacements'][-1]
        assert [item['txid'] for item in queued] == [older['txid'],latest['txid']]
        return_script = descriptions[args.leg]['owner_script_pubkey']
        total = sum(own.transactions[txid].outputs[index][1] for txid,index in funding.inputs)
        for row in (older,latest):
            own.transactions[row['txid']] = IndexedTransaction(
                row['txid'],row['raw_hex'],((return_script,total-int(row['fee_sat'])),),funding.inputs,
            )
        historical = own.transactions[older['txid']] if args.history == 'cancel' else funding
        assert own.query('blockchain.transaction.broadcast',historical.raw) == historical.txid
        history = observe_confirmation(own,historical,own.confirm(historical.txid))
        approval = {'approved_txid':latest['txid'],'approved_wtxid':wire_hash(latest['raw_hex'])}
        result = call('dispatch',**approval)
        assert result['status'] == ('cancel_confirmed' if args.history=='cancel' else 'original_confirmed_needs_refund'),result
        before = read_public_trade_state(journal)
        if args.history == 'cancel':
            assert before['funding_cancel_confirmed_blocks'] == {historical.txid:history['block_hash']}
        else:
            assert before['funding_cancel_original_confirmed']['block_hash'] == history['block_hash']
        assert before['watch_reorg_pending'][args.leg] is False
        original_outbox = snapshot(journal,checkpoint)['outbox']
        replace_tip(own,historical)
        historical.height = 0
        first_tip, second_tip = first.headers[-1], second.headers[-1]
        unrelated_lookups = 0

        def reject_unreported_candidate(method, params):
            nonlocal unrelated_lookups
            if method == 'blockchain.transaction.get' and params == [latest['txid']]:
                unrelated_lookups += 1
                raise ValueError('unreported replacement must not be fetched')

        own.before_answer = reject_unreported_candidate
        operation = {'dispatch':'dispatch','observe':'observe_cancel','durable':'durable_dispatch'}[args.runner]
        expected_status = 'reorg_pending'
        assert call(operation,**approval)['status'] == expected_status
        own.before_answer = None
        before['watch_reorg_pending'][args.leg] = True
        assert read_public_trade_state(journal) == before
        assert snapshot(journal,checkpoint)['outbox'] == original_outbox
        assert call('dispatch',**approval)['status'] == expected_status
        assert unrelated_lookups == 0 and own.broadcast_calls == 1
        assert first.headers[-1] == first_tip and second.headers[-1] == second_tip
        assert own.pending_txids == [historical.txid]

        historical.height = None
        replacement = own.transactions[latest['txid']]
        assert own.query('blockchain.transaction.broadcast',replacement.raw) == replacement.txid
        later = observe_confirmation(own,replacement,own.confirm(replacement.txid))
        assert call('dispatch',**approval)['status'] == expected_status
        before.setdefault('funding_cancel_confirmed_blocks',{})[replacement.txid] = later['block_hash']
        assert read_public_trade_state(journal) == before
        assert snapshot(journal,checkpoint)['outbox'] == original_outbox
        assert own.broadcast_calls == 2 and not own.pending_txids
        return {'status':'passed','source':'electrum','leg':args.leg,'history':args.history,'runner':args.runner,
                'historical':history,'later':later,'risk_pause':True,'fault_window_broadcast_calls':0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--cancel-helper',default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--leg',choices=['first','second'],default='first')
    parser.add_argument('--history',choices=['original','cancel'],default='cancel')
    parser.add_argument('--runner',choices=['dispatch','observe','durable'],default='dispatch')
    parser.add_argument('--keep-failure',action='store_true')
    parser.add_argument('--report',type=Path,required=True)
    args = parser.parse_args()
    if args.report.exists():
        parser.error('report must be new')
    with fixture_directory(args.keep_failure,prefix='purity-electrum-cancel-history-') as temp:
        report = exercise(args,Path(temp))
        args.report.parent.mkdir(parents=True,exist_ok=True)
        with args.report.open('x') as file:
            json.dump(report,file,indent=2)
            file.write('\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
