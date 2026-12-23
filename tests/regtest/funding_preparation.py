"""Native funding preparation on isolated Electrum indexes with public fixture keys."""
import argparse
import json
import os
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from electrum_fixture import ElectrumFixture, index_frozen_funding, inspect_funding, wire_hash
from signed_agreement_funding import agreement_fixture
from durable_agent_process import call


def invoke(binary, payload, env):
    result = subprocess.run([binary, '--public-regtest-fixtures'], input=json.dumps(payload),
                            text=True, capture_output=True, env=env)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--queue', action='store_true')
    parser.add_argument('--checkpoint-matrix', action='store_true')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--report', required=True)
    args = parser.parse_args()
    if args.checkpoint_matrix and not args.queue:
        parser.error('--checkpoint-matrix requires --queue')
    with tempfile.TemporaryDirectory(prefix='purity-funding-prepare-') as temporary, ExitStack() as stack:
        root = Path(temporary)
        clock = int(time.time())
        btc = stack.enter_context(ElectrumFixture('bitcoin', root, clock, 41))
        pur = stack.enter_context(ElectrumFixture('purity', root, clock, 42))
        prior = os.environ.get('PURITY_REGTEST_EVENTS_PATH')
        try:
            # Load executables before creating short-lived agreements.
            for binary in [args.helper, args.agreement_helper]:
                subprocess.run([binary], capture_output=True, check=False)
            seed = root / 'seed'; seed.mkdir()
            env = {**os.environ, 'PURITY_VECTOR_OUTPUT_DIR':str(seed),
                   'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
            env.pop('PURITY_REGTEST_BUY_ORDER', None)
            env['PURITY_REGTEST_PROFILE_DIR'] = str(root)
            if args.reverse:
                env['PURITY_REGTEST_REVERSE_LEGS'] = '1'
            else:
                env.pop('PURITY_REGTEST_REVERSE_LEGS', None)
            def renew():
                env['PURITY_REGTEST_ANCHOR_UTC'] = str(int(time.time()) - 1)
                subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True,
                               capture_output=True, text=True)
                env['PURITY_REGTEST_EVENTS_PATH'] = str(seed / 'events.json')
                os.environ['PURITY_REGTEST_EVENTS_PATH'] = env['PURITY_REGTEST_EVENTS_PATH']
                return json.loads((seed / 'events.json').read_text())
            events = renew()
            first, second = (btc,pur) if args.reverse else (pur,btc)
            for chain, leg in [(first, 'first'), (second, 'second')]:
                desc = agreement_fixture(args.agreement_helper, operation='describe', leg=leg)
                chain.index_coinbase(1, desc['owner_script_pubkey'], 5_000_000_000)
            def locator(node, opposite):
                block = wire_hash(node.headers[1])
                txid = node.coinbases[1]
                return {'outpoint':f'{txid}:0','root_txid':txid,'root_height':1,'root_vout':0,
                        'intended_root_block':block,
                        'opposite_root_block':wire_hash(opposite.headers[1])}
            policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':100,
                'min_first_confirmations':1,'min_first_chainwork_delta':1,'max_fee_sat':700,
                'max_tip_age_seconds':30,'min_refund_headroom_seconds':1},
                'quote':{'target_blocks':2,'max_fee_sat':700,'max_quote_age_seconds':30}}
            reports = []
            queue_evidence = []
            queue_failures = []
            checkpoint_rows = []
            backends = {'first_backend': first.connection, 'second_backend': second.connection}
            def payload(case, leg='first'):
                own, other = (first,second) if leg=='first' else (second,first)
                return {**backends,'leg':leg,'initialize':True,'policy':policy,
                    'locators':[locator(own,other)],
                    'journal_path':str(root / f'{case}.sqlite'),
                    'checkpoint_path':str(root / f'{case}-checkpoint.sqlite')}
            def queue_with_agent(saved, request, leg):
                own = first if leg == 'first' else second
                trade = events[6]['event']['payload']['trade_id']
                public = inspect_funding(saved)['owner_pubkey']
                context = json.loads((seed / 'context.json').read_text())
                asset_paths = {}
                for chain,entry in context['assets'].items():
                    asset_paths[chain] = root / f'{chain}-asset.json'
                    asset_paths[chain].write_text(json.dumps(entry['asset']))
                key = root / 'journal.key'; key.write_bytes(bytes([42])*32); key.chmod(0o600)
                config = {'config_version':'1','journal_path':request['journal_path'],
                    'checkpoint_path':request['checkpoint_path'],'journal_key_path':str(key),
                    'base_asset_profile_path':str(asset_paths['purity']),
                    'quote_asset_profile_path':str(asset_paths['bitcoin']),
                    'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000}
                config.update(bitcoin=btc.connection, purity=pur.connection)
                grant = {'inputs':[{'outpoint':item['outpoint'],'pubkey':public} for item in request['locators']],
                    'change_pubkey':public,'risk':policy['risk']}
                while int(time.time()) <= int(saved['staged_at_utc']): time.sleep(0.05)
                quote_counts = (first.quote_calls,second.quote_calls)
                waiting = invoke(args.helper,{**request,'initialize':False,'operation':'queue'},env)
                assert waiting['result']['Ok'] == 'AwaitWatch', waiting
                path = root / f'{leg}-agent.json'
                path.write_text(json.dumps(config));disabled = call(args.agent,path)
                assert disabled['funding_queues'] == [] and not own.pending_txids,disabled
                config['funding_queue'] = {'trades':[{'trade_id':trade,'policy':{**grant,'risk':{**policy['risk'],'max_fee_sat':1}}}]}
                path.write_text(json.dumps(config));capped = call(args.agent,path)
                assert capped['funding_queues'] == [{'trade_id':trade,'status':'local_policy_rejected'}],capped
                assert capped['safety_paused_trades'] == 0 and not own.pending_txids
                config['funding_queue']['trades'][0]['policy'] = grant
                path.write_text(json.dumps(config));queued = call(args.agent,path)
                txid = saved['frozen_funding']['txid']
                assert queued['funding_queues'] == [{'trade_id':trade,'status':{'Queued':{'txid':txid}}}],queued
                assert not own.pending_txids, 'new queue must not dispatch in its creation cycle'
                del config['funding_queue']
                path.write_text(json.dumps(config));withdrawn = call(args.agent,path)
                assert withdrawn['funding_queues'] == [] and not own.pending_txids,withdrawn
                restarted = invoke(args.helper,{**request,'initialize':False,'operation':'queue'},env)
                assert restarted['result']['Ok'] == {'AlreadyQueued':{'txid':txid}},restarted
                assert restarted['revision'] == restarted['before_revision']
                assert restarted['frozen_funding'] == saved['frozen_funding']
                assert restarted['funding_actions'] == [{'type':'BROADCAST_FUNDING','txid':txid,'raw_hex':saved['frozen_funding']['raw_hex']}]
                assert (first.quote_calls,second.quote_calls) == quote_counts
                evidence = {'leg':leg,'await_watch':waiting,'disabled':disabled,'capped':capped,'queued':queued,
                    'withdrawn':withdrawn,'restart':restarted,'quote_calls_added':0,'trade_id':trade}
                if leg == 'first':
                    config['funding_queue'] = {'trades':[{'trade_id':trade,'policy':grant}]}
                    config['funding_dispatch'] = [{'trade_id':trade,'txid':txid,'wtxid':wire_hash(saved['frozen_funding']['raw_hex'])}]
                    path.write_text(json.dumps(config));dispatched = call(args.agent,path)
                    assert dispatched['funding_dispatches'] == [{'trade_id':trade,'status':'broadcast_accepted'}],dispatched
                    assert own.pending_txids == [txid]
                    evidence['dispatch_next_cycle'] = dispatched
                else:
                    config['funding_queue'] = {'trades':[{'trade_id':trade,'policy':grant}]}
                    path.write_text(json.dumps(config));log = root / 'continuous-queue.jsonl'
                    with log.open('w') as output:
                        process = subprocess.Popen([args.agent,'--config',str(path)],stdout=output,stderr=subprocess.PIPE,text=True)
                        try:
                            deadline = time.monotonic()+60
                            while len(log.read_text().splitlines()) < 2:
                                assert process.poll() is None, process.stderr.read()
                                assert time.monotonic() < deadline, 'continuous queue agent timed out'
                                time.sleep(0.1)
                        finally:
                            if process.poll() is None: process.terminate()
                            process.wait(timeout=15)
                    evidence['continuous_cycles'] = [json.loads(line) for line in log.read_text().splitlines()]
                    assert all(cycle['funding_queues']==[{'trade_id':trade,'status':{'AlreadyQueued':{'txid':txid}}}]
                        for cycle in evidence['continuous_cycles'])
                    assert not own.pending_txids
                queue_evidence.append(evidence)
            for case in ([] if args.checkpoint_matrix else ['missing_quote','fee_cap','wrong_root','post_sign_tip']):
                events = renew()
                request = payload(case)
                if case == 'missing_quote': first.estimate_sat_per_kvb = None
                if case == 'fee_cap':
                    request['policy'] = {**policy,'quote':{**policy['quote'],'max_fee_sat':1}}
                if case == 'wrong_root':
                    request['locators'][0]['opposite_root_block'] = request['locators'][0]['intended_root_block']
                queries = first.quote_calls
                if case == 'post_sign_tip':
                    marker = root / 'continue-signing'
                    request['pause_before_dispatch_marker'] = str(marker)
                    process = subprocess.Popen([args.helper,'--public-regtest-fixtures'],
                        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env)
                    process.stdin.write(json.dumps(request)); process.stdin.close(); process.stdin = None
                    try:
                        announcement = json.loads(process.stdout.readline())
                        assert announcement['status'] == 'ready_to_dispatch'
                        first.append_position()
                        marker.write_text('continue')
                        output, error = process.communicate(timeout=90)
                        assert process.returncode == 0, error
                        observed = json.loads(output)
                    finally:
                        if process.poll() is None:
                            process.terminate(); process.wait(timeout=10)
                    assert observed['signer_calls'] == 1
                    assert observed['watch_reorg_pending'] == {'first':True,'second':True}
                    again = invoke(args.helper,{**request,'initialize':False},env)
                    assert again['result']['Ok'] == 'Blocked' and again['signer_calls'] == 0
                    assert again['revision'] == observed['revision']
                else:
                    observed = invoke(args.helper,request,env)
                    assert observed['signer_calls'] == 0
                assert 'Err' in observed['result']
                assert observed['frozen_funding'] is None and observed['pending_funds'] == 0
                assert not first.pending_txids
                reports.append({'case':case,'observation':observed,
                                'fee_queries':first.quote_calls-queries})
                first.estimate_sat_per_kvb = 2_000
            if args.queue and not args.checkpoint_matrix:
                events = renew()
                outage_request = payload('queue_outage')
                outage_saved = invoke(args.helper,outage_request,env)
                assert 'Frozen' in outage_saved['result']['Ok'],outage_saved
                quotes = (first.quote_calls,second.quote_calls)
                second.available = False
                try:
                    unavailable = invoke(args.helper,{**outage_request,'initialize':False,'operation':'queue'},env)
                    assert 'Err' in unavailable['result'] and unavailable['watch_reorg_pending']=={'first':True,'second':True},unavailable
                    assert unavailable['frozen_funding']==outage_saved['frozen_funding'] and unavailable['pending_funds']==0
                finally: second.available = True
                blocked = invoke(args.helper,{**outage_request,'initialize':False,'operation':'queue'},env)
                assert blocked['result']['Ok']=='Blocked' and blocked['revision']==unavailable['revision'],blocked
                assert (first.quote_calls,second.quote_calls)==quotes
                queue_failures.append({'case':'opposite_chain_unavailable','before':outage_saved,'failure':unavailable,'restart':blocked})
            events = renew()
            first_request = payload('first_success')
            if args.checkpoint_matrix:
                from checkpoint_matrix import exercise
                checkpoint_rows.extend(exercise(root,first_request,env,first,second,args.helper,args.agent,events))
            crashed = subprocess.run([args.helper,'--public-regtest-fixtures'],
                input=json.dumps({**first_request,'crash_after_freeze':True}),env=env,
                capture_output=True,text=True)
            assert crashed.returncode == 90, crashed.stderr
            queries = first.quote_calls
            first_saved = invoke(args.helper,{**first_request,'initialize':False},env)
            assert 'AlreadyFrozen' in first_saved['result']['Ok']
            assert first_saved['signer_calls'] == 0 and first.quote_calls == queries
            assert not first_saved['funding_released'] and first_saved['pending_funds'] == 0
            assert not first.pending_txids
            funding, _ = index_frozen_funding(first, first_saved)
            raw, txid = funding.raw, funding.txid
            if args.queue:
                queue_with_agent(first_saved, first_request, 'first')
            else:
                assert first.query('blockchain.transaction.broadcast', raw) == txid
            first.confirm(txid)
            notice = agreement_fixture(args.agreement_helper,operation='first_notice',leg='first',txid=txid,vout=0)['event']
            second_request = {**payload('second_success','second'),'first_notice':notice}
            if args.checkpoint_matrix:
                checkpoint_rows.extend(exercise(root,second_request,env,second,first,args.helper,args.agent,events))
            second_saved = invoke(args.helper,second_request,env)
            assert 'Frozen' in second_saved['result']['Ok'], second_saved
            assert second_saved['signer_calls'] == 1
            assert not second_saved['funding_released'] and second_saved['pending_funds'] == 0
            queries = second.quote_calls
            second_again = invoke(args.helper,{**second_request,'initialize':False},env)
            assert 'AlreadyFrozen' in second_again['result']['Ok']
            assert second_again['signer_calls'] == 0 and second.quote_calls == queries
            assert second_again['frozen_funding'] == second_saved['frozen_funding']
            assert not second.pending_txids
            if args.queue: queue_with_agent(second_saved,second_request,'second')
            for leg, saved in [('first', first_saved), ('second', second_saved)]:
                tx = inspect_funding(saved)
                inputs = sum(int(row['amount_sat']) for row in saved['frozen_funding']['prevouts'])
                fee = inputs - sum(row['amount_sat'] for row in tx['outputs'])
                expected = ((tx['maximum_weight'] + 3) // 4) * 2
                assert fee == expected and 0 < fee <= 700, (fee, expected)
                reports.append({'case':f'{leg}_success','observation':saved,'verified_fee_sat':fee,
                                'decoder':tx,'restart':first_saved if leg=='first' else second_again})
            report = {'schema':'native-funding-preparation-evidence-v1','reverse':args.reverse,
                'status':'passed','source':'electrum',
                'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (btc,pur)},
                'scope':('public fixture keys, native preparation library and independently authorized agent queue/first dispatch; second frozen/queued only' if args.queue else 'public fixture keys, injected estimates, guarded journals; library only, no agent queue or dispatch'),
                **({'checkpoint_matrix':checkpoint_rows,
                    'checkpoint_events':[row['event'] for row in events]} if args.checkpoint_matrix else {}),
                'cases':reports,'first_fixture_broadcast':None if args.queue else txid,'first_funding_txid':txid,
                'first_broadcast_source':'native_agent' if args.queue else 'fixture',
                'funding_queue':queue_evidence,'funding_queue_failures':queue_failures,
                'second_mempool_empty':not second.pending_txids}
            Path(args.report).parent.mkdir(parents=True,exist_ok=True)
            Path(args.report).write_text(json.dumps(report,indent=2)+'\n')
            print(json.dumps({'status':'passed','reverse':args.reverse,'cases':len(reports)}),flush=True)
        finally:
            if prior is None: os.environ.pop('PURITY_REGTEST_EVENTS_PATH',None)
            else: os.environ['PURITY_REGTEST_EVENTS_PATH'] = prior


if __name__ == '__main__':
    main()
