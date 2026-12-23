"""Protect both funded legs when an Electrum index stops advancing before reveal."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace

from checkpoint_matrix import read_public_trade_state
from durable_refund_preparation import index_refund
from electrum_fixture import GENESIS, observe_confirmation, run_public_fixture, script_hash, wire_hash
from emergency_refund_cli import funded_refund
from guarded_secret_reveal import reveal_policy
from recovery_cli_transport import run_cli
from watch_poll import fixture as watch_fixture, poll


def exercise(args, root):
    helper_dir = Path(args.first_redeem_helper).resolve().parent
    options = SimpleNamespace(leg='second',reverse=args.reverse)
    with funded_refund(options,helper_dir,root) as (second,first,fund_second,second_position,participant,trade,_,_):
        events_file = root/'vectors'/'events.json'
        order,take,accept = (row['event'] for row in json.loads(events_file.read_text())[:3])
        terms = accept['payload']['settlement']
        env = {**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(events_file)}
        initiator = {'journal_path':str(root/'first-stage.sqlite'),'checkpoint_path':str(root/'first-checkpoint.sqlite')}
        agree = str(helper_dir/'regtest_agreement_fixture')
        fund_first, = [row for row in first.transactions.values() if row.inputs]
        services = {'first':first,'second':second}
        funding = {'first':fund_first,'second':fund_second}
        journals = {'first':initiator,'second':participant}
        positions = {'first':observe_confirmation(first,fund_first,{'height':fund_first.height,
                     'block_hash':wire_hash(first.headers[fund_first.height])}),'second':second_position}

        notice = run_public_fixture(agree,env=env,operation='second_notice',leg='second',txid=fund_second.txid,vout=0)
        proc = subprocess.run([str(helper_dir/'regtest_stage_first_funding'),'--public-regtest-fixtures','--record-peer-notice'],
            input=json.dumps({**initiator,'notice':notice['event'],'observed_at_utc':int(time.time())}),
            env=env,text=True,capture_output=True,timeout=30)
        assert proc.returncode==0,proc.stderr
        now = int(time.time())
        for service in services.values():
            for _ in range(11):
                service.append_position(timestamp=now)
        for paths in journals.values():
            revision = watch_fixture(str(helper_dir/'regtest_watch_poll'), env=env, operation='inspect',
                                     **paths)['journal_revision']
            for leg, service in services.items():
                observed = poll(str(helper_dir/'regtest_watch_poll'), paths['journal_path'], service,
                                wire_hash(GENESIS), leg, revision, checkpoint_path=paths['checkpoint_path'], env=env)
                assert observed['caught_up'] and not observed['reorg_pending'], observed
                revision = observed['journal_revision']
            hits = read_public_trade_state(paths['journal_path'])['watch_hits']
            for leg, position in positions.items():
                assert {'leg':leg,'outpoint':position['txid']+':0','block_hash':position['block_hash'],
                        'height':str(position['height']),'value_sat':terms[leg]['amount']} in hits,hits

        def tip(service):
            reported = service.query('blockchain.headers.subscribe')
            return {'height':reported['height'],'hash':wire_hash(reported['hex'])}

        def invoke(name, operation, *, journal=None, **fields):
            return run_public_fixture(args.first_redeem_helper,env=env,**(journal or journals[name]),operation=operation,
                leg=name,refund=operation not in ('advance_second_redeem_with_quote',),
                agreement_at_utc=int(accept['created_at']),observed_at_utc=int(time.time()),
                backend=services[name].connection,**fields)

        def redeem_state():
            fields = ('secret_exposure_possible','observed_secret','queued_first_redeem','queued_second_redeem',
                      'public_receipts','inventory_receipt')
            result = {name:{field:read_public_trade_state(path['journal_path']).get(field) for field in fields}
                      for name,path in journals.items()}
            assert all(not any(row.values()) for row in result.values()),result
            return result

        before = {name:tip(service) for name,service in services.items()}
        baselines = {name:(service.broadcast_calls,service.quote_calls,len(service.calls)) for name,service in services.items()}
        stalled = args.stall_before_reveal
        moving = 'second' if stalled=='first' else 'first'
        services[moving].append_position()
        policy = reveal_policy(terms)
        floor = before[stalled]['height']-positions[stalled]['height']+2
        policy['reveal'][stalled]['min_confirmations'] = floor
        gate = invoke('second','advance_second_redeem_with_quote',journal=initiator,first_backend=first.connection,
            preparation_policy={'reveal_policy':policy,'quote_policy':{'target_blocks':2,'max_fee_sat':1000,
                'min_net_amount_sat':546,'max_quote_age_seconds':30},'use_bound_local_secret':True})
        assert gate['error']=='Binding(Risk)' and gate['signer_calls']==0,gate
        assert gate['queued_second_redeem'] is False and gate['secret_exposure_possible'] is False,gate
        after = {name:tip(service) for name,service in services.items()}
        assert after[stalled]==before[stalled] and after[moving]['height']==before[moving]['height']+1
        methods = {name:service.calls[baselines[name][2]:] for name,service in services.items()}
        assert all(service.broadcast_calls==baselines[name][0] and service.quote_calls==baselines[name][1]
                   for name,service in services.items())
        at_gate = redeem_state()

        quote = {'target_blocks':2,'max_fee_sat':1000,'min_fee_increment_sat':100,
                 'min_net_amount_sat':546,'max_quote_age_seconds':30}
        waiting = {name:invoke(name,'advance_refund_queued') for name in services}
        assert all(row['status']=='waiting_for_lock' for row in waiting.values()),waiting
        paused = invoke('first','advance_refund_with_quote',quote_policy=quote)
        # A risk pause no longer blocks a refund; it still waits for the lock and signs nothing.
        assert paused['error'] is None and paused['status']=='waiting_for_lock' and paused['own_risk_paused'] and paused['signer_calls']==0,paused
        proofs = {}
        def mature(name):
            for _ in range(11):
                services[name].append_position(timestamp=int(terms[name]['refund_locktime'])+2)

        recovery = {}
        for name in (moving,stalled):
            service,term = services[name],terms[name]
            mature(name)
            count = service.broadcast_calls
            if name=='first':
                other_calls = len(second.calls)
                key = root/'stalled-journal.key'
                backup = root/'stalled-backup.key'
                refund_key = root/'stalled-refund.key'
                index = next(i for i,item in enumerate(take['payload']['keysets']) if item['chain_profile']==term['chain_profile'])
                scalar = 12 if terms['initiator_party']=='maker' else 31+2*index
                for path,data in ((key,bytes([42])*32),(backup,bytes([59])*32),(refund_key,scalar.to_bytes(32,'big'))):
                    path.write_bytes(data)
                    path.chmod(0o600)
                assets = {}
                for chain,data in json.loads((root/'vectors'/'context.json').read_text())['assets'].items():
                    path = root/f'{chain}-asset.json'
                    path.write_text(json.dumps(data['asset']))
                    assets[chain] = str(path)
                binary = str(Path(args.stall_refund_cli).resolve())
                cli = {'config_version':'1','journal_key_path':str(key),**initiator}
                path,package = root/'stalled-cli.json',root/'stalled-backup.json'
                state = read_public_trade_state(initiator['journal_path'])
                run_cli(binary,path,cli,{'operation':'export','trade_id':trade,'backup_key_path':str(backup),'package_path':str(package)})
                assert set(json.loads(package.read_text()))=={'version','trade_id','ciphertext'}
                cli.update(journal_path=str(root/'stalled-isolated.sqlite'),checkpoint_path=str(root/'stalled-isolated-checkpoint.sqlite'))
                imported = run_cli(binary,path,cli,{'operation':'import','backup_key_path':str(backup),'package_path':str(package)})
                assert imported['recovery_only'] and imported['pending_count']==0
                chain = {'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
                    'purity_profile_path':str(root/'purity.json'),'bitcoin_profile_path':str(root/'bitcoin.json'),
                    'electrum_url':first.connection['electrum_url']}
                prepare = {'operation':'emergency_refund_prepare','trade_id':trade,'chain':chain,
                           'refund_key_path':str(refund_key),'fee_sat':300,'max_fee_sat':1000}
                dispatch = {'operation':'emergency_refund_dispatch','trade_id':trade,'chain':chain,'max_fee_sat':1000}
                denied = run_cli(binary,path,cli,prepare,'deny')
                staged = run_cli(binary,path,cli,prepare,'approve')
                assert denied['result']['status']=='not_approved' and staged['result']['status']=='staged'
                record, = read_public_trade_state(cli['journal_path'])['emergency_refunds']
                refund = index_refund(service,funding[name],term,{**record,'fee_sat':record['body']['fee_sat']})
                held = run_cli(binary,path,cli,dispatch,'deny')
                assert held['result']['dispatch']['state']=='not_approved' and service.broadcast_calls==count
                sent = run_cli(binary,path,cli,dispatch,'approve')
                assert sent['result']['dispatch']['outcome']=={'state':'accepted','txid':refund.txid},sent
                confirmed = observe_confirmation(service,refund,service.confirm(refund.txid))
                reread = run_cli(binary,path,cli,dispatch)
                assert reread['dispatch']['status']['state']=='confirmed_spend' and reread['pending_count']==0,reread
                assert read_public_trade_state(initiator['journal_path'])==state
                assert len(second.calls)==other_calls
                recovery = {'imported':imported,'denied_prepare':denied,'prepared':staged,'denied_dispatch':held,
                            'sent':sent,'final':reread,'record':record,'peer_requests':0}
                fee = record['body']['fee_sat']
            else:
                staged = invoke(name,'advance_refund_with_quote',quote_policy=quote)
                record, = read_public_trade_state(journals[name]['journal_path'])['refund_attempts']
                assert staged['status']=={'queued':record['txid']},staged
                refund = index_refund(service,funding[name],term,record)
                approval = {'approved_txid':refund.txid,'approved_wtxid':wire_hash(refund.raw)}
                refused = invoke(name,'dispatch_refund',**{**approval,'approved_wtxid':'00'*32})
                assert refused['status']=='rejected' and service.broadcast_calls==count,refused
                assert invoke(name,'dispatch_refund',**approval)['status']=='broadcast_accepted'
                confirmed = observe_confirmation(service,refund,service.confirm(refund.txid))
                assert invoke(name,'durable_dispatch_refund')['status']=='confirmed'
                fee = record['fee_sat']
            assert service.broadcast_calls==count+1 and not service.pending_txids
            assert all(row['tx_hash']!=funding[name].txid or row['tx_pos']!=0 for row in service.query(
                'blockchain.scripthash.listunspent',script_hash(funding[name].outputs[0][0])))
            proofs[name] = {'raw_hex':refund.raw,'txid':refund.txid,'funding_txid':funding[name].txid,'sequence':0xfffffffd,
                'locktime':term['refund_locktime'],'destination':term['refund_script'],'fee_sat':fee,
                'amount_sat':str(refund.outputs[0][1]),'confirmed':confirmed}
            if name==moving:
                still = invoke(stalled,'advance_refund_queued')
                assert still['status']=='waiting_for_lock',still
                assert tip(services[stalled])==before[stalled]
        return {'status':'passed','source':'electrum','reverse':args.reverse,'stalled_leg':stalled,'trade_id':trade,
                'order':order,'take':take,'accept':accept,'funding':positions,'before':before,'after_risk':after,
                'gate':gate,'required_confirmations':floor,'policy':policy,'gate_methods':methods,
                'gate_state':at_gate,'final_state':redeem_state(),'waiting':waiting,'waiting_after_control':still,
                'paused_funding_refund':paused,
                'refunds':proofs,'recovery':recovery}


def run(args):
    root = Path(tempfile.mkdtemp(prefix='purity-electrum-stalled-reveal-'))
    passed = False
    try:
        report = exercise(args,root)
        dest = Path(args.report)
        dest.parent.mkdir(parents=True,exist_ok=True)
        verifier = subprocess.run(['node','tests/regtest/verify_native_stalled_reveal.mjs','--electrum-input'],
            text=True,input=json.dumps(report),capture_output=True,timeout=60)
        assert verifier.returncode==0,verifier.stderr
        with dest.open('x') as output:
            output.write(verifier.stdout)
        passed = True
        print(json.dumps({key:report[key] for key in ('status','source','reverse','stalled_leg')}))
    finally:
        if passed or not args.keep_failure:
            shutil.rmtree(root)
        else:
            print(f'failed fixture retained at {root}',file=sys.stderr)
