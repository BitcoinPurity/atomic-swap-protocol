"""Observe peer funding through the native agent and loopback Electrum indexes."""
import argparse
from contextlib import ExitStack
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

from checkpoint_matrix import snapshot
from durable_agent_process import call
from electrum_fixture import (ElectrumFixture, observe_confirmation, publish_guarded_funding,
                              queue_guarded_funding, run_public_fixture)
from funding_dispatch_reorg import replace_tip


def wait_cycle(process, log, predicate, start=0):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        lines = log.read_text().splitlines()
        for index, line in enumerate(lines[start:], start):
            try:
                cycle = json.loads(line)
            except json.JSONDecodeError:
                continue
            if predicate(cycle):
                return index + 1, cycle
        assert process.poll() is None, process.stderr.read()
        time.sleep(.02)
    raise AssertionError('peer observation did not arrive')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--role', choices=['initiator', 'participant'], required=True)
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--crash', action='store_true')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--notice-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--spend-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    if args.crash and args.role != 'initiator':
        parser.error('first peer-confirmation commit crash uses Initiator')
    if args.report.exists():
        parser.error('report must be new')
    with tempfile.TemporaryDirectory(prefix='purity-electrum-peer-funding-') as tmp:
        report = exercise(args,Path(tmp))
    args.report.parent.mkdir(parents=True,exist_ok=True)
    with args.report.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps({key:report[key] for key in ('status','source','role','reverse','crash_exit')}))


def exercise(args, root):
    with ExitStack() as stack:
        now = int(time.time())
        anchor = now-30
        btc = stack.enter_context(ElectrumFixture('bitcoin',root,now,163))
        pur = stack.enter_context(ElectrumFixture('purity',root,now,164))
        first,second = (btc,pur) if args.reverse else (pur,btc)
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        for variable in ('PURITY_REGTEST_BUY_ORDER','PURITY_SIGNET_VECTOR_PROFILES'):
            env.pop(variable,None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=25)
        terms = json.loads((vectors/'events.json').read_text())[2]['event']['payload']['settlement']
        trade = terms['trade_id']
        for leg,chain in (('first',first),('second',second)):
            owner = run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
            chain.index_coinbase(1,owner['owner_script_pubkey'],5_000_000_000)
        policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                           'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                           'min_refund_headroom_seconds':300},
                  'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        funding_first,confirmed_first,initiator = publish_guarded_funding(root,first,second,'first',policy,args.stage_helper,env)
        notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=funding_first.txid,vout=0)
        funding_second,participant = queue_guarded_funding(
            root,first,second,'second',policy,args.stage_helper,env,first_notice=notice['event'])
        notice = run_public_fixture(args.helper,env=env,operation='second_notice',leg='second',txid=funding_second.txid,vout=0)
        registered = subprocess.run([args.notice_helper,'--public-regtest-fixtures','--record-peer-notice'],
            input=json.dumps({**initiator,'notice':notice['event'],'observed_at_utc':int(time.time())}),
            env=env,text=True,capture_output=True,timeout=25)
        assert registered.returncode==0,registered.stderr
        is_initiator = args.role=='initiator'
        paths = initiator if is_initiator else participant
        peer, peer_funding = (second,funding_second) if is_initiator else (first,funding_first)
        packet = {**paths,'verification_at_utc':anchor+1,'refund':False,
                  'first_backend':first.connection,'second_backend':second.connection}

        def observe(operation, **fields):
            return run_public_fixture(args.spend_helper,env=env,**packet,operation=operation,
                                      observed_at_utc=int(time.time()),**fields)

        context = json.loads((vectors/'context.json').read_text())
        for chain,asset in context['assets'].items():
            (root/f'{chain}-asset.json').write_text(json.dumps(asset['asset']))
        key = root/'journal.key'
        key.write_bytes(bytes([42])*32)
        key.chmod(0o600)
        config_path = root/'agent.json'
        config = {'config_version':'1',**paths,'journal_key_path':str(key),
            'base_asset_profile_path':str(root/'purity-asset.json'),'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
            'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':100,
            'bitcoin':btc.connection,'purity':pur.connection}
        config_path.write_text(json.dumps(config))
        expected = lambda status: [{'trade_id':trade,'status':status}]
        initial = call(args.agent,config_path)
        assert initial['peer_fundings']==expected('not_found' if is_initiator else 'confirmed'),initial
        assert initial['safety_paused_trades']==0
        assert second.query('blockchain.transaction.broadcast',funding_second.raw)==funding_second.txid
        mempool = call(args.agent,config_path)
        assert mempool['peer_fundings']==expected('in_mempool' if is_initiator else 'confirmed'),mempool
        assert mempool['safety_paused_trades']==0
        confirmed_second = observe_confirmation(second,funding_second,second.confirm(funding_second.txid))
        first_inclusion = confirmed_second if is_initiator else confirmed_first
        crash_exit = None
        if args.crash:
            result = subprocess.run([args.spend_helper,'--public-regtest-fixtures'],env=env,text=True,capture_output=True,
                input=json.dumps({**packet,'observed_at_utc':int(time.time()),'operation':'poll_peer_fundings',
                                  'crash_after_state_commit_count':1}),timeout=30)
            assert result.returncode==82,(result.stdout,result.stderr)
            crash_exit = result.returncode
            interrupted = snapshot(paths['journal_path'],paths['checkpoint_path'])
            assert interrupted['pending'][1]==interrupted['actual_digest']
        confirmed = call(args.agent,config_path)
        assert confirmed['peer_fundings']==expected('confirmed') and confirmed['safety_paused_trades']==0,confirmed
        field = 'second_confirmation' if is_initiator else 'first_confirmation'
        before = observe('inspect_peer_funding')
        assert before[field]['txid']==peer_funding.txid and before[field]['block_hash']==first_inclusion['block_hash'],before
        opened = snapshot(paths['journal_path'],paths['checkpoint_path'])
        assert opened['pending'] is None and opened['actual_digest']==opened['current_digest']

        peer_tip_key = ('second' if is_initiator else 'first')+'_tip_height'

        def watch_at(cycle, height):
            return any(entry['trade_id']==trade and entry['watch']['status']=='observed' and
                       entry['watch'][peer_tip_key]==height for entry in cycle['watches'])

        log = root/'continuous.log'
        with log.open('w') as output, subprocess.Popen([args.agent,'--config',str(config_path)],
                                                      stdout=output,stderr=subprocess.PIPE,text=True) as process:
            try:
                offset,live = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('confirmed'))
                offset,repeated = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('confirmed'),offset)
                peer.available = False
                offset,outage = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('backend_unavailable'),offset)
                assert outage['safety_paused_trades']==1,outage
                peer.available = True
                offset,resumed = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('reorg_pending'),offset)
                assert resumed['safety_paused_trades']==1,resumed
                replace_tip(peer,peer_funding)
                peer.append_position()
                orphan_tip = len(peer.headers)-1
                offset,reorg = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('reorg_pending') and
                                          watch_at(c,orphan_tip),offset)
                assert reorg['safety_paused_trades']==1
                peer_funding.height = 0
                moved = observe_confirmation(peer,peer_funding,peer.confirm(peer_funding.txid))
                assert moved['block_hash']!=first_inclusion['block_hash'] and moved['wtxid']==first_inclusion['wtxid']
                _,reconfirmed = wait_cycle(process,log,lambda c:c['peer_fundings']==expected('reorg_pending') and
                                           watch_at(c,moved['height']),offset)
                assert reconfirmed['safety_paused_trades']==1
            finally:
                peer.available = True
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=15)

        after = observe('inspect_peer_funding')
        assert after[field]==before[field] and any(after['watch_reorg_pending'].values()),after
        restarted = call(args.agent,config_path)
        assert restarted['peer_fundings']==expected('reorg_pending') and restarted['safety_paused_trades']==1,restarted
        guards = observe('check_peer_funding_guards',recovery_path=str(root/'restored.sqlite'),
                         recovery_checkpoint_path=str(root/'restored-checkpoint.sqlite'))
        assert guards['rejected_mutations']==3 and guards['unchanged'] and guards['recovery_only'] and guards['outbox_empty'],guards
        for cycle in (initial,mempool,confirmed,live,repeated,outage,resumed,reorg,reconfirmed,restarted):
            assert cycle['funds_authorized'] is False and cycle['funding_dispatch_configured'] is False
            assert all(not cycle[field] for field in [
                'refund_preparations','cancel_preparations','funding_preparations','first_redeem_preparations',
                'second_redeem_preparations','maker_inventory','maker_cancel_inventory','maker_unreleased_inventory'])
        assert first.broadcast_calls==second.broadcast_calls==1
        return {'status':'passed','source':'electrum','role':args.role,'reverse':args.reverse,'crash_exit':crash_exit,
                'peer_txid':peer_funding.txid,'original_block':first_inclusion['block_hash'],'reconfirmed_block':moved['block_hash'],
                'current_peer_inclusion':{**moved,'confirmations':1},'initial':initial,'mempool':mempool,'confirmed':confirmed,
                'before':before,'live':live,'repeated':repeated,'outage':outage,'resumed':resumed,
                'reorg':reorg,'reconfirmed':reconfirmed,'after':after,'restarted':restarted,'guards':guards,
                'agent_broadcast_calls':0,'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (btc,pur)}}


if __name__ == '__main__': main()
