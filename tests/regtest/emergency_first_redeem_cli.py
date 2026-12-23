"""User CLI Participant redemption; source and signing keys are public fixtures."""
import json
import subprocess
from pathlib import Path
from electrum_fixture import IndexedTransaction, observe_confirmation
from recovery_cli_transport import run_cli


def exercise(root, fixture, inspect, first, funding, terms, source, observed, check_timeout, *, recovery_cli=None):
    binary = str(Path(recovery_cli or 'target/debug/purity_swap_regtest_recovery').resolve())
    root.chmod(0o700)
    context = json.loads((root/'vectors'/'context.json').read_text())
    for name, asset in context['assets'].items():
        (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
    for name, value in [('journal', bytes([42])*32), ('redeem', int(fixture['redeem_scalar']).to_bytes(32, 'big')),
                        ('wrong', (99).to_bytes(32, 'big')), ('backup', bytes([59])*32)]:
        path = root/f'{name}.key'; path.write_bytes(value); path.chmod(0o600)
    config = {'config_version': '1', 'journal_path': fixture['journal_path'],
              'checkpoint_path': fixture['checkpoint_path'], 'journal_key_path': str(root/'journal.key')}
    path = root/'emergency-redeem-cli.json'
    chain = {'base_asset_profile_path': str(root/'purity-asset.json'),
             'quote_asset_profile_path': str(root/'bitcoin-asset.json'),
             'purity_profile_path': str(root/'purity.json'),
             'bitcoin_profile_path': str(root/'bitcoin.json'),
             'electrum_url': fixture['electrum_url']}
    command = {'operation': 'emergency_first_redeem_prepare', 'trade_id': terms['trade_id'],
               'chain': chain, 'redeem_key_path': str(root/'redeem.key'), 'fee_sat': 300, 'max_fee_sat': 1000}
    def observation():
        result = run_cli(binary, path, config, {'operation': 'inspect', 'trade_id': terms['trade_id']})
        assert '07'*32 not in json.dumps(result) and 'secret_hex' not in json.dumps(result)
        return result
    def static_reject(request, overrides=None):
        path.write_text(json.dumps({**config, **(overrides or {}), 'command': request}))
        result = subprocess.run([binary, '--config', str(path)], capture_output=True, text=True, timeout=45)
        assert result.returncode == 1 and result.stdout == ''
        return {'exit_code': result.returncode, 'diagnostic': result.stderr.strip()}
    def private_output(result):
        encoded = json.dumps(result)
        assert '07'*32 not in encoded and 'raw_hex' not in encoded and 'secret_hex' not in encoded
        return result
    before = observation()
    missing = static_reject(command, {'journal_path':str(root/'without-secret.sqlite'),
                                     'checkpoint_path':str(root/'without-secret-checkpoint.sqlite')})
    wrong_role = static_reject(command, {'journal_path':str(root/'first-stage.sqlite'),
                                        'checkpoint_path':str(root/'first-checkpoint.sqlite')})
    fee_rejections = [static_reject({**command, **fee}) for fee in [{'fee_sat':0}, {'max_fee_sat':1}]]
    assert observation()['revision'] == before['revision']
    view_command = {k:v for k,v in command.items() if k!='redeem_key_path'}
    view_command['operation'] = 'emergency_first_redeem_review'
    view = private_output(run_cli(binary, path, config, view_command))
    assert view['status']=='review_only' and view['reusable_after_restart'] is False
    assert not observation()['emergency_first_redeem_staged']
    rejected = []
    modes = ['deny','wrong_context','eof','stale_review','wrong_key','approval_tip','approval_writer']
    if check_timeout:
        modes.append('timeout')
    for mode in modes:
        request = {**command,'redeem_key_path':str(root/'wrong.key')} if mode=='wrong_key' else command
        during = first.append_position if mode=='approval_tip' else observation if mode=='approval_writer' else None
        result = private_output(run_cli(binary, path, config, request, mode, during,
                              approval_context=view['context'] if mode=='stale_review' else None))
        assert result['exit_code']==(1 if mode in ['wrong_key','approval_tip','approval_writer'] else 0),result
        current = observation()
        assert current['recovery_only'] and current['pending_count']==0 and not current['emergency_first_redeem_staged']
        assert current['revision']==before['revision']
        rejected.append({'mode':mode,'observed':current,**result})
    prepared = private_output(run_cli(binary, path, config, command, 'approve'))
    assert prepared['exit_code']==0 and prepared['result']['status']=='staged'
    candidate = inspect('inspect');record,queued=candidate['record'],candidate['queued']
    assert prepared['result']['txid']==queued['txid']==record['txid']
    assert queued['txid'] not in first.pending_txids
    first_terms=terms['first']
    redeem=IndexedTransaction(queued['txid'],queued['raw_hex'],
        ((first_terms['payout_script'],int(first_terms['amount'])-300),),((funding.txid,0),))
    first.transactions[redeem.txid]=redeem
    calls=first.broadcast_calls
    duplicate = static_reject(command)
    package = root/'cli-emergency-redeem-package.json'
    exported = private_output(run_cli(binary, path, config, {'operation':'export','trade_id':terms['trade_id'],
        'backup_key_path':str(root/'backup.key'),'package_path':str(package)}))
    config.update(journal_path=str(root/'cli-restored.sqlite'),checkpoint_path=str(root/'cli-restored-checkpoint.sqlite'))
    imported = private_output(run_cli(binary, path, config, {'operation':'import',
        'backup_key_path':str(root/'backup.key'),'package_path':str(package)}))
    fixture.update(journal_path=config['journal_path'],checkpoint_path=config['checkpoint_path'])
    assert imported['recovery_only'] and imported['pending_count']==0 and imported['emergency_first_redeem_staged']
    recovered = inspect('inspect');assert recovered['record']==record and recovered['queued']==queued
    dispatch = {'operation':'emergency_first_redeem_dispatch','trade_id':terms['trade_id'],'chain':chain,'max_fee_sat':1000}
    small_cap = static_reject({**dispatch,'max_fee_sat':1})
    dispatch_rejected=[];old_context=None
    for mode in ['deny','wrong_context','eof','stale_context','approval_tip','approval_writer']:
        during = first.append_position if mode=='approval_tip' else observation if mode=='approval_writer' else None
        result = private_output(run_cli(binary, path, config, dispatch, mode, during,
                              approval_context=old_context if mode=='stale_context' else None))
        assert result['exit_code']==(1 if mode in ['approval_tip','approval_writer'] else 0),result
        if old_context is not None:
            assert old_context!=result['review']['context']
        old_context=result['review']['context']
        current=observation()
        assert current['recovery_only'] and current['pending_count']==0 and current['emergency_first_redeem_staged']
        assert not first.pending_txids and first.broadcast_calls==calls
        dispatch_rejected.append({'mode':mode,'observed':current,**result})
    sent = private_output(run_cli(binary, path, config, dispatch, 'approve'))
    assert sent['exit_code']==0 and sent['result']['dispatch']['outcome']=={'state':'accepted','txid':queued['txid']}
    mempool = private_output(run_cli(binary, path, config, dispatch))
    assert mempool['dispatch']['status']['state']=='mempool_spend'
    position=observe_confirmation(first,redeem,first.confirm(redeem.txid))
    confirmed = private_output(run_cli(binary, path, config, dispatch))
    assert confirmed['dispatch']['status']['state']=='confirmed_spend' and confirmed['dispatch']['status']['refund'] is False
    final = observation();final_candidate=inspect('inspect')
    assert final['recovery_only'] and final['pending_count']==0 and final['emergency_first_redeem_staged']
    assert final_candidate['record']==record and final_candidate['queued']==queued
    assert first.broadcast_calls==calls+1
    return {'user_cli':True,'source':source,'observed':observed,'redeem_confirmation':position,
            'missing_secret':missing,'wrong_role':wrong_role,'fee_rejections':fee_rejections,'review_only':view,
            'prepare_rejections':rejected,'prepared':prepared,'candidate':candidate,'duplicate':duplicate,
            'exported':exported,'imported':imported,'recovered':recovered,'dispatch_fee_rejection':small_cap,
            'dispatch_rejections':dispatch_rejected,'sent':sent,'mempool':mempool,'confirmed':confirmed,
            'final':final,'final_candidate':final_candidate,'private_cli_output':True}
