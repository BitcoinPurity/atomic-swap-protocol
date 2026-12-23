"""Electrum cancellation and late-funding recovery using guarded journals."""
import json
import os
import time

from electrum_fixture import (IndexedTransaction, observe_confirmation, run_fixture_callback, run_public_fixture,
                              signed_input_spend)
from emergency_refund_cli import funded_refund
from funding_dispatch_reorg import replace_tip


def exercise(args, helper_dir, root):
    preparation = {} if args.multi_inputs else None
    with funded_refund(args,helper_dir,root,confirm_own=False,preparation=preparation) as (own,other,funding,_,paths,trade,terms,scalar):
        event_path = root/'vectors'/'events.json'
        events = json.loads(event_path.read_text())
        config = {**paths,'trade_id':trade,'base_profile_path':str(root/'purity.json'),
                  'quote_profile_path':str(root/'bitcoin.json'),'electrum_url':own.connection['electrum_url'],
                  'refund_scalar':scalar,'return_script':funding.outputs[-1][0],
                  'fee_sat':6000,'max_fee_sat':10000,'min_fee_increment_sat':1000}
        if args.multi_inputs:
            config['include_input_locators'] = True
            owner = 10 if own.chain=='purity' else 20
            keys = [owner,owner+40 if args.ancestor_inputs else owner]
            config['input_scalars'] = keys

        def invoke(operation, *, mode='approve', during=None, refund_recovery=False, **fields):
            name = 'regtest_emergency_refund' if refund_recovery else 'regtest_emergency_funding_cancel'
            binary = str(helper_dir/name)
            request = {**config,'operation':operation,'mode':mode,**fields}
            if during is not None:
                return run_fixture_callback(binary,root,request,during,timeout=50 if mode=='approval_slow' else 20)
            env = {**os.environ,'PURITY_REGTEST_EVENTS_PATH':str(event_path)}
            return run_public_fixture(binary,env=env,**request)

        def restore(name):
            target = {'journal_path':str(root/f'{name}.sqlite'),
                      'checkpoint_path':str(root/f'{name}-checkpoint.sqlite')}
            imported = invoke('restore',target_path=target['journal_path'],target_checkpoint=target['checkpoint_path'])
            assert imported=={'recovery_only':True,'pending':0},imported
            config.update(target)
            return imported

        restore('pre-abort')
        no_termination_scope = invoke('inspect')
        assert no_termination_scope['abort'] is None and no_termination_scope['candidate'] is None
        no_termination = invoke('prepare')
        assert no_termination=={'status':'review_rejected','signer_calls':0}
        assert invoke('inspect')==no_termination_scope
        config.update(paths)
        invoke('abort')
        if args.multi_inputs:
            prevouts = preparation[args.leg]['staged']['frozen_funding']['prevouts']
            unknown = [signed_input_spend(own,prevout,key,1000) for prevout,key in zip(prevouts,keys,strict=True)]
            competitor = unknown[-1]
        else:
            restore('alternate')
            alternate = invoke('prepare',fee_sat=16000 if args.cancel_reactivate else 10000,max_fee_sat=20000)
            assert alternate['status']=='staged' and alternate['signer_calls']==1,alternate
            alternate_state = invoke('inspect')
            competitor = index_cancel(own,funding,alternate_state['candidate'],alternate_state['frozen'])
            unknown = [competitor]
            config.update(paths)
        replacement = args.cancel_replacement or args.cancel_replacement_cli
        user_cli = args.funding_cancel_cli or args.cancel_replacement_cli
        ordinary_history = []
        if args.cancel_reactivate and args.ordinary_history:
            for fee in (6000,8000,10000):
                prepared = invoke('ordinary_prepare',fee_sat=fee,max_fee_sat=20000,min_fee_increment_sat=2000)
                view = invoke('inspect_reactivation')
                record = (view['funding_cancel_replacements'] or [view['funding_cancel']])[-1]
                assert record['txid']==prepared['txid'] and record['fee_sat']==str(fee)
                assert not own.pending_txids
                ordinary_history.append({'prepared':prepared,'view':view})
        elif replacement and args.leg=='second' and args.reverse:
            ordinary = invoke('ordinary_prepare',fee_sat=6000,max_fee_sat=20000,min_fee_increment_sat=2000)
            assert ordinary['ordinary'] and ordinary['txid']==invoke('inspect')['candidate']['txid']
        restore('isolated')

        other.available = False
        peer_calls, original_broadcasts = len(other.calls), own.broadcast_calls
        if args.cancel_reactivate:
            from emergency_cancel_reactivation import exercise_electrum
            result = exercise_electrum(args,root,config,invoke,own,other,funding,unknown,events,ordinary_history)
            if args.multi_inputs:
                result.update(multi_input_funding=True,native_multi_preparation=preparation)
            if args.ancestor_inputs:
                result['ancestor_input_funding'] = True
        elif user_cli:
            from emergency_funding_cancel_cli import exercise as exercise_cli
            result = exercise_cli(args,root,config,invoke,own,funding,competitor,terms)
        elif replacement:
            from emergency_funding_cancel_replacement import exercise as exercise_replacement
            result = exercise_replacement(args,root,invoke,restore,own,funding,competitor,terms)
        else:
            result = exercise_library(args,root,config,invoke,restore,own,funding,competitor,terms)
        if not args.cancel_reactivate:
            assert len(other.calls)==peer_calls
        # The cancellation and refund each submit once; the fixture also introduces the original funding.
        assert own.broadcast_calls==original_broadcasts+3
        return {**result,'status':'passed','source':'electrum','user_cli':user_cli or args.cancel_reactivate,'leg':args.leg,
                'reverse':args.reverse,'chain':own.chain,'peer_electrum_requests_after_isolation':0,
                'order':events[0]['event'],'take':events[1]['event'],'accept':events[2]['event'],
                'no_termination':no_termination,'no_termination_scope':no_termination_scope}


def index_cancel(own,funding,record,frozen):
    total = sum(int(row['amount_sat']) for row in frozen['prevouts'])
    cancel = IndexedTransaction(record['txid'],record['raw_hex'],
                                ((funding.outputs[-1][0],total-int(record['fee_sat'])),),funding.inputs)
    assert cancel.txid not in own.transactions
    own.transactions[cancel.txid] = cancel
    return cancel


def replace_confirmed_cancel(own,funding,cancel):
    replace_tip(own,cancel)
    assert own.query('blockchain.transaction.broadcast',funding.raw)==funding.txid
    return observe_confirmation(own,funding,own.confirm(funding.txid))


def refund_confirmed_funding(own,funding,terms,invoke):
    for _ in range(11):
        own.append_position(timestamp=int(terms['refund_locktime'])+2)
    request = {'refund_recovery':True,'fee_sat':300,'max_fee_sat':1000}
    staged = invoke('prepare',**request)
    assert staged['result']['status']=='staged',staged
    record, = invoke('inspect',refund_recovery=True)['records']
    row = IndexedTransaction(record['txid'],record['raw_hex'],
          ((terms['refund_script'],int(terms['amount'])-300),),((funding.txid,0),))
    own.transactions[row.txid] = row
    sent = invoke('dispatch',**request)
    assert sent['result']['outcome']=={'state':'accepted','txid':row.txid},sent
    confirmed = observe_confirmation(own,row,own.confirm(row.txid))
    observed = invoke('dispatch',**request)
    assert observed['result']['status']['state']=='confirmed_spend' and observed['result']['status']['refund']
    return {'refund':staged,'refund_record':record,'refund_confirmed':observed,'refund_confirmation':confirmed}


def exercise_library(args,root,config,invoke,restore,own,funding,competitor,terms):
    before = invoke('inspect')
    assert before['recovery_only'] and before['pending']==0 and before['abort'] is not None
    original = before['frozen']
    original_fee = sum(int(row['amount_sat']) for row in original['prevouts'])-sum(value for _,value in funding.outputs)
    rejections = []

    def reject(operation, *, mode='policy', during=None, **fields):
        prior = invoke('inspect')
        calls = own.broadcast_calls
        result = invoke(operation,mode=mode,during=during,**fields)
        assert result.get('status') in ('review_rejected','rejected','not_approved') or (
            result.get('result',{}).get('state') in ('rejected','not_approved')), (mode,result)
        assert invoke('inspect')==prior and own.broadcast_calls==calls
        if 'state_preserved' in result:
            assert result['state_preserved']
        rejections.append({'operation':operation,'mode':mode,'result':result})
        return result

    for fields in ({'fee_sat':0},{'max_fee_sat':1},{'min_fee_increment_sat':0},
                   {'fee_sat':original_fee+999},{'return_script':'0014'+'00'*20}):
        reject('prepare',**fields)
    funding.height = 0
    assert reject('prepare')['signer_calls']==0
    funding.height = None

    slow = None
    if args.slow_recheck:
        delays = []

        def delay(method, _params):
            if len(delays)<9:
                delays.append(method)
                time.sleep(3.5)

        start = time.monotonic()
        previous = own.before_answer
        try:
            result = reject('prepare',mode='approval_slow',during=lambda: setattr(own,'before_answer',delay))
        finally:
            own.before_answer = previous
        elapsed = time.monotonic()-start
        assert len(delays)==9 and elapsed>=31.5 and result['signer_calls']==0,result
        assert result['status']=='rejected',result
        slow = {'result':result,'elapsed_seconds':elapsed,'delay_count':len(delays),'delay_methods':delays}

    def appear():
        funding.height = 0

    callbacks = {'approval_tip':own.append_position,'sign_tip':own.append_position,
                 'approval_funding':appear,'sign_funding':appear}
    for mode in ('deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer',
                 'approval_funding','sign_funding'):
        result = reject('prepare',mode=mode,during=callbacks.get(mode))
        assert result['signer_calls']==int(mode in ('wrong_key','sign_tip','sign_writer','sign_funding')),result
        funding.height = None
    prepared = invoke('prepare')
    assert prepared['status']=='staged' and prepared['signer_calls']==1 and prepared['state_preserved'],prepared
    saved = invoke('inspect')
    cancel = index_cancel(own,funding,saved['candidate'],saved['frozen'])
    assert cancel.txid==prepared['txid'] and saved['frozen']==original
    assert not own.pending_txids
    forged = invoke('forge_restore',target_path=str(root/'forged-cancel.sqlite'),
                    target_checkpoint=str(root/'forged-cancel-checkpoint.sqlite'))
    assert forged=={'rejected':True,'target_empty':True,'pending':0,'source_preserved':True},forged
    tampered = [invoke('tamper',field=field) for field in prepared['review']['body']]
    assert all(result=={'rejected':True,'state_preserved':True} for result in tampered)
    reimported = restore('cancel-restored')
    assert invoke('inspect')==saved
    competitor.height = 0
    unknown = invoke('dispatch')
    assert unknown['approval'] is None and unknown['result']['status']['status']=={
        'state':'unknown_spend','txid':competitor.txid},unknown
    assert unknown['state_preserved'] and invoke('inspect')==saved
    competitor.height = None
    reject('prepare')
    reject('dispatch',max_fee_sat=1)
    reject('dispatch',min_fee_increment_sat=6000)
    for mode in ('deny','approval_tip','approval_writer','approval_funding'):
        reject('dispatch',mode=mode,during=callbacks.get(mode))
        funding.height = None
    dispatched = invoke('dispatch')
    assert dispatched['result']['outcome']=={'state':'accepted','txid':cancel.txid},dispatched
    assert own.pending_txids==[cancel.txid]
    repeated = invoke('dispatch')
    assert repeated['approval'] is None and repeated['result']['status']['status']['state']=='cancel_mempool',repeated
    position = observe_confirmation(own,cancel,own.confirm(cancel.txid))
    confirmed = invoke('dispatch')
    assert confirmed['approval'] is None and confirmed['result']['status']['status']['state']=='cancel_confirmed'
    original_position = replace_confirmed_cancel(own,funding,cancel)
    late = invoke('dispatch')
    assert late['approval'] is None and late['result']['status']['status']['state']=='funding_confirmed'
    reject('prepare')
    refund = refund_confirmed_funding(own,funding,terms,invoke)
    final = invoke('inspect')
    assert final==saved
    return {'library_only':True,'prepared':prepared,'saved':saved,'reimported':reimported,
            'rejections':rejections,'tampered_reviews':tampered,'forged_restore':forged,'slow_recheck':slow,
            'unknown_observation':unknown,'dispatched':dispatched,'repeated':repeated,'confirmed':confirmed,
            'cancel_confirmation':position,'late_funding':late,'late_funding_confirmation':original_position,
            **refund,'final':final}
