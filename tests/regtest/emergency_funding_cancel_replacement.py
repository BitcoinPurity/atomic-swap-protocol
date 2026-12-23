"""Electrum fee successors for cancellation candidates before first submission."""
import time

from electrum_fixture import observe_confirmation
from emergency_funding_cancel import index_cancel, refund_confirmed_funding, replace_confirmed_cancel


def exercise(args,root,invoke,restore,own,funding,competitor,terms):
    cap = 20000
    starting = invoke('inspect')
    legacy = starting['candidate'] is not None
    if legacy:
        initial = {'ordinary_import':True}
    else:
        assert invoke('prepare',replacement=True,fee_sat=9000,max_fee_sat=cap)=={
            'status':'review_rejected','signer_calls':0}
        initial = invoke('prepare',max_fee_sat=cap,min_fee_increment_sat=2000)
        assert initial['status']=='staged' and initial['signer_calls']==1,initial
    first = invoke('inspect')
    frozen = first['frozen']
    base = index_cancel(own,funding,first['candidate'],frozen)
    rejections = []

    def reject(operation, *, mode='policy', during=None, **fields):
        request = {'replacement':True,'fee_sat':9000,'max_fee_sat':cap,**fields}
        prior = invoke('inspect')
        calls = own.broadcast_calls
        result = invoke(operation,mode=mode,during=during,**request)
        assert result.get('status') in ('review_rejected','rejected','not_approved') or (
            result.get('result',{}).get('state') in ('rejected','not_approved')), (mode,result)
        assert invoke('inspect')==prior and own.broadcast_calls==calls
        if 'state_preserved' in result:
            assert result['state_preserved']
        rejections.append({'operation':operation,'mode':mode,'result':result})
        return result

    for fields in ({'fee_sat':0},{'fee_sat':7999},{'max_fee_sat':8000},{'min_fee_increment_sat':0}):
        assert reject('prepare',**fields)['signer_calls']==0
    base.height = 0
    assert reject('prepare')['signer_calls']==0
    base.height = None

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
            slowed = reject('prepare',mode='approval_slow',during=lambda: setattr(own,'before_answer',delay))
        finally:
            own.before_answer = previous
        elapsed = time.monotonic()-start
        assert len(delays)==9 and elapsed>=31.5 and slowed['signer_calls']==0,slowed
        assert slowed['status']=='rejected',slowed
        slow = {'result':slowed,'elapsed_seconds':elapsed,'delay_count':len(delays),'delay_methods':delays}

    def appear():
        base.height = 0

    callbacks = {'approval_tip':own.append_position,'sign_tip':own.append_position,
                 'approval_cancel':appear,'sign_cancel':appear}
    for mode in ('deny','wrong_key','approval_tip','sign_tip','approval_writer','sign_writer',
                 'approval_cancel','sign_cancel'):
        denied = reject('prepare',mode=mode,during=callbacks.get(mode))
        assert denied['signer_calls']==int(mode in ('wrong_key','sign_tip','sign_writer','sign_cancel')),denied
        base.height = None

    staged_rows = []
    previous = first['candidate']
    for fee in (9000,11000,13000):
        prepared = invoke('prepare',replacement=True,fee_sat=fee,max_fee_sat=cap)
        assert prepared['status']=='staged' and prepared['signer_calls']==1 and prepared['state_preserved'],prepared
        saved = invoke('inspect')
        record = saved['replacements'][-1]
        assert saved['candidate']==first['candidate'] and saved['frozen']==frozen
        assert record['previous_txid']==previous['txid'] and record['txid']==prepared['txid']
        assert prepared['review']['body']['replacement']=={
            'previous_txid':previous['txid'],'previous_fee_sat':previous['fee_sat'],
            'previous_min_fee_increment_sat':previous['min_fee_increment_sat']},prepared
        assert saved['replacement_approvals'][-1]=={**prepared['review'],'txid':record['txid']}
        assert not own.pending_txids
        cancel = index_cancel(own,funding,record,frozen)
        imported = restore(f'cancel-fee-{fee}')
        assert invoke('inspect')==saved
        staged_rows.append({'prepared':prepared,'record':record,'imported':imported})
        previous = record
    tampered = [invoke('tamper_replacement',field=field)
                for field in (*staged_rows[-1]['prepared']['review']['body'],'valid_timestamp')]
    assert all(result=={'rejected':True,'state_preserved':True} for result in tampered)
    forged = invoke('forge_restore',target_path=str(root/'forged-replacement.sqlite'),
                    target_checkpoint=str(root/'forged-replacement-checkpoint.sqlite'))
    assert forged=={'rejected':True,'target_empty':True,'pending':0,'source_preserved':True},forged
    assert invoke('dispatch')['result']['state']=='rejected'
    dispatch = {'replacement':True,'max_fee_sat':cap}
    observations = []
    for row,state in ((base,'cancel_mempool'),(competitor,'unknown_spend')):
        row.height = 0
        observed = invoke('dispatch',**dispatch)
        assert observed['approval'] is None and observed['result']['status']['status']=={
            'state':state,'txid':row.txid},observed
        assert observed['state_preserved'] and invoke('inspect')==saved
        observations.append(observed)
        row.height = None
    reject('dispatch',max_fee_sat=12999)
    reject('dispatch',min_fee_increment_sat=2001)
    for mode in ('deny','approval_tip','approval_writer','approval_cancel'):
        reject('dispatch',mode=mode,during=callbacks.get(mode))
        base.height = None
    dispatched = invoke('dispatch',**dispatch)
    assert dispatched['result']['outcome']=={'state':'accepted','txid':cancel.txid},dispatched
    assert own.pending_txids==[cancel.txid]
    repeated = invoke('dispatch',**dispatch)
    assert repeated['approval'] is None and repeated['result']['status']['status']['state']=='cancel_mempool'
    cancel.height = None
    assert reject('prepare',fee_sat=15000)['signer_calls']==0
    absent = invoke('dispatch',**dispatch)
    assert absent['approval'] is None and absent['result']['status']['status']=={'state':'unspent'},absent
    assert absent['result']['status']['submission']=='accepted'
    cancel.height = 0
    position = observe_confirmation(own,cancel,own.confirm(cancel.txid))
    confirmed = invoke('dispatch',**dispatch)
    assert confirmed['approval'] is None and confirmed['result']['status']['status']['state']=='cancel_confirmed'
    original_position = replace_confirmed_cancel(own,funding,cancel)
    late = invoke('dispatch',**dispatch)
    assert late['approval'] is None and late['result']['status']['status']['state']=='funding_confirmed'
    refund = refund_confirmed_funding(own,funding,terms,invoke)
    assert invoke('inspect')==saved
    return {'library_replacement':True,'legacy_initial':legacy,'initial':initial,'first':first,'staged_rows':staged_rows,
            'rejections':rejections,'mutations':tampered,'forged_restore':forged,'slow_recheck':slow,
            'older_observation':observations[0],'unknown_observation':observations[1],
            'records':saved,'dispatched':dispatched,'repeated':repeated,'absent':absent,
            'confirmed':confirmed,'cancel_confirmation':position,'late_funding':late,
            'late_funding_confirmation':original_position,**refund}
