"""Fresh locally quoted refund preparation with public regtest signer fixtures."""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import shutil
import time
from pathlib import Path

from durable_agent_process import call
from durable_funding_dispatch import supervise_electrum_dispatch
from checkpoint_matrix import read_public_trade_state
from electrum_fixture import IndexedTransaction, observe_confirmation, run_fixture_callback, wire_hash
from emergency_refund_cli import funded_refund


def index_refund(chain, funding, terms, attempt):
    refund = IndexedTransaction(attempt['txid'],attempt['raw_hex'],
        ((terms['refund_script'],int(terms['amount'])-int(attempt['fee_sat'])),),((funding.txid,0),))
    chain.transactions[refund.txid] = refund
    return refund


def reorg_after_refund_signature(args, root, base, env, own, funding, position, operation):
    orphan = own.headers[funding.height:]

    def replace_branch():
        del own.headers[funding.height:]
        for header in orphan:
            own.append_position(timestamp=int.from_bytes(bytes.fromhex(header)[68:72],'little')+1)
        assert wire_hash(own.headers[funding.height])!=position['block_hash']

    return run_fixture_callback(args.spend_helper,root,
        {**base,'operation':operation,'observed_at_utc':int(time.time()),'reorg_on_sign':True},
        replace_branch,fields=('signer_reorg_marker','signer_reorg_release'),env=env)


def exercise_electrum(args, root):
    with funded_refund(args,Path(args.helper).resolve().parent,root) as (own,other,funding,position,paths,trade,terms,scalar):
        event_path = root/'vectors'/'events.json'
        env = {**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(event_path)}
        accepted = json.loads(event_path.read_text())[2]['event']
        quote = {'target_blocks':2,'max_fee_sat':1000,'min_fee_increment_sat':100,
                 'min_net_amount_sat':546,'max_quote_age_seconds':30}
        base = {**paths,'leg':args.leg,'refund':True,'agreement_at_utc':int(accepted['created_at']),
                'backend':own.connection,'quote_policy':quote}

        def invoke(operation='advance_refund_with_quote', *, exit_code=0, **fields):
            packet = {**base,'observed_at_utc':int(time.time()),'operation':operation,**fields}
            result = subprocess.run([args.spend_helper,'--public-regtest-fixtures'],input=json.dumps(packet),
                                    env=env,text=True,capture_output=True,timeout=30)
            assert result.returncode==exit_code,result.stderr
            return json.loads(result.stdout) if exit_code==0 else None

        lock = int(terms['refund_locktime'])
        for _ in range(11):
            own.append_position(timestamp=lock)
        before_lock = invoke()
        assert before_lock['status']=='waiting_for_lock' and before_lock['signer_calls']==0,before_lock
        for _ in range(6):
            own.append_position(timestamp=lock+1)
        own.estimate_sat_per_kvb = None
        missing = invoke()
        assert missing['error']=='Backend' and missing['signer_calls']==0 and missing['refund_attempts']==0,missing
        own.estimate_sat_per_kvb = 2000
        capped = invoke(quote_policy={**quote,'max_fee_sat':1})
        assert capped['error']=='LocalPolicy' and capped['signer_calls']==0 and capped['refund_attempts']==0,capped
        count = own.broadcast_calls
        report = {'status':'passed','source':'electrum','leg':args.leg,'reverse':args.reverse,'chain':own.chain,
                  'funding':position,'before_lock':before_lock,'missing_estimate':missing,'fee_capped':capped}
        if args.signer_boundary:
            from refund_signer_boundary import exercise
            return {**report,**exercise(root,args.spend_helper,base,env,invoke,own,funding,position,args.signer_boundary_replacement)}
        if args.agent_preparation or args.agent_replacement:
            return {**report,**exercise_agent(args,root,own,other,funding,position,terms,trade,scalar,base,env,invoke)}
        if args.post_sign_reorg:
            queued = reorg_after_refund_signature(args,root,base,env,own,funding,position,'advance_refund_with_quote')
            assert queued['error']=='Backend' and queued['signer_calls']==1 and queued['refund_attempts']==0,queued
            assert queued['own_risk_paused'] and own.broadcast_calls==count and not own.pending_txids
            return {**report,'post_sign_reorg':queued,'broadcasts':0}
        queued = invoke(crash_after_queue=args.crash_after_queue,exit_code=89 if args.crash_after_queue else 0)
        if queued is not None:
            assert queued['error'] is None and queued['signer_calls']==queued['refund_attempts']==1,queued
            assert queued['status'].get('queued')==queued['txid']
        state = read_public_trade_state(paths['journal_path'])
        attempt, = state['refund_attempts']
        refund = index_refund(own,funding,terms,attempt)
        approve = {'approved_txid':refund.txid,'approved_wtxid':wire_hash(refund.raw)}
        quotes = own.quote_calls
        denied = invoke('dispatch_refund',**dict(approve,approved_wtxid='00'*32))
        assert denied['status']=='rejected' and own.broadcast_calls==count,denied
        assert read_public_trade_state(paths['journal_path'])['refund_attempts']==[attempt]
        sent = invoke('dispatch_refund',**approve)
        assert sent['status']=='broadcast_accepted' and own.broadcast_calls==count+1,sent
        resumed = invoke('durable_dispatch_refund')
        assert resumed['status']=='in_mempool' and own.pending_txids==[refund.txid],resumed
        confirmed = observe_confirmation(own,refund,own.confirm(refund.txid))
        assert invoke('durable_dispatch_refund')['status']=='confirmed'
        assert own.quote_calls==quotes and own.broadcast_calls==count+1
        assert read_public_trade_state(paths['journal_path'])['refund_attempts']==[attempt]
        return {**report,'queued':queued,'candidate':attempt,'crash_after_queue_exit':89 if args.crash_after_queue else None,
                'denied':denied,'sent':sent,'resumed':resumed,'confirmed':confirmed,'broadcasts':1}


def exercise_agent(args, root, own, other, funding, position, terms, trade, scalar, base, env, invoke):
    paths = {key:base[key] for key in ('journal_path','checkpoint_path')}
    journal = paths['journal_path']
    journal_key,refund_key = root/'agent-journal.key',root/'agent-refund.key'
    for path,key in ((journal_key,bytes([42])*32),(refund_key,(scalar+1).to_bytes(32,'big'))):
        path.write_bytes(key)
        path.chmod(0o600)
    assets = {}
    for name,value in json.loads((root/'vectors'/'context.json').read_text())['assets'].items():
        path = root/f'{name}-asset.json'
        path.write_text(json.dumps(value['asset']))
        assets[name] = str(path)
    config = {'config_version':'1',**paths,'journal_key_path':str(journal_key),
              'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
              'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000,
              **{chain.chain:chain.connection for chain in (own,other)}}
    path = root/'agent.json'
    path.touch(mode=0o600)
    count = own.broadcast_calls

    def cycle():
        path.write_text(json.dumps(config))
        return call(args.agent,path)

    disabled = cycle()
    assert disabled['refund_preparations']==disabled['refund_dispatches']==[]
    config['refund_preparation'] = {'quote_policy':base['quote_policy'],
                                   'trades':[{'trade_id':trade,'key_path':str(refund_key)}]}
    wrong = cycle()
    assert wrong['refund_preparations']==[{'trade_id':trade,'status':'refund_rejected'}],wrong['refund_preparations']
    assert own.broadcast_calls==count and not own.pending_txids
    refund_key.write_bytes(scalar.to_bytes(32,'big'))
    queued = cycle()
    records = read_public_trade_state(journal)['refund_attempts']
    original, = records
    assert queued['refund_preparations']==[{'trade_id':trade,'status':{'queued':original['txid']}}],queued['refund_preparations']
    assert queued['refund_dispatches']==[] and own.broadcast_calls==count
    refund = index_refund(own,funding,terms,original)
    report = {'mode':'agent-refund-preparation','queued':original,'wrong_key':wrong['refund_preparations']}

    def result(expected):
        observed, = cycle()['refund_dispatches']
        assert observed=={'trade_id':trade,'status':expected},observed
        return observed

    report['waiting_for_approval'] = result('waiting_for_approval')
    if args.agent_replacement:
        own.estimate_sat_per_kvb = 4000
        refund.height = 0
        pending = invoke('reprice_refund_with_quote')
        assert pending['status']=={'refund':'in_mempool'} and pending['signer_calls']==0,pending
        assert read_public_trade_state(journal)['refund_attempts']==records and own.broadcast_calls==count
        report.update(mode='agent-refund-replacement',pending_original=pending)
        if args.replacement_rbf=='optin':
            assert not config.get('refund_dispatch')
            confirmed = observe_confirmation(own,refund,own.confirm(refund.txid))
            result('confirmed')
            assert own.broadcast_calls==count
            return {**report,'confirmed_original':confirmed,'broadcasts':0}
        refund.height = None
        if args.replacement_eviction:
            report['evicted_original'] = result('waiting_for_approval')
        if args.replacement_post_sign_reorg:
            rejected = reorg_after_refund_signature(args,root,base,env,own,funding,position,'reprice_refund_with_quote')
            assert rejected['signer_calls']==1 and rejected['error']=='Backend' and rejected['own_risk_paused'],rejected
            assert read_public_trade_state(journal)['refund_attempts']==records and own.broadcast_calls==count
            return {**report,'replacement_post_sign_reorg':rejected,'broadcasts':0}
        prepared = invoke('reprice_refund_with_quote')
        old,replacement = read_public_trade_state(journal)['refund_attempts']
        assert old==original and replacement['previous_txid']==original['txid']
        assert prepared['status']=={'queued':replacement['txid']} and prepared['signer_calls']==1,prepared
        refund = index_refund(own,funding,terms,replacement)
        report['replacement'] = replacement
    quote_count = own.quote_calls
    refund_key.write_bytes((scalar+1).to_bytes(32,'big'))
    grant = {'trade_id':trade,'txid':refund.txid,'wtxid':wire_hash(refund.raw),'max_fee_sat':1000}
    config['refund_dispatch'] = [{**grant,'wtxid':'00'*32}]
    report['wrong_witness'] = result('rejected')
    config['refund_dispatch'] = [{**grant,'max_fee_sat':1}]
    report['fee_cap'] = result('rejected')
    assert own.broadcast_calls==count and not own.pending_txids
    config['refund_dispatch'] = [grant]
    path.write_text(json.dumps(config))
    if args.supervised_broadcast_crash or args.refund_writer_race:
        confirmed,supervised,race = supervise_electrum_dispatch(args,root,config,path,own,refund,trade,
            race=args.refund_writer_race,live=args.refund_live_writer,dispatch_field='refund_dispatches',unknown_status='unknown')
        report['supervised'] = supervised
        if race:
            report['writer_race'] = {field:({k:v for k,v in value.items() if k!='sealed_rows'} if field.endswith('_disk') else value)
                                     for field,value in race.items()}
    else:
        report['accepted'] = result('replacement_broadcast_accepted' if args.agent_replacement else 'broadcast_accepted')
        report['resumed'] = result('in_mempool')
        confirmed = observe_confirmation(own,refund,own.confirm(refund.txid))
        result('confirmed')
    assert own.broadcast_calls==count+1 and own.quote_calls==quote_count
    return {**report,'confirmed':confirmed,'broadcasts':1}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--leg', choices=['first', 'second'], default='first')
    parser.add_argument('--crash-after-queue', action='store_true')
    parser.add_argument('--post-sign-reorg', action='store_true')
    parser.add_argument('--agent-preparation', action='store_true')
    parser.add_argument('--supervised-broadcast-crash', action='store_true')
    parser.add_argument('--refund-writer-race', choices=['before_request','accepted_response'])
    parser.add_argument('--refund-live-writer', action='store_true')
    parser.add_argument('--recovery-probe-cli')
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--signer-boundary', action='store_true')
    parser.add_argument('--signer-boundary-replacement', action='store_true')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--agent-replacement', action='store_true')
    parser.add_argument('--replacement-post-sign-reorg', action='store_true')
    parser.add_argument('--replacement-eviction', action='store_true')
    parser.add_argument('--replacement-rbf', choices=['always','optin'], default='always')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--spend-helper', default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--report', required=True)
    args = parser.parse_args()
    if args.signer_boundary and any([args.crash_after_queue,args.post_sign_reorg,
            args.agent_preparation,args.supervised_broadcast_crash,args.refund_writer_race,
            args.refund_live_writer,args.recovery_probe_cli,args.agent_replacement,
            args.replacement_post_sign_reorg,args.replacement_eviction,args.replacement_rbf!='always']):
        parser.error('--signer-boundary excludes other fault/agent modes')
    if args.signer_boundary_replacement and not args.signer_boundary:
        parser.error('--signer-boundary-replacement requires --signer-boundary')
    if args.signer_boundary and Path(args.report).exists():
        parser.error('signer boundary report must be new')
    if args.refund_live_writer and not args.refund_writer_race:
        parser.error('refund writer race required for live writer mode')
    if args.refund_writer_race:
        if (not args.agent_preparation or args.agent_replacement or args.supervised_broadcast_crash
            or args.crash_after_queue or args.post_sign_reorg or args.replacement_post_sign_reorg
            or args.replacement_eviction or not args.recovery_probe_cli
            or not Path(args.recovery_probe_cli).is_file()):
            parser.error('refund writer race requires preparation, exclusive mode and existing recovery probe CLI')
        if Path(args.report).exists():parser.error('refund writer race report must be new')
    elif args.recovery_probe_cli or (args.keep_failure and not args.signer_boundary):
        parser.error('refund writer race required for probe CLI / keep-failure')
    if args.supervised_broadcast_crash and (not args.agent_preparation or args.agent_replacement):
        parser.error('supervised refund mode requires agent preparation without replacement')
    if args.reverse and args.agent_replacement:
        parser.error('reverse refund mode does not cover replacement fixtures')
    if args.crash_after_queue and args.post_sign_reorg:
        parser.error('crash and reorg modes must run separately')
    if (args.agent_preparation or args.agent_replacement) and (args.crash_after_queue or args.post_sign_reorg):
        parser.error('agent preparation runs separately from callback crash/reorg modes')
    if args.replacement_eviction and (not args.agent_replacement or args.replacement_rbf!='always' or args.replacement_post_sign_reorg):
        parser.error('replacement eviction requires normal agent replacement and full-RBF')
    if args.replacement_post_sign_reorg and (not args.agent_replacement or args.replacement_rbf!='always'):
        parser.error('replacement reorg requires agent replacement and full-RBF')
    target = Path(args.report)
    if target.exists():
        parser.error('report must be new')
    root = Path(tempfile.mkdtemp(prefix='purity-electrum-refund-prepare-'))
    completed = False
    try:
        report = exercise_electrum(args,root)
        completed = True
    finally:
        if completed or not args.keep_failure:
            shutil.rmtree(root)
        else:
            print(f'failed fixture retained at {root}',file=sys.stderr)
    target.parent.mkdir(parents=True,exist_ok=True)
    with target.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps({key:report[key] for key in ('status','source','leg','reverse','chain')}))

if __name__=='__main__':
    main()
