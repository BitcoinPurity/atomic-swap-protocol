"""Fixed-tip rejection and newly verified CPFP facts inside the writer fence."""



def verify_report(report):
    assert report['scope']=='cpfp-fenced-observation-v1' and report['status']=='passed'
    mode=report['mode'];assert mode in ['same-tip','same-tip-error','same-tip-kill','tip-confirm','tip-loss','loop']
    assert all(report[k] for k in ['fenced_observed','complete_state_and_outbox_preserved','old_history_preserved'])
    assert report['later_candidate_queries']==(2 if mode=='loop' else 0)
    assert report['broadcast_calls']==report['preflight_calls']==0
    assert report['risk_pause'] is mode.startswith('tip-')
    assert report['revision_delta']==1
    assert report['same_tip_confirmation_persisted'] is (not mode.startswith('tip-'))
    assert report['boundary_error']==('Backend' if mode.startswith('tip-') else None)
    assert report['boundary_status']==(None if mode.startswith('tip-') else 'older_confirmed' if mode=='loop' else 'revalidation_required')
    assert report['cycles']==(['revalidation_required','older_confirmed'] if mode=='loop' else [])
    assert report['resumed_status']==('reorg_pending' if mode=='tip-loss' else 'older_confirmed')
