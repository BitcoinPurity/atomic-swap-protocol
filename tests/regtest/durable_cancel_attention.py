"""Check that a guarded funding cancel request without a candidate reaches the local agent."""

import argparse
import json
import os
import time
from pathlib import Path

from durable_agent_process import call


def electrum_cancel_dispatch(args,root):
    from checkpoint_matrix import read_public_trade_state
    from durable_funding_dispatch import supervise_electrum_dispatch
    from electrum_fixture import observe_confirmation, run_public_fixture
    from emergency_funding_cancel import index_cancel
    from emergency_refund_cli import funded_refund

    helper_dir=Path(args.cancel_helper).resolve().parent
    with funded_refund(args,helper_dir,root,confirm_own=False,dispatch_own=True) as (
            own,opposite,funding,_,paths,trade,_,_):
        vectors=root/'vectors'
        event_path=vectors/'events.json'
        env={**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(event_path)}
        accept=json.loads(event_path.read_text())[2]['event']
        packet={**paths,'leg':args.leg,'backend':own.connection,'operation':'stage_abort',
                'observed_at_utc':int(time.time()),'agreement_at_utc':int(accept['created_at'])}
        abort=run_public_fixture(args.cancel_helper,env=env,**packet)
        journal_key,cancel_key=(root/name for name in ('journal.key','cancel.key'))
        for key,data in ((journal_key,bytes([42])*32),(cancel_key,(10 if own.chain=='purity' else 20).to_bytes(32,'big'))):
            key.touch(mode=0o600)
            key.write_bytes(data)
        assets={}
        for chain,row in json.loads((vectors/'context.json').read_text())['assets'].items():
            asset_path=root/f'{chain}-asset.json'
            asset_path.write_text(json.dumps(row['asset']))
            assets[chain]=str(asset_path)
        quote={'target_blocks':2,'max_fee_sat':1000,'min_fee_increment_sat':100,
               'min_net_amount_sat':546,'max_quote_age_seconds':30}
        config={'config_version':'1',**paths,'journal_key_path':str(journal_key),
                'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
                'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000,
                **{chain.chain:chain.connection for chain in (own,opposite)},
                'cancel_preparation':{'quote_policy':quote,'trades':[{'trade_id':trade,
                    'input_key_paths':[str(cancel_key)],'return_script':funding.outputs[-1][0]}]}}
        config_path=root/'agent.json'
        config_path.touch(mode=0o600)
        config_path.write_text(json.dumps(config))
        pending=call(args.agent,config_path)
        assert [row['trade_id'] for row in pending['cancel_preparations']]==[trade],pending['cancel_preparations']
        assert not pending['cancel_candidates'] and own.pending_txids==[funding.txid]
        funding.height=None
        for _ in range(2):
            queued=call(args.agent,config_path)
            if queued['cancel_candidates']:
                break
        candidate,=queued['cancel_candidates']
        assert candidate['submission'] is None and candidate['trade_id']==trade
        assert queued['cancel_preparations']==[{'trade_id':trade,'status':{'queued':candidate['txid']}}],queued['cancel_preparations']
        state=read_public_trade_state(paths['journal_path'])
        frozen=state['frozen_funding']
        cancellation=state['funding_cancel']
        request=state['funding_cancel_record']
        assert request['funding_txid']==funding.txid and request['abort_event_id']==abort['abort_id']
        cancel=index_cancel(own,funding,cancellation,frozen)
        config.pop('cancel_preparation')
        config['cancel_dispatch']=[{k:candidate[k] for k in ('trade_id','txid','wtxid')} | {'max_fee_sat':int(candidate['fee_sat'])}]
        config_path.write_text(json.dumps(config))
        quote_count=own.quote_calls
        position,supervised,race=supervise_electrum_dispatch(args,root,config,config_path,own,cancel,trade,
            race=args.cancel_writer_race,live=args.cancel_live_writer,dispatch_field='cancel_dispatches',
            unknown_status='cancel_not_found')
        if position is None:
            assert cancel.height is None
            cancel.height=0
            position=observe_confirmation(own,cancel,own.confirm(cancel.txid))
            confirmed=call(args.agent,config_path)
            assert confirmed['cancel_dispatches']==[{'trade_id':trade,'status':'cancel_confirmed'}],confirmed['cancel_dispatches']
        final=read_public_trade_state(paths['journal_path'])
        assert final['funding_cancel']==cancellation and final['frozen_funding']==frozen
        assert final['funding_cancel_record']==request
        assert own.broadcast_calls==2 and own.quote_calls==quote_count and funding.height is None
        if race is not None:
            race={field:({name:item for name,item in value.items() if name!='sealed_rows'}
                         if field.endswith('_disk') else value) for field,value in race.items()}
        return {'status':'passed','source':'electrum_fixture','leg':args.leg,'reverse':args.reverse,
                'original_funding_txid':funding.txid,'cancel':position,'abort_event_id':abort['abort_id'],
                'writer_race':race,'supervised':supervised,'post_queue_quote_calls':0,'cancel_broadcast_calls':1}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bitcoin')
    parser.add_argument('--purity')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--proof-helper', default='target/debug/examples/regtest_isolated_input_proof')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper', default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--watch-helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--cancel-helper', default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--leg', choices=['first', 'second'], default='first')
    parser.add_argument('--peer-abort', action='store_true')
    parser.add_argument('--cancel-preparation', action='store_true')
    parser.add_argument('--cancel-agent-preparation', action='store_true')
    parser.add_argument('--cancel-agent-request', action='store_true')
    parser.add_argument('--supervised-broadcast-crash', action='store_true')
    parser.add_argument('--cancel-writer-race', choices=['before_request','accepted_response'])
    parser.add_argument('--cancel-live-writer', action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--cancel-replacement-library', action='store_true')
    parser.add_argument('--cancel-agent-replacement', action='store_true')
    parser.add_argument('--cancel-replacement-eviction', action='store_true')
    parser.add_argument('--cancel-replacement-crash', action='store_true')
    parser.add_argument('--cancel-replacement-sign-confirm', action='store_true')
    parser.add_argument('--cancel-replacement-optin', action='store_true')
    parser.add_argument('--cancel-replacement-package', action='store_true')
    parser.add_argument('--cancel-replacement-package-growth', action='store_true')
    parser.add_argument('--cancel-agent-late-confirm', action='store_true')
    parser.add_argument('--cancel-sign-confirm', action='store_true')
    parser.add_argument('--cancel-preparation-crash', action='store_true')
    parser.add_argument('--cancel-optin', action='store_true')
    parser.add_argument('--late-confirm', action='store_true')
    parser.add_argument('--reorg-after-confirm', action='store_true')
    parser.add_argument('--cpfp-child', choices=['queued', 'public'])
    parser.add_argument('--cpfp-recovery-package', action='store_true')
    parser.add_argument('--cpfp-agent-policy', action='store_true')
    parser.add_argument('--cpfp-observation-crash', nargs='?', const='observe', choices=['observe', 'dispatch'])
    parser.add_argument('--report', required=True)
    args = parser.parse_args()
    if args.cancel_live_writer and not args.cancel_writer_race:parser.error('cancel writer race required for live writer mode')
    if args.cancel_writer_race:
        faults=[v for k,v in vars(args).items() if k in ['peer_abort','cancel_preparation','supervised_broadcast_crash','late_confirm','reorg_after_confirm','cancel_agent_late_confirm','cancel_sign_confirm','cancel_preparation_crash','cancel_optin'] or k.startswith(('cancel_replacement_','cpfp_')) or k=='cancel_agent_replacement']
        if (not args.cancel_agent_preparation or not args.cancel_agent_request or any(faults)
            or not args.recovery_probe_cli or not Path(args.recovery_probe_cli).is_file()):
            parser.error('cancel writer race requires normal agent preparation/request, exclusive mode and existing probe CLI')
        if Path(args.report).exists():parser.error('cancel writer race report must be new')
    elif args.recovery_probe_cli or args.keep_failure:parser.error('cancel writer race required for probe CLI / keep-failure')
    if args.supervised_broadcast_crash and (not args.cancel_agent_preparation or not args.cancel_agent_request or any([
        args.peer_abort,args.cancel_preparation_crash,args.cancel_optin,args.cancel_agent_late_confirm,
        args.cancel_replacement_library,args.cancel_agent_replacement,args.cpfp_child,args.late_confirm])):
        parser.error('supervised cancel mode requires normal agent preparation/request without other faults')
    if args.cancel_writer_race or args.supervised_broadcast_crash:
        from durable_second_redeem_dispatch import fixture_directory
        target=Path(args.report)
        if target.exists():
            parser.error('cancellation report must be new')
        with fixture_directory(args.keep_failure,'purity-electrum-cancel-writer-') as temporary:
            report=electrum_cancel_dispatch(args,Path(temporary))
            target.parent.mkdir(parents=True,exist_ok=True)
            with target.open('x') as output:
                json.dump(report,output,indent=2)
                output.write('\n')
        print(json.dumps({'status':report['status'],'source':report['source'],'leg':args.leg,'reverse':args.reverse}))
        return
    parser.error('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')


if __name__ == '__main__':
    main()
