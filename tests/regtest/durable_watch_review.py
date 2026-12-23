"""Review one durable watch pause using two isolated Electrum indexes."""
import argparse
from contextlib import ExitStack
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

from cpfp_runtime import fixture
from durable_agent_process import call
from electrum_fixture import ElectrumFixture, publish_guarded_funding, run_public_fixture
from relay_transport import Relay


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--scope',choices=['unfunded','first_funded','both_funded_initiator','both_funded_participant','peer_first_funded_participant'],required=True)
    for flag in ['reverse','buy','crash','reorg','approval-outage','approval-writer','approval-reorg']: parser.add_argument('--'+flag,action='store_true')
    parser.add_argument('--local-funding-notice',action='store_true')
    parser.add_argument('--agent',default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--funding-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--spend-helper',default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--report',required=True)
    args=parser.parse_args()
    if args.local_funding_notice and args.scope not in ['first_funded','both_funded_initiator','both_funded_participant']: parser.error('--local-funding-notice requires a scope with own frozen funding')
    if sum([args.crash,args.reorg,args.approval_outage,args.approval_writer,args.approval_reorg])>1: parser.error('faults run separately')
    report_path=Path(args.report)
    if report_path.exists(): parser.error('report must be new')
    with tempfile.TemporaryDirectory(prefix='purity-electrum-watch-review-') as tmp, ExitStack() as services:
        root=Path(tmp)
        now=int(time.time())
        btc=services.enter_context(ElectrumFixture('bitcoin',root,now,183))
        pur=services.enter_context(ElectrumFixture('purity',root,now,184))
        first_chain,second_chain=(btc,pur) if args.reverse!=args.buy else (pur,btc)
        relays=[];notice_evidence=None
        try:
            anchor=now-10
            vectors=root/'vectors';vectors.mkdir()
            env={**os.environ,'PURITY_REGTEST_ANCHOR_UTC':str(anchor),'PURITY_VECTOR_OUTPUT_DIR':str(vectors),
                'PURITY_REGTEST_PROFILE_DIR':str(root),'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),
                'PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse)),'PURITY_REGTEST_BUY_ORDER':str(int(args.buy)),
                'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
            env.pop('PURITY_SIGNET_VECTOR_PROFILES',None)
            subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=30)
            events=json.loads((vectors/'events.json').read_text());terms=events[2]['event']['payload']['settlement'];trade=terms['trade_id']
            for leg,chain in (('first',first_chain),('second',second_chain)):
                owner=run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
                chain.index_coinbase(1,owner['owner_script_pubkey'],5_000_000_000)
            funding_policy={'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,'min_refund_headroom_seconds':300},
                'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
            first_txid=second_txid='00'*32
            paths={'journal_path':str(root/'journal.sqlite'),'checkpoint_path':str(root/'checkpoint.sqlite')}
            if args.scope!='unfunded':
                first,_,paths=publish_guarded_funding(root,first_chain,second_chain,'first',funding_policy,args.funding_helper,env)
                first_txid=first.txid
                notice=run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=first_txid,vout=0)['event']
                if args.scope.startswith('both_'):
                    second,_,participant=publish_guarded_funding(root,first_chain,second_chain,'second',funding_policy,
                        args.funding_helper,env,first_notice=notice)
                    second_txid=second.txid
                    peer=run_public_fixture(args.helper,env=env,operation='second_notice',leg='second',txid=second_txid,vout=0)['event']
                    fixture(args.stage_helper,'--record-peer-notice',
                            {**paths,'notice':peer,'observed_at_utc':int(time.time())},env=env)
                    if args.scope=='both_funded_participant':
                        paths=participant
                elif args.scope=='peer_first_funded_participant':
                    paths={'journal_path':str(root/'second-stage.sqlite'),'checkpoint_path':str(root/'second-checkpoint.sqlite')}
            packet={**paths,'verification_at_utc':anchor+1,'observed_at_utc':int(time.time()),'refund':False,
                'first_outpoint':f'{first_txid}:0','second_outpoint':f'{second_txid}:0',
                'first_backend':first_chain.connection,'second_backend':second_chain.connection}

            def spend(request):
                return run_public_fixture(args.spend_helper,env=env,**request)

            if args.scope=='unfunded': spend({**packet,'operation':'seed_maker_unreleased'})
            if args.scope=='peer_first_funded_participant':
                spend({**packet,'operation':'seed_participant_ready'})
                spend({**packet,'operation':'record_peer_first_notice','notice':notice})
            context=json.loads((vectors/'context.json').read_text())
            for chain,asset in context['assets'].items(): (root/f'{chain}-asset.json').write_text(json.dumps(asset['asset']))
            key=root/'journal.key';key.write_bytes(bytes([42])*32);key.chmod(0o600)
            config_path=root/'agent.json'
            config={'config_version':'1',**paths,'journal_key_path':str(key),
                'base_asset_profile_path':str(root/'purity-asset.json'),'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
                'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':100,
                **{service.chain:service.connection for service in (btc,pur)}}
            config_path.write_text(json.dumps(config))
            if args.reorg or args.approval_reorg: second_chain.append_position()
            initial=call(args.agent,config_path)
            assert initial['watch_reviews']==[] and initial['safety_paused_trades']==0,initial
            assert initial['watch_review_contexts']==[],initial
            if args.scope.startswith('both_') or args.scope=='peer_first_funded_participant':
                assert initial['peer_fundings']==[{'trade_id':trade,'status':'confirmed'}],initial
            if args.local_funding_notice:
                local=events[7 if args.scope=='both_funded_participant' else 6]['event']['author_pubkey']
                scalar=1 if local==events[0]['event']['author_pubkey'] else 2
                prepared=spend({**packet,'operation':'prepare_local_funding_notice','identity_scalar':scalar})
                assert prepared['pending'] and prepared['event']['author_pubkey']==local,prepared
                relays=[Relay(root/f'notice-relay-{index}.log') for index in range(2)]
                for relay in relays: relay.start()
                identity=root/'identity.key';identity.write_bytes(bytes(31)+bytes([scalar]));identity.chmod(0o600)
                config['relay_outbox']=[{'trade_id':trade,'relay_urls':[relay.url for relay in relays],'identity_key_path':str(identity)}]
                config_path.write_text(json.dumps(config))
                peer_contact=events[1 if scalar==1 else 0]['event']['payload']['contact']
                notice_evidence={'prepared':prepared,'identity_scalar':scalar}
            if args.reorg: second_chain.headers.pop()
            else: second_chain.available=False
            fault=spend({**packet,'operation':'poll_watch_only'})
            assert any(fault['watch_reorg_pending'].values()),fault
            if not args.reorg: second_chain.available=True
            default=call(args.agent,config_path)
            assert default['watch_reviews']==[] and default['safety_paused_trades']==1,default
            if args.local_funding_notice:
                assert default['relay_outbox'][0]['status']=={'message_type':'FUNDING_NOTICE','status':'risk_paused','attempts':0,'accepted_relays':0},default
                preserved=spend({**packet,'operation':'inspect_local_funding_notice','identity_scalar':scalar})
                assert preserved['event']==prepared['event'] and preserved['pending'],preserved
                assert all(not relay.fetch_private(peer_contact) for relay in relays)
                notice_evidence['paused']=preserved
            current=spend({**packet,'operation':'inspect_watch_review'})
            assert current['context'] and current['review_count']==0,current
            assert default['watch_review_contexts']==[current['context']],default
            assert not any((current['settlement_observation_fault'] or {}).values()),current
            diagnostic=default['watch_review_contexts'][0]
            policy={'scope':args.scope,'expected_review_count':diagnostic['review_count'],'pause_context':diagnostic['pause_context'],
                'utc_reserve_seconds':0 if args.scope=='unfunded' else 30}
            config['watch_review']={'trades':[{'trade_id':trade,'policy':{**policy,'pause_context':'00'*32}}]};config_path.write_text(json.dumps(config))
            stale=call(args.agent,config_path)
            if args.local_funding_notice: assert stale['relay_outbox'][0]['status']['status']=='risk_paused' and stale['relay_outbox'][0]['status']['attempts']==0,stale
            assert stale['watch_reviews']==[{'trade_id':trade,'status':'review_rejected'}] and stale['safety_paused_trades']==1,stale
            denied=spend({**packet,'operation':'review_watch','policy':policy,'approve':False})
            assert denied['statuses']==['not_approved'] and denied['review_count']==0 and any(denied['watch_reorg_pending'].values()),denied
            config['watch_review']={'trades':[{'trade_id':trade,'policy':policy}]};config_path.write_text(json.dumps(config))
            raced,crash_exit=None,None
            if args.approval_outage or args.approval_writer or args.approval_reorg:
                marker,release=root/'approval-marker',root/'approval-release'
                with subprocess.Popen([args.spend_helper,'--public-regtest-fixtures'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env) as process:
                    process.stdin.write(json.dumps({**packet,'operation':'review_watch','policy':policy,'approve':True,'approval_marker':str(marker),'approval_release':str(release)}));process.stdin.close();process.stdin=None
                    deadline=time.monotonic()+60
                    while not marker.exists() and process.poll() is None:
                        assert time.monotonic()<deadline;time.sleep(.01)
                    assert marker.exists()
                    if args.approval_outage: second_chain.available=False
                    elif args.approval_reorg: second_chain.headers.pop()
                    else:
                        config_path.write_text(json.dumps({**config,'watch_review':None}));takeover=call(args.agent,config_path)
                        assert takeover['watch_reviews']==[] and takeover['safety_paused_trades']==1,takeover
                    release.write_text('fault injected');out,err=process.communicate(timeout=60)
                if args.approval_outage:
                    assert process.returncode==0,err;raced=json.loads(out);assert raced['statuses']==['Backend'] and raced['review_count']==0,raced;second_chain.available=True
                elif args.approval_reorg:
                    assert process.returncode==0,err;raced=json.loads(out)
                    assert raced['statuses']==['Stale'] and raced['review_count']==0,raced
                else:
                    assert process.returncode!=0,process.returncode;raced={'writer_rejected':True,'exit_code':process.returncode}
                after=spend({**packet,'operation':'inspect_watch_review'})
                assert after['review_count']==0 and any(after['watch_reorg_pending'].values()),after
                if args.local_funding_notice:
                    retained=spend({**packet,'operation':'inspect_local_funding_notice','identity_scalar':scalar})
                    assert retained['event']==prepared['event'] and retained['pending'],retained
                    assert all(not relay.fetch_private(peer_contact) for relay in relays)
                    notice_evidence['approval_fault_retained']=retained
                approved,repeated,continuous,later,guards=None,None,None,None,None
            else:
                if args.crash:
                    result=subprocess.run([args.spend_helper,'--public-regtest-fixtures'],input=json.dumps({**packet,'operation':'review_watch','policy':policy,'approve':True,'crash_after_state_commit_count':3}),capture_output=True,text=True,timeout=30,env=env)
                    assert result.returncode==82,result.stderr;crash_exit=82
                approved=call(args.agent,config_path)
                assert approved['watch_reviews']==[{'trade_id':trade,'status':'already_reviewed' if args.crash else 'cleared'}],approved
                assert approved['safety_paused_trades']==0,approved
                assert approved['watch_review_contexts']==[],approved
                if args.local_funding_notice:
                    dispatch_cycle=approved
                    if not args.crash:
                        assert approved['relay_outbox'][0]['status']=={'message_type':'FUNDING_NOTICE','status':'risk_paused','attempts':0,'accepted_relays':0},approved
                        assert all(not relay.fetch_private(peer_contact) for relay in relays)
                        dispatch_cycle=call(args.agent,config_path)
                        assert dispatch_cycle['watch_reviews']==[{'trade_id':trade,'status':'already_reviewed'}],dispatch_cycle
                    assert dispatch_cycle['relay_outbox'][0]['status']=={'message_type':'FUNDING_NOTICE','status':'transport_accepted','attempts':2,'accepted_relays':2},dispatch_cycle
                    deliveries=[[item for item in relay.fetch_private(peer_contact) if item['inner']['event_id']==prepared['event']['event_id']] for relay in relays]
                    assert all(len(items)==1 and items[0]['inner']==prepared['event'] for items in deliveries) and deliveries[0]==deliveries[1],deliveries
                    delivered=spend({**packet,'operation':'inspect_local_funding_notice','identity_scalar':scalar})
                    assert delivered['event']==prepared['event'] and not delivered['pending'],delivered
                    notice_evidence.update({'deliveries':deliveries,'delivered':delivered,'dispatch_cycle':dispatch_cycle})
                after=spend({**packet,'operation':'inspect_watch_review'})
                assert after['review_count']==1 and not any(after['watch_reorg_pending'].values()),after
                repeated=call(args.agent,config_path)
                assert repeated['watch_reviews']==[{'trade_id':trade,'status':'already_reviewed'}] and repeated['safety_paused_trades']==0,repeated
                log=root/'continuous.log'
                with log.open('w') as output:
                    process=subprocess.Popen([args.agent,'--config',str(config_path)],stdout=output,stderr=subprocess.PIPE,text=True)
                    try:
                        deadline=time.monotonic()+60
                        while len(log.read_text().splitlines())<2:
                            assert process.poll() is None and time.monotonic()<deadline;time.sleep(.01)
                    finally: process.terminate();process.wait(timeout=15)
                continuous=[json.loads(line) for line in log.read_text().splitlines()[:2]]
                assert all(cycle['watch_reviews']==repeated['watch_reviews'] and cycle['safety_paused_trades']==0 for cycle in continuous)
                if args.local_funding_notice:
                    requeued=spend({**packet,'operation':'requeue_local_funding_notice','identity_scalar':scalar})
                    assert requeued['event']==prepared['event'] and requeued['pending'],requeued
                    notice_evidence['requeued']=requeued
                second_chain.available=False;spend({**packet,'operation':'poll_watch_only'});second_chain.available=True
                later=call(args.agent,config_path)
                assert later['watch_reviews']==repeated['watch_reviews'] and later['safety_paused_trades']==1,later
                if args.local_funding_notice:
                    assert later['relay_outbox'][0]['status']=={'message_type':'FUNDING_NOTICE','status':'risk_paused','attempts':0,'accepted_relays':0},later
                    retained=spend({**packet,'operation':'inspect_local_funding_notice','identity_scalar':scalar})
                    assert retained['event']==prepared['event'] and retained['pending'],retained
                    after_fault=[[item for item in relay.fetch_private(peer_contact) if item['inner']['event_id']==prepared['event']['event_id']] for relay in relays]
                    assert after_fault==deliveries,after_fault
                    notice_evidence.update({'later_retained':retained,'after_fault_deliveries':after_fault})
                later_state=spend({**packet,'operation':'inspect_watch_review'})
                assert later_state['review_count']==1 and later_state['reviews']==after['reviews'] and any(later_state['watch_reorg_pending'].values())
                assert later['watch_review_contexts']==[later_state['context']],later
                guards=spend({**packet,'operation':'check_watch_review_guards','policy':policy,
                    'recovery_path':str(root/'recovery.sqlite'),'recovery_checkpoint_path':str(root/'recovery-checkpoint.sqlite')})
                assert guards=={'rejected_mutations':4,'unchanged':True,'recovery_rejected':True,'outbox_empty':True},guards
            report={'status':'passed','scope':args.scope,'reverse':args.reverse,'buy':args.buy,'crash_exit':crash_exit,
                'reorg':args.reorg,'approval_outage':args.approval_outage,'approval_writer':args.approval_writer,'approval_reorg':args.approval_reorg,
                'initial':initial,'fault':fault,'default':default,'current':current,'stale':stale,'denied':denied,
                'approved':approved,'after':after,'repeated':repeated,'continuous':continuous,'later':later,'guards':guards,'raced':raced,
                'source':'electrum',
                'local_funding_notice':notice_evidence,'scope_limits':('Original native-created local notice is pending across watch pause, stale/denied approval, resumed native fanout or approval fault. No funding permission or new inner signature. ' if args.local_funding_notice else '')+'Isolated public keys and watch-only faults. Genuine agent decisions and continuous cycles. SQL crash/approval waits injected by library fixture. Does not clear settlement/cancellation/secret faults or approve funds, inventory, backup activation, full lifecycle or mainnet.'}
            report_path.parent.mkdir(parents=True,exist_ok=True)
            with report_path.open('x') as output:
                json.dump(report,output,indent=2)
                output.write('\n')
            print(json.dumps({field:report[field] for field in ('status','source','scope','crash_exit','reorg','buy')}))
        finally:
            for relay in relays: relay.stop()


if __name__=='__main__': main()
