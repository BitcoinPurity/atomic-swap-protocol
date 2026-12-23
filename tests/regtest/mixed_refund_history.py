"""Ordinary/emergency refund lineage across actual CLI import and authorization."""
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

from checkpoint_matrix import snapshot
from electrum_fixture import IndexedTransaction, observe_confirmation, run_public_fixture, script_hash, wire_hash
from emergency_refund_cli import funded_refund
from recovery_cli_transport import run_cli


def exercise(args,helper_dir,root):
    with funded_refund(args,helper_dir,root) as (own,other,funding,_,paths,trade,leg_terms,scalar):
        vectors=root/'vectors'
        events=json.loads((vectors/'events.json').read_text())
        terms=events[2]['event']['payload']['settlement']
        config={**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
                'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':own.connection['electrum_url'],
                'refund_scalar':scalar,'fee_sat':200,'max_fee_sat':1000}
        env={**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json')}

        def invoke(operation, **fields):
            return run_public_fixture(str(helper_dir/'regtest_emergency_refund'),
                **{**config,'operation':operation,**fields})

        def ordinary_refund(operation, **fields):
            path={key:config[key] for key in ('journal_path','checkpoint_path')}
            before=snapshot(path['journal_path'],path['checkpoint_path'])
            queued=run_public_fixture(str(helper_dir/'regtest_observed_spend'),env=env,**path,
                operation=operation,leg=args.leg,refund=True,backend=own.connection,
                agreement_at_utc=int(events[2]['event']['created_at']),observed_at_utc=int(time.time()),**fields)
            after=snapshot(path['journal_path'],path['checkpoint_path'])
            assert not own.pending_txids and queued['txid'],queued
            return {'queued':queued,'before_disk':before,'after_disk':after}

        for _ in range(11):
            own.append_position(timestamp=int(leg_terms['refund_locktime'])+2)
        initial=ordinary_refund('queue_refund',fee_sat=100)
        initial['fee_sat']=100
        seed=restore(root,config,trade,'ordinary-seed')
        calls=own.broadcast_calls
        report=verify_lineage(root,config,invoke,ordinary_refund,own,other,funding,terms,args.leg,initial,seed)
        assert own.broadcast_calls==calls+1
        report.update(status='passed',source='electrum',chain=own.chain,user_cli=True,leg=args.leg,reverse=args.reverse,
                      order=events[0]['event'],take=events[1]['event'],accept=events[2]['event'])
        if args.keep_failure:
            private=root/'mixed-refund-private-input.json'
            private.touch(mode=0o600)
            private.write_text(json.dumps(report))
        checked=subprocess.run(['node','tests/regtest/verify_mixed_refund_history.mjs','--local-input'],
                               input=json.dumps(report),text=True,capture_output=True,timeout=120)
        assert checked.returncode==0,checked.stderr
        return json.loads(checked.stdout)


def restore(root, config, trade, label, *, import_fault_binary=None, initialization_fault_binary=None, writer_fault_binary=None, writer_race_binary=None, export_fault_binary=None):
    binary=str(Path('target/debug/purity_swap_regtest_recovery').resolve())
    for field in ('journal_path','checkpoint_path'):
        Path(config[field]).parent.chmod(0o700)
    for name,value in [('journal',42),('backup',59)]:
        key=root/f'mixed-{name}.key'
        if not key.exists():key.write_bytes(bytes([value])*32);key.chmod(0o600)
    cli={'config_version':'1','journal_path':config['journal_path'],'checkpoint_path':config['checkpoint_path'],
         'journal_key_path':str(root/'mixed-journal.key')}
    package=root/f'mixed-{label}.json';path=root/'mixed-restore-cli.json'
    source=snapshot(config['journal_path'],config['checkpoint_path'])
    exported=run_cli(binary,path,cli,{'operation':'export','trade_id':trade,
        'backup_key_path':str(root/'mixed-backup.key'),'package_path':str(package)})
    after=snapshot(config['journal_path'],config['checkpoint_path'])
    assert after['writer_epoch']==source['writer_epoch']+1
    assert after['trades']==source['trades'] and after['outbox']==source['outbox']
    export_boundaries=None
    if export_fault_binary:
        from recovery_export_boundaries import exercise
        export_boundaries=exercise(root,cli,trade,label,export_fault_binary,binary)
    import_checkpoints=None
    if import_fault_binary:
        from recovery_import_checkpoint import exercise
        import_checkpoints=exercise(root,cli,package,trade,label,import_fault_binary,binary)
    initialization_checkpoints=None
    if initialization_fault_binary:
        from recovery_initialization_checkpoint import exercise
        initialization_checkpoints=exercise(root,cli,package,trade,label,initialization_fault_binary,binary)
    cli.update(journal_path=str(root/f'mixed-{label}.sqlite'),checkpoint_path=str(root/f'mixed-{label}-checkpoint.sqlite'))
    imported=run_cli(binary,path,cli,{'operation':'import','package_path':str(package),
        'backup_key_path':str(root/'mixed-backup.key')})
    assert imported['recovery_only'] and imported['pending_count']==0
    assert imported['authorization_count']==exported['authorization_count']
    config.update(journal_path=cli['journal_path'],checkpoint_path=cli['checkpoint_path'])
    result={'label':label,'exported':exported,'imported':imported,'source_disk':source,'exported_disk':after,
        'imported_disk':snapshot(config['journal_path'],config['checkpoint_path']),
        'private_package':json.loads(package.read_text()),'package_sha256':hashlib.sha256(package.read_bytes()).hexdigest()}
    if export_boundaries:result['export_boundaries']=export_boundaries
    if import_checkpoints:result['import_checkpoints']=import_checkpoints
    if initialization_checkpoints:result['initialization_checkpoints']=initialization_checkpoints
    if writer_fault_binary:
        from recovery_writer_checkpoint import exercise
        result['writer_checkpoints']=exercise(root,cli,package,trade,label,writer_fault_binary,binary)
    if writer_race_binary:
        from recovery_writer_race import exercise
        result['writer_races']=exercise(root,cli,package,trade,label,writer_race_binary,binary)
    return result


def verify_lineage(root, config, invoke, ordinary_refund, own, other, funding_tx, terms, leg, initial, seed):
    observed_start=int(time.time())
    binary=str(Path('target/debug/purity_swap_regtest_recovery').resolve())
    role='Initiator' if leg=='first' else 'Participant'
    maker=(terms['initiator_party']=='maker')==(role=='Initiator')
    vectors=root/'vectors'
    take=json.loads((vectors/'events.json').read_text())[1]['event']['payload']
    for name,asset in json.loads((vectors/'context.json').read_text())['assets'].items():
        (root/f'mixed-{name}-asset.json').write_text(json.dumps(asset['asset']))
    scalars={'identity':1 if maker else 2}
    for name in ('first','second'):
        refund=(role=='Initiator')==(name=='first')
        index=next(i for i,k in enumerate(take['keysets']) if k['chain_profile']==terms[name]['chain_profile'])
        scalars[name]=(12 if refund else 11) if maker else ((31 if refund else 30)+2*index)
    for name,value in [*scalars.items(),('wrong',99)]:
        key=root/f'mixed-{name}.key';key.write_bytes(value.to_bytes(32,'big'));key.chmod(0o600)
    path=root/'mixed-command-cli.json'
    def cli():
        return {'config_version':'1','journal_path':config['journal_path'],'checkpoint_path':config['checkpoint_path'],
                'journal_key_path':str(root/'mixed-journal.key')}
    chains={'max_blocks':128,'base_asset_profile_path':str(root/'mixed-purity-asset.json'),
        'quote_asset_profile_path':str(root/'mixed-bitcoin-asset.json')}
    for chain in (own,other):
        chains[chain.chain]=chain.connection
    authorization={'operation':'authorize','trade_id':terms['trade_id'],'role':role,'chains':chains,
        **{f'{name}_key_path':str(root/f'mixed-{name}.key') for name in scalars}}
    stages=[]
    def authorize(label, imported):
        before=invoke('inspect');before_disk=snapshot(config['journal_path'],config['checkpoint_path']);rejected=[]
        for mode in ('deny','wrong_key','approval_writer'):
            command={**authorization,'first_key_path':str(root/'mixed-wrong.key')} if mode=='wrong_key' else authorization
            result=run_cli(binary,path,cli(),command,mode,(lambda:invoke('inspect')) if mode=='approval_writer' else None)
            assert result['exit_code']==(0 if mode=='deny' else 1)
            view=invoke('inspect')
            for field in ('records','refund_attempts','secret_exposure_possible','watch_reorg_pending'):
                assert view[field]==before[field]
            assert view['recovery_only'] and view['pending']==0
            rejected.append({'mode':mode,'result':result,'view':view,
                'disk':snapshot(config['journal_path'],config['checkpoint_path'])})
        reviewed=[]
        approval=run_cli(binary,path,cli(),authorization,'approve',
            lambda:reviewed.append(snapshot(config['journal_path'],config['checkpoint_path'])))
        assert approval['exit_code']==0 and approval['result']['status']=='authorized'
        disk=snapshot(config['journal_path'],config['checkpoint_path']);view=invoke('inspect')
        assert not view['recovery_only']
        entry={'phase':label,'restored':imported,'before':before,'before_disk':before_disk,'refusals':rejected,
               'reviewed_disk':reviewed[0],'approved':approval,'authorized_disk':disk,'view':view}
        stages.append(entry);return entry
    emergency_before=snapshot(config['journal_path'],config['checkpoint_path'])
    other.available=False
    peer_reads=len(other.calls)
    prepared=invoke('prepare');assert prepared['result']['status']=='staged'
    assert len(other.calls)==peer_reads
    other.available=True
    emergency_after=snapshot(config['journal_path'],config['checkpoint_path'])
    first=authorize('first_authorization',seed)
    assert [v['fee_sat'] for v in first['view']['refund_attempts']]==['100','200']
    own.estimate_sat_per_kvb=3500
    normal=ordinary_refund('reprice_refund_with_quote',quote_policy={'target_blocks':2,'max_fee_sat':700,
        'min_fee_increment_sat':100,'min_net_amount_sat':546,'max_quote_age_seconds':30})
    assert normal['queued']['signer_calls']==1 and normal['queued']['refund_attempts']==3,normal['queued']
    normal_fee=int(normal['queued']['fee_sat'])
    normal['fee_sat']=normal_fee
    second_import=restore(root,config,terms['trade_id'],'ordinary-after-emergency')
    chain={'base_asset_profile_path':chains['base_asset_profile_path'],'quote_asset_profile_path':chains['quote_asset_profile_path'],
        'purity_profile_path':str(root/'purity.json'),'bitcoin_profile_path':str(root/'bitcoin.json'),
        'electrum_url':config['electrum_url']}
    command={'operation':'emergency_refund_replacement_prepare','trade_id':terms['trade_id'],'chain':chain,
        'fee_sat':normal_fee+100,'max_fee_sat':1000,'min_fee_increment_sat':100,'refund_key_path':str(root/f'mixed-{leg}.key')}
    replacement_before=snapshot(config['journal_path'],config['checkpoint_path'])
    replaced=run_cli(binary,path,cli(),command,'approve');assert replaced['exit_code']==0 and replaced['result']['status']=='staged'
    replacement_after=snapshot(config['journal_path'],config['checkpoint_path'])
    latest=authorize('mixed_unbroadcast',second_import)
    records=latest['view']['records'];attempts=latest['view']['refund_attempts']
    assert [int(v['fee_sat']) for v in attempts]==[100,200,normal_fee,normal_fee+100]
    assert len(records)==2
    last=attempts[-1]
    term=terms[leg]
    settled_tx=IndexedTransaction(last['txid'],last['raw_hex'],
        ((term['refund_script'],int(term['amount'])-int(last['fee_sat'])),),((funding_tx.txid,0),))
    own.transactions[settled_tx.txid]=settled_tx
    approval={'approved_txid':settled_tx.txid,'approved_wtxid':wire_hash(settled_tx.raw)}
    dispatch_refusals=[]
    for name,extra in [('wrong_witness',{'approved_wtxid':'00'*32}),('fee_cap',{'max_fee_sat':int(last['fee_sat'])-1})]:
        calls=own.broadcast_calls
        refused=invoke('ordinary_dispatch',**{**approval,**extra},allow_broadcast=True)
        assert refused=={'status':'rejected','broadcast_calls':int(name=='wrong_witness')},refused
        assert not own.pending_txids and own.broadcast_calls==calls
        dispatch_refusals.append({'case':name,'result':refused})
    phases=[]
    for phase in ('unbroadcast','mempool','confirmed','confirmed_reimport'):
        if phase=='confirmed':own.confirm(settled_tx.txid)
        if phase!='unbroadcast':
            imported=restore(root,config,terms['trade_id'],phase)
            latest=authorize(phase,imported)
        assert latest['view']['records']==records and latest['view']['refund_attempts']==attempts
        sent=invoke('ordinary_dispatch',allow_broadcast=phase=='unbroadcast',**approval)
        assert sent['status']=={'unbroadcast':'replacement_broadcast_accepted','mempool':'in_mempool',
        'confirmed':'confirmed','confirmed_reimport':'confirmed'}[phase],(phase,sent['status'],sent['broadcast_calls'])
        assert sent['broadcast_calls']==(1 if phase=='unbroadcast' else 0)
        assert own.pending_txids==([settled_tx.txid] if phase in ('unbroadcast','mempool') else [])
        final=invoke('inspect');assert final['records']==records and final['refund_attempts']==attempts
        phases.append({'phase':phase,'authorization':latest['phase'],'dispatch':sent,'final':final,
            'disk':snapshot(config['journal_path'],config['checkpoint_path'])})
    chain_evidence={}
    for name,node in [('own',own),('other',other)]:
        chain_profile=terms[leg if name=='own' else ('second' if leg=='first' else 'first')]['chain_profile']
        observed=[c for stage in stages for c in stage['approved']['result']['record']['body']['chains']
                  if c['tip']['chain_profile']==chain_profile]
        tip=node.query('blockchain.headers.subscribe')
        heights={int(row['tip']['height']) for row in observed}
        bound=observed[-1]['funding']
        tx=None
        if 'outpoint' in bound:
            tx=indexed_confirmation(node,node.transactions[bound['outpoint'].split(':')[0]],tip['height'])
            heights.add(tx['height'])
        if name=='own':
            heights.add(settled_tx.height)
        chain_evidence[name]={'profile':json.loads(node.profile_path.read_text()),
            'tip':{'height':tip['height'],'hash':wire_hash(tip['hex']),'mtp':int(observed[-1]['tip']['mtp'])},
            'positions':{str(height):wire_hash(node.query('blockchain.block.header',height)) for height in sorted(heights)},
            'funding':tx}
    funding=chain_evidence['own']['funding']
    settled=indexed_confirmation(own,settled_tx,chain_evidence['own']['tip']['height'])
    unspent=own.query('blockchain.scripthash.listunspent',script_hash(term['refund_script']))
    refund_rows=[row for row in unspent if row['tx_hash']==settled['txid'] and row['tx_pos']==0]
    refund_output,=refund_rows
    contract_outputs=own.query('blockchain.scripthash.listunspent',script_hash(funding_tx.outputs[0][0]))
    assert all(row['tx_hash']!=funding_tx.txid or row['tx_pos']!=0 for row in contract_outputs)
    return {'scope':'mixed-refund-history-v1','role':role,'observed_start_utc':observed_start,'observed_end_utc':int(time.time()),
        'initial':initial,'seed':seed,'first_emergency':prepared,
        'first_emergency_before_disk':emergency_before,'first_emergency_after_disk':emergency_after,
        'normal_after_authorization':normal,'replacement':replaced,
        'replacement_before_disk':replacement_before,'replacement_after_disk':replacement_after,
        'stages':stages,'phases':phases,'dispatch_refusals':dispatch_refusals,
        'records':records,'attempts':attempts,'chains':chain_evidence,
        'funding':funding,'settled':settled,'htlc_utxo':None,'refund_utxo':refund_output,'mempool':own.pending_txids}


def indexed_confirmation(chain,tx,tip_height):
    position=observe_confirmation(chain,tx,{'height':tx.height,
        'block_hash':wire_hash(chain.query('blockchain.block.header',tx.height))})
    return {'txid':tx.txid,'wtxid':position['wtxid'],'height':tx.height,'blockhash':position['block_hash'],
            'hex':tx.raw,'confirmations':tip_height-tx.height+1}
