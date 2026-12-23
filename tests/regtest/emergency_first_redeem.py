"""Participant recovery uses an actually observed mempool secret, then only chain one."""
import json
import time
from electrum_fixture import IndexedTransaction, observe_confirmation, run_fixture_callback, run_public_fixture
from emergency_refund_cli import funded_refund
from recovery_import_provenance import probe

def exercise(args, helper_dir, root):
    with funded_refund(args,helper_dir,root) as (second,first,funding,_,paths,trade,second_terms,_):
        return exercise_funded(args,helper_dir,root,first,second,funding,paths,trade,second_terms)


def exercise_funded(args, helper_dir, root, first, second, funding, paths, trade, second_terms):
    events = json.loads((root/'vectors'/'events.json').read_text())
    terms = events[2]['event']['payload']['settlement']
    keysets = events[1]['event']['payload']['keysets']
    first_index = next(i for i,k in enumerate(keysets) if k['chain_profile']==terms['first']['chain_profile'])
    second_index = next(i for i,k in enumerate(keysets) if k['chain_profile']==terms['second']['chain_profile'])
    maker_initiator = terms['initiator_party']=='maker'
    config = {**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
              'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':first.connection['electrum_url'],
              'redeem_scalar':30+2*first_index if maker_initiator else 11,
              'source_scalar':11 if maker_initiator else 30+2*second_index,'fee_sat':300,'max_fee_sat':1000}
    source_connection = {'electrum_url':second.connection['electrum_url']}
    helper = str(helper_dir/'regtest_emergency_first_redeem')

    def invoke(operation, *, mode='approve', during=None, **fields):
        packet = {**config,'operation':operation,'mode':mode,**fields}
        if during is None and mode in ('approval_tip','sign_tip'):
            during = first.append_position
        if during is None:
            return run_public_fixture(helper,**packet)
        return run_fixture_callback(helper,root,packet,during,timeout=50 if mode=='approval_slow' else 20)

    def restore(name):
        paths = {'journal_path':str(root/f'{name}.sqlite'),'checkpoint_path':str(root/f'{name}-checkpoint.sqlite')}
        result=invoke('restore',target_path=paths['journal_path'],target_checkpoint=paths['checkpoint_path'])
        assert result=={'recovery_only':True,'pending':0}
        config.update(paths)
        return result
    restore('without-secret')
    missing=invoke('prepare')
    assert missing=={'status':'review_rejected','signer_calls':0}
    config.update(paths)
    source=invoke('source_redeem',**source_connection)
    source_tx=IndexedTransaction(source['txid'],source['raw_hex'],
        ((second_terms['payout_script'],int(second_terms['amount'])-300),),((funding.txid,0),))
    second.transactions[source_tx.txid]=source_tx
    assert second.query('blockchain.transaction.broadcast',source_tx.raw)==source_tx.txid
    assert second.pending_txids==[source_tx.txid]
    observed=invoke('observe_secret',**source_connection)
    assert observed=={'secret_recorded':True,'source_txid':source['txid']}
    imported=restore('emergency-redeem')
    second.available=False
    peer_calls=len(second.calls)
    funding_first, = (tx for tx in first.transactions.values() if tx.inputs)
    if args.first_redeem_cli:
        from emergency_first_redeem_cli import exercise as exercise_cli
        result = exercise_cli(root,config,invoke,first,funding_first,terms,source,observed,
                              check_timeout=first.chain=='bitcoin',recovery_cli=args.recovery_cli)
        assert len(second.calls)==peer_calls
        return {**result,'status':'passed','chain_source':'electrum','user_cli':True,'leg':args.leg,'reverse':args.reverse,
                'chain':first.chain,'peer_electrum_requests_after_isolation':0,
                'order':events[0]['event'],'take':events[1]['event'],'accept':events[2]['event']}
    before=invoke('inspect');assert before['secret_recorded'] and before['queued'] is None
    slow_result = None
    if args.slow_recheck:
        delays=[]
        def delay(method, _params):
            if len(delays)<9:
                delays.append(method)
                time.sleep(3.5)
        previous=first.before_answer
        at=time.monotonic()
        try:
            slow_result=invoke('prepare',mode='approval_slow',during=lambda: setattr(first,'before_answer',delay))
        finally:
            first.before_answer=previous
        elapsed=time.monotonic()-at
        assert len(delays)==9 and elapsed>=31.5, (delays,elapsed)
        assert slow_result['signer_calls']==0,slow_result
        assert slow_result['result']['status']=='rejected' and slow_result['state_preserved'],slow_result
        current=invoke('inspect');assert current['queued'] is None and current['record'] is None
        assert current['secret_recorded'] and current['recovery_only'] and current['pending']==0
        assert current['revision']==before['revision']
        review_age=int(time.time())-int(slow_result['review']['body']['reviewed_at_utc'])
        assert review_age>30
        slow_result={'result':slow_result,'delay_count':len(delays),'delay_methods':delays,'elapsed_seconds':elapsed,
                     'review_age_at_return':review_age,'after':current}
    limits=[]
    for fee,cap in [(0,1000),(1001,1000)]:
        result=invoke('prepare',fee_sat=fee,max_fee_sat=cap)
        assert result=={'status':'review_rejected','signer_calls':0};limits.append(result)
    refusals=[]
    for mode in ['deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer']:
        result=invoke('prepare',mode=mode)
        assert result['result']['status']==('not_approved' if mode=='deny' else 'rejected'),result
        assert result['state_preserved'] and result['recovery_only']
        assert invoke('inspect')['queued'] is None
        refusals.append({'mode':mode,'result':result})
    staged=invoke('prepare');assert staged['result']['status']=='staged' and staged['signer_calls']==1,staged
    candidate=invoke('inspect');assert candidate['pending']==0 and candidate['recovery_only']
    provenance = [probe(root, config, terms['trade_id'], 'emergency-redeem')]
    duplicate=invoke('prepare');assert duplicate=={'status':'review_rejected','signer_calls':0}
    reimported=restore('emergency-redeem-again')
    recovered=invoke('inspect');assert recovered['queued']==candidate['queued'] and recovered['record']==candidate['record']
    queued = candidate['queued']
    first_terms = terms['first']
    redeem = IndexedTransaction(queued['txid'],queued['raw_hex'],
        ((first_terms['payout_script'],int(first_terms['amount'])-300),),((funding_first.txid,0),))
    first.transactions[redeem.txid]=redeem
    calls=first.broadcast_calls
    dispatch_refusals=[]
    for mode in ['deny','approval_tip','approval_writer']:
        result=invoke('dispatch',mode=mode)
        assert result.get('status')=='rejected' or result.get('result',{}).get('state')=='not_approved'
        assert not first.pending_txids and first.broadcast_calls==calls
        dispatch_refusals.append({'mode':mode,'result':result})
    capped=invoke('dispatch',max_fee_sat=299);assert capped=={'status':'rejected'}
    sent=invoke('dispatch');assert sent['result']['outcome']['state']=='accepted',sent
    assert sent['result']['outcome']['txid']==candidate['queued']['txid']
    mempool=invoke('dispatch',mode='deny');assert mempool['result']['status']['state']=='mempool_spend'
    position=observe_confirmation(first,redeem,first.confirm(redeem.txid))
    confirmed=invoke('dispatch',mode='deny');assert confirmed['result']['status']['state']=='confirmed_spend'
    assert confirmed['result']['status']['refund'] is False
    final=invoke('inspect');assert final['record']==candidate['record'] and final['queued']==candidate['queued']
    assert final['recovery_only'] and final['pending']==0 and final['secret_recorded']
    assert len(second.calls)==peer_calls and first.broadcast_calls==calls+1
    second.available=True
    source_confirmation=observe_confirmation(second,source_tx,second.confirm(source_tx.txid))
    key=root/'recovery-journal.key';key.write_bytes(bytes([42])*32);key.chmod(0o600)
    context=json.loads((root/'vectors'/'context.json').read_text())
    for name,asset in context['assets'].items():
        (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
    recovery_config={k:config[k] for k in ['journal_path','checkpoint_path']}
    recovery_config.update(journal_key_path=str(key),base_asset_profile_path=str(root/'purity-asset.json'),
                           quote_asset_profile_path=str(root/'bitcoin-asset.json'))
    for chain in (first,second):
        recovery_config[chain.chain]=chain.connection
    authorized=run_public_fixture(str(helper_dir/'regtest_recovery_authorization'),operation='authorize',
        config=recovery_config,trade_id=trade,role='Participant',identity_scalar=2 if maker_initiator else 1,
        first_scalar=config['redeem_scalar'],second_scalar=31+2*second_index if maker_initiator else 12,mode='approve')
    assert authorized['status']=='authorized' and authorized['original_state_preserved'] and not authorized['recovery_only'],authorized
    assert f"redeem:{candidate['queued']['txid']}" in authorized['pending_action_ids']
    activated=invoke('inspect');assert activated['record']==candidate['record'] and activated['queued']==candidate['queued']
    assert activated['recovery_only'] is False
    provenance.append(probe(root, config, terms['trade_id'], 'authorized-redeem'))
    return {'status':'passed','chain_source':'electrum','user_cli':False,'leg':args.leg,'reverse':args.reverse,
            'order':events[0]['event'],'take':events[1]['event'],'accept':events[2]['event'],
            'chain':first.chain,'peer_electrum_requests_after_isolation':0,'source':source,
            'source_confirmation_after_reconnect':source_confirmation,'redeem_confirmation':position,
            'observed':observed,'imported':imported,'missing_secret':missing,'slow_recheck':slow_result,
            'fee_limits':limits,'prepare_rejections':refusals,'staged':staged,'candidate':candidate,'duplicate':duplicate,
            'reimported':reimported,'recovered':recovered,'dispatch_rejections':dispatch_refusals,'fee_cap_rejection':capped,
            'sent':sent,'mempool':mempool,'confirmed':confirmed,'final':final,
            'full_authorization_after_peer_reconnect':authorized,'activated':activated,
            'recovery_import_provenance':provenance}
