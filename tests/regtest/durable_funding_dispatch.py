"""Recover exact signed funding after Electrum acceptance, process exit or writer takeover."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time

from durable_agent_process import call
from electrum_fixture import (ElectrumFixture, funding_preparation_request, index_frozen_funding,
                              observe_confirmation, run_public_fixture, wire_hash)
from relay_transport import Relay


def supervisor_records(path):
    return [json.loads(line) for line in path.read_text().splitlines(keepends=True)
            if line.endswith('\n') and line.startswith('{')]


def supervised_cycle(process, path, expected_dispatches, *, dispatch_field='funding_dispatches'):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        for record in supervisor_records(path):
            if record.get(dispatch_field) == expected_dispatches:
                return record
        assert process.poll() is None, 'supervisor stopped before recovery'
        time.sleep(.1)
    raise RuntimeError('supervised agent did not report expected funding cycle')


def funding_status(trade, status):
    return [{'trade_id':trade, 'status':status}]


def supervise_electrum_dispatch(args, root, config, config_path, own, transaction, trade, *,
                                race, live, dispatch_field='funding_dispatches', unknown_status='broadcast_unknown',
                                broadcast_boundary='accepted_response'):
    from checkpoint_matrix import snapshot
    from recovery_writer_race import Writer

    prior_broadcasts = own.broadcast_calls
    image = lambda: snapshot(config['journal_path'], config['checkpoint_path'])
    before = image() if race else None
    log_path = root / 'supervisor.jsonl'
    supervisor = inspector = None
    evidence = None
    log_fd = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    config_bytes = config_path.read_bytes()
    boundary = race or broadcast_boundary
    pool_status, confirmed_status = ('cancel_in_mempool','cancel_confirmed') if dispatch_field=='cancel_dispatches' else ('in_mempool','confirmed')
    with own.hold_broadcast(transaction.txid, boundary) as held_broadcast:
        try:
            with os.fdopen(log_fd, 'w') as log:
                supervisor = subprocess.Popen([sys.executable, 'tools/supervise_regtest_agent.py',
                    '--agent', os.path.abspath(args.agent), '--config', str(config_path),
                    '--restart-delay', '3' if race else '.1', '--max-restarts', '1'],
                    stdout=log, stderr=subprocess.STDOUT)
            assert held_broadcast.reached.wait(30), log_path.read_text()
            starts = [r for r in supervisor_records(log_path) if r.get('event') == 'agent_started']
            assert len(starts) == 1 and supervisor.poll() is None
            pid = starts[0]['pid']
            pending = own.pending_txids
            assert pending == ([] if boundary == 'before_request' else [transaction.txid])
            assert own.broadcast_calls == prior_broadcasts + 1
            if race:
                held = image()
                assert held['pending'] is None and held['actual_digest'] == held['current_digest']
                assert held['trades'][0]['revision'] > before['trades'][0]['revision']
                assert held['outbox'] == before['outbox']
                probe = {'trade_id':trade,'checkpoint_digest':held['current_digest'],'pending_checkpoint':None}
                settings = {field:config[field] for field in
                    ('config_version','journal_path','checkpoint_path','journal_key_path')}
                settings.update(command={'operation':'inspect','trade_id':trade},
                                public_regtest_writer_probe=probe)
                inspector = Writer(args.recovery_probe_cli, root / 'competing-inspect.json', settings)
                assert inspector.line(10) == {'fixture_writer_open_ready':probe}
                waiting_start = time.monotonic()
                assert inspector.line(.15) is None and inspector.child.poll() is None
                os.kill(pid, 0)
                assert image() == held
                held_ms = int((time.monotonic()-waiting_start)*1000)
            if not live:
                os.kill(pid, signal.SIGKILL)
                held_broadcast.reject = boundary == 'before_request'
            held_broadcast.release.set()
            if race:
                observer = inspector.finish()
                assert observer['exit_code'] == 0 and not observer['stderr'], observer
                assert len(observer['records']) == 2 and observer['records'][1]['status'] == 'inspected', observer
                after = image()
                assert after['writer_epoch'] == held['writer_epoch'] + 1
                assert after['pending'] is None and after['actual_digest'] == after['current_digest']
                assert after['outbox'] == held['outbox']
                if not live:
                    assert after['trades'] == held['trades']
                assert len([r for r in supervisor_records(log_path) if r.get('event') == 'agent_started']) == 1
                evidence = {'boundary':race,'live_writer':live,'before_disk':before,'held_disk':held,
                            'inspector_disk':after,'mempool_while_held':pending,'competing_inspect':observer,
                            'wait_ms':held_ms,'inspector_pid':inspector.child.pid}
            observed = live or boundary != 'before_request'
            resumed = supervised_cycle(supervisor, log_path,
                funding_status(trade, pool_status if observed else unknown_status),dispatch_field=dispatch_field)
            assert own.pending_txids == ([transaction.txid] if observed else [])
            position = observe_confirmation(own, transaction, own.confirm(transaction.txid)) if observed else None
            confirmed = supervised_cycle(supervisor, log_path, funding_status(trade, confirmed_status),dispatch_field=dispatch_field) if observed else None
            if race:
                evidence['resolved_disk'] = image()
            assert own.broadcast_calls == prior_broadcasts + 1, 'a recorded Electrum submission must not be sent twice'
            supervisor.terminate()
            assert supervisor.wait(timeout=15) == 0
            records = supervisor_records(log_path)
            events = [r for r in records if 'event' in r]
            assert [r['event'] for r in events] == ['agent_started','agent_exited','restarting','agent_started','stopped'], events
            assert events[0]['pid'] == events[1]['pid'] == pid and events[3]['pid'] != pid
            assert events[1]['exit_code'] == (1 if live else -signal.SIGKILL), events
            assert events[-1]['pid'] == events[3]['pid']
            try:
                os.kill(events[3]['pid'], 0)
            except ProcessLookupError:
                pass
            else:
                raise AssertionError('stopped supervisor left its child running')
            assert config_path.read_bytes() == config_bytes
            return position, {'records':records,'events':events,'automatic_restarts':1,
                'mempool_cycle':resumed if observed else None,'unknown_cycle':resumed if not observed else None,
                'confirmed_cycle':confirmed,'child_reaped_on_stop':True}, evidence
        finally:
            if supervisor is not None and supervisor.poll() is None:
                supervisor.terminate()
                supervisor.wait(timeout=15)
            if inspector is not None:
                inspector.close()


def abort_funding(args, root, cycle, config, env, anchor, events, trade, own, funding):
    packet = {field:config[field] for field in ('journal_path','checkpoint_path')}
    expected = funding_status(trade, 'local_policy_rejected')
    if not args.native_abort:
        abort = run_public_fixture(args.cancel_helper, env=env, **packet,
            operation='stage_abort', leg=args.leg, agreement_at_utc=anchor+1,
            observed_at_utc=int(time.time()))
        result = {'abort_id':abort['abort_id']}
        cycles = [cycle(), cycle()]
    else:
        scalar = 1 if args.leg == 'first' else 2
        identity = root / 'identity.key'
        identity.write_bytes(bytes(31)+bytes([scalar]))
        identity.chmod(0o600)
        packet.update(observed_at_utc=int(time.time()), verification_at_utc=anchor+1,
                      refund=False, operation='inspect_local_ready')
        before = run_public_fixture(args.spend_helper, env=env, **packet)
        assert before['local_abort_event'] is None and before['own_frozen'] and before['funding_released'], before
        with ExitStack() as stack:
            relays = [Relay(root / f'relay-{i}.log') for i in range(2)]
            for relay in relays:
                relay.start()
                stack.callback(relay.stop)
            config['relay_outbox'] = [{'trade_id':trade, 'relay_urls':[relay.url for relay in relays],
                'identity_key_path':str(identity), 'abort':{'phase':'FUNDING_FROZEN',
                    'reason_code':'USER_ABORT','lifetime_seconds':3600}}]
            cancelled = cycle()
            assert cancelled['control_preparations'] == [
                {'trade_id':trade,'message_type':'ABORT','status':'prepared'}], cancelled
            assert all(item['status'].get('attempts',0)==0 for item in cancelled['relay_outbox']), cancelled
            saved = run_public_fixture(args.spend_helper, env=env, **packet)
            event = saved['local_abort_event']
            assert {'leg':args.leg,'txid':funding.txid,'kind':'funding'} in event['payload']['known_transactions']
            assert saved['watch_plan'] == before['watch_plan'] and saved['own_frozen'] and saved['funding_released']
            transport = config.pop('relay_outbox')
            withdrawn = cycle()
            assert withdrawn['control_preparations'] == [] and withdrawn['relay_outbox'] == [], withdrawn
            config['relay_outbox'] = transport
            resumed = cycle()
            assert resumed['relay_outbox'][0]['status'] == {'message_type':'ABORT',
                'status':'transport_accepted','attempts':2,'accepted_relays':2}, resumed
            contact = events[1 if scalar==1 else 0]['event']['payload']['contact']
            deliveries = [relay.fetch_private(contact) for relay in relays]
            assert deliveries[0] == deliveries[1] and all(
                len(rows)==1 and rows[0]['inner']==event for rows in deliveries), deliveries
            final_cycle = cycle()
            final = run_public_fixture(args.spend_helper, env=env, **packet)
            assert final['local_abort_event'] == event and final['watch_plan'] == before['watch_plan']
            assert final['control_pending'] == [False], final
            cycles = [cancelled, withdrawn, resumed, final_cycle]
            result = {'abort_id':event['event_id'], 'before':before, 'saved':saved,
                      'deliveries':deliveries, 'final':final}
    for record in cycles:
        assert record['funding_dispatches'] == expected and record['safety_paused_trades'] == 0, record
    assert own.broadcast_calls == 0 and not own.pending_txids
    return {**result, 'cycles':cycles,'native_abort_enabled':args.native_abort}


def exercise(args, root, btc, pur, anchor):
    first, second = (btc, pur) if args.reverse else (pur, btc)
    vectors = root / 'vectors'
    vectors.mkdir()
    env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
           'PURITY_REGTEST_ANCHOR_UTC':str(anchor),'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
    env.pop('PURITY_REGTEST_BUY_ORDER', None)
    env.pop('PURITY_REGTEST_REVERSE_LEGS', None)
    if args.reverse:
        env['PURITY_REGTEST_REVERSE_LEGS'] = '1'
    subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True, capture_output=True, timeout=30)
    env['PURITY_REGTEST_EVENTS_PATH'] = str(vectors / 'events.json')
    events = json.loads((vectors / 'events.json').read_text())
    trade = events[6]['event']['payload']['trade_id']
    descriptions = {}
    for leg, chain in [('first', first), ('second', second)]:
        description = run_public_fixture(args.helper, env=env, operation='describe', leg=leg)
        descriptions[leg] = description
        chain.index_coinbase(1, description['owner_script_pubkey'], 5_000_000_000)
    policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
        'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,'min_refund_headroom_seconds':300},
        'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}

    def stage(leg, chain, **fields):
        request = funding_preparation_request(root,first,second,leg,policy,**fields)
        saved = run_public_fixture(args.stage_helper,env=env,**request)
        assert 'Frozen' in saved['result']['Ok'] and saved['signer_calls']==1, saved
        assert not saved['funding_released'] and saved['pending_funds']==0
        funding, decoded = index_frozen_funding(chain,saved)
        paths = {field:request[field] for field in ('journal_path','checkpoint_path')}
        return funding, decoded, saved, request['locators'][0], paths

    own = first if args.leg=='first' else second
    peer = None
    fields = {}
    if args.leg == 'second':
        peer_funding, _, _, _, _ = stage('first', first)
        assert first.query('blockchain.transaction.broadcast', peer_funding.raw) == peer_funding.txid
        peer = observe_confirmation(first, peer_funding, first.confirm(peer_funding.txid))
        fields['first_notice'] = run_public_fixture(args.helper, env=env, operation='first_notice',
            leg='first', txid=peer_funding.txid, vout=0)['event']
    funding, decoded, saved, locator, paths = stage(args.leg, own, **fields)
    key = root / 'journal.key'
    key.write_bytes(bytes([42])*32)
    key.chmod(0o600)
    assets = {}
    context = json.loads((vectors / 'context.json').read_text())
    for chain, entry in context['assets'].items():
        path = root / f'{chain}-asset.json'
        path.write_text(json.dumps(entry['asset']))
        assets[chain] = str(path)
    config = {'config_version':'1',**paths,'journal_key_path':str(key),'base_asset_profile_path':assets['purity'],
        'quote_asset_profile_path':assets['bitcoin'],'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,
        'interval_ms':1000,'bitcoin':btc.connection,'purity':pur.connection}
    config_path = root / 'agent.json'
    config_path.touch(mode=0o600)

    def cycle():
        config_path.write_text(json.dumps(config))
        return call(args.agent,config_path)

    while int(time.time()) <= int(saved['staged_at_utc']):
        time.sleep(.05)
    disabled = cycle()
    assert disabled['funding_dispatches'] == [] and disabled['funding_queues'] == [] and not own.pending_txids, disabled
    public = decoded['owner_pubkey']
    grant = {'inputs':[{'outpoint':locator['outpoint'],'pubkey':public}],
             'change_pubkey':public,'risk':policy['risk']}
    config['funding_queue'] = {'trades':[{'trade_id':trade,'policy':grant}]}
    queued = cycle()
    assert queued['funding_queues'] == funding_status(trade,{'Queued':{'txid':funding.txid}}), queued
    assert not queued['funding_dispatches'] and own.broadcast_calls == 0, queued
    approval = {'trade_id':trade,'txid':funding.txid,'wtxid':wire_hash(funding.raw)}
    config['funding_dispatch'] = [approval]
    grant['risk'] = {**policy['risk'],'max_own_amount':1}
    capped = cycle()
    assert capped['funding_dispatches'] == funding_status(trade,'local_policy_rejected'), capped
    assert capped['safety_paused_trades'] == 0 and own.broadcast_calls == 0, capped
    grant['risk'] = policy['risk']
    config['funding_dispatch'] = [{**approval,'wtxid':'ff'*32}]
    wrong_witness = cycle()
    assert wrong_witness['funding_dispatches'] == funding_status(trade,'local_policy_rejected'), wrong_witness
    assert own.broadcast_calls == 0
    config['funding_dispatch'] = [approval]
    config_path.write_text(json.dumps(config))
    report = {'status':'passed','source':'electrum','funding_leg':args.leg,'first_chain':first.chain,
        'funding_chain':own.chain,'trade_id':trade,'funding_txid':funding.txid,'signed_events':events,
        'description':descriptions[args.leg],'funding_raw':funding.raw,'funding_preparation':saved,
        'input_transaction':own.query('blockchain.transaction.get',locator['root_txid']),
        'funding_locator':locator,'peer_confirmation':peer,'disabled_cycle':disabled,'queued_cycle':queued,
        'capped_cycle':capped,'wrong_witness_cycle':wrong_witness}
    dispatched = supervised = writer_race = None
    if args.abort:
        report.update(abort_funding(args,root,cycle,config,env,anchor,events,trade,own,funding))
    else:
        if args.supervised_broadcast_crash or args.funding_writer_race:
            confirmation, supervised, writer_race = supervise_electrum_dispatch(args,root,config,config_path,own,funding,trade,
                race=args.funding_writer_race,live=args.funding_live_writer)
        elif args.broadcast_crash:
            with own.hold_broadcast(funding.txid,'accepted_response') as held:
                agent = subprocess.Popen([args.agent,'--config',str(config_path),'--once'],
                    stdout=subprocess.PIPE,stderr=subprocess.PIPE)
                try:
                    assert held.reached.wait(30)
                    assert agent.poll() is None and own.pending_txids == [funding.txid]
                    agent.kill()
                    assert agent.wait(10) == -signal.SIGKILL
                finally:
                    if agent.poll() is None:
                        agent.kill()
                        agent.wait(10)
            restarted = cycle()
            assert restarted['funding_dispatches'] == funding_status(trade,'in_mempool'), restarted
            confirmation = observe_confirmation(own,funding,own.confirm(funding.txid))
        else:
            dispatched = cycle()
            assert dispatched['funding_dispatches'] == funding_status(trade,'broadcast_accepted'), dispatched
            restarted = cycle()
            assert restarted['funding_dispatches'] == funding_status(trade,'in_mempool'), restarted
            confirmation = observe_confirmation(own,funding,own.confirm(funding.txid))
        if supervised is not None:
            restarted = cycle()
        confirmed = cycle()
        status = 'confirmed' if confirmation else 'broadcast_unknown'
        for record in ([confirmed,restarted] if supervised else [confirmed]):
            assert record['funding_dispatches'] == funding_status(trade,status), record
            assert record['safety_paused_trades'] == 0 and record['backend_errors'] == 0, record
        assert own.broadcast_calls == 1
        report.update(dispatched_cycle=dispatched,restarted_cycle=restarted,
            confirmed_cycle=confirmed if confirmation else None,
            confirmed_transaction=confirmation,supervised=supervised,writer_race=writer_race,
            broadcasts_at_crash=own.broadcast_calls if dispatched is None else None)
    return {**report,'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (btc,pur)},
            'funding_broadcast_calls':own.broadcast_calls}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--leg', choices=['first','second'], default='first')
    parser.add_argument('--broadcast-crash', action='store_true')
    parser.add_argument('--supervised-broadcast-crash', action='store_true')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--funding-writer-race',choices=['before_request','accepted_response'])
    parser.add_argument('--funding-live-writer',action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--keep-failure',action='store_true')
    parser.add_argument('--abort', action='store_true')
    parser.add_argument('--native-abort', action='store_true')
    parser.add_argument('--spend-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    if args.funding_live_writer and not args.funding_writer_race:
        parser.error('funding writer race required for live writer mode')
    if args.funding_writer_race:
        if (args.abort or args.native_abort or args.broadcast_crash or args.supervised_broadcast_crash
                or not args.recovery_probe_cli or not Path(args.recovery_probe_cli).is_file()):
            parser.error('funding writer race requires exclusive mode and existing recovery probe CLI')
        if args.report.exists():
            parser.error('funding writer race report must be new')
    elif args.recovery_probe_cli or args.keep_failure:
        parser.error('funding writer race required for probe CLI / keep-failure')
    if args.native_abort and (not args.abort or args.broadcast_crash):
        parser.error('--native-abort requires --abort without broadcast crash')
    if args.supervised_broadcast_crash and (args.broadcast_crash or args.abort):
        parser.error('supervised funding mode runs separately from manual crash and abort modes')
    if args.reverse and args.abort:
        parser.error('reverse funding mode does not cover abort fixtures')
    with tempfile.TemporaryDirectory(prefix='purity-durable-funding-') as temporary, ExitStack() as stack:
        root = Path(temporary)
        clock = int(time.time())
        try:
            btc = stack.enter_context(ElectrumFixture('bitcoin',root,clock,61))
            pur = stack.enter_context(ElectrumFixture('purity',root,clock,62))
            report = exercise(args,root,btc,pur,clock-1)
            if args.funding_writer_race:
                verification = subprocess.run(['node','tests/regtest/verify_funding_writer_race.mjs','--local-input'],
                    input=json.dumps(report),text=True,capture_output=True,timeout=60)
                if verification.returncode:
                    if args.keep_failure:
                        fd = os.open(root/'writer-race-private.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                        with os.fdopen(fd,'w') as private:
                            json.dump(report,private)
                    raise RuntimeError(verification.stderr.strip())
                report = json.loads(verification.stdout)
            args.report.parent.mkdir(parents=True,exist_ok=True)
            with args.report.open('x' if args.funding_writer_race else 'w') as file:
                file.write(json.dumps(report,indent=2)+'\n')
            print(json.dumps({field:report[field] for field in
                ('status','source','funding_leg','funding_chain','funding_txid','funding_broadcast_calls')}))
        except Exception:
            if args.keep_failure:
                saved = Path(tempfile.mkdtemp(prefix='purity-funding-writer-failure-')) / 'fixture'
                shutil.copytree(root,saved)
                saved.chmod(0o700)
                print(f'failed fixture copied to {saved}',file=sys.stderr)
            raise


if __name__ == '__main__':
    main()
