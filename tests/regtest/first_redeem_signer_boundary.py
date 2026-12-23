"""Participant redeem signer boundaries after an actual mempool secret observation."""
import copy
import hashlib
import json
from pathlib import Path

from cancel_quote_freshness import snapshot
from checkpoint_matrix import snapshot as checkpoint_snapshot
from electrum_fixture import exercise_redeem_signer
from guarded_secret_reveal import checked, index_redeem


def verify_report(report):
    if report['scope']=='participant-first-redeem-electrum-signer-v1':
        cases=['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_electrum_read_expiry']
        assert report['status']=='passed' and report['source']=='electrum_fixture'
        assert report['cases']==cases and [entry['mode'] for entry in report['details']]==cases
        for entry in report['details'][:3]:
            assert entry['error']=='Binding(Contract)' and entry['signer_calls']==1
        assert report['details'][3]['exit_code']==101 and report['details'][4]['exit_code']==-9
        final=report['details'][5]
        assert final['error']=='Backend' and final['signer_calls']==1 and final['signer_wait_released']
        assert final['own_risk_paused'] and report['post_sign_delay_seconds']>report['max_quote_age_seconds']
        assert report['unchanged_failure_snapshots']==5 and report['revision_delta']==1
        assert report['broadcast_calls']==report['opposite_chain_reads']==0
        assert report['candidate_count_before']==report['candidate_count_after']==int(report['replacement'])
        assert all(report[key] for key in ('outbox_preserved','tips_preserved','mempools_preserved',
                                          'source_transaction_preserved','only_first_chain_risk_pause_added'))
        return
    assert report['status']=='passed' and report['scope']=='participant-first-redeem-signer-boundary-v1'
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
        'observed_secret_preserved','source_transaction_preserved','only_first_chain_risk_pause_added'])
    assert report['broadcast_calls']==report['preflight_calls']==0
    for method,key in [('broadcast','broadcast_calls'),('preflight','preflight_calls')]:
        assert report['rpc_counter_after'][method]-report['rpc_counter_before'][method]==report[key]
    assert report['post_sign_rpc_delay_seconds']>report['max_quote_age_seconds']
    assert report['candidate_count_before']==report['candidate_count_after']==int(report['replacement'])

def exercise(args, root, first, second, funding, position, carrier, terms, participant, source, env, invoke):
    quote={'target_blocks':2,'max_fee_sat':1000,'min_net_amount_sat':546,'max_quote_age_seconds':30}
    packet={**participant,'leg':'first','funding_txid':funding.txid,'vout':0,
            'backend':first.connection,'quote_policy':quote}
    journal=Path(participant['journal_path'])
    operation='advance_first_redeem_with_quote'
    replacement=args.signer_boundary_replacement
    if replacement:
        primed=checked(invoke(operation,packet))
        assert primed['error'] is None and primed['first_redeem_candidates']==1 and primed['signer_calls']==1,primed
        saved=snapshot(journal)['trades'][0][2]['queued_first_redeem']
        approval=index_redeem(first,terms['first'],funding,saved['txid'],saved['raw_hex'],primed['first_redeem_fee_sat'])
        dispatch={**approval,'participant_journal_path':str(journal),'checkpoint_path':participant['checkpoint_path']}
        accepted=checked(invoke('dispatch_first_redeem',dispatch))
        assert accepted['status']=='broadcast_accepted' and first.pending_txids==[saved['txid']],accepted
        operation='reprice_first_redeem_with_quote'
        packet['replacement_quote_policy']={'quote_policy':quote,'min_fee_increment_sat':100}
        first.estimate_sat_per_kvb=4000
    before=snapshot(journal)
    sealed_before=checkpoint_snapshot(journal,participant['checkpoint_path'])
    def check_unchanged():
        current=checkpoint_snapshot(journal,participant['checkpoint_path'])
        assert current['trades']==sealed_before['trades'] and current['outbox']==sealed_before['outbox']
        assert current['pending'] is None and current['actual_digest']==current['current_digest']

    secret=before['trades'][0][2]['observed_secret']
    assert secret['spending_txid']==carrier.txid and secret['location']=='mempool'
    carrier_raw=second.query('blockchain.transaction.get',carrier.txid)
    assert len(bytes.fromhex(secret['secret_hex']))==32 and secret['secret_hex'] in carrier_raw
    assert hashlib.sha256(bytes.fromhex(secret['secret_hex'])).hexdigest()==secret['secret_hash']
    pools=[chain.pending_txids for chain in (first,second)]
    tips=[chain.headers[-1] for chain in (first,second)]
    broadcasts=sum(chain.broadcast_calls for chain in (first,second))
    opposite_reads=len(second.calls)
    details, delay, max_age=exercise_redeem_signer(args.spend_helper,root,{**source,**packet,'operation':operation},
        env,first,position['block_hash'],'replacement_quote_policy' if replacement else None,check_unchanged)
    after=snapshot(journal)
    state=after['trades'][0][2]
    expected=copy.deepcopy(before['trades'][0][2])
    expected.setdefault('watch_reorg_pending',{})['first']=True
    revision_delta=after['trades'][0][1]-before['trades'][0][1]
    assert details[-1]['own_risk_paused'] and revision_delta==1 and state==expected,details[-1]
    sealed_after=checkpoint_snapshot(journal,participant['checkpoint_path'])
    assert sealed_after['pending'] is None and sealed_after['actual_digest']==sealed_after['current_digest']
    report={'scope':'participant-first-redeem-electrum-signer-v1','status':'passed','source':'electrum_fixture',
            'first_chain':first.chain,'replacement':replacement,'cases':[entry['mode'] for entry in details],
            'details':details,'unchanged_failure_snapshots':5,'revision_delta':revision_delta,
            'post_sign_delay_seconds':delay,'max_quote_age_seconds':max_age,
            'outbox_preserved':sealed_before['outbox']==sealed_after['outbox'],
            'tips_preserved':[chain.headers[-1] for chain in (first,second)]==tips,
            'mempools_preserved':[chain.pending_txids for chain in (first,second)]==pools,
            'opposite_chain_reads':len(second.calls)-opposite_reads,
            'broadcast_calls':sum(chain.broadcast_calls for chain in (first,second))-broadcasts,
            'source_transaction_preserved':second.query('blockchain.transaction.get',carrier.txid)==carrier_raw,
            'only_first_chain_risk_pause_added':True,
            'candidate_count_before':int('queued_first_redeem' in before['trades'][0][2]),
            'candidate_count_after':int('queued_first_redeem' in state)+len(state.get('first_redeem_replacements',[])),
            'funding_txid':funding.txid,'source_txid':carrier.txid}
    verify_report(report)
    return report
