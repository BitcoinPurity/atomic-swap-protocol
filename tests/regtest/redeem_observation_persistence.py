"""Persist each verified redeem observation before querying the next candidate."""



def verify_report(report):
    assert report['status']=='passed' and report['scope']=='redeem-lineage-observation-persistence-v1'
    mode=report['mode'];assert mode in ['error','kill','fenced','fenced-loss']
    assert all(report[key] for key in ['confirmed_fact_preserved','complete_state_and_outbox_preserved',
        'secret_and_source_preserved','old_candidate_preserved'])
    assert report['fault_window_broadcast_calls']==0
    assert report['risk_pause'] is (mode in ['error','fenced-loss'])
    assert report['revision_delta']==(2 if mode=='error' else 1)
    assert report['exit_code']==(-9 if mode=='kill' else 1 if mode in ['error','fenced-loss'] else 0)
    expected_status='replacement_policy_blocked' if mode=='fenced-loss' and report['leg']=='first' else 'older_candidate_in_mempool' if mode=='fenced-loss' else 'confirmed'
    assert report['resumed_status']==expected_status
    if mode.startswith('fenced'):
        assert report['fenced_transition_observed'] is True
        assert report['fenced_latest_queries']==(2 if report['runner']=='loop' else 0)
    if mode=='fenced':
        assert report['boundary_status']=='revalidation_required'
        assert report['loop_statuses']==(['revalidation_required','confirmed'] if report['runner']=='loop' else [])
