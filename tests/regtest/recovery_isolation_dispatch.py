"""Exercise actual authenticated restore and typed money dispatch refusals."""



def verify_report(report,required):
    assert report['recovery_only'] is True and report['pending']==0
    assert report['state_preserved'] is True and report['source_preserved'] is True
    assert report['callback_calls']==0
    for name in required:
        assert report['candidates'].get(name)
        assert report['results'].get(name) in ['State','NoPending']
    assert set(report['results'])==set(report['candidates'])
    assert all(value in ['State','NoPending'] for value in report['results'].values())
