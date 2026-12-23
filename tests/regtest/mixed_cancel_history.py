"""Four cancellation generations across actual recovery CLI authorization."""
import json
import os
import subprocess
import time
from pathlib import Path

from checkpoint_matrix import snapshot
from electrum_fixture import IndexedTransaction, run_public_fixture, script_hash, signed_input_spend, wire_hash
from emergency_funding_cancel import index_cancel
from emergency_refund_cli import funded_refund
from mixed_refund_history import indexed_confirmation, restore
from recovery_cli_transport import run_cli


def exercise_electrum(args, helper_dir, root):
    start = int(time.time())
    with funded_refund(args,helper_dir,root,confirm_own=False,dispatch_own=args.cpfp_before_cancel) as (own,other,funding,_,paths,trade,_,scalar):
        events_path = root/'vectors'/'events.json'
        events = json.loads(events_path.read_text())
        terms = events[2]['event']['payload']['settlement']
        config = {**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
                  'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':own.connection['electrum_url'],
                  'refund_scalar':scalar,'return_script':funding.outputs[-1][0],
                  'fee_sat':6000,'max_fee_sat':20000,'min_fee_increment_sat':2000}
        env = {**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(events_path)}

        def invoke(operation, **fields):
            return run_public_fixture(str(helper_dir/'regtest_emergency_funding_cancel'),env=env,
                                      **{**config,'operation':operation,**fields})

        def disk():
            return snapshot(config['journal_path'],config['checkpoint_path'])

        restore_checks = {
            'import_fault_binary':(args.recovery_import_checkpoints,'--require-import-checkpoints'),
            'initialization_fault_binary':(args.recovery_initialization_checkpoints,'--require-initialization-checkpoints'),
            'writer_fault_binary':(args.recovery_writer_checkpoints,'--require-writer-checkpoints'),
            'writer_race_binary':(args.recovery_writer_races,'--require-concurrent-writers'),
            'export_fault_binary':(args.recovery_export_boundaries,'--require-export-boundaries'),
        }

        def restore_history(label):
            return restore(root,config,trade,label,**{field:path for field,(path,_) in restore_checks.items() if path})

        cpfp_history = None
        if args.cpfp_before_cancel:
            config['include_cpfp_history'] = True
            rows = []
            for fee in (1000,2000):
                before = disk()
                queued = invoke('ordinary_cpfp_prepare',fee_sat=fee,max_fee_sat=5000,min_fee_increment_sat=500)
                rows.append({'fee_sat':fee,'queued':queued,'before_disk':before,'after_disk':disk()})
            attempts = invoke('inspect_reactivation')['funding_cpfp_attempts']
            latest = attempts[-1]
            script,amount = funding.outputs[1]
            child = IndexedTransaction(latest['txid'],latest['raw_hex'],((script,amount-int(latest['fee_sat'])),),((funding.txid,1),))
            own.transactions[child.txid] = child
            before,count = disk(),own.broadcast_calls
            sent = invoke('ordinary_cpfp_dispatch',max_fee_sat=5000,min_fee_increment_sat=500,allow_broadcast=True,
                          approved_txid=child.txid,approved_wtxid=wire_hash(child.raw))
            assert sent=={'status':'broadcast_accepted','approval_calls':1} and own.broadcast_calls==count+1,sent
            assert set(own.pending_txids)=={funding.txid,child.txid}
            cpfp_history = {'attempts':attempts,'rows':rows,'before_dispatch_disk':before,'after_dispatch_disk':disk(),
                            'dispatch':sent,'mempool':own.pending_txids}
        invoke('abort')
        if cpfp_history:
            before,count = disk(),own.broadcast_calls
            request = {'max_fee_sat':5000,'min_fee_increment_sat':500,'allow_broadcast':True,
                       'approved_txid':child.txid,'approved_wtxid':wire_hash(child.raw)}
            observed = invoke('ordinary_cpfp_dispatch',**request)
            assert observed=={'status':'in_mempool','approval_calls':0} and own.broadcast_calls==count,observed
            child.height = None
            evicted = invoke('ordinary_cpfp_dispatch',**request)
            assert evicted=={'status':'broadcast_accepted','approval_calls':0} and own.broadcast_calls==count,evicted
            cpfp_history.update(observed=observed,evicted=evicted,before_observation_disk=before,after_observation_disk=disk())
            funding.height = None
        before = disk()
        initial = {'prepared':invoke('ordinary_prepare'),'before_disk':before,'after_disk':disk()}
        descendants = None
        if args.cancel_descendant_history:
            view = invoke('inspect_reactivation')
            parent = index_cancel(own,funding,view['funding_cancel'],view['frozen_funding'])
            script,amount = parent.outputs[0]
            prevout = {'txid':parent.txid,'vout':'0','script_pubkey':script,'amount_sat':str(amount)}
            owner = 10 if own.chain=='purity' else 20
            children = [signed_input_spend(own,prevout,owner,fee) for fee in (1000,10000)]
            descendants = (parent,children,[])
            initial['after_disk'] = disk()
        seed = restore_history('ordinary-seed')
        other.available = False
        peers, submits = len(other.calls), own.broadcast_calls
        funding.height = 0
        refused = invoke('prepare',replacement=True,fee_sat=9000)
        assert refused=={'status':'review_rejected','signer_calls':0},refused
        assert len(other.calls)==peers and own.broadcast_calls==submits
        funding.height = None
        funding_refusal = {'result':refused,'broadcast_calls':0}
        if descendants:
            parent,children,checks = descendants
            parent.height = children[0].height = 0
            refused = invoke('prepare',replacement=True,fee_sat=9000)
            assert refused=={'status':'review_rejected','signer_calls':0} and own.broadcast_calls==submits,refused
            checks.append({'phase':'prepare','status':'review_rejected','broadcast_calls':0,'mempool':own.pending_txids,'disk':disk()})
            parent.height = children[0].height = None
        before = disk()
        emergency = {'prepared':invoke('prepare',replacement=True,fee_sat=9000),
                     'before_disk':before,'after_disk':disk()}
        assert emergency['prepared']['status']=='staged' and emergency['prepared']['signer_calls']==1
        assert len(other.calls)==peers and own.broadcast_calls==submits
        other.available = True
        leg = args.leg
        role = 'Initiator' if leg=='first' else 'Participant'
        maker = (terms['initiator_party']=='maker')==(role=='Initiator')
        scalars = {'identity':1 if maker else 2}
        for name in ('first','second'):
            refund = leg==name
            index = next(i for i,k in enumerate(events[1]['event']['payload']['keysets']) if k['chain_profile']==terms[name]['chain_profile'])
            scalars[name] = (12 if refund else 11) if maker else ((31 if refund else 30)+2*index)
        for name,value in [*scalars.items(),('wrong',99),('input',10 if own.chain=='purity' else 20)]:
            key = root/f'mixed-{name}.key'
            key.write_bytes(value.to_bytes(32,'big'))
            key.chmod(0o600)
        for name,asset in json.loads((root/'vectors'/'context.json').read_text())['assets'].items():
            (root/f'mixed-{name}-asset.json').write_text(json.dumps(asset['asset']))
        assets = {'base_asset_profile_path':str(root/'mixed-purity-asset.json'),
                  'quote_asset_profile_path':str(root/'mixed-bitcoin-asset.json')}
        chains = {**assets,'max_blocks':128,**{chain.chain:chain.connection for chain in (own,other)}}
        command = {'operation':'authorize','trade_id':trade,'role':role,'chains':chains,
                   **{f'{name}_key_path':str(root/f'mixed-{name}.key') for name in scalars}}
        binary = str(Path('target/debug/purity_swap_regtest_recovery').resolve())
        path = root/'mixed-cancel-command.json'
        stages = []

        def cli():
            return {'config_version':'1','journal_path':config['journal_path'],'checkpoint_path':config['checkpoint_path'],
                    'journal_key_path':str(root/'mixed-journal.key')}

        def authorize(label, imported):
            before,before_disk = invoke('inspect_reactivation'),disk()
            refusals = []
            for mode in ('deny','wrong_key','approval_writer'):
                request = {**command,'first_key_path':str(root/'mixed-wrong.key')} if mode=='wrong_key' else command
                result = run_cli(binary,path,cli(),request,mode,(lambda:invoke('inspect_reactivation')) if mode=='approval_writer' else None)
                assert result['exit_code']==int(mode!='deny'),result
                view = invoke('inspect_reactivation')
                assert view==before
                refusals.append({'mode':mode,'result':result,'view':view,'disk':disk()})
            reviewed = []
            approval = run_cli(binary,path,cli(),command,'approve',lambda:reviewed.append(disk()))
            assert approval['exit_code']==0 and approval['result']['status']=='authorized',approval
            saved,view = disk(),invoke('inspect_reactivation')
            assert view['recovery_only'] is False
            row = {'phase':label,'restored':imported,'before':before,'before_disk':before_disk,'refusals':refusals,
                   'reviewed_disk':reviewed[0],'approved':approval,'authorized_disk':saved,'view':view}
            stages.append(row)
            return row

        authorize('first_authorization',seed)
        ordinary_before = disk()
        normal = invoke('ordinary_prepare',fee_sat=12000)
        ordinary_after = disk()
        second = restore_history('ordinary-after-emergency')
        chain = {**assets,'purity_profile_path':str(root/'purity.json'),'bitcoin_profile_path':str(root/'bitcoin.json'),
                 'electrum_url':config['electrum_url']}
        replacement_before = disk()
        replaced = run_cli(binary,path,cli(),{'operation':'emergency_funding_cancel_replacement_prepare','trade_id':trade,
            'chain':chain,'fee_sat':15000,'max_fee_sat':20000,'min_fee_increment_sat':2000,
            'input_key_paths':[str(root/'mixed-input.key')]},'approve')
        assert replaced['exit_code']==0 and replaced['result']['status']=='staged',replaced
        replacement_after = disk()
        checkpoints = None
        if args.recovery_authorization_checkpoints:
            from recovery_authorization_checkpoint import exercise as recovery_checkpoints
            checkpoints = recovery_checkpoints(root,cli(),command,own,other,Path(args.recovery_authorization_checkpoints).resolve(),Path(binary))
        if descendants:
            parent,children,checks = descendants
            calls = own.broadcast_calls

            def reveal_descendant():
                parent.height = children[1].height = 0

            refused = run_cli(binary,path,cli(),{'operation':'emergency_funding_cancel_replacement_dispatch',
                'trade_id':trade,'chain':chain,'max_fee_sat':20000,'min_fee_increment_sat':2000},'approve',reveal_descendant)
            assert refused['exit_code']==1 and refused['result'] is None and own.broadcast_calls==calls,refused
            checks.append({'phase':'approval','status':'rejected','broadcast_calls':0,'mempool':own.pending_txids,
                           'result':refused,'disk':disk()})
            parent.height = children[1].height = None
        latest = authorize('mixed_unbroadcast',second)
        frozen = latest['view']['frozen_funding']
        attempts = [latest['view']['funding_cancel'],*latest['view']['funding_cancel_replacements']]
        records = latest['view']['emergency_funding_cancel_replacements']
        assert [row['fee_sat'] for row in attempts]==['6000','9000','12000','15000'] and len(records)==2
        candidate = index_cancel(own,funding,attempts[-1],frozen)
        approval = {'approved_txid':candidate.txid,'approved_wtxid':wire_hash(candidate.raw)}
        if descendants:
            parent.height = children[1].height = 0
            calls = own.broadcast_calls
            observed = invoke('ordinary_dispatch',**approval,allow_broadcast=True)
            assert observed=={'status':'cancel_in_mempool'} and own.broadcast_calls==calls,observed
            checks.append({'phase':'dispatch','status':'cancel_in_mempool','broadcast_calls':0,'mempool':own.pending_txids,'disk':disk()})
            parent.height = children[1].height = None
        refusals = []
        for name,fields in (('missing_permission',{'allow_broadcast':False}),('fee_cap',{'max_fee_sat':14000})):
            count = own.broadcast_calls
            held = invoke('ordinary_dispatch',**approval,**{'allow_broadcast':True,**fields})
            assert held=={'status':'local_policy_rejected'} and own.broadcast_calls==count,held
            refusals.append({'case':name,'result':held,'broadcast_calls':0})
        phases = []
        for phase,expected in (('unbroadcast','broadcast_accepted'),('mempool','cancel_in_mempool'),
                               ('confirmed','cancel_confirmed'),('confirmed_reimport','cancel_confirmed')):
            if phase=='confirmed':
                own.confirm(candidate.txid)
            if phase!='unbroadcast':
                latest = authorize(phase,restore_history(phase))
            before,count = disk(),own.broadcast_calls
            sent = invoke('ordinary_dispatch',**approval,allow_broadcast=phase=='unbroadcast')
            assert sent=={'status':expected} and own.broadcast_calls-count==int(phase=='unbroadcast'),(phase,sent)
            assert own.pending_txids==([candidate.txid] if phase in ('unbroadcast','mempool') else [])
            phases.append({'phase':phase,'authorization':latest['phase'],'dispatch':sent,'broadcast_calls':own.broadcast_calls-count,
                           'before_disk':before,'final':invoke('inspect_reactivation'),'disk':disk(),'mempool':own.pending_txids})
        evidence = {}
        for name,service in [('own',own),('other',other)]:
            term = terms[leg if name=='own' else ('second' if leg=='first' else 'first')]
            observed = [row['tip'] for stage in stages for row in stage['approved']['result']['record']['body']['chains']
                        if row['tip']['chain_profile']==term['chain_profile']]
            tip = service.query('blockchain.headers.subscribe')
            heights = {int(row['height']) for row in observed}
            if name=='own':
                heights.add(candidate.height)
                heights.update(int(row['body']['chain']['tip']['height']) for row in records)
            evidence[name] = {'profile':json.loads(service.profile_path.read_text()),
                              'tip':{'height':tip['height'],'hash':wire_hash(tip['hex'])},
                              'positions':{str(height):wire_hash(service.query('blockchain.block.header',height)) for height in sorted(heights)}}
        settled = indexed_confirmation(own,candidate,evidence['own']['tip']['height'])
        unspent, = [row for row in own.query('blockchain.scripthash.listunspent',script_hash(candidate.outputs[0][0]))
                    if row['tx_hash']==candidate.txid and row['tx_pos']==0]
        report = {'scope':'mixed-cancel-history-v1','role':role,'initial':initial,'seed':seed,
                'first_emergency':emergency['prepared'],'first_emergency_before_disk':emergency['before_disk'],
                'first_emergency_after_disk':emergency['after_disk'],'normal_after_authorization':normal,
                'ordinary_before_disk':ordinary_before,'ordinary_after_disk':ordinary_after,'replacement':replaced,
                'replacement_before_disk':replacement_before,'replacement_after_disk':replacement_after,
                'stages':stages,'phases':phases,'dispatch_refusals':refusals,'attempts':attempts,'records':records,
                'chains':evidence,'settled':settled,'cancel_utxo':unspent,'mempool':own.pending_txids,
                **({'authorization_checkpoints':checkpoints} if checkpoints else {}),
                **({'indexed_descendants':{'parent':parent.txid,'children':[{'txid':row.txid,'raw_hex':row.raw}
                     for row in children],'checks':checks}} if descendants else {})}

        assert own.broadcast_calls==submits+1
        report.update(status='passed',source='electrum',chain=own.chain,user_cli=True,leg=args.leg,reverse=args.reverse,
                      order=events[0]['event'],take=events[1]['event'],accept=events[2]['event'],
                      observed_start_utc=start,observed_end_utc=int(time.time()),
                      funding_mempool_refusal=funding_refusal)
        if cpfp_history:
            report['indexed_cpfp_history'] = cpfp_history
        if args.keep_failure:
            private = root/'mixed-cancel-private-input.json'
            private.touch(mode=0o600)
            private.write_text(json.dumps(report))
        verifier = ['node','tests/regtest/verify_mixed_cancel_history.mjs','--local-input']
        if descendants:
            verifier.append('--require-descendants')
        if cpfp_history:
            verifier.append('--require-cpfp')
        if args.recovery_authorization_checkpoints:
            verifier.extend(('--require-recovery-checkpoints','--require-writer-races'))
        verifier.extend(flag for value,flag in restore_checks.values() if value)
        checked = subprocess.run(verifier,
                                 input=json.dumps(report),text=True,capture_output=True,timeout=120)
        assert checked.returncode==0,checked.stderr
        return json.loads(checked.stdout)
