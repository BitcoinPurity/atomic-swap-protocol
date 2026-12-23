"""Guarded first-reveal dispatch and recovery through two Electrum services."""
import argparse
from contextlib import contextmanager
import json
import os
import signal
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

from checkpoint_matrix import read_public_trade_state
from cpfp_runtime import fixture
from durable_agent_process import call
from durable_funding_dispatch import supervise_electrum_dispatch
from electrum_fixture import GENESIS, observe_confirmation, run_public_fixture, wire_hash
from emergency_refund_cli import funded_refund
from guarded_secret_reveal import index_redeem, reveal_policy
from watch_poll import poll


@contextmanager
def fixture_directory(keep_failure, prefix='purity-durable-reveal-'):
    root = Path(tempfile.mkdtemp(prefix=prefix))
    completed = False
    try:
        yield str(root)
        completed = True
    finally:
        if completed or not keep_failure:
            shutil.rmtree(root)
        else:
            print(f'failed fixture retained at {root}', file=sys.stderr)


def electrum_dispatch(args, root):
    helper_dir = Path(args.spend_helper).resolve().parent
    options = SimpleNamespace(leg='second', reverse=args.reverse)
    with funded_refund(options,helper_dir,root) as (second,first,funding,_,_,trade,_,_):
        vectors = root/'vectors'
        events = json.loads((vectors/'events.json').read_text())
        terms = events[2]['event']['payload']['settlement']
        env = {**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json')}
        paths = {'journal_path':str(root/'first-stage.sqlite'),'checkpoint_path':str(root/'first-checkpoint.sqlite')}
        notice = run_public_fixture(args.helper,env=env,operation='second_notice',leg='second',txid=funding.txid,vout=0)
        recorded = fixture(args.stage_helper,'--record-peer-notice',
                           {**paths,'notice':notice['event'],'observed_at_utc':int(time.time())},env=env)
        revision = recorded['journal_revision']
        now = int(time.time())
        for chain in (first,second):
            for _ in range(11):
                chain.append_position(timestamp=now)
        for leg,chain in (('first',first),('second',second)):
            result = poll(args.watch_helper,paths['journal_path'],chain,wire_hash(GENESIS),leg,revision,
                          checkpoint_path=paths['checkpoint_path'],env=env)
            assert result['caught_up'] and not result['reorg_pending'],result
            revision = result['journal_revision']
        first_funding, = [row for row in first.transactions.values() if row.inputs]
        spend = {**paths,'leg':'second','refund':False,'first_backend':first.connection,'second_backend':second.connection,
                 'observed_at_utc':int(time.time()),'funding_txid':funding.txid,'vout':0,
                 'first_output':{'funding_txid':first_funding.txid,'vout':0}}
        if args.checkpoint_first_reveal:
            from reveal_checkpoint import exercise
            private = exercise(root,spend,terms,events,first,second,first_funding,funding,
                               args.spend_helper,args.watch_helper,env)
            payload = json.dumps(private,separators=(',',':'))
            audited = subprocess.run(['node','tests/regtest/verify_reveal_checkpoint.mjs','--local-input'],
                input=payload,text=True,capture_output=True,timeout=60)
            if audited.returncode and args.keep_failure:
                with os.fdopen(os.open(root/'failed-verifier-input.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as output:
                    output.write(payload)
            assert audited.returncode==0,audited.stderr
            return json.loads(audited.stdout)
        queued = run_public_fixture(args.spend_helper,env=env,operation='reveal',**spend)
        assert queued['queued_second_redeem'] and queued['exposure_journal_revision'] is not None
        txid = queued['txid']
        identity = index_redeem(second,terms['second'],funding,txid,queued['raw'],500)
        candidate = second.transactions[txid]
        count = second.broadcast_calls
        key = root/'agent.key'
        key.write_bytes(bytes([42])*32)
        key.chmod(0o600)
        assets = {}
        for chain,row in json.loads((vectors/'context.json').read_text())['assets'].items():
            profile_path = root/f'{chain}-asset.json'
            profile_path.write_text(json.dumps(row['asset']))
            assets[chain] = str(profile_path)
        config = {'config_version':'1',**paths,'journal_key_path':str(key),
                  'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
                  'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000,
                  **{chain.chain:chain.connection for chain in (first,second)}}
        path = root/'agent.json'
        path.touch(mode=0o600)

        def cycle(expected):
            path.write_text(json.dumps(config))
            result, = call(args.agent,path)['second_redeem_dispatches']
            assert result=={'trade_id':trade,'status':expected},result
            return result

        waiting = cycle('waiting_for_approval')
        policy = reveal_policy(terms)
        grant = {'trade_id':trade,'txid':txid,'wtxid':identity['approved_wtxid'],'max_fee_sat':500}
        scope = {'reveal_policy':policy,'trades':[{**grant,'wtxid':'00'*32}]}
        config['second_redeem_dispatch'] = scope
        witness_refused = cycle('rejected')
        scope['trades'] = [{**grant,'max_fee_sat':499}]
        cap_refused = cycle('rejected')
        scope['trades'] = [grant]
        depth = policy['reveal']['second']['min_confirmations']
        policy['reveal']['second']['min_confirmations'] = 1000
        depth_refused = cycle('redeem_rejected')
        policy['reveal']['second']['min_confirmations'] = depth
        assert second.broadcast_calls==count and not second.pending_txids
        assert 'electrum_second_redeem_dispatch' not in read_public_trade_state(paths['journal_path'])

        report = {'status':'passed','source':'electrum','reverse':args.reverse,'second_chain':second.chain,
                  'trade_id':trade,'waiting':waiting,'refused':[witness_refused,cap_refused,depth_refused],
                  'txid':txid,'wtxid':grant['wtxid']}
        if args.second_redeem_replacement:
            from second_redeem_replacement import exercise_electrum
            return {**report,**exercise_electrum(args,root,spend,env,second,funding,terms['second'],candidate,config,path)}
        recovery = {}
        before_acceptance = args.review_preflight_crash
        boundary = 'before_request' if before_acceptance else 'accepted_response'
        if args.mempool_eviction:
            cycle('broadcast_accepted')
            cycle('in_mempool')
            state = read_public_trade_state(paths['journal_path'])
            publication = state['second_redeem_publication']
            assert publication['txid']==txid and publication['second_outpoint']==funding.txid+':0'
            guards = run_public_fixture(args.spend_helper,env=env,operation='check_second_redeem_publication_guards',
                **spend,recovery_path=str(root/'publication-recovery.sqlite'))
            assert guards=={'rewrite_probes_rejected':10,'deletion_rejected':True,'revision_unchanged':True,
                            'recovery_preserved_publication':True,'recovery_only':True,'recovery_pending':0},guards
            candidate.height = None
            if not args.eviction_outage_only:
                policy['reveal']['latest_reveal'] = int(time.time())-1
            first.available = args.eviction_expiry_only
            config.pop('second_redeem_dispatch')
            watch_only = cycle('accepted')
            config['second_redeem_dispatch'] = scope
            approved = cycle('broadcast_accepted' if first.available else 'revalidation_required')
            assert second.broadcast_calls==count+1 and not second.pending_txids
            if args.eviction_preflight_fault:
                second.available = False
                fault = run_public_fixture(args.spend_helper,env=env,operation='probe_second_redeem_retry_fault',**spend)
                assert fault=={'status':None,'error':'Backend','paused_before':False,'paused_after':True,
                               'publication_unchanged':True,'outbox_retained':True},fault
                second.available = True
                recovery['observation_fault'] = fault
            candidate.height = 0
            position = observe_confirmation(second,candidate,second.confirm(txid))
            cycle('confirmed')
            final = read_public_trade_state(paths['journal_path'])
            assert final['second_redeem_publication']==publication
            assert final['electrum_second_redeem_dispatch']==state['electrum_second_redeem_dispatch']
            recovery.update(publication=publication,publication_guards=guards,after_eviction=[watch_only,approved])
        elif args.supervised_broadcast_crash or args.reveal_writer_race:
            path.write_text(json.dumps(config))
            position,supervised,race = supervise_electrum_dispatch(args,root,config,path,second,candidate,trade,
                race=args.reveal_writer_race,live=args.reveal_live_writer,dispatch_field='second_redeem_dispatches',
                unknown_status='unknown',broadcast_boundary=boundary)
            recovery['supervised'] = supervised
            if race is not None:
                for field,value in race.items():
                    if field.endswith('_disk'):
                        race[field] = {name:item for name,item in value.items() if name!='sealed_rows'}
                recovery['writer_race'] = race
        elif args.broadcast_crash or before_acceptance:
            path.write_text(json.dumps(config))
            with second.hold_broadcast(txid,boundary) as held, subprocess.Popen(
                [args.agent,'--config',str(path),'--once'],text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            ) as sender:
                try:
                    assert held.reached.wait(20) and sender.poll() is None
                    assert second.pending_txids==([] if before_acceptance else [txid])
                    state = read_public_trade_state(paths['journal_path'])
                    attempt = state['electrum_second_redeem_dispatch']
                    assert (attempt['txid'],attempt['wtxid'],attempt['state'])==(txid,grant['wtxid'],'unknown')
                    review, = state['reveal_dispatch_reviews']
                    assert review['action_id']=='second-redeem:'+txid
                    for leg,chain,previous in (('first',first,first_funding),('second',second,funding)):
                        proof = review['risk_evidence'][leg]
                        assert bytes(proof['funding_txid'])[::-1].hex()==previous.txid and proof['funding_vout']==0
                        assert bytes(proof['tip']).hex()==wire_hash(chain.headers[-1])
                    recovery['review_before_reconciliation'] = review
                    sender.kill()
                    assert sender.wait(10)==-signal.SIGKILL
                    held.reject = before_acceptance
                finally:
                    if sender.poll() is None:
                        sender.kill()
                        sender.wait(10)
            if before_acceptance:
                cycle('unknown')
                position = None
            else:
                cycle('in_mempool')
                position = observe_confirmation(second,candidate,second.confirm(txid))
                cycle('confirmed')
            recovery['broadcast_reconciled_after_exit'] = True
        else:
            cycle('broadcast_accepted')
            cycle('in_mempool')
            position = observe_confirmation(second,candidate,second.confirm(txid))
            cycle('confirmed')
        assert second.broadcast_calls==count+1 and not second.pending_txids
        return {**report,'confirmed':position,'broadcast_requests':1,**recovery}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--second-redeem-replacement', choices=[
        'normal', 'crash', 'eviction', 'sign-confirm', 'sign-expiry', 'optin', 'reorg'])
    parser.add_argument('--second-redeem-replacement-agent', action='store_true')
    parser.add_argument('--mempool-eviction', action='store_true')
    parser.add_argument('--eviction-expiry-only', action='store_true')
    parser.add_argument('--eviction-outage-only', action='store_true')
    parser.add_argument('--eviction-observation-fault', '--eviction-preflight-fault', dest='eviction_preflight_fault',
                        action='store_true',help='exercise an unavailable Electrum observation after eviction')
    parser.add_argument('--broadcast-crash', action='store_true')
    parser.add_argument('--review-before-broadcast-crash', '--review-preflight-crash', dest='review_preflight_crash',
                        action='store_true',help='interrupt the reviewed Electrum broadcast before indexed acceptance')
    parser.add_argument('--supervised-broadcast-crash', action='store_true')
    parser.add_argument('--checkpoint-first-reveal', action='store_true')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--reveal-writer-race', choices=['before_request','accepted_response'])
    parser.add_argument('--reveal-live-writer', action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--watch-helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--spend-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--report', required=True)
    args = parser.parse_args()
    if args.reveal_live_writer and not args.reveal_writer_race:
        parser.error('reveal writer race required for live writer mode')
    if args.reveal_writer_race:
        if not args.recovery_probe_cli or not Path(args.recovery_probe_cli).is_file() or any([
                args.checkpoint_first_reveal,args.second_redeem_replacement,args.second_redeem_replacement_agent,
                args.mempool_eviction,args.eviction_expiry_only,args.eviction_outage_only,args.eviction_preflight_fault,
                args.broadcast_crash,args.review_preflight_crash,args.supervised_broadcast_crash]):
            parser.error('reveal writer race requires exclusive original reveal and existing probe CLI')
        if Path(args.report).exists():parser.error('reveal writer race report must be new')
    elif args.recovery_probe_cli:
        parser.error('reveal writer race required for probe CLI')
    if args.checkpoint_first_reveal and any([args.second_redeem_replacement,
            args.second_redeem_replacement_agent,args.mempool_eviction,args.eviction_expiry_only,
            args.eviction_outage_only,args.eviction_preflight_fault,args.broadcast_crash,
            args.review_preflight_crash,args.supervised_broadcast_crash]):
        parser.error('checkpoint reveal runs separately from publication/replacement faults')
    if args.keep_failure and not (args.checkpoint_first_reveal or args.reveal_writer_race):
        parser.error('reveal writer race or checkpoint reveal required for failure retention')
    if args.second_redeem_replacement_agent and args.second_redeem_replacement not in [
            'normal', 'crash', 'eviction', 'optin']:
        parser.error('replacement agent requires normal, crash, eviction or optin mode')
    if args.supervised_broadcast_crash and args.broadcast_crash:
        parser.error('supervised mode must run separately from manual broadcast crash')
    if args.second_redeem_replacement and any([args.mempool_eviction, args.broadcast_crash,
            args.review_preflight_crash, args.supervised_broadcast_crash]):
        parser.error('replacement library runs separately from first-publication fault modes')
    if args.second_redeem_replacement == 'optin' and not args.reverse:
        parser.error('opt-in scenario targets Bitcoin Purity second')
    if args.mempool_eviction and any([args.broadcast_crash,args.review_preflight_crash,args.supervised_broadcast_crash]):
        parser.error('mempool eviction runs separately from crash modes')
    if (args.eviction_expiry_only or args.eviction_outage_only or args.eviction_preflight_fault) and not args.mempool_eviction:
        parser.error('isolated eviction gates require mempool eviction')
    if args.eviction_expiry_only and args.eviction_outage_only:
        parser.error('isolated gates run separately')
    dest = Path(args.report)
    if dest.exists():
        parser.error('report must be new')
    with fixture_directory(args.keep_failure) as temporary:
        report = electrum_dispatch(args,Path(temporary))
    dest.parent.mkdir(parents=True,exist_ok=True)
    with dest.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    if args.checkpoint_first_reveal:
        print(json.dumps({'status':'passed','source':'electrum','mode':'reveal-checkpoint',
            'second_chain':report['report']['second_chain'],'checkpoint_exits':report['verification']['checkpoint_exits']}))
    else:
        print(json.dumps({field:report[field] for field in ('status','source','reverse','second_chain')}))


if __name__ == '__main__':
    main()
