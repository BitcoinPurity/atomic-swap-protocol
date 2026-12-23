"""Initiator first-reveal and public redeem replacement signer boundaries."""
import copy
import hashlib
import json
from pathlib import Path

from cancel_quote_freshness import snapshot
from checkpoint_matrix import snapshot as checkpoint_snapshot
from electrum_fixture import exercise_redeem_signer
from guarded_secret_reveal import checked, index_redeem, reveal_policy


def verify_report(report):
    assert report['status']=='passed' and report['scope']=='initiator-second-redeem-signer-boundary-v1'
    cases=['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry']
    assert report['cases']==cases and [entry['mode'] for entry in report['details']]==cases
    for entry in report['details'][:3]:
        assert entry['result']['error']=='Binding(Contract)' and entry['result']['signer_calls']==1
    assert report['details'][3]['exit_code']==101 and report['details'][4]['exit_code']==-9
    assert report['details'][5]['result']['error']=='Backend' and report['details'][5]['result']['signer_calls']==1
    delays=report['details'][5]['delays']
    assert len(delays)==1 and delays[0]['method']=='gettxout' and delays[0]['same_confirmed_utxo'] is True
    assert delays[0]['elapsed_seconds']==report['post_sign_rpc_delay_seconds']
    assert report['unchanged_failure_snapshots']==5
    assert all(report[name] for name in ['outbox_preserved','mempools_preserved','tips_preserved',
        'exposure_state_preserved','preparation_preserved','published_candidate_preserved'])
    replacement=report['replacement']
    assert report['risk_pause_legs']==(['second'] if replacement else ['first','second'])
    assert report['revision_delta']==(1 if replacement else 2)
    assert report['exposure_before'] is replacement and report['exposure_after'] is replacement
    assert report['preparation_before'] is replacement and report['preparation_after'] is replacement
    assert report['candidate_count_before']==report['candidate_count_after']==int(replacement)
    assert report['broadcast_calls']==report['preflight_calls']==0
    for method,key in [('broadcast','broadcast_calls'),('preflight','preflight_calls')]:
        assert report['rpc_counter_after'][method]-report['rpc_counter_before'][method]==report[key]
    assert report['post_sign_rpc_delay_seconds']>report['max_quote_age_seconds']

def exercise(args, root, first, second, funding, position, terms, candidate, source, env, invoke):
    replacement=args.initiator_signer_boundary_replacement
    policy=reveal_policy(terms)
    quote={'target_blocks':2,'max_fee_sat':1000,'min_net_amount_sat':546,'max_quote_age_seconds':30}
    packet={**candidate,'backend':second.connection,
            'preparation_policy':{'quote_policy':quote,'reveal_policy':policy}}
    operation='advance_second_redeem_with_quote'
    quote_scope='preparation_policy'
    journal=Path(candidate['journal_path'])
    prior_raw=None
    if replacement:
        primed=checked(invoke(operation,packet))
        assert primed['error'] is None and primed['second_redeem_candidates']==1 and primed['signer_calls']==1,primed
        saved=snapshot(journal)['trades'][0][2]['queued_second_redeem']
        approval=index_redeem(second,terms['second'],funding,saved['txid'],saved['raw_hex'],primed['second_redeem_fee_sat'])
        dispatch={**candidate,**approval,'reveal_policy':policy}
        sent=checked(invoke('dispatch_second_redeem',dispatch))
        assert sent['status']=='broadcast_accepted',sent
        observed=checked(invoke('reconcile_second_redeem',dispatch))
        assert observed['status']=='in_mempool',observed
        prior_raw=second.query('blockchain.transaction.get',saved['txid'])
        assert prior_raw==saved['raw_hex']
        operation='reprice_second_redeem_with_quote'
        quote_scope='replacement_quote_policy'
        packet[quote_scope]={'quote_policy':quote,'min_fee_increment_sat':100}
        second.estimate_sat_per_kvb=4000
    before=snapshot(journal)
    checkpoint=candidate['checkpoint_path']
    sealed_before=checkpoint_snapshot(journal,checkpoint)
    original=before['trades'][0][2]
    assert (original.get('secret_exposure_possible') is True)==replacement
    assert ('second_redeem_preparation' in original)==replacement and ('queued_second_redeem' in original)==replacement
    if replacement:
        secret=original['secret_hex']
        assert len(bytes.fromhex(secret))==32 and secret in prior_raw
        assert hashlib.sha256(bytes.fromhex(secret)).hexdigest()==original['exposure_record']['secret_hash']
    else:
        assert 'secret_hex' not in original
    pools=[chain.pending_txids for chain in (first,second)]
    assert pools==[[],[saved['txid']] if replacement else []]
    tips=[chain.headers[-1] for chain in (first,second)]
    broadcast_count=sum(chain.broadcast_calls for chain in (first,second))
    source_reads=len(first.calls)
    def check_unchanged():
        current=checkpoint_snapshot(journal,checkpoint)
        assert current['trades']==sealed_before['trades'] and current['outbox']==sealed_before['outbox']
        assert current['pending'] is None and current['actual_digest']==current['current_digest']

    details,delay,max_age=exercise_redeem_signer(args.spend_helper,root,{**source,**packet,'operation':operation},
        env,second,position['block_hash'],quote_scope,check_unchanged)
    after=snapshot(journal)
    state=after['trades'][0][2]
    expected=copy.deepcopy(original)
    legs=['second'] if replacement else ['first','second']
    expected.setdefault('watch_reorg_pending',{}).update(dict.fromkeys(legs,True))
    revision_delta=after['trades'][0][1]-before['trades'][0][1]
    assert details[-1]['own_risk_paused'] and revision_delta==len(legs) and state==expected,details[-1]
    sealed_after=checkpoint_snapshot(journal,checkpoint)
    assert sealed_after['pending'] is None and sealed_after['actual_digest']==sealed_after['current_digest']
    assert sealed_after['outbox']==sealed_before['outbox']
    assert [chain.pending_txids for chain in (first,second)]==pools
    assert [chain.headers[-1] for chain in (first,second)]==tips
    assert sum(chain.broadcast_calls for chain in (first,second))==broadcast_count
    if replacement:
        assert len(first.calls)==source_reads
        assert second.query('blockchain.transaction.get',saved['txid'])==prior_raw
    return {'scope':'initiator-second-redeem-electrum-signer-v1','status':'passed','source':'electrum_fixture',
            'second_chain':second.chain,'replacement':replacement,'cases':[entry['mode'] for entry in details],
            'details':details,'unchanged_failure_snapshots':5,'revision_delta':revision_delta,'risk_pause_legs':legs,
            'post_sign_delay_seconds':delay,'max_quote_age_seconds':max_age,'broadcast_calls':0,
            'outbox_preserved':True,'mempools_preserved':True,'tips_preserved':True,
            'exposure_state_preserved':True,'preparation_preserved':True,'funding_txid':funding.txid}
