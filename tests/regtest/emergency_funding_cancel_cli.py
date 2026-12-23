"""User CLI coverage for an isolated funding cancellation and late refund."""
import json
import subprocess
from pathlib import Path

from electrum_fixture import observe_confirmation
from emergency_funding_cancel import index_cancel, refund_confirmed_funding, replace_confirmed_cancel
from recovery_cli_transport import run_cli


def exercise(args,root,config,invoke,own,funding,competitor,terms):
    binary = str(Path(args.recovery_cli or 'target/debug/purity_swap_regtest_recovery').resolve())
    root.chmod(0o700)
    context = json.loads((root/'vectors'/'context.json').read_text())
    for name, asset in context['assets'].items():
        (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
    scalar = 10 if own.chain=='purity' else 20
    for name,value in [('journal',bytes([42])*32),('input',scalar.to_bytes(32,'big')),
                       ('wrong',(99).to_bytes(32,'big')),('backup',bytes([59])*32)]:
        key = root/f'{name}.key'
        key.write_bytes(value)
        key.chmod(0o600)
    cli = {'config_version':'1','journal_path':config['journal_path'],
           'checkpoint_path':config['checkpoint_path'],'journal_key_path':str(root/'journal.key')}
    path = root/'cancel-cli.json'
    chain = {'base_asset_profile_path':str(root/'purity-asset.json'),'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
             'purity_profile_path':str(root/'purity.json'),'bitcoin_profile_path':str(root/'bitcoin.json'),
             'electrum_url':config['electrum_url']}
    trade = config['trade_id']
    replacement = args.cancel_replacement_cli
    common = {'trade_id':trade,'chain':chain,'max_fee_sat':20000 if replacement else 10000,'min_fee_increment_sat':1000}
    review = {**common,'operation':'emergency_funding_cancel_review','fee_sat':6000,
              'return_script_pubkey':config['return_script']}
    keys = [str(root/'input.key')]
    if args.leg=='second' and own.chain=='purity':
        keys.insert(0,str(root/'wrong.key'))
    prepare = {**review,'operation':'emergency_funding_cancel_prepare','input_key_paths':keys}
    dispatch = {**common,'operation':'emergency_funding_cancel_dispatch'}
    before = invoke('inspect')
    refusals = []

    def observation():
        return run_cli(binary,path,cli,{'operation':'inspect','trade_id':trade})

    def reject(request,mode,scope=None):
        previous = invoke('inspect')
        calls = own.broadcast_calls
        path.write_text(json.dumps({**(scope or cli),'command':request}))
        result = subprocess.run([binary,'--config',str(path)],capture_output=True,text=True,timeout=45)
        assert result.returncode==1 and not result.stdout,(mode,result.stdout,result.stderr)
        assert invoke('inspect')==previous and own.broadcast_calls==calls
        refusals.append({'mode':mode,'operation':request['operation'],'exit_code':1,'diagnostic':result.stderr.strip()})

    reject(review,'no_termination',{**cli,'journal_path':str(root/'pre-abort.sqlite'),
                                    'checkpoint_path':str(root/'pre-abort-checkpoint.sqlite')})
    initial = None
    older = None
    initial_state = None
    if replacement:
        base_prepare,base_dispatch = prepare,dispatch
        prefix = 'emergency_funding_cancel_replacement'
        review = {**common,'operation':prefix+'_review','fee_sat':9000}
        prepare = {**review,'operation':prefix+'_prepare','input_key_paths':keys}
        dispatch = {**common,'operation':prefix+'_dispatch'}
        if before['candidate'] is None:
            reject(review,'no_initial_candidate')
            initial = run_cli(binary,path,cli,{**base_prepare,'min_fee_increment_sat':2000},'approve')
            assert initial['exit_code']==0 and initial['result']['status']=='staged',initial
        else:
            initial = {'ordinary_import':True}
        before = invoke('inspect')
        initial_state = before
        older = index_cancel(own,funding,before['candidate'],before['frozen'])
        older.height = 0
        reject(review,'older_candidate_visible')
        older.height = None
        reject({**review,'fee_sat':7999},'inherited_minimum')
    saved_funding = before['frozen']
    original_fee = sum(int(row['amount_sat']) for row in saved_funding['prevouts'])-sum(value for _,value in funding.outputs)
    for field,value in [('fee_sat',0),('fee_sat',original_fee+999),('max_fee_sat',1),('min_fee_increment_sat',0),
                        ('return_script_pubkey','0014'+'00'*20),('input_key_paths',[]),('secret_path',str(root/'wrong.key'))]:
        reject({**prepare,field:value},field)
    funding.height = 0
    reject(review,'funding_visible')
    funding.height = None
    view = run_cli(binary,path,cli,review)
    assert view['status']=='review_only' and view['reusable_after_restart'] is False
    assert invoke('inspect')==before

    def appear():
        (older if replacement else funding).height = 0

    change_mode = 'approval_cancel' if replacement else 'approval_funding'
    callbacks = {'approval_tip':own.append_position,'approval_writer':observation,change_mode:appear}
    prepares = []
    modes = ['deny','wrong_context','eof','stale_context','wrong_key',*callbacks]
    if args.leg=='first' and not args.reverse:
        modes.append('timeout')
    calls = own.broadcast_calls
    for mode in modes:
        request = {**prepare,'input_key_paths':[str(root/'wrong.key')]} if mode=='wrong_key' else prepare
        result = run_cli(binary,path,cli,request,mode,callbacks.get(mode),
                         approval_context=view['context'] if mode=='stale_context' else None)
        assert result['exit_code']==int(mode=='wrong_key' or mode in callbacks),result
        assert invoke('inspect')==before and own.broadcast_calls==calls
        funding.height = None
        if older is not None:
            older.height = None
        prepares.append({'mode':mode,'observed':observation(),**result})

    prepared = run_cli(binary,path,cli,prepare,'approve')
    assert prepared['exit_code']==0 and prepared['result']['status']=='staged',prepared
    saved = invoke('inspect')
    staged_rows = []
    if replacement:
        previous = initial_state['candidate']
        for fee in (9000,11000,13000):
            if fee!=9000:
                prepared = run_cli(binary,path,cli,{**prepare,'fee_sat':fee},'approve')
                assert prepared['exit_code']==0 and prepared['result']['status']=='staged',prepared
                updated = invoke('inspect')
                assert updated['candidate']==saved['candidate'] and updated['replacements'][:-1]==saved['replacements']
                assert updated['replacement_approvals'][:-1]==saved['replacement_approvals']
                saved = updated
            record = saved['replacements'][-1]
            assert record['previous_txid']==previous['txid'] and record['txid']==prepared['result']['txid']
            assert record['fee_sat']==str(fee)
            assert saved['replacement_approvals'][-1]=={
                'body':prepared['review']['review'],'context':prepared['review']['context'],'txid':record['txid']}
            index_cancel(own,funding,record,saved['frozen'])
            staged_rows.append({'prepared':prepared,'record':record})
            previous = record
        cancel = own.transactions[record['txid']]
        reject(base_dispatch,'wrong_dispatch_operation')
        reject({**dispatch,'min_fee_increment_sat':2001},'replacement_increment')
    else:
        cancel = index_cancel(own,funding,saved['candidate'],saved['frozen'])
        assert prepared['review']['review']==saved['approval']['body'] and prepared['review']['context']==saved['approval']['context']
    assert prepared['result']['txid']==cancel.txid and saved['frozen']==saved_funding
    assert not own.pending_txids and own.broadcast_calls==calls
    for field,value in [('max_fee_sat',1),('min_fee_increment_sat',6000),('fee_sat',6000),
                        ('input_key_paths',keys),('return_script_pubkey',config['return_script'])]:
        reject({**dispatch,field:value},'dispatch_'+field)
    reject(prepare,'previous_candidate_fee')

    imports = []
    for name in ('once','twice'):
        package = root/f'cancel-cli-{name}.json'
        fields = {'backup_key_path':str(root/'backup.key'),'package_path':str(package)}
        exported = run_cli(binary,path,cli,{'operation':'export','trade_id':trade,**fields})
        assert set(json.loads(package.read_text()))=={'version','trade_id','ciphertext'}
        assert cancel.raw not in package.read_text()
        if replacement:
            assert all(row['record']['raw_hex'] not in package.read_text() for row in staged_rows)
        cli.update(journal_path=str(root/f'cancel-cli-{name}.sqlite'),
                   checkpoint_path=str(root/f'cancel-cli-{name}-checkpoint.sqlite'))
        imported = run_cli(binary,path,cli,{'operation':'import',**fields})
        config.update(journal_path=cli['journal_path'],checkpoint_path=cli['checkpoint_path'])
        assert imported['recovery_only'] and imported['pending_count']==0
        assert invoke('inspect')==saved
        imports.append({'exported':exported,'imported':imported,'encrypted_package':True})

    competitor.height = 0
    result = run_cli(binary,path,cli,dispatch)
    assert result['dispatch']['state']=='observed' and result['dispatch']['status']['status']=={
        'state':'unknown_spend','txid':competitor.txid},result
    assert invoke('inspect')==saved and result['recovery_only'] and result['pending_count']==0
    unknown = {'txid':competitor.txid,'result':result,'state_preserved':True}
    competitor.height = None
    older_observation = None
    if replacement:
        older.height = 0
        older_observation = run_cli(binary,path,cli,dispatch)
        assert older_observation['dispatch']['state']=='observed'
        assert older_observation['dispatch']['status']['status']=={'state':'cancel_mempool','txid':older.txid}
        assert invoke('inspect')==saved
        older.height = None
    dispatches = []
    last_context = prepared['review']['context']
    for mode in ('deny','wrong_context','eof','preparation_context','stale_context',*callbacks):
        approval = prepared['review']['context'] if mode=='preparation_context' else last_context if mode=='stale_context' else None
        result = run_cli(binary,path,cli,dispatch,mode,callbacks.get(mode),approval_context=approval)
        assert result['exit_code']==int(mode in callbacks),result
        if result['result'] is not None:
            assert result['result']['dispatch']['state']=='not_approved'
        assert result['review']['context']!=last_context
        last_context = result['review']['context']
        funding.height = None
        if older is not None:
            older.height = None
        assert invoke('inspect')==saved and not own.pending_txids and own.broadcast_calls==calls
        dispatches.append({'mode':mode,'observed':observation(),**result})
    sent = run_cli(binary,path,cli,dispatch,'approve')
    assert sent['exit_code']==0 and sent['result']['dispatch']['outcome']=={'state':'accepted','txid':cancel.txid},sent
    repeated = run_cli(binary,path,cli,dispatch)
    assert repeated['dispatch']['state']=='observed' and repeated['dispatch']['status']['status']['state']=='cancel_mempool'
    absent = None
    if replacement:
        cancel.height = None
        reject({**review,'fee_sat':15000},'prior_submission')
        absent = run_cli(binary,path,cli,dispatch)['dispatch']
        assert absent['state']=='observed' and absent['status']['status']=={'state':'unspent'}
        assert absent['status']['submission']=='accepted'
        cancel.height = 0
    position = observe_confirmation(own,cancel,own.confirm(cancel.txid))
    confirmed = run_cli(binary,path,cli,dispatch)
    assert confirmed['dispatch']['status']['status']['state']=='cancel_confirmed'
    original_position = replace_confirmed_cancel(own,funding,cancel)
    late = run_cli(binary,path,cli,dispatch)
    assert late['dispatch']['state']=='observed' and late['dispatch']['status']['status']['state']=='funding_confirmed'
    reject(prepare,'late_funding')
    refund = refund_confirmed_funding(own,funding,terms,invoke)
    final = invoke('inspect')
    assert final==saved
    result = {'user_cancel_cli':True,'review_only':view,'refusals':refusals,'prepare_rejections':prepares,
            'prepared':prepared,'saved':saved,'imports':imports,'dispatch_rejections':dispatches,
            'sent':sent,'repeated':repeated,'confirmed':confirmed,'cancel_confirmation':position,
            'late_funding':late,'late_funding_confirmation':original_position,
            **refund,'final':final,'unknown_observation':unknown,'signing_key_count':len(keys)}
    if replacement:
        result.update(user_replacement_cli=True,initial=initial,first=initial_state,staged_rows=staged_rows,
                      older_observation=older_observation,absent=absent)
    return result
