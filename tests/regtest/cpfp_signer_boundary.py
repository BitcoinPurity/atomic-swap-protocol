"""Actual CPFP signer failures and a quote expiring during post-sign RPC."""



def verify_report(report):
    assert report['status']=='passed'
    assert report['cases']==['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry']
    assert report['unchanged_failure_snapshots']==5
    assert all(report[name] for name in ['outbox_preserved','mempool_preserved','tips_preserved','only_own_risk_pause_added'])
    assert report['broadcast_calls']==report['preflight_calls']==0
    assert report['rpc_counter_after']['broadcast']-report['rpc_counter_before']['broadcast']==report['broadcast_calls']
    assert report['rpc_counter_after']['preflight']-report['rpc_counter_before']['preflight']==report['preflight_calls']
    assert report['expiry_signer_calls']==1
    assert report['post_sign_rpc_delay_seconds']>report['max_quote_age_seconds']
    assert report['candidate_count_after']==report['candidate_count_before']
