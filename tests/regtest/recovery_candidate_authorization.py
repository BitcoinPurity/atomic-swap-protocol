"""Actual recovery CLI authorization for existing, authenticated candidates."""



def verify_report(report,required):
    assert report['status']=='passed'
    assert set(required)<=set(report['candidate_classes'])
    assert report['refusals']==['deny','wrong_context','eof','wrong_key']
    for field in ['approved','history_preserved','risk_preserved',
                  'reauthorization_replay_rejected','source_preserved']:
        assert report[field] is True
    assert report['signatures_verified']==3
    assert report['money_rpcs']==0 and report['quote_calls']==0
    assert report['new_trades_allowed'] is False
