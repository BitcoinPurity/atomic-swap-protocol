"""Full CLI reactivation and normal dispatcher reconciliation of emergency refunds."""
import json
from pathlib import Path
from electrum_fixture import IndexedTransaction, observe_confirmation, run_public_fixture, wire_hash
from emergency_refund_cli import funded_refund
from funding_dispatch_reorg import replace_tip
from recovery_cli_transport import run_cli
from recovery_import_provenance import probe


def exercise(args,helper_dir,root):
    with funded_refund(args,helper_dir,root) as (own,other,funding,_,paths,trade,leg_terms,scalar):
        events = json.loads((root/'vectors'/'events.json').read_text())
        terms = events[2]['event']['payload']['settlement']
        fixture = {**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
                   'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':own.connection['electrum_url'],
                   'refund_scalar':scalar,'fee_sat':300,'max_fee_sat':1000}
        binary = str(helper_dir/'regtest_emergency_refund')

        def inspect(operation, **fields):
            return run_public_fixture(binary,**{**fixture,'operation':operation,**fields})

        imported = inspect('restore',target_path=str(root/'isolated.sqlite'),
                           target_checkpoint=str(root/'isolated-checkpoint.sqlite'))
        assert imported=={'recovery_only':True,'pending':0},imported
        fixture.update(journal_path=str(root/'isolated.sqlite'),checkpoint_path=str(root/'isolated-checkpoint.sqlite'))
        other.available = False
        peer_reads = len(other.calls)
        broadcasts = own.broadcast_calls
        for _ in range(11):
            own.append_position(timestamp=int(leg_terms['refund_locktime'])+2)
        staged = inspect('prepare')
        assert staged['result']['status']=='staged' and staged['signer_calls']==1,staged
        record, = inspect('inspect')['records']
        refund = IndexedTransaction(record['txid'],record['raw_hex'],
              ((leg_terms['refund_script'],int(leg_terms['amount'])-300),),((funding.txid,0),))
        assert not own.pending_txids and len(other.calls)==peer_reads and own.broadcast_calls==broadcasts
        own.transactions[refund.txid] = refund
        other.available = True
        result = reconcile(root,fixture,inspect,own,other,terms,args.leg,refund,
                           check_submissions=args.leg=='first' and not args.reverse)
        assert len(other.calls)>peer_reads
        assert own.broadcast_calls==broadcasts+1+len(result['prior_submissions'])
        return {**result,'status':'passed','source':'electrum','user_cli':True,'leg':args.leg,'reverse':args.reverse,
                'chain':own.chain,'peer_electrum_reconnected':True,'order':events[0]['event'],
                'take':events[1]['event'],'accept':events[2]['event'],'record':record,'staged':staged}


def reconcile(root, fixture, inspect, own, other, terms, leg, refund, *, check_submissions):
    binary = str(Path('target/debug/purity_swap_regtest_recovery').resolve())
    root.chmod(0o700)
    vectors = root/'vectors'
    context = json.loads((vectors/'context.json').read_text())
    for name, asset in context['assets'].items():
        (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
    role = 'Initiator' if leg == 'first' else 'Participant'
    maker = (terms['initiator_party'] == 'maker') == (role == 'Initiator')
    take = json.loads((vectors/'events.json').read_text())[1]['event']['payload']
    scalars = {'identity': 1 if maker else 2}
    for name in ['first', 'second']:
        refund_key = (role == 'Initiator') == (name == 'first')
        index = next(i for i,k in enumerate(take['keysets']) if k['chain_profile'] == terms[name]['chain_profile'])
        scalars[name] = (12 if refund_key else 11) if maker else ((31 if refund_key else 30)+2*index)
    for name, value in [('journal', bytes([42])*32), ('backup', bytes([59])*32),
                        ('wrong', (99).to_bytes(32, 'big')),
                        *[(name,scalar.to_bytes(32,'big')) for name,scalar in scalars.items()]]:
        path=root/f'{name}.key';path.write_bytes(value);path.chmod(0o600)
    chains={'max_blocks':128,'base_asset_profile_path':str(root/'purity-asset.json'),
            'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
            **{chain.chain:chain.connection for chain in (own,other)}}
    config={'config_version':'1','journal_path':fixture['journal_path'],'checkpoint_path':fixture['checkpoint_path'],
            'journal_key_path':str(root/'journal.key')}
    path=root/'lineage-cli.json'
    record=inspect('inspect')['records'][0]
    provenance = [probe(root, fixture, terms['trade_id'], 'emergency-refund')]
    original_package=root/'original-emergency.json'
    source_package=original_package
    def export(package):
        return run_cli(binary,path,config,{'operation':'export','trade_id':terms['trade_id'],
            'package_path':str(package),'backup_key_path':str(root/'backup.key')})
    def restore(package,label):
        config.update(journal_path=str(root/f'{label}.sqlite'),checkpoint_path=str(root/f'{label}-checkpoint.sqlite'))
        imported=run_cli(binary,path,config,{'operation':'import','package_path':str(package),'backup_key_path':str(root/'backup.key')})
        fixture.update(journal_path=config['journal_path'],checkpoint_path=config['checkpoint_path'])
        return imported
    export(source_package)
    command={'operation':'authorize','trade_id':terms['trade_id'],'role':role,'chains':chains,
             **{f'{name}_key_path':str(root/f'{name}.key') for name in ['identity','first','second']}}
    dispatch={'approved_txid':refund.txid,'approved_wtxid':wire_hash(refund.raw)}
    phases=[]
    confirmation = None
    for phase in ['unbroadcast','mempool','confirmed','confirmed_reimport']:
        if phase=='confirmed':
            confirmation = observe_confirmation(own,refund,own.confirm(refund.txid))
        if phase=='confirmed_reimport':
            source_package=root/'projected-emergency.json';export(source_package)
        imported=restore(source_package,phase)
        before=inspect('inspect')
        assert imported['recovery_only'] and imported['pending_count']==0
        assert before['records']==[record]
        assert before['refund_attempts'] is None or len(before['refund_attempts'])==1
        refusals=[]
        for mode in ['deny','wrong_key','approval_tip','approval_writer']:
            request={**command,'first_key_path':str(root/'wrong.key')} if mode=='wrong_key' else command
            during=other.append_position if mode=='approval_tip' else (lambda: inspect('inspect')) if mode=='approval_writer' else None
            result=run_cli(binary,path,config,request,mode,during)
            assert result['exit_code']==(0 if mode=='deny' else 1),result
            view=inspect('inspect')
            assert view['recovery_only'] and view['pending']==0 and view['records']==[record]
            assert view['refund_attempts']==before['refund_attempts']
            refusals.append({'mode':mode,'result':result,'view':view})
        approved=run_cli(binary,path,config,command,'approve')
        assert approved['exit_code']==0 and approved['result']['status']=='authorized',approved
        projected=inspect('inspect')
        provenance.append(probe(root, fixture, terms['trade_id'], f'authorized-{phase}'))
        assert projected['recovery_only'] is False and projected['records']==[record]
        expected={'agreement_id':record['body']['agreement_id'],'leg':leg,'outpoint':record['body']['outpoint'],
                  'txid':record['txid'],'raw_hex':record['raw_hex'],'fee_sat':record['body']['fee_sat'],'previous_txid':None}
        assert projected['refund_attempts']==[expected]
        assert f"refund:{record['txid']}" in projected['pending_action_ids']
        assert (record['txid'] in own.pending_txids) == (phase=='mempool')
        dispatched=inspect('ordinary_dispatch',allow_broadcast=phase=='unbroadcast',**dispatch)
        assert dispatched['status']=={'unbroadcast':'broadcast_accepted','mempool':'in_mempool',
                                     'confirmed':'confirmed','confirmed_reimport':'confirmed'}[phase],dispatched
        assert dispatched['broadcast_calls']==(1 if phase=='unbroadcast' else 0)
        final=inspect('inspect')
        assert final['records']==[record] and final['refund_attempts']==[expected]
        if phase.startswith('confirmed'):
            assert record['txid'] in final['refund_confirmed_blocks']
        phases.append({'phase':phase,'before':before,'refusals':refusals,'approved':approved,
                       'projected':projected,'ordinary_dispatch':dispatched,'final':final})
    prior_submissions = []
    if check_submissions:
        replace_tip(own,refund)

        def lose_response(method,params):
            if method=='blockchain.transaction.broadcast' and params==[refund.raw]:
                refund.height = 0
                raise ConnectionResetError('completed fixture submission with lost response')

        for receipt,status in (('accepted','broadcast_accepted'),('unknown','unknown')):
            imported=restore(original_package,f'prior-{receipt}')
            assert imported['recovery_only'] and imported['pending_count']==0
            calls=own.broadcast_calls
            previous=own.before_answer
            if receipt=='unknown':
                own.before_answer=lose_response
            try:
                sent=inspect('dispatch')
            finally:
                own.before_answer=previous
            assert sent['result']=={'state':'broadcast','outcome':{'state':receipt,'txid':refund.txid}},sent
            assert own.pending_txids==[refund.txid] and own.broadcast_calls==calls+1
            refund.height = None
            approved=run_cli(binary,path,config,command,'approve')
            assert approved['exit_code']==0 and approved['result']['status']=='authorized',approved
            observed=inspect('ordinary_dispatch',allow_broadcast=True,**dispatch)
            assert observed=={'status':status,'broadcast_calls':0},observed
            assert own.broadcast_calls==calls+1 and not own.pending_txids
            assert inspect('inspect')['records']==[record]
            prior_submissions.append({'receipt':receipt,'sent':sent['result'],'observed':observed})
    return {'reactivation':True,'role':role,'phases':phases,'recovery_import_provenance':provenance,
            'refund_confirmation':confirmation,'prior_submissions':prior_submissions}
