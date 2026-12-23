"""Exercise guarded redeem recovery with two loopback Electrum indexes."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

from checkpoint_matrix import read_public_trade_state, snapshot
from electrum_fixture import (ElectrumFixture, GENESIS, IndexedTransaction, observe_confirmation,
                              publish_guarded_funding, run_fixture_callback, run_public_fixture, wire_hash)
from guarded_two_leg import assert_checkpoint_refusals, copy_journal, verify_funding_resolution
from watch_poll import fixture as watch_fixture, poll


def reveal_policy(terms):
    risk = terms['risk']
    reveal = {'latest_reveal':int(terms['deadlines']['latest_reveal_utc']),
              'max_clock_uncertainty':int(risk['clock_uncertainty_seconds'])}
    seconds = ('mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin')
    for leg in ('first','second'):
        chain = next(row for row in risk['chains'] if row['chain_profile']==terms[leg]['chain_profile'])
        reveal[leg] = {field:int(chain[field+'_seconds']) for field in seconds}
        reveal[leg].update(min_confirmations=int(chain['min_confirmations']),
                           min_chainwork_delta=int(chain['min_chainwork_delta']),max_age=30,
                           require_mempool=chain['required_observation']=='mempool',
                           require_replacement=chain['require_replacement'])
    return {'reveal':reveal,'max_first_amount':int(terms['first']['amount']),
            'max_second_amount':int(terms['second']['amount']),'max_redeem_fee_sat':1000,
            'first_fee_budget_sat':1000,'second_fee_budget_sat':1000}


def index_redeem(chain, terms, funding, txid, raw, fee, *, replaces=None):
    candidate = IndexedTransaction(txid,raw,((terms['payout_script'],int(terms['amount'])-fee),),((funding.txid,0),))
    assert txid not in chain.transactions
    chain.transactions[txid] = candidate
    if replaces is not None:
        chain.replacements[txid] = replaces
    return {'approved_txid':txid,'approved_wtxid':wire_hash(raw)}


def checked(result):
    assert result.returncode==0,(result.stdout,result.stderr)
    return json.loads(result.stdout.splitlines()[-1])


def exercise(args, root):
    now = int(time.time())
    anchor = now-30
    first_reconcile = getattr(args,'first_redeem_reconcile',None)
    with ExitStack() as stack:
        purity = stack.enter_context(ElectrumFixture('purity',root,now,161))
        bitcoin = stack.enter_context(ElectrumFixture('bitcoin',root,now,162))
        first,second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(anchor),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        for variable in ('PURITY_REGTEST_BUY_ORDER','PURITY_SIGNET_VECTOR_PROFILES',
                         'PURITY_REGTEST_EXTENDED_SETTLEMENT_WINDOW'):
            env.pop(variable,None)
        if getattr(args, 'refund_competition', None) or getattr(args, 'late_first_redeem', None):
            env.update(PURITY_REGTEST_EXTENDED_SETTLEMENT_WINDOW='1', PURITY_REGTEST_ORDER_TTL_SECONDS='900')
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=25)
        terms = json.loads((vectors/'events.json').read_text())[2]['event']['payload']['settlement']
        for leg,chain in (('first',first),('second',second)):
            owner = run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
            chain.index_coinbase(1,owner['owner_script_pubkey'],5_000_000_000)
        if first_reconcile:
            verify_funding_resolution(args.spend_helper,env,(first,second),anchor)
        policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                           'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                           'min_refund_headroom_seconds':300},
                  'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        funding_first,first_position,initiator = publish_guarded_funding(root,first,second,'first',policy,args.stage_helper,env)
        notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=funding_first.txid,vout=0)
        funding_second,second_position,participant = publish_guarded_funding(
            root,first,second,'second',policy,args.stage_helper,env,first_notice=notice['event'])
        if first_reconcile:
            verify_funding_resolution(args.spend_helper,env,(first,second),anchor,
                                      {'first':funding_first.txid,'second':funding_second.txid})
        notice = run_public_fixture(args.helper,env=env,operation='second_notice',leg='second',txid=funding_second.txid,vout=0)
        recorded = subprocess.run([args.notice_helper,'--public-regtest-fixtures','--record-peer-notice'],
            input=json.dumps({**initiator,'notice':notice['event'],'observed_at_utc':int(time.time())}),
            env=env,text=True,capture_output=True,timeout=25)
        checked(recorded)
        current = int(time.time())
        for chain in (first,second):
            for _ in range(11):
                chain.append_position(timestamp=current)

        for paths in (initiator,participant):
            revision = watch_fixture(args.watch_helper,env=env,operation='inspect',**paths)['journal_revision']
            for leg,chain in (('first',first),('second',second)):
                watch = poll(args.watch_helper,paths['journal_path'],chain,wire_hash(GENESIS),leg,
                             revision,checkpoint_path=paths['checkpoint_path'],env=env)
                assert watch['caught_up'] and not watch['reorg_pending'],watch
                revision = watch['journal_revision']
            hits = read_public_trade_state(paths['journal_path'])['watch_hits']
            for leg,position in (('first',first_position),('second',second_position)):
                assert {'leg':leg,'outpoint':position['txid']+':0','block_hash':position['block_hash'],
                        'height':str(position['height']),'value_sat':terms[leg]['amount']} in hits,hits

        source = {'first_backend':first.connection,'second_backend':second.connection,
                  'verification_at_utc':anchor+1,'refund':False}

        helper = [args.spend_helper,'--public-regtest-fixtures']

        def packet(operation, fields, **changes):
            return json.dumps({**source,'operation':operation,'observed_at_utc':int(time.time()),**fields,**changes})

        def invoke(operation, fields, **changes):
            return subprocess.run(helper,input=packet(operation,fields,**changes),
                                  env=env,text=True,capture_output=True,timeout=30)

        candidate = {**initiator,'leg':'second','funding_txid':funding_second.txid,'vout':0,
                     'first_output':{'funding_txid':funding_first.txid,'vout':0}}
        if getattr(args,'initiator_signer_boundary',False):
            from second_redeem_signer_boundary import exercise
            return exercise(args,root,first,second,funding_second,second_position,terms,candidate,source,env,invoke)
        stale_first = root/'before-exposure.sqlite'
        copy_journal(initiator['journal_path'],stale_first)
        crashed = invoke('crash_after_exposure',candidate)
        assert crashed.returncode==83,(crashed.stdout,crashed.stderr)
        exposed = read_public_trade_state(initiator['journal_path'])
        assert exposed['secret_exposure_possible'] is True and 'queued_second_redeem' not in exposed
        assert not second.pending_txids and second.broadcast_calls==1

        queued = checked(invoke('reveal',candidate))
        assert queued['queued_second_redeem'] is True and queued['exposure_journal_revision'] is not None
        assert queued['txid']==exposed['exposure_record']['redeem_txid']
        approval = index_redeem(second,terms['second'],funding_second,queued['txid'],queued['raw'],500)
        second_dispatch = {**candidate,**approval,'reveal_policy':reveal_policy(terms)}
        assert_checkpoint_refusals(lambda packet:invoke('dispatch_second_redeem',packet),second_dispatch,stale_first)
        denied = checked(invoke('dispatch_second_redeem',second_dispatch,approved_wtxid='00'*32))
        assert denied['status']=='rejected' and denied['approval_reviews']==1,denied
        assert not second.pending_txids and second.broadcast_calls==1
        if args.broadcast_crash:
            with second.hold_broadcast(queued['txid'],'accepted_response') as held, subprocess.Popen(
                helper,env=env,text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            ) as sender:
                try:
                    sender.stdin.write(packet('dispatch_second_redeem',second_dispatch))
                    sender.stdin.close()
                    assert held.reached.wait(20) and sender.poll() is None
                    assert second.pending_txids==[queued['txid']] and second.broadcast_calls==2
                    at_send = read_public_trade_state(initiator['journal_path'])
                    attempt = at_send['electrum_second_redeem_dispatch']
                    assert (attempt['txid'],attempt['wtxid'],attempt['state'])==(
                        approval['approved_txid'],approval['approved_wtxid'],'unknown')
                    assert at_send['queued_second_redeem']['raw_hex']==queued['raw']
                    durable = snapshot(initiator['journal_path'],initiator['checkpoint_path'])
                    assert durable['pending'] is None and durable['actual_digest']==durable['current_digest']
                    assert any(row['id']=='second-redeem:'+queued['txid'] and row['sent']==0 for row in durable['outbox'])
                    sender.kill()
                    assert sender.wait(10)==-signal.SIGKILL
                finally:
                    if sender.poll() is None:
                        sender.kill()
                        sender.wait(10)
            recovered = checked(invoke('dispatch_second_redeem',second_dispatch))
            assert recovered['status']=='in_mempool' and recovered['approval_reviews']==0,recovered
            assert read_public_trade_state(initiator['journal_path'])['electrum_second_redeem_dispatch']==attempt
        else:
            sent = checked(invoke('dispatch_second_redeem',second_dispatch))
            assert sent['status']=='broadcast_accepted' and sent['approval_reviews']==1,sent
        assert second.pending_txids==[queued['txid']] and second.broadcast_calls==2
        participant_agent = {**participant,'first_txid':funding_first.txid,'first_vout':0,
                             'second_txid':funding_second.txid,'second_vout':0,'interval_ms':1,'max_cycles':2}
        if getattr(args,'signer_boundary',False) or getattr(args,'post_sign_reorg',False):
            stopped = invoke('run_participant_agent',participant_agent,crash_after_secret=True)
            assert stopped.returncode==87 and json.loads(stopped.stdout.splitlines()[-1])['status']=='secret_recorded',stopped.stderr
            if getattr(args,'post_sign_reorg',False):
                before=read_public_trade_state(participant['journal_path'])
                broadcasts=first.broadcast_calls
                quote={'target_blocks':2,'max_fee_sat':1000,'min_net_amount_sat':546,'max_quote_age_seconds':30}
                request=json.loads(packet('advance_first_redeem_with_quote',participant,leg='first',
                    funding_txid=funding_first.txid,vout=0,backend=first.connection,quote_policy=quote,reorg_on_sign=True))
                markers=('signer_reorg_marker','signer_reorg_release')
                advanced=run_fixture_callback(args.spend_helper,root,request,first.append_position,env=env,fields=markers)
                assert advanced['error']=='Binding(Risk)' and advanced['signer_wait_released'],advanced
                assert not advanced['own_risk_paused'] and advanced['first_redeem_candidates']==0,advanced
                assert read_public_trade_state(participant['journal_path'])==before

                def reorg():
                    height=funding_first.height
                    tip=len(first.headers)
                    del first.headers[height:]
                    first.marker+=1
                    while len(first.headers)<tip:
                        first.append_position(timestamp=int(time.time()))
                    assert wire_hash(first.headers[height])!=first_position['block_hash']

                rejected=run_fixture_callback(args.spend_helper,root,request,reorg,env=env,fields=markers)
                assert rejected['error']=='Binding(Risk)' and rejected['signer_wait_released'],rejected
                assert rejected['own_risk_paused'] and rejected['first_redeem_candidates']==0,rejected
                final=read_public_trade_state(participant['journal_path'])
                assert final['observed_secret']==before['observed_secret'] and final['watch_reorg_pending']['first'] is True
                assert final['watch_reorg_pending']['second'] is before['watch_reorg_pending']['second']
                replay=run_public_fixture(args.spend_helper,env=env,**{**request,'panic_on_signer':True,'reorg_on_sign':False})
                assert replay['error']=='State' and replay['signer_calls']==0 and replay['own_risk_paused'],replay
                assert first.broadcast_calls==broadcasts and not first.pending_txids
                return {'status':'passed','source':'electrum_fixture','scope':'participant-redeem-signature-reorg-v1',
                        'first_chain':first.chain,'original_funding':first_position,'tip_advanced':advanced,
                        'reorg_rejected':rejected,'restarted':replay,'broadcast_calls':0}
            from first_redeem_signer_boundary import exercise
            return exercise(args,root,first,second,funding_first,first_position,second.transactions[queued['txid']],
                            terms,participant,source,env,invoke)
        redeem_second = observe_confirmation(second,second.transactions[queued['txid']],second.confirm(queued['txid']))
        confirmation = checked(invoke('reconcile_second_redeem',candidate))
        assert confirmation['status']=='confirmed' and confirmation['historical_block_hash']==redeem_second['block_hash']

        stale_second = root/'before-observation.sqlite'
        copy_journal(participant['journal_path'],stale_second)
        stopped = invoke('run_participant_agent',participant_agent,crash_after_secret=True)
        assert stopped.returncode==87 and json.loads(stopped.stdout.splitlines()[-1])['status']=='secret_recorded',stopped.stderr
        observed = read_public_trade_state(participant['journal_path'])
        assert observed['observed_secret']['spending_txid']==queued['txid']
        assert observed['observed_secret']['secret_hex']=='07'*32 and observed['observed_secret']['location']=='confirmed'
        assert 'queued_first_redeem' not in observed
        stopped = invoke('run_participant_agent',participant_agent,crash_after_queue=True)
        assert stopped.returncode==88,(stopped.stdout,stopped.stderr)
        event = json.loads(stopped.stdout.splitlines()[-1])
        assert event['status']=='queued'
        participant_state = read_public_trade_state(participant['journal_path'])
        original = participant_state['queued_first_redeem']
        assert original['txid']==event['txid'] and participant_state['observed_secret']==observed['observed_secret']
        assert_checkpoint_refusals(lambda packet:invoke('run_participant_agent',packet),participant_agent,stale_second)
        assert not first.pending_txids and first.broadcast_calls==1
        watch_only = checked(invoke('run_participant_agent',participant_agent,max_cycles=1))
        assert watch_only['status']=={'redeem':'not_found'} and not first.pending_txids,watch_only
        approval = index_redeem(first,terms['first'],funding_first,original['txid'],original['raw_hex'],500)
        if getattr(args,'first_redeem_writer_race',None):
            from durable_agent_process import call
            from durable_funding_dispatch import supervise_electrum_dispatch
            trade=terms['trade_id']
            key=root/'participant-agent.key'
            key.touch(mode=0o600)
            key.write_bytes(bytes([42])*32)
            assets={}
            for chain,row in json.loads((vectors/'context.json').read_text())['assets'].items():
                path=root/f'{chain}-asset.json'
                path.write_text(json.dumps(row['asset']))
                assets[chain]=str(path)
            config={'config_version':'1',**participant,'journal_key_path':str(key),
                    'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
                    'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000,
                    **{chain.chain:chain.connection for chain in (first,second)},
                    'first_redeem_dispatch':[{'trade_id':trade,'txid':approval['approved_txid'],
                                              'wtxid':approval['approved_wtxid'],'max_fee_sat':500}]}
            config_path=root/'participant-agent.json'
            config_path.touch(mode=0o600)
            config_path.write_text(json.dumps(config))
            transaction=first.transactions[original['txid']]
            quotes=first.quote_calls
            position,supervised,race=supervise_electrum_dispatch(args,root,config,config_path,first,transaction,trade,
                race=args.first_redeem_writer_race,live=args.first_redeem_live_writer,
                dispatch_field='first_redeem_dispatches',unknown_status='unknown')
            if position is None:
                assert transaction.height is None
                transaction.height=0
                position=observe_confirmation(first,transaction,first.confirm(transaction.txid))
                recovered=call(args.agent,config_path)
                assert recovered['first_redeem_dispatches']==[{'trade_id':trade,'status':'confirmed'}],recovered
            final=read_public_trade_state(participant['journal_path'])
            assert final['observed_secret']==observed['observed_secret'] and final['queued_first_redeem']==original
            assert final['first_redeem_confirmation']['block_hash']==position['block_hash']
            assert first.quote_calls==quotes and first.broadcast_calls==2
            public_race={field:({name:item for name,item in value.items() if name!='sealed_rows'}
                                if field.endswith('_disk') else value) for field,value in race.items()}
            return {'status':'passed','source':'electrum_fixture','scope':'participant-first-redeem-electrum-writer-v1',
                    'first_chain':first.chain,'redeem':position,'secret_source':redeem_second,
                    'supervised':supervised,'writer_race':public_race}
        first_dispatch = {'participant_journal_path':participant['journal_path'],
                          'checkpoint_path':participant['checkpoint_path'],**approval}
        if getattr(args,'refund_competition',None) is not None:
            from native_refund_competition import exercise_electrum
            return exercise_electrum(args,env,terms,first,funding_first,first_position,redeem_second,original,first_dispatch)
        if getattr(args,'late_first_redeem',None) is not None:
            from native_late_redeem import exercise_electrum
            return exercise_electrum(args,env,terms,first,funding_first,first_position,redeem_second,original,first_dispatch)
        denied = checked(invoke('dispatch_first_redeem',first_dispatch,approved_wtxid='00'*32))
        assert denied['status']=='rejected' and not first.pending_txids and first.broadcast_calls==1,denied
        if first_reconcile:
            crashed = invoke('dispatch_first_redeem_crash_after_broadcast',first_dispatch)
            assert crashed.returncode==85 and not crashed.stdout, (crashed.stdout,crashed.stderr)
            assert first.pending_txids==[original['txid']] and first.broadcast_calls==2
            recovery_sources = {'base_backend':second.connection,'quote_backend':first.connection}
            resumed = checked(invoke(first_reconcile,first_dispatch,**recovery_sources))
            assert resumed['status']=='in_mempool' and first.broadcast_calls==2, resumed
            redeem_first = observe_confirmation(first,first.transactions[original['txid']],first.confirm(original['txid']))
            confirmed = checked(invoke(first_reconcile,first_dispatch,**recovery_sources))
            assert confirmed['status']=='confirmed' and confirmed['historical_block_hash']==redeem_first['block_hash'], confirmed
            final = read_public_trade_state(participant['journal_path'])
            assert final['queued_first_redeem']==original and final['observed_secret']==observed['observed_secret']
            assert first.broadcast_calls==second.broadcast_calls==2
            return {'status':'passed','source':'electrum','chains':{'first':first.chain,'second':second.chain},
                    'funding':{'first':first_position,'second':second_position},
                    'redeem':{'first':redeem_first,'second':redeem_second},
                    'crash_exit_codes':[83,87,88]+([-signal.SIGKILL] if args.broadcast_crash else [])+[85],
                    'first_redeem_reconciliation':first_reconcile,
                    'correct_backends_accepted':True,'wrong_backend_rejected':True,
                    'broadcast_calls':{first.chain:first.broadcast_calls,second.chain:second.broadcast_calls}}
        sent = checked(invoke('dispatch_first_redeem',first_dispatch))
        assert sent['status']=='broadcast_accepted' and first.pending_txids==[original['txid']],sent

        replace = {**participant_agent,'replacement_fee_sat':900,'max_fee_sat':950,'min_fee_increment_sat':300}
        queued_replacement = checked(invoke('queue_first_redeem_replacement',replace))
        assert queued_replacement['original_txid']==original['txid'] and queued_replacement['txid']!=original['txid']
        assert queued_replacement['original_retained'] and queued_replacement['outbox_retained']
        replacement = read_public_trade_state(participant['journal_path'])['first_redeem_replacements'][-1]
        approval = index_redeem(first,terms['first'],funding_first,replacement['txid'],replacement['raw_hex'],900,
                                replaces=original['txid'])
        replacement_dispatch = {**replace,**approval}
        assert_checkpoint_refusals(lambda packet:invoke('dispatch_first_redeem_replacement',packet),
                                   replacement_dispatch,stale_second)
        denied = checked(invoke('dispatch_first_redeem_replacement',replacement_dispatch,approved_wtxid='00'*32))
        assert denied['status']=='rejected' and first.pending_txids==[original['txid']] and first.broadcast_calls==2,denied
        sent = checked(invoke('dispatch_first_redeem_replacement',replacement_dispatch))
        assert sent['status']=='broadcast_accepted' and first.pending_txids==[replacement['txid']],sent
        redeem_first = observe_confirmation(first,first.transactions[replacement['txid']],first.confirm(replacement['txid']))
        confirmation = checked(invoke('dispatch_first_redeem_replacement',replacement_dispatch))
        assert confirmation['status']=='confirmed' and confirmation['confirmed_blocks']=={
            replacement['txid']:redeem_first['block_hash']}
        final = read_public_trade_state(participant['journal_path'])
        assert final['queued_first_redeem']==original and final['observed_secret']==observed['observed_secret']
        for paths in (initiator,participant):
            checkpoint = snapshot(paths['journal_path'],paths['checkpoint_path'])
            assert checkpoint['pending'] is None and checkpoint['actual_digest']==checkpoint['current_digest']
        assert (first.broadcast_calls,second.broadcast_calls)==(3,2)
        return {'status':'passed','source':'electrum','chains':{'first':first.chain,'second':second.chain},
                'funding':{'first':first_position,'second':second_position},
                'redeem':{'first':redeem_first,'second':redeem_second},'replaced_first_redeem':original['txid'],
                'crash_exit_codes':[83,87,88]+([-signal.SIGKILL] if args.broadcast_crash else []),
                'checkpoint_refusals':6,'witness_approval_refusals':3,
                'broadcast_calls':{first.chain:first.broadcast_calls,second.chain:second.broadcast_calls},
                'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (first,second)}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--notice-helper',default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--watch-helper',default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--spend-helper',default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--reverse',action='store_true')
    parser.add_argument('--broadcast-crash',action='store_true')
    parser.add_argument('--report',type=Path,default=Path('target/guarded-secret-reveal-report.json'))
    args = parser.parse_args()
    if args.report.exists():
        parser.error('report must be new')
    with tempfile.TemporaryDirectory(prefix='purity-electrum-guarded-reveal-') as temp:
        report = exercise(args,Path(temp))
    args.report.parent.mkdir(parents=True,exist_ok=True)
    with args.report.open('x') as file:
        json.dump(report,file,indent=2)
        file.write('\n')
    print(json.dumps({'status':report['status'],'source':report['source'],'chains':report['chains'],
                      'crash_exit_codes':report['crash_exit_codes'],'checkpoint_refusals':report['checkpoint_refusals'],
                      'witness_approval_refusals':report['witness_approval_refusals']}))


if __name__ == '__main__':
    main()
