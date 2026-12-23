"""Exercise guarded emergency refunds via the library and user CLI."""
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from ancestor_input_fixture import electrum_ancestor_inputs, reject_ancestor_locators
from checkpoint_matrix import read_public_trade_state, snapshot
from electrum_fixture import (ElectrumFixture, IndexedTransaction, funding_dispatch_request, funding_preparation_request, observe_confirmation,
                              publish_guarded_funding, queue_guarded_funding, run_fixture_callback,
                              run_public_fixture, script_hash, wire_hash)
from recovery_cli_transport import run_cli


@contextmanager
def funded_refund(args, helper_dir, root, *, confirm_own=True, preparation=None, dispatch_own=False):
    with ExitStack() as stack:
        now = int(time.time())
        purity = stack.enter_context(ElectrumFixture('purity',root,now,169))
        bitcoin = stack.enter_context(ElectrumFixture('bitcoin',root,now,170))
        first,second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
        own,other = (first,second) if args.leg=='first' else (second,first)
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(now-30),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        for variable in ('PURITY_REGTEST_BUY_ORDER','PURITY_SIGNET_VECTOR_PROFILES'):
            env.pop(variable,None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=25)
        events = json.loads((vectors/'events.json').read_text())
        terms = events[2]['event']['payload']['settlement']
        trade = terms['trade_id']
        agreement = str(helper_dir/'regtest_agreement_fixture')
        funding_helper = str(helper_dir/'regtest_funding_preparation')
        for leg,chain in (('first',first),('second',second)):
            account = run_public_fixture(agreement,env=env,operation='describe',leg=leg)
            chain.index_coinbase(1,account['owner_script_pubkey'],5_000_000_000)
            if preparation is not None:
                chain.index_coinbase(2,account['owner_script_pubkey'],5_000_000_000)
        fee_cap = 1000 if preparation is None else 700
        policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101 if preparation is None else 100,
                           'min_first_confirmations':1,'min_first_chainwork_delta':1,'max_fee_sat':fee_cap,'max_tip_age_seconds':30,
                           'min_refund_headroom_seconds':300},
                  'quote':{'target_blocks':2,'max_fee_sat':fee_cap,'max_quote_age_seconds':30}}

        def input_fields(leg, chain, opposite, **fields):
            if preparation is None:
                return fields
            request = funding_preparation_request(root,first,second,leg,policy,**fields)
            locators = request['locators']
            second_root = chain.coinbases[2]
            locators.append({'outpoint':f'{second_root}:0','root_txid':second_root,'root_height':2,'root_vout':0,
                             'intended_root_block':wire_hash(chain.headers[2]),'opposite_root_block':wire_hash(opposite.headers[2])})
            if args.ancestor_inputs:
                keys, ancestry = electrum_ancestor_inputs(chain,locators,10 if chain.chain=='purity' else 20)
                request['input_scalars'] = fields['input_scalars'] = keys
                rejections = reject_ancestor_locators(root,chain,funding_helper,env,request,keys)
                preparation[leg] = {'ancestry':ancestry,'input_rejections':rejections}
            return {'preparation':preparation,'locators':locators,**fields}

        first_inputs = input_fields('first',first,second)
        if args.leg=='first' and not confirm_own:
            funding,paths = queue_guarded_funding(root,first,second,'first',policy,funding_helper,env,**first_inputs)
            position = None
        else:
            funding,position,paths = publish_guarded_funding(root,first,second,'first',policy,funding_helper,env,**first_inputs)
        if args.leg=='second':
            notice = run_public_fixture(agreement,env=env,operation='first_notice',leg='first',txid=funding.txid,vout=0)
            second_inputs = input_fields('second',second,first,first_notice=notice['event'])
            if confirm_own:
                funding,position,paths = publish_guarded_funding(
                    root,first,second,'second',policy,funding_helper,env,**second_inputs)
            else:
                funding,paths = queue_guarded_funding(
                    root,first,second,'second',policy,funding_helper,env,**second_inputs)
                position = None
        if dispatch_own:
            request = funding_dispatch_request(paths,first,second,funding,policy['risk'])
            request['observed_at_utc'] = int(time.time())
            binary = str(helper_dir/f'regtest_stage_{args.leg}_funding')
            result = subprocess.run([binary,'--public-regtest-fixtures','--dispatch'],input=json.dumps(request),
                                    text=True,capture_output=True,timeout=30,env=env)
            assert result.returncode==0,result.stderr
            assert json.loads(result.stdout)=={'status':'broadcast_accepted'},result.stdout
            assert own.pending_txids==[funding.txid]
        maker_refund = (terms['initiator_party']=='maker') == (args.leg=='first')
        leg_terms = terms[args.leg]
        keyset = events[1]['event']['payload']['keysets']
        index = next(i for i,row in enumerate(keyset) if row['chain_profile']==leg_terms['chain_profile'])
        scalar = 12 if maker_refund else 31+2*index
        yield own,other,funding,position,paths,trade,leg_terms,scalar


def exercise(args, helper_dir, root):
    binary = str(Path(args.recovery_cli or 'target/debug/purity_swap_regtest_recovery').resolve())
    with funded_refund(args,helper_dir,root) as (own,other,funding,position,paths,trade,leg_terms,scalar):
        for name,value in [('journal',bytes([42])*32),('refund',scalar.to_bytes(32,'big')),
                           ('wrong',(99).to_bytes(32,'big')),('backup',bytes([59])*32)]:
            key = root/f'{name}.key'
            key.write_bytes(value)
            key.chmod(0o600)
        for name,asset in json.loads((root/'vectors'/'context.json').read_text())['assets'].items():
            (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
        config = {'config_version':'1',**paths,'journal_key_path':str(root/'journal.key')}
        path = root/'cli.json'
        chain = {'base_asset_profile_path':str(root/'purity-asset.json'),
                 'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
                 'purity_profile_path':str(root/'purity.json'),'bitcoin_profile_path':str(root/'bitcoin.json'),
                 'electrum_url':own.connection['electrum_url']}

        def cli(command, *options, **fields):
            return run_cli(binary,path,config,{'trade_id':trade,'operation':command,**fields},*options)

        def restore(label):
            package = root/f'{label}.json'
            source = snapshot(config['journal_path'],config['checkpoint_path'])
            fields = {'backup_key_path':str(root/'backup.key'),'package_path':str(package)}
            exported = cli('export',**fields)
            after = snapshot(config['journal_path'],config['checkpoint_path'])
            assert source['sealed_rows'][1:]==after['sealed_rows'][1:]
            assert set(json.loads(package.read_text()))=={'version','trade_id','ciphertext'}
            config.update(journal_path=str(root/f'{label}.sqlite'),checkpoint_path=str(root/f'{label}-checkpoint.sqlite'))
            imported = run_cli(binary,path,config,{'operation':'import',**fields})
            assert imported['recovery_only'] and imported['pending_count']==0
            return exported,imported

        other.available = False
        peer_calls,own_broadcasts = len(other.calls),own.broadcast_calls
        _,isolated = restore('isolated')

        def static_reject(operation, **fields):
            command = {'operation':operation,'trade_id':trade,**fields}
            path.write_text(json.dumps({**config,'command':command}))
            failed = subprocess.run([binary,'--config',str(path)],text=True,capture_output=True,timeout=30)
            assert failed.returncode==1 and not failed.stdout,(failed.stdout,failed.stderr)
            return failed.returncode

        prepare = {'chain':chain,'refund_key_path':str(root/'refund.key'),'fee_sat':300,'max_fee_sat':1000}
        dispatch = {'chain':chain,'max_fee_sat':1000}
        before = cli('inspect')
        immature = static_reject('emergency_refund_prepare',**prepare)
        lock = int(leg_terms['refund_locktime'])
        for _ in range(11):
            own.append_position(timestamp=lock)
        equal = static_reject('emergency_refund_prepare',**prepare)
        for _ in range(11):
            own.append_position(timestamp=lock+1)
        fee_failures = []
        for patch in ({'fee_sat':0},{'max_fee_sat':1}):
            fee_failures.append(static_reject('emergency_refund_prepare',**{**prepare,**patch}))
        view = cli('emergency_refund_review',chain=chain,fee_sat=300,max_fee_sat=1000)
        assert view['status']=='review_only' and view['reusable_after_restart'] is False,view
        assert view['review']['other_chain_checked'] is False and view['review']['new_trades_allowed'] is False
        assert cli('inspect')['revision']==before['revision']
        prepare_rejected = []
        callbacks = {'approval_tip':own.append_position,'approval_writer':lambda:cli('inspect')}
        modes = ['deny','wrong_context','eof','stale_review','wrong_key','approval_tip','approval_writer']
        if args.leg=='first' and not args.reverse:
            modes.append('timeout')
        for mode in modes:
            request = {**prepare,'refund_key_path':str(root/'wrong.key')} if mode=='wrong_key' else prepare
            context = view['context'] if mode=='stale_review' else None
            result = cli('emergency_refund_prepare',mode,callbacks.get(mode),context,**request)
            assert result['exit_code']==(1 if mode in ('wrong_key','approval_tip','approval_writer') else 0),result
            current = cli('inspect')
            assert current['revision']==before['revision'] and current['emergency_refund_count']==0
            assert current['pending_count']==0 and current['recovery_only'] and own.broadcast_calls==own_broadcasts
            prepare_rejected.append({'mode':mode,'exit_code':result['exit_code']})
        prepared = cli('emergency_refund_prepare','approve',**prepare)
        assert prepared['exit_code']==0 and prepared['result']['status']=='staged',prepared
        record, = read_public_trade_state(config['journal_path'])['emergency_refunds']
        txid = record['txid']
        assert txid==prepared['result']['txid'] and not own.pending_txids
        exported,imported = restore('restored-candidate')
        assert imported['emergency_refund_count']==1
        assert read_public_trade_state(config['journal_path'])['emergency_refunds']==[record]
        refund = IndexedTransaction(txid,record['raw_hex'],
                    ((leg_terms['refund_script'],int(leg_terms['amount'])-300),),((funding.txid,0),))
        own.transactions[txid] = refund
        small_cap = static_reject('emergency_refund_dispatch',**{**dispatch,'max_fee_sat':1})
        dispatch_rejected = []
        old_context = None
        for mode in ('deny','wrong_context','eof','stale_context','approval_tip','approval_writer'):
            context = old_context if mode=='stale_context' else None
            result = cli('emergency_refund_dispatch',mode,callbacks.get(mode),context,**dispatch)
            assert result['exit_code']==(1 if mode in ('approval_tip','approval_writer') else 0),result
            assert old_context!=result['review']['context']
            old_context = result['review']['context']
            current = cli('inspect')
            assert current['recovery_only'] and current['emergency_refund_count']==1 and current['pending_count']==0
            assert not own.pending_txids and own.broadcast_calls==own_broadcasts
            dispatch_rejected.append({'mode':mode,'exit_code':result['exit_code']})
        sent = cli('emergency_refund_dispatch','approve',**dispatch)
        assert sent['exit_code']==0 and sent['result']['dispatch']=={
            'state':'broadcast','outcome':{'state':'accepted','txid':txid}},sent
        assert own.pending_txids==[txid] and own.broadcast_calls==own_broadcasts+1
        pending = cli('emergency_refund_dispatch',**dispatch)
        assert pending['dispatch']['status']['state']=='mempool_spend'
        records = [record]
        replacements = []
        if args.replacement_cli:
            replace_prepare = 'emergency_refund_replacement_prepare'
            replace_dispatch = 'emergency_refund_replacement_dispatch'
            for fee,increment in ((800,500),(900,100)):
                policy = {**dispatch,'min_fee_increment_sat':increment}
                request = {**prepare,**policy,'fee_sat':fee}
                prior = refund
                calls = own.broadcast_calls
                static_reject(replace_prepare,**request)
                if replacements:
                    visible = cli(replace_dispatch,**policy)
                else:
                    static_reject(replace_dispatch,**policy)
                    visible = cli('emergency_refund_dispatch',**dispatch)
                assert visible['dispatch']['status']['txid']==prior.txid,visible
                prior.height = None
                for limits in ({'max_fee_sat':fee-1},{'min_fee_increment_sat':0},
                               {'min_fee_increment_sat':increment+1}):
                    static_reject(replace_prepare,**{**request,**limits})
                review = cli('emergency_refund_replacement_review',**policy,fee_sat=fee)
                assert review['review']['replacement']=={
                    'previous_txid':prior.txid,'previous_fee_sat':records[-1]['body']['fee_sat'],
                    'min_fee_increment_sat':str(increment),'package_count':'0',
                    'package_fee_sat':'0','rbf':'not_checked'},review
                for mode in ('deny','wrong_context','eof','stale_review','approval_tip',
                             'approval_writer','prior_reappears'):
                    during = (lambda: setattr(prior,'height',0)) if mode=='prior_reappears' else callbacks.get(mode)
                    context = review['context'] if mode=='stale_review' else None
                    result = cli(replace_prepare,mode,during,context,**request)
                    assert result['exit_code']==int(mode in ('approval_tip','approval_writer','prior_reappears')),result
                    prior.height = None
                    assert read_public_trade_state(config['journal_path'])['emergency_refunds']==records
                staged = cli(replace_prepare,'approve',**request)
                assert staged['exit_code']==0 and staged['result']['status']=='staged',staged
                saved = read_public_trade_state(config['journal_path'])['emergency_refunds']
                assert saved[:-1]==records and saved[-1]['txid']==staged['result']['txid']
                records = saved
                _,loaded = restore(f'replacement-{fee}')
                assert loaded['emergency_refund_count']==len(records)
                assert read_public_trade_state(config['journal_path'])['emergency_refunds']==records
                for limits in ({'max_fee_sat':fee-1},{'min_fee_increment_sat':increment+1}):
                    static_reject(replace_dispatch,**{**policy,**limits})
                static_reject('emergency_refund_dispatch',**dispatch)
                for mode in ('deny','wrong_context','eof','initial_context','approval_tip',
                             'approval_writer','prior_reappears'):
                    during = (lambda: setattr(prior,'height',0)) if mode=='prior_reappears' else callbacks.get(mode)
                    context = sent['review']['context'] if mode=='initial_context' else None
                    result = cli(replace_dispatch,mode,during,context,**policy)
                    assert result['exit_code']==int(mode in ('approval_tip','approval_writer','prior_reappears')),result
                    prior.height = None
                    assert read_public_trade_state(config['journal_path'])['emergency_refunds']==records
                assert own.broadcast_calls==calls and not own.pending_txids
                txid = records[-1]['txid']
                refund = IndexedTransaction(txid,records[-1]['raw_hex'],
                            ((leg_terms['refund_script'],int(leg_terms['amount'])-fee),),((funding.txid,0),))
                own.transactions[txid] = refund
                accepted = cli(replace_dispatch,'approve',**policy)
                assert accepted['exit_code']==0 and accepted['result']['dispatch']=={
                    'state':'broadcast','outcome':{'state':'accepted','txid':txid}},accepted
                assert own.pending_txids==[txid] and own.broadcast_calls==calls+1
                replacements.append({'review':review,'txid':txid,'wtxid':wire_hash(refund.raw),'fee_sat':fee})
        confirmed = observe_confirmation(own,refund,own.confirm(txid))
        reopened = cli(replace_dispatch,**policy) if replacements else cli('emergency_refund_dispatch',**dispatch)
        assert reopened['dispatch']['status']['state']=='confirmed_spend',reopened
        assert reopened['dispatch']['status']['txid']==txid and reopened['dispatch']['status']['refund'] is True
        assert reopened['recovery_only'] and reopened['pending_count']==0 and reopened['emergency_refund_count']==len(records)
        assert read_public_trade_state(config['journal_path'])['emergency_refunds']==records
        assert not own.query('blockchain.scripthash.listunspent',script_hash(funding.outputs[0][0]))
        submissions = 1+len(replacements)
        assert own.broadcast_calls==own_broadcasts+submissions and len(other.calls)==peer_calls
        return {'status':'passed','source':'electrum','user_cli':True,'leg':args.leg,'reverse':args.reverse,
                'chain':own.chain,'peer_electrum_requests_after_isolation':0,'own_refund_submissions':submissions,
                'funding':position,'refund':confirmed,'wtxid_matches_signed_candidate':confirmed['wtxid']==wire_hash(refund.raw),
                'isolated':isolated,'fee_failures':fee_failures,'early_failures':[immature,equal],
                'prepare_rejections':prepare_rejected,'dispatch_rejections':dispatch_rejected,'dispatch_fee_rejection':small_cap,
                'exported':exported,'imported':imported,'final':reopened,'replacements':replacements}


def exercise_library(args, helper_dir, root):
    helper = str(helper_dir/'regtest_emergency_refund')
    with funded_refund(args,helper_dir,root) as (own,other,funding,position,paths,trade,terms,scalar):
        other.available = False
        peer_calls, own_broadcasts = len(other.calls),own.broadcast_calls
        packet = {**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
                  'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':own.connection['electrum_url'],
                  'refund_scalar':scalar,'fee_sat':300,'max_fee_sat':1000}

        def invoke(operation, *, mode='approve', during=None, **fields):
            request = {**packet,'operation':operation,'mode':mode,**fields}
            if during is None and mode in ('approval_tip','sign_tip'):
                during = own.append_position
            if during is None:
                return run_public_fixture(helper,**request)
            return run_fixture_callback(helper,root,request,during,timeout=50 if mode=='approval_slow' else 20)

        def restore(label):
            paths = {'journal_path':str(root/f'{label}.sqlite'),'checkpoint_path':str(root/f'{label}-checkpoint.sqlite')}
            imported = invoke('restore',target_path=paths['journal_path'],target_checkpoint=paths['checkpoint_path'])
            assert imported=={'recovery_only':True,'pending':0},imported
            packet.update(paths)
            return imported

        def rejected():
            answer = invoke('prepare')
            assert answer=={'status':'review_rejected','signer_calls':0},answer

        imported = restore('library-isolated')
        rejected()
        for _ in range(11):
            own.append_position(timestamp=int(terms['refund_locktime']))
        rejected()
        for _ in range(11):
            own.append_position(timestamp=int(terms['refund_locktime'])+1)
        for fields in ({'max_fee_sat':1},{'fee_sat':0}):
            assert invoke('prepare',**fields)=={'status':'review_rejected','signer_calls':0}
        refusal_modes = ('deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer')
        for mode in refusal_modes:
            result = invoke('prepare',mode=mode)
            assert result['result']['status']==('not_approved' if mode=='deny' else 'rejected'),result
            assert result['signer_calls']==int(mode in ('wrong_key','sign_tip','sign_writer')),result
            saved = invoke('inspect')
            assert saved['records'] is None and saved['pending']==0 and saved['recovery_only']
        staged = invoke('prepare')
        assert staged['result']['status']=='staged' and staged['signer_calls']==1,staged
        record, = invoke('inspect')['records']
        txid = record['txid']
        assert not own.pending_txids and own.broadcast_calls==own_broadcasts
        repacked = restore('library-restored')
        assert invoke('inspect')['records']==[record]
        refund = IndexedTransaction(txid,record['raw_hex'],
                    ((terms['refund_script'],int(terms['amount'])-300),),((funding.txid,0),))
        own.transactions[txid] = refund
        dispatch_refusals = (('deny',1000),('approve',1),('approval_tip',1000),('approval_writer',1000))
        for mode,cap in dispatch_refusals:
            denied = invoke('dispatch',mode=mode,max_fee_sat=cap)
            assert denied.get('status')=='rejected' or denied['result']['state']=='not_approved',denied
            assert not own.pending_txids and own.broadcast_calls==own_broadcasts
        sent = invoke('dispatch')
        assert sent['result']=={'state':'broadcast','outcome':{'state':'accepted','txid':txid}},sent
        assert own.pending_txids==[txid] and own.broadcast_calls==own_broadcasts+1
        assert invoke('dispatch')['result']['status']['state']=='mempool_spend'
        records = [record]
        replacements = []
        slow_recheck = None
        if args.replacement:
            for fee,increment in ((800,500),(900,100)):
                policy = {'min_fee_increment_sat':increment}
                request = {**policy,'fee_sat':fee}
                prior = refund
                calls = own.broadcast_calls
                assert invoke('prepare_replacement',**request)=={'status':'review_rejected','signer_calls':0}
                if replacements:
                    observed = invoke('dispatch_replacement',**policy)
                else:
                    assert invoke('dispatch_replacement',**policy)['status']=='rejected'
                    observed = invoke('dispatch')
                assert observed['result']['status']['txid']==prior.txid and observed['approval'] is None,observed
                prior.height = None
                for limits in ({'max_fee_sat':fee-1},{'min_fee_increment_sat':0},
                               {'min_fee_increment_sat':increment+1}):
                    assert invoke('prepare_replacement',**{**request,**limits})=={
                        'status':'review_rejected','signer_calls':0}
                if args.slow_recheck and slow_recheck is None:
                    delays = []

                    def delay(method, _params):
                        if len(delays)<9:
                            delays.append(method)
                            time.sleep(3.5)

                    before_answer = own.before_answer
                    started = time.monotonic()
                    try:
                        slowed = invoke('prepare_replacement',mode='approval_slow',**request,
                                        during=lambda: setattr(own,'before_answer',delay))
                    finally:
                        own.before_answer = before_answer
                    elapsed = time.monotonic()-started
                    assert len(delays)==9 and elapsed>=31.5,(delays,elapsed)
                    assert slowed['result']['status']=='rejected' and slowed['signer_calls']==0,slowed
                    assert invoke('inspect')['records']==records
                    slow_recheck = {'delayed_requests':len(delays),'elapsed_seconds':elapsed}
                def reappear():
                    prior.height = 0
                for mode in (*refusal_modes,'initial_stage','approval_package','sign_package'):
                    during = reappear if mode.endswith('_package') else None
                    denied = invoke('prepare_replacement',mode=mode,during=during,**request)
                    assert denied['result']['status']==('not_approved' if mode=='deny' else 'rejected'),(mode,denied)
                    assert denied['signer_calls']==int(mode in ('wrong_key','sign_tip','sign_writer','sign_package')),denied
                    prior.height = None
                    assert invoke('inspect')['records']==records
                staged = invoke('prepare_replacement',**request)
                assert staged['result']['status']=='staged' and staged['signer_calls']==1,staged
                saved = invoke('inspect')['records']
                assert saved[:-1]==records and saved[-1]['txid']==staged['result']['txid'],saved
                records = saved
                evidence = saved[-1]['body']['replacement']
                assert evidence=={'previous_txid':prior.txid,'previous_fee_sat':saved[-2]['body']['fee_sat'],
                    'min_fee_increment_sat':str(increment),'package_count':'0','package_fee_sat':'0','rbf':'not_checked'}
                restore(f'library-replacement-{fee}')
                assert invoke('inspect')['records']==records
                assert invoke('dispatch')['status']=='rejected'
                for limits in ({'max_fee_sat':fee-1},{'min_fee_increment_sat':increment+1}):
                    assert invoke('dispatch_replacement',**{**policy,**limits})['status']=='rejected'
                for mode in ('deny','approval_tip','approval_writer','approval_package'):
                    denied = invoke('dispatch_replacement',mode=mode,**policy,
                                    during=reappear if mode=='approval_package' else None)
                    if mode=='deny':
                        assert denied['result']['state']=='not_approved',denied
                    else:
                        assert denied['status']=='rejected',denied
                    prior.height = None
                    assert invoke('inspect')['records']==records
                assert not own.pending_txids and own.broadcast_calls==calls
                txid = records[-1]['txid']
                refund = IndexedTransaction(txid,records[-1]['raw_hex'],
                            ((terms['refund_script'],int(terms['amount'])-fee),),((funding.txid,0),))
                own.transactions[txid] = refund
                accepted = invoke('dispatch_replacement',**policy)
                assert accepted['result']=={'state':'broadcast','outcome':{'state':'accepted','txid':txid}},accepted
                assert own.pending_txids==[txid] and own.broadcast_calls==calls+1
                replacements.append({'evidence':evidence,'txid':txid,'wtxid':wire_hash(refund.raw),'fee_sat':fee})
        confirmed = observe_confirmation(own,refund,own.confirm(txid))
        reopened = (invoke('dispatch_replacement',**policy) if replacements else invoke('dispatch'))['result']['status']
        assert reopened['state']=='confirmed_spend' and reopened['txid']==txid and reopened['refund'] is True,reopened
        final = invoke('inspect')
        assert final['records']==records and final['recovery_only'] and final['pending']==0
        submissions = 1+len(replacements)
        assert own.broadcast_calls==own_broadcasts+submissions and len(other.calls)==peer_calls
        return {'status':'passed','source':'electrum','user_cli':False,'leg':args.leg,'reverse':args.reverse,
                'chain':own.chain,'funding':position,'refund':confirmed,'own_refund_submissions':submissions,
                'peer_electrum_requests_after_isolation':0,'prepare_refusals':list(refusal_modes),
                'dispatch_refusals':list(dispatch_refusals),'imported':imported,'repacked':repacked,
                'replacements':replacements,'slow_recheck':slow_recheck}

def run(args, helper_dir):
    destination = Path(args.report)
    with tempfile.TemporaryDirectory(prefix='purity-electrum-emergency-refund-') as temporary:
        try:
            if args.first_redeem or args.first_redeem_cli:
                from emergency_first_redeem import exercise as check
            elif args.mixed_cancel_history:
                from mixed_cancel_history import exercise_electrum as check
            elif args.funding_cancel or args.funding_cancel_cli or args.cancel_replacement or args.cancel_replacement_cli or args.cancel_reactivate:
                from emergency_funding_cancel import exercise as check
            elif args.mixed_refund_history:
                from mixed_refund_history import exercise as check
            elif args.reactivate:
                from emergency_refund_lineage import exercise as check
            else:
                check = exercise if args.user_cli or args.replacement_cli else exercise_library
            report = check(args,helper_dir,Path(temporary))
        except Exception:
            if args.keep_failure:
                retained = Path(tempfile.mkdtemp(prefix='purity-emergency-cli-failure-'))/'fixture'
                shutil.copytree(temporary,retained)
                print(f'failed fixture copied to {retained}',file=sys.stderr)
            raise
    destination.parent.mkdir(parents=True,exist_ok=True)
    with destination.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps({**{key:report[key] for key in ('status','user_cli','leg','reverse','chain')},
                      'source':report.get('chain_source',report['source'])}))
