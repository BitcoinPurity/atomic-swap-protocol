"""Exercise native owned-change CPFP against two local Electrum indexes."""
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

from checkpoint_matrix import read_public_trade_state, snapshot
from electrum_fixture import (ElectrumFixture, IndexedTransaction, inspect_funding, observe_confirmation, publish_guarded_funding,
                              queue_guarded_funding, run_public_fixture, wire_hash)
from guarded_two_leg import copy_journal
from recovery_writer_race import Writer


def fixture(binary, operation, request, *, env=None):
    result = subprocess.run([binary,'--public-regtest-fixtures',operation],
                            input=json.dumps(request),text=True,capture_output=True,env=env)
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout)


def interrupt_after_acceptance(binary, request, env, chain, child):
    command = [binary,'--public-regtest-fixtures','--dispatch-cpfp']
    journal,checkpoint = request['journal_path'],request['checkpoint_path']
    start_count = chain.broadcast_calls
    with chain.hold_broadcast(child.txid,'accepted_response') as held, subprocess.Popen(
        command,env=env,text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
    ) as sender:
        try:
            sender.stdin.write(json.dumps(request))
            sender.stdin.close()
            assert held.reached.wait(20) and sender.poll() is None
            assert chain.broadcast_calls==start_count+1 and child.txid in chain.pending_txids
            state = read_public_trade_state(journal)
            attempt = state['electrum_cpfp_dispatches'][-1]
            assert (attempt['txid'],attempt['wtxid'],attempt['state'])==(child.txid,wire_hash(child.raw),'unknown')
            durable = snapshot(journal,checkpoint)
            assert durable['actual_digest']==durable['current_digest'] and durable['pending'] is None
            assert any(row['id']=='cpfp:'+child.txid and row['sent']==0 for row in durable['outbox'])
            sender.kill()
            assert sender.wait(10)==-signal.SIGKILL
        finally:
            if sender.poll() is None:
                sender.kill()
                sender.wait(10)
    result = fixture(binary,'--dispatch-cpfp',request,env=env)
    assert result['status']=='in_mempool' and chain.broadcast_calls==start_count+1,result
    assert read_public_trade_state(journal)['electrum_cpfp_dispatches'][-1]==attempt
    return -signal.SIGKILL


def supervise_submission(args, root, binary, request, env, chain, parent, child):
    boundary = args.cpfp_writer_race or 'accepted_response'
    journal,checkpoint = request['journal_path'],request['checkpoint_path']
    key = root/'cpfp-probe-journal.key'
    key.write_bytes(bytes([42])*32)
    key.chmod(0o600)
    config = root/'cpfp-supervisor.json'
    config.touch(mode=0o600)
    config.write_text(json.dumps({**request,'fixture_binary':str(Path(binary).resolve())}))
    raw = config.read_bytes()
    log = root/'cpfp-supervisor.jsonl'
    count = chain.broadcast_calls
    before = snapshot(journal,checkpoint)
    writer = None
    command = [sys.executable,'tools/supervise_regtest_agent.py','--agent',sys.executable,
        '--agent-arg',str(Path(__file__).resolve()),'--agent-arg=--supervised-child',
        '--config',str(config),'--max-restarts','1','--restart-delay','.1']
    with log.open('x') as output, chain.hold_broadcast(child.txid,boundary) as held, subprocess.Popen(
        command,env=env,stdout=output,stderr=subprocess.STDOUT,
    ) as supervisor:
        try:
            assert held.reached.wait(30) and supervisor.poll() is None
            records = [json.loads(line) for line in log.read_text().splitlines() if line.startswith('{')]
            started, = [row for row in records if row.get('event')=='agent_started']
            pending = chain.pending_txids
            assert pending==([parent.txid] if boundary=='before_request' else [parent.txid,child.txid])
            at_hold = snapshot(journal,checkpoint)
            assert at_hold['pending'] is None and at_hold['actual_digest']==at_hold['current_digest']
            assert before['outbox']==at_hold['outbox'] and at_hold['trades'][0]['revision']==before['trades'][0]['revision']+1
            attempt = read_public_trade_state(journal)['electrum_cpfp_dispatches'][-1]
            assert (attempt['txid'],attempt['wtxid'],attempt['state'])==(child.txid,wire_hash(child.raw),'unknown')
            if args.cpfp_writer_race:
                trade = read_public_trade_state(journal)['ready_event']['payload']['trade_id']
                probe = {'trade_id':trade,'checkpoint_digest':at_hold['current_digest'],'pending_checkpoint':None}
                writer = Writer(args.recovery_probe_cli,root/'cpfp-competing-inspect.json',{
                    'config_version':'1','journal_path':journal,'checkpoint_path':checkpoint,'journal_key_path':str(key),
                    'command':{'operation':'inspect','trade_id':trade},'public_regtest_writer_probe':probe})
                assert writer.line(15)=={'fixture_writer_open_ready':probe}
                assert writer.line(.15) is None and snapshot(journal,checkpoint)==at_hold
            if not args.cpfp_live_writer:
                os.kill(started['pid'],signal.SIGKILL)
                held.reject = boundary=='before_request'
            held.release.set()
            overlap = writer.finish() if writer else None
            if overlap:
                assert overlap['exit_code']==0 and not overlap['stderr']
                assert overlap['records'][-1]['status']=='inspected'
            assert supervisor.wait(timeout=30)==0,log.read_text()
        finally:
            held.release.set()
            if supervisor.poll() is None:
                supervisor.terminate()
                supervisor.wait(timeout=15)
            if writer:
                writer.close()
    assert config.read_bytes()==raw and chain.broadcast_calls==count+1
    records = [json.loads(line) for line in log.read_text().splitlines() if line.startswith('{')]
    restarts = [row for row in records if row.get('event')=='restarting']
    exits = [row for row in records if row.get('event')=='agent_exited']
    assert exits[-1]['exit_code']==0
    if not args.cpfp_live_writer:
        assert len(restarts)==1 and exits[0]['exit_code']==-signal.SIGKILL
    for event in exits:
        try:
            os.kill(event['pid'],0)
        except ProcessLookupError:
            continue
        raise AssertionError('supervisor left a CPFP child running')
    observed = args.cpfp_live_writer or boundary=='accepted_response'
    assert records[-2]['status']==('in_mempool' if observed else 'broadcast_unknown') or args.cpfp_live_writer
    if not observed:
        assert child.height is None
        child.height = 0
    current = fixture(binary,'--dispatch-cpfp',{**request,'observed_at_utc':int(time.time())},env=env)
    assert current['status']=='in_mempool' and chain.broadcast_calls==count+1
    return {'boundary':boundary,'live_writer':args.cpfp_live_writer,'mempool_at_hold':pending,
            'before_disk':{key:value for key,value in before.items() if key!='sealed_rows'},
            'held_disk':{key:value for key,value in at_hold.items() if key!='sealed_rows'},
            'competing_inspect':overlap,
            'events':[row for row in records if 'event' in row],'restarts':len(restarts),'broadcasts':1}


def exercise_leg(args, root, env, leg, first, second, parent, paths):
    chain,binary = (first,args.stage_helper) if leg=='first' else (second,args.second_stage_helper)
    assert chain.query('blockchain.transaction.broadcast',parent.raw)==parent.txid
    assert chain.pending_txids==[parent.txid]
    journal,checkpoint = paths['journal_path'],paths['checkpoint_path']
    base = {**paths,'first_backend':first.connection,'second_backend':second.connection,
            'cpfp_fee_sat':3000,'cpfp_max_fee_sat':5000,'cpfp_min_net_amount':546,'cpfp_min_fee_increment_sat':500}

    def packet(**changes):
        return {**base,'observed_at_utc':int(time.time()),**changes}

    def invoke(operation, **changes):
        return fixture(binary,operation,packet(**changes),env=env)

    def queue(fee, predecessor=None):
        result = invoke('--queue-cpfp',cpfp_fee_sat=fee)
        assert result['funding_txid']==parent.txid
        record = read_public_trade_state(journal)['funding_cpfp_attempts'][-1]
        assert record['txid']==result['cpfp_txid'] and int(record['fee_sat'])==fee
        vout = int(record['change_vout'])
        script,amount = parent.outputs[vout]
        child = IndexedTransaction(record['txid'],record['raw_hex'],((script,amount-fee),),((parent.txid,vout),))
        assert child.txid not in chain.transactions
        chain.transactions[child.txid] = child
        if predecessor is not None:
            chain.replacements[child.txid] = predecessor.txid
        return child,{'approved_txid':child.txid,'approved_wtxid':wire_hash(child.raw)}

    original,approval = queue(3000)
    assert chain.pending_txids==[parent.txid]
    malformed = None
    if args.malformed_observation:
        original_state = read_public_trade_state(journal)
        assert not any(original_state['watch_reorg_pending'].values())
        isolated = {'journal_path':str(root/f'{leg}-malformed.sqlite'),
                    'checkpoint_path':str(root/f'{leg}-malformed-checkpoint.sqlite')}
        copy_journal(journal,isolated['journal_path'])
        copy_journal(checkpoint,isolated['checkpoint_path'])
        original_bytes = parent.raw
        funding = inspect_funding({'frozen_funding':{'raw_hex':original_bytes}})
        signature = funding['signatures'][0]['signature_hex']
        assert signature.endswith('01')
        parent.raw = original_bytes.replace(signature,signature[:-2]+'02',1)
        assert parent.raw!=original_bytes and inspect_funding({'frozen_funding':{'raw_hex':parent.raw}})['txid']==parent.txid
        try:
            result = subprocess.run([binary,'--public-regtest-fixtures','--dispatch-cpfp'],
                env=env,input=json.dumps(packet(**isolated,**approval)),text=True,capture_output=True,timeout=30)
        finally:
            parent.raw = original_bytes
        assert result.returncode!=0 and 'Error: State' in result.stderr,(result.stdout,result.stderr)
        fault_state = read_public_trade_state(isolated['journal_path'])
        assert fault_state['watch_reorg_pending'][leg] is True and 'electrum_cpfp_dispatches' not in fault_state
        assert chain.pending_txids==[parent.txid] and chain.broadcast_calls==1
        assert read_public_trade_state(journal)==original_state
        malformed = {'same_txid_different_witness_rejected':True,'risk_paused':True}
    denied = invoke('--dispatch-cpfp',approved_txid=original.txid,approved_wtxid='00'*32)
    assert denied['status']=='local_policy_rejected' and chain.broadcast_calls==1,denied
    original_crash = None
    supervised = None
    if args.supervised_broadcast_crash or args.cpfp_writer_race:
        supervised = supervise_submission(args,root,binary,packet(**approval),env,chain,parent,original)
    elif args.original_broadcast_crash:
        original_crash = interrupt_after_acceptance(binary,packet(**approval),env,chain,original)
    else:
        result = invoke('--dispatch-cpfp',**approval)
        assert result['status']=='broadcast_accepted',result
    replacement,approval = queue(4000,predecessor=original)
    capped = invoke('--dispatch-cpfp',cpfp_max_fee_sat=3500,**approval)
    assert capped['status']=='local_policy_rejected' and chain.pending_txids==[parent.txid,original.txid],capped
    assert chain.broadcast_calls==2
    before = invoke('--dispatch-cpfp-loop')
    assert before['statuses']==['local_policy_rejected']*2 and chain.broadcast_calls==2,before
    replacement_crash = None
    if args.replacement_broadcast_crash:
        replacement_crash = interrupt_after_acceptance(binary,packet(**approval),env,chain,replacement)
    else:
        result = invoke('--dispatch-cpfp',**approval)
        assert result['status']=='broadcast_accepted',result
    assert chain.pending_txids==[parent.txid,replacement.txid] and chain.broadcast_calls==3
    loop = invoke('--dispatch-cpfp-loop')
    assert loop['statuses']==['in_mempool']*2 and chain.broadcast_calls==3,loop
    block = chain.confirm(parent.txid,replacement.txid)
    initial_parent = observe_confirmation(chain,parent,block)
    initial_child = observe_confirmation(chain,replacement,block)
    assert original.height is None
    if not args.parent_confirmation_via_cpfp_only:
        assert invoke('--reconcile-funding')['status']=='confirmed'
    confirmed = invoke('--dispatch-cpfp',**approval)
    assert confirmed['status']=='confirmed' and confirmed['parent_confirmation_block']==block['block_hash'],confirmed
    assert confirmed['cpfp_confirmed_blocks']=={replacement.txid:block['block_hash']}
    assert not confirmed['reorg_pending']

    orphan = chain.headers.pop()
    parent.height = replacement.height = None
    alternate_time = int.from_bytes(bytes.fromhex(orphan)[68:72],'little')+1
    chain.append_position(timestamp=alternate_time)
    assert not chain.pending_txids
    paused = invoke('--dispatch-cpfp',**approval)
    assert paused=={**confirmed,'status':'reorg_pending','reorg_pending':True},paused
    funding_status = invoke('--reconcile-funding')
    assert funding_status['status']=='not_found',funding_status
    # Re-admit the original package in the index to model a peer observing its return.
    for row in (parent,replacement):
        row.height = 0
    returned = invoke('--dispatch-cpfp',**approval)
    assert returned==paused and chain.broadcast_calls==3,returned
    moved = chain.confirm(parent.txid,replacement.txid)
    assert moved['block_hash']!=block['block_hash']
    moved_parent = observe_confirmation(chain,parent,moved)
    moved_child = observe_confirmation(chain,replacement,moved)
    assert moved_parent['wtxid']==initial_parent['wtxid'] and moved_child['wtxid']==initial_child['wtxid']
    reconfirmed = invoke('--dispatch-cpfp',**approval)
    assert reconfirmed==paused and chain.broadcast_calls==3,reconfirmed

    wrong = packet(**approval,first_backend=second.connection,second_backend=first.connection)
    result = subprocess.run([binary,'--public-regtest-fixtures','--dispatch-cpfp'],
        input=json.dumps(wrong),env=env,text=True,capture_output=True,timeout=30)
    assert result.returncode!=0 and 'Error: Backend' in result.stderr,(result.stdout,result.stderr)
    final = read_public_trade_state(journal)
    assert [item['txid'] for item in final['funding_cpfp_attempts']]==[original.txid,replacement.txid]
    assert final['funding_cpfp_confirmed_blocks']==confirmed['cpfp_confirmed_blocks']
    assert final['funding_confirmation']['block_hash']==block['block_hash'] and final['watch_reorg_pending'][leg] is True
    return {'chain':chain.chain,'funding':initial_parent,'child':original.txid,'replacement':initial_child,
            'reconfirmed':{'parent':moved_parent,'child':moved_child},
            'broadcast_calls':chain.broadcast_calls,'post_reorg_broadcasts':0,
            'first_crash_exit':original_crash,'replacement_crash_exit':replacement_crash,
            'supervised':supervised,
            'malformed_observation':malformed,'absent_funding':funding_status['status'],'history':reconfirmed,'observe_only_loop':loop['statuses']}


def run(args):
    root = Path(tempfile.mkdtemp(prefix='purity-electrum-cpfp-runtime-'))
    completed = False
    try:
        with ExitStack() as stack:
            now = int(time.time())
            purity = stack.enter_context(ElectrumFixture('purity',root,now,165))
            bitcoin = stack.enter_context(ElectrumFixture('bitcoin',root,now,166))
            first, second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
            vectors = root/'vectors'
            vectors.mkdir()
            env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
                   'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(now-30),
                   'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
            for variable in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS','PURITY_SIGNET_VECTOR_PROFILES'):
                env.pop(variable,None)
            if args.reverse:
                env['PURITY_REGTEST_REVERSE_LEGS'] = '1'
            subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=25)
            for leg,chain in (('first',first),('second',second)):
                owner = run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
                chain.index_coinbase(1,owner['owner_script_pubkey'],5_000_000_000)
            policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                               'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                               'min_refund_headroom_seconds':300},
                      'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
            reports = {}
            if args.leg=='second':
                first_parent,_,_ = publish_guarded_funding(root,first,second,'first',policy,args.funding_helper,env)
            else:
                first_parent,paths = queue_guarded_funding(root,first,second,'first',policy,args.funding_helper,env)
                reports['first'] = exercise_leg(args,root,env,'first',first,second,first_parent,paths)
            if args.leg!='first':
                notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=first_parent.txid,vout=0)
                second_parent,paths = queue_guarded_funding(root,first,second,'second',policy,args.funding_helper,env,first_notice=notice['event'])
                reports['second'] = exercise_leg(args,root,env,'second',first,second,second_parent,paths)
            report = {'status':'passed','source':'electrum',**reports,
                      'parent_confirmation_via_cpfp_only':args.parent_confirmation_via_cpfp_only,
                      'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (first,second)}}
        completed = True
    finally:
        if completed or not args.keep_failure:
            shutil.rmtree(root)
        else:
            print(f'failed fixture retained at {root}',file=sys.stderr)
    args.report.parent.mkdir(parents=True,exist_ok=True)
    with args.report.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps({'status':report['status'],'source':report['source'],'legs':len(reports),
                      'replacement_broadcast_crash':args.replacement_broadcast_crash,
                      'malformed_observation':args.malformed_observation,
                      'parent_confirmation_via_cpfp_only':args.parent_confirmation_via_cpfp_only}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--funding-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper',default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--leg',choices=('first','second'))
    parser.add_argument('--reverse',action='store_true')
    parser.add_argument('--replacement-broadcast-crash',action='store_true')
    parser.add_argument('--malformed-observation',action='store_true')
    parser.add_argument('--parent-confirmation-via-cpfp-only',action='store_true')
    parser.add_argument('--report',type=Path,default=Path('target/cpfp-runtime-report.json'))
    parser.set_defaults(original_broadcast_crash=True,supervised_broadcast_crash=False,cpfp_writer_race=None,keep_failure=False)
    args = parser.parse_args()
    if args.report.exists():
        parser.error('report must be new')
    run(args)


if __name__ == '__main__':
    if sys.argv[1:3]==['--supervised-child','--config'] and len(sys.argv)==4:
        settings = json.loads(Path(sys.argv[3]).read_text())
        binary = settings.pop('fixture_binary')
        settings['observed_at_utc'] = int(time.time())
        with tempfile.TemporaryFile() as request:
            request.write(json.dumps(settings).encode())
            request.seek(0)
            os.dup2(request.fileno(),0)
            os.execv(binary,[binary,'--public-regtest-fixtures','--dispatch-cpfp'])
    else:
        main()
