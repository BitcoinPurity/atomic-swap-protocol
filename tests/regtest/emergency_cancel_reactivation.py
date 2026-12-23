"""Full CLI reauthorization of isolated cancellation and mature late-funding refund."""
import json
import subprocess
from pathlib import Path
from electrum_fixture import IndexedTransaction, observe_confirmation, script_hash, wire_hash
from emergency_funding_cancel import index_cancel, replace_confirmed_cancel
from funding_dispatch_reorg import replace_tip
from recovery_cli_transport import run_cli


def exercise_electrum(args,root,config,invoke,own,other,funding,unknown_transactions,events,ordinary_history):
    binary = str(Path(args.recovery_cli or 'target/debug/purity_swap_regtest_recovery').resolve())
    root.chmod(0o700)
    terms = events[2]['event']['payload']['settlement']
    trade = terms['trade_id']
    leg = args.leg
    role = 'Initiator' if leg=='first' else 'Participant'
    maker = (terms['initiator_party']=='maker')==(role=='Initiator')
    take = events[1]['event']['payload']
    scalars = {'identity':1 if maker else 2}
    for name in ('first','second'):
        refund_key = name==leg
        index = next(i for i,row in enumerate(take['keysets']) if row['chain_profile']==terms[name]['chain_profile'])
        scalars[name] = (12 if refund_key else 11) if maker else ((31 if refund_key else 30)+2*index)
    for name,value in [('journal',bytes([42])*32),('backup',bytes([59])*32),('wrong',(99).to_bytes(32,'big')),
                       *((name,scalar.to_bytes(32,'big')) for name,scalar in scalars.items())]:
        path = root/f'{name}.key'
        path.write_bytes(value)
        path.chmod(0o600)
    for name,asset in json.loads((root/'vectors'/'context.json').read_text())['assets'].items():
        (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
    cli = {'config_version':'1','journal_path':config['journal_path'],
           'checkpoint_path':config['checkpoint_path'],'journal_key_path':str(root/'journal.key')}
    path = root/'cancel-reauthorize-cli.json'
    peers = len(other.calls)
    if ordinary_history:
        initial = ordinary_history[0]['prepared']
    else:
        initial = invoke('prepare',min_fee_increment_sat=2000)
        assert initial['status']=='staged' and initial['signer_calls']==1,initial
    original = invoke('inspect_reactivation')
    previous = (original['funding_cancel_replacements'] or [original['funding_cancel']])[-1]
    prepared = invoke('prepare',replacement=True,fee_sat=int(previous['fee_sat'])+3000,max_fee_sat=20000)
    assert prepared['status']=='staged' and prepared['signer_calls']==1,prepared
    isolated = invoke('inspect_reactivation')
    competitor = unknown_transactions[-1]
    cancel_records = [isolated['funding_cancel'],*isolated['funding_cancel_replacements']]
    candidate_rows = [index_cancel(own,funding,record,isolated['frozen_funding']) for record in cancel_records]
    latest = candidate_rows[-1]
    assert not own.pending_txids and len(other.calls)==peers
    other.available = True

    chains = {'max_blocks':128,'base_asset_profile_path':str(root/'purity-asset.json'),
              'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
              **{chain.chain:chain.connection for chain in (own,other)}}
    authorize = {'operation':'authorize','trade_id':trade,'role':role,'chains':chains,
                 **{f'{name}_key_path':str(root/f'{name}.key') for name in scalars}}
    approval = {'approved_txid':latest.txid,'approved_wtxid':wire_hash(latest.raw)}

    def export(name):
        package = root/f'{name}.json'
        result = run_cli(binary,path,cli,{'operation':'export','trade_id':trade,
            'backup_key_path':str(root/'backup.key'),'package_path':str(package)})
        raw = package.read_text()
        assert set(json.loads(raw))=={'version','trade_id','ciphertext'}
        assert all(record['raw_hex'] not in raw for record in cancel_records)
        return package,result

    def ordinary(**fields):
        before = own.broadcast_calls
        result = invoke('ordinary_dispatch',**{**approval,'max_fee_sat':20000,**fields})
        return {**result,'broadcast_calls':own.broadcast_calls-before}

    package,exported = export('isolated-cancel')
    immutable = ('frozen_funding','funding_cancel','funding_cancel_replacements','emergency_funding_cancel',
                 'emergency_funding_cancel_replacements','local_abort_event','funding_cancel_record',
                 'secret_exposure_possible')
    if args.multi_inputs:
        immutable += ('funding_input_locators',)
    phases,dispatch_refusals,earlier_observations,history_mutations = [],[],[],[]
    unknown_checks = []
    refund_gate_checks = []
    positions = {}
    if ordinary_history:
        for mode in ('truncate','reorder','predecessor','minimum','initial','approval','termination'):
            result = invoke('tamper_cancel_history',mode=mode)
            assert result=={'rejected':True,'state_preserved':True,'pending_preserved':True},(mode,result)
            history_mutations.append({'scope':'isolated','mode':mode,'result':result})
    for phase,expected in (
        ('unbroadcast','broadcast_accepted'),('mempool','cancel_in_mempool'),
        ('confirmed','cancel_confirmed'),('confirmed_reimport','cancel_confirmed'),
        ('late_funding','original_confirmed_needs_refund'),('late_refund','original_confirmed_needs_refund'),
    ):
        if phase=='confirmed':
            positions['cancel'] = observe_confirmation(own,latest,own.confirm(latest.txid))
        if phase=='confirmed_reimport':
            package,_ = export('confirmed-active')
        if phase=='late_funding':
            package,_ = export('confirmed-again')
            positions['funding'] = replace_confirmed_cancel(own,funding,latest)
        if phase=='late_refund':
            package,_ = export('late-active')
        cli.update(journal_path=str(root/f'{phase}.sqlite'),checkpoint_path=str(root/f'{phase}-checkpoint.sqlite'))
        imported = run_cli(binary,path,cli,{'operation':'import','backup_key_path':str(root/'backup.key'),'package_path':str(package)})
        assert imported['recovery_only'] and imported['pending_count']==0
        config.update(journal_path=cli['journal_path'],checkpoint_path=cli['checkpoint_path'])
        if phase=='late_refund':
            term = terms[leg]
            for _ in range(11):
                own.append_position(timestamp=int(term['refund_locktime'])+2)
            staged = invoke('prepare',refund_recovery=True,fee_sat=300,max_fee_sat=1000)
            assert staged['result']['status']=='staged',staged
            row, = invoke('inspect',refund_recovery=True)['records']
            refund = IndexedTransaction(row['txid'],row['raw_hex'],
                ((term['refund_script'],int(term['amount'])-300),),((funding.txid,0),))
            own.transactions[refund.txid] = refund
        before = invoke('inspect_reactivation')
        for field in immutable:
            assert before[field]==isolated[field],field
        calls = own.broadcast_calls
        negatives = []
        for mode,during in (('deny',None),('wrong_key',None),('approval_tip',other.append_position),
                            ('approval_writer',lambda:invoke('inspect'))):
            command = {**authorize,'first_key_path':str(root/'wrong.key')} if mode=='wrong_key' else authorize
            result = run_cli(binary,path,cli,command,mode,during)
            assert result['exit_code']==int(mode!='deny'),result
            view = invoke('inspect_reactivation')
            assert view['recovery_only'] and not view['pending_action_ids']
            for field in (*immutable,'refund_attempts','recovery_authorizations'):
                assert view[field]==before[field],field
            negatives.append({'mode':mode,'result':result,'view':view})
        approved = run_cli(binary,path,cli,authorize,'approve')
        assert approved['exit_code']==0 and approved['result']['status']=='authorized',approved
        assert own.broadcast_calls==calls
        active = invoke('inspect_reactivation')
        assert active['recovery_only'] is False
        if phase=='unbroadcast':
            if ordinary_history:
                for mode in ('truncate','reorder','predecessor','minimum','initial','approval','termination'):
                    result = invoke('tamper_cancel_history',mode=mode)
                    assert result=={'rejected':True,'state_preserved':True,'pending_preserved':True},(mode,result)
                    history_mutations.append({'scope':'active','mode':mode,'result':result})
            for row in candidate_rows[:-1]:
                row.height = 0
                result = ordinary(allow_broadcast=True)
                assert result=={'status':'cancel_in_mempool','broadcast_calls':0},result
                assert own.pending_txids==[row.txid]
                earlier_observations.append({'txid':row.txid,'result':result})
                row.height = None
            for label,fields in (
                ('denied',{'allow_broadcast':False}),('wrong_txid',{'approved_txid':candidate_rows[0].txid}),
                ('wrong_witness',{'approved_wtxid':'00'*32}),('fee_cap',{'max_fee_sat':8000}),
            ):
                result = ordinary(**{'allow_broadcast':True,**fields})
                assert result=={'status':'local_policy_rejected','broadcast_calls':0},result
                dispatch_refusals.append({'mode':label,**result})
            competitor.height = 0
            result = ordinary(allow_broadcast=True)
            assert result=={'status':'local_policy_rejected','broadcast_calls':0},result
            dispatch_refusals.append({'mode':'unknown_spend',**result})
            competitor.height = None
            if args.unknown_inputs:
                unknown_checks = exercise_unknown_input(own,competitor,isolated,ordinary)
                if args.multi_inputs:
                    for mode,rows in (('unknown_first',unknown_transactions[:1]),('unknown_split',unknown_transactions)):
                        for row in rows:
                            row.height = 0
                        observed = ordinary(allow_broadcast=True)
                        assert observed=={'status':'local_policy_rejected','broadcast_calls':0},observed
                        unknown_checks.append({'mode':mode,'txids':own.pending_txids,**observed})
                        for row in rows:
                            row.height = None
        dispatched = ordinary(allow_broadcast=phase=='unbroadcast')
        assert dispatched=={'status':expected,'broadcast_calls':int(phase=='unbroadcast')},(phase,dispatched)
        refund_dispatch = None
        if phase=='late_refund':
            request = {'refund_recovery':True,'allow_broadcast':True,'approved_txid':refund.txid,
                       'approved_wtxid':wire_hash(refund.raw),'max_fee_sat':1000}
            if args.unknown_inputs and not ordinary_history and leg=='first' and not args.reverse:
                calls = own.broadcast_calls
                height = funding.height
                funding.height = height+1
                try:
                    try:
                        invoke('ordinary_dispatch',**request)
                    except subprocess.CalledProcessError as error:
                        assert error.stderr.strip()=='Error: Backend',error.stderr
                    else:
                        raise AssertionError('refund accepted a changed funding confirmation position')
                finally:
                    funding.height = height
                refused = invoke('ordinary_dispatch',**{**request,'approved_wtxid':'00'*32})
                assert refused=={'status':'rejected','broadcast_calls':1},refused
                assert own.broadcast_calls==calls and not own.pending_txids
                assert invoke('inspect_reactivation')==active
                refund_gate_checks = [
                    {'case':'funding_position_changed','error':'Backend','electrum_submissions':0},
                    {'case':'wrong_witness','status':'rejected','electrum_submissions':0},
                ]
            refund_dispatch = invoke('ordinary_dispatch',**request)
            assert refund_dispatch=={'status':'broadcast_accepted','broadcast_calls':1},refund_dispatch
            positions['refund'] = observe_confirmation(own,refund,own.confirm(refund.txid))
            assert invoke('ordinary_dispatch',refund_recovery=True)['status']=='confirmed'
        final = invoke('inspect_reactivation')
        for field in immutable:
            assert final[field]==before[field],field
        phases.append({'phase':phase,'before':before,'refusals':negatives,'approved':approved,'active':active,
                       'ordinary_dispatch':dispatched,'refund_dispatch':refund_dispatch,'final':final})
    result = {'cancel_reactivation':True,'peer_electrum_reconnected':True,'role':role,'isolated':isolated,
            'initial':initial,'prepared':prepared,'exported':exported,'dispatch_refusals':dispatch_refusals,
            'earlier_observations':earlier_observations,'phases':phases,'positions':positions,
            'ordinary_history':bool(ordinary_history),'ordinary_prepared_history':ordinary_history,
            'history_downgrade_checks':history_mutations,'refund_gate_checks':refund_gate_checks}
    if args.unknown_inputs:
        result.update(ordinary_unknown_inputs=True,unknown_input_checks=unknown_checks,
                      unknown_input_transaction={'txid':competitor.txid,'raw_hex':competitor.raw,'fee_sat':'16000'})
        if args.multi_inputs:
            result['unknown_input_transactions'] = [
                {'txid':row.txid,'raw_hex':row.raw,'fee_sat':'1000','prevouts':[prevout]}
                for row,prevout in zip(unknown_transactions,isolated['frozen_funding']['prevouts'],strict=True)]
            result['unknown_input_transaction'] = result['unknown_input_transactions'][-1]
    return result


def exercise_unknown_input(own,competitor,isolated,ordinary):
    original_script = script_hash(isolated['frozen_funding']['prevouts'][-1]['script_pubkey'])
    listed = False

    def hide_spender(method,params):
        if params!=[original_script]:
            return
        if method=='blockchain.scripthash.get_history':
            competitor.height = None
        elif method=='blockchain.scripthash.listunspent':
            competitor.height = 0

    def add_after_unspent(method,params):
        nonlocal listed
        if params!=[original_script]:
            return
        if method=='blockchain.scripthash.listunspent':
            listed = True
        elif method=='blockchain.scripthash.get_history' and listed:
            competitor.height = 0

    checks = []
    for mode,callback,expected in (
        ('missing_spender',hide_spender,'State'),('unknown_after_utxo',add_after_unspent,'Backend'),
    ):
        calls = own.broadcast_calls
        previous = own.before_answer
        own.before_answer = callback
        try:
            try:
                ordinary(allow_broadcast=True)
            except subprocess.CalledProcessError as error:
                assert error.stderr.strip()==f'Error: {expected}',(mode,error.stderr)
            else:
                raise AssertionError(f'{mode} accepted an inconsistent index')
            assert competitor.height==0 and own.broadcast_calls==calls
        finally:
            own.before_answer = previous
            competitor.height = None
        checks.append({'mode':mode,'error':expected,'broadcast_calls':0})
    competitor.height = 0
    position = observe_confirmation(own,competitor,own.confirm(competitor.txid))
    result = ordinary(allow_broadcast=True)
    assert result=={'status':'local_policy_rejected','broadcast_calls':0},result
    replace_tip(own,competitor)
    checks.append({'mode':'unknown_confirmed','position':position,**result})
    return checks
