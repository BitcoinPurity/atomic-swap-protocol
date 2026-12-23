"""Actual counterparty refund in mempool; no production policy bypass is claimed."""
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from checkpoint_matrix import snapshot
from electrum_fixture import IndexedTransaction, observe_confirmation, run_public_fixture, script_hash, wire_hash


def adversarial_refund_candidate(env, terms, chain, funding, fee):
    term = terms['first']
    events = json.loads(Path(env['PURITY_REGTEST_EVENTS_PATH']).read_text())
    take = events[1]['event']
    keyset = next(i for i,value in enumerate(take['payload']['keysets']) if value['chain_profile']==term['chain_profile'])
    scalar = 12 if terms['initiator_party']=='maker' else 31+2*keyset
    (prev_txid,prev_vout), = funding.inputs
    script,amount = chain.transactions[prev_txid].outputs[prev_vout]
    proof = {'frozen_funding':{'txid':funding.txid,'raw_hex':funding.raw,
            'prevouts':[{'txid':prev_txid,'vout':str(prev_vout),'script_pubkey':script,'amount_sat':str(amount)}]},
            'funding_released':False,'pending_funds':0,'funding_input_locators':{'funding_txid':funding.txid}}
    result = subprocess.run(['node','tests/regtest/adversarial_refund.mjs','--public-regtest-fixtures'],
        input=json.dumps({'profile':json.loads(chain.profile_path.read_text()),'terms':terms,
                          'funding':proof,'fee':str(fee),'scalar':scalar}),text=True,capture_output=True,timeout=30,check=True)
    refund = json.loads(result.stdout)
    opponent = IndexedTransaction(refund['txid'],refund['raw_hex'],((refund['destination'],int(refund['amount_sat'])),),
                                  ((funding.txid,0),))
    chain.transactions[opponent.txid] = opponent
    return opponent


def advance_mtp(chain, timestamp):
    for _ in range(11):
        chain.append_position(timestamp=timestamp)
    current = chain.query('blockchain.headers.subscribe')
    headers = chain.query('blockchain.block.headers',current['height']-10,11)['hex']
    mtp = sorted(int.from_bytes(bytes.fromhex(headers[i+136:i+144]),'little') for i in range(0,len(headers),160))[5]
    assert mtp==timestamp
    return {'height':current['height'],'block_hash':wire_hash(current['hex']),'mtp':mtp}


def exercise_electrum(args, env, terms, chain, funding, funding_position, second_redeem, queued, dispatch):
    opponent = adversarial_refund_candidate(env,terms,chain,funding,150)
    lock = terms['first']['refund_locktime']
    tip = advance_mtp(chain,int(lock)+1)
    assert chain.query('blockchain.transaction.broadcast',opponent.raw)==opponent.txid
    baseline = chain.broadcast_calls,chain.quote_calls
    assert chain.pending_txids==[opponent.txid]
    assert not chain.query('blockchain.scripthash.listunspent',script_hash(funding.outputs[0][0]))
    read = {**dispatch,'first_backend':chain.connection,'refund':False,
            'observed_at_utc':int(time.time())}
    guard = run_public_fixture(args.spend_helper,env=env,operation='dispatch_first_redeem',**read)
    assert guard['status']=='conflicting_mempool_spend' and not guard['confirmation_recorded'],guard
    assert (chain.broadcast_calls,chain.quote_calls)==baseline and chain.pending_txids==[opponent.txid]
    recovery = None
    if getattr(args,'protective_refund_cli',None):
        from recovery_cli_transport import run_cli
        vectors = Path(env['PURITY_REGTEST_EVENTS_PATH']).parent
        working = vectors.parent
        directory = working/'protective-recovery'
        directory.mkdir(mode=0o700)
        journal_key,backup_key = (directory/name for name in ('journal.key','backup.key'))
        for key,value in ((journal_key,42),(backup_key,57)):
            key.touch(mode=0o600)
            key.write_bytes(bytes([value])*32)
        config = {'config_version':'1','journal_key_path':str(journal_key),
                  'journal_path':dispatch['participant_journal_path'],'checkpoint_path':dispatch['checkpoint_path']}
        root_path = directory/'config.json'
        root_path.touch(mode=0o600)
        package = {'backup_key_path':str(backup_key),'package_path':str(directory/'package.json')}
        trade = {'trade_id':terms['trade_id']}
        run_cli(args.protective_refund_cli,root_path,config,{'operation':'export',**trade,**package})
        restored = {**config,'journal_path':str(directory/'restored.sqlite'),
                    'checkpoint_path':str(directory/'restored-checkpoint.sqlite')}
        imported = run_cli(args.protective_refund_cli,root_path,restored,{'operation':'import',**package})
        assert imported['recovery_only'] and imported['pending_count']==0
        assets = {}
        for name,row in json.loads((vectors/'context.json').read_text())['assets'].items():
            asset = directory/f'{name}-asset.json'
            asset.write_text(json.dumps(row['asset']))
            assets[name] = str(asset)
        selected = {'base_asset_profile_path':assets['purity'],'quote_asset_profile_path':assets['bitcoin'],
                    'purity_profile_path':str(working/'purity.json'),'bitcoin_profile_path':str(working/'bitcoin.json'),
                    'electrum_url':chain.connection['electrum_url']}
        command = {**trade,'chain':selected,'max_fee_sat':1000}
        before = snapshot(restored['journal_path'],restored['checkpoint_path'])
        reads = len(chain.calls)
        try:
            run_cli(args.protective_refund_cli,root_path,restored,{**command,'min_fee_increment_sat':100,
                    'operation':'emergency_first_redeem_refund_replacement_dispatch'})
        except subprocess.CalledProcessError as result:
            assert result.returncode==1 and not result.stdout and 'electrum_conflict_policy' in result.stderr
        else:
            raise AssertionError('Electrum conflict replacement unexpectedly accepted')
        assert len(chain.calls)==reads and snapshot(restored['journal_path'],restored['checkpoint_path'])==before
        observation = run_cli(args.protective_refund_cli,root_path,restored,{**command,'operation':'emergency_first_redeem_dispatch'})
        assert observation['dispatch']=={'state':'observed','status':{'state':'mempool_spend','txid':opponent.txid,'refund':True}},observation
        assert observation['recovery_only'] and observation['pending_count']==0
        after = snapshot(restored['journal_path'],restored['checkpoint_path'])
        assert after['trades']==before['trades'] and after['outbox']==before['outbox']
        assert after['pending'] is None and after['actual_digest']==after['current_digest']
        assert (chain.broadcast_calls,chain.quote_calls)==baseline and chain.pending_txids==[opponent.txid]
        recovery = {'recovery_only':True,'conflict_replacement_refused':True,'funds_broadcast':0,
                    'opposing_refund_observed':opponent.txid,'journal_preserved':True}

    winner = opponent
    if args.refund_competition=='always':
        winner = chain.transactions[queued['txid']]
        chain.replacements[winner.txid] = opponent.txid
        assert chain.query('blockchain.transaction.broadcast',winner.raw)==winner.txid
    position = observe_confirmation(chain,winner,chain.confirm(winner.txid))
    verified = run_public_fixture(args.spend_helper,env=env,operation='dispatch_first_redeem',**read)
    if winner is opponent:
        assert verified['status']=='revalidation_required' and verified['reorg_pending'],verified
    else:
        assert verified['status']=='confirmed' and verified['historical_block_hash']==position['block_hash'],verified
    assert (chain.broadcast_calls,chain.quote_calls)==(baseline[0]+int(winner is not opponent),baseline[1])
    assert not chain.pending_txids
    return {'status':'passed','source':'electrum','mode':args.refund_competition,'reverse':args.reverse,
            'trade_id':terms['trade_id'],'funding':funding_position,'second_redeem':second_redeem,'first_spend':position,
            'refund_txid':opponent.txid,'refund_wtxid':wire_hash(opponent.raw),'candidate_txid':queued['txid'],
            'refund_locktime':lock,'parent_mtp':tip['mtp'],'dispatch_refused':guard,'confirmation':verified,
            'application_broadcasts':0,'fixture_external_replacement':winner is not opponent,
            **({'protective_recovery':recovery} if recovery else {})}


def run(args):
    from guarded_secret_reveal import exercise as guarded_reveal
    root = Path(tempfile.mkdtemp(prefix='purity-electrum-first-redeem-boundary-'))
    completed = False
    try:
        helper = Path(args.first_redeem_helper).resolve().parent
        options = SimpleNamespace(reverse=args.reverse,refund_competition=args.refund_first,late_first_redeem=args.late_first_redeem,
            broadcast_crash=False,protective_refund_cli=args.protective_refund_cli,
            helper=str(helper/'regtest_agreement_fixture'),stage_helper=str(helper/'regtest_funding_preparation'),
            watch_helper=str(helper/'regtest_watch_poll'),spend_helper=args.first_redeem_helper,
            notice_helper=str(helper/'regtest_stage_first_funding'))
        result = guarded_reveal(options,root)
        dest = Path(args.report)
        dest.parent.mkdir(parents=True,exist_ok=True)
        with dest.open('x') as output:
            json.dump(result,output,indent=2)
            output.write('\n')
        completed = True
        print(json.dumps({field:result[field] for field in ('status','source','mode','reverse')}))
    finally:
        if completed or not args.keep_failure:
            shutil.rmtree(root)
        else:
            print(f'failed fixture retained at {root}',file=sys.stderr)
