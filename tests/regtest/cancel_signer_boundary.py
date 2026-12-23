"""Owner-return cancellation signer, restart and final Electrum quote boundaries."""
import copy
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

from cancel_quote_freshness import snapshot


def verify_report(report):
    if report['scope']=='cancel-signer-electrum-v1':
        assert report['status']=='passed' and report['source']=='electrum_fixture'
        cases = report['cases']
        prefix = ['refusal','wrong_key','wrong_signature','panic','kill_after_signature']
        final = 'post_electrum_read_expiry'
        assert cases in ([final], [*prefix,final]) and [entry['mode'] for entry in report['details']]==cases
        assert report['unchanged_failure_snapshots']==len(cases)-1 and report['quote_calls']==len(cases)
        delays = report['details'][-1]['delays']
        observed = report['details'][-1]['result']
        assert observed['error']=='Binding(Risk)' and observed['signer_calls']==1 and observed['own_reorg_pending'] is True
        assert len(delays)==1 and delays[0]['method']=='blockchain.scripthash.listunspent'
        assert delays[0]['elapsed_seconds']==report['post_sign_electrum_delay_seconds']>report['max_quote_age_seconds']
        assert report['revision_delta']==1 and report['broadcast_calls']==report['opposite_electrum_calls']==0
        assert report['candidate_count_before']==report['candidate_count_after']==int(report['replacement'])
        assert all(report[name] for name in ('outbox_preserved','mempools_preserved','tips_preserved',
                                             'exposure_state_preserved','only_own_risk_pause_added'))
        if len(cases)>1:
            for entry in report['details'][:3]:
                assert entry['result']['error']=='Binding(Contract)' and entry['result']['signer_calls']==1
            assert report['details'][3]['exit_code']==101 and report['details'][4]['exit_code']==-9
        return
    assert report['status']=='passed' and report['scope']=='cancel-signer-boundary-v1'
    cases=['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry']
    assert report['cases']==cases and [entry['mode'] for entry in report['details']]==cases
    for entry in report['details'][:3]:
        assert entry['result']['error']=='Binding(Contract)' and entry['result']['signer_calls']==1
    assert report['details'][3]['exit_code']==101 and report['details'][4]['exit_code']==-9
    assert report['details'][5]['result']['error']=='Binding(Risk)' and report['details'][5]['result']['signer_calls']==1
    delays=report['details'][5]['delays']
    assert len(delays)==1 and delays[0]['method']=='gettxout' and delays[0]['same_input_utxo'] is True
    assert delays[0]['elapsed_seconds']==report['post_sign_rpc_delay_seconds']
    assert report['unchanged_failure_snapshots']==5 and report['revision_delta']==1
    assert all(report[name] for name in ['outbox_preserved','mempools_preserved','tips_preserved',
        'exposure_state_preserved','only_own_risk_pause_added'])
    assert report['candidate_count_before']==report['candidate_count_after']==int(report['replacement'])
    assert report['broadcast_calls']==report['preflight_calls']==0
    for method,key in [('broadcast','broadcast_calls'),('preflight','preflight_calls')]:
        assert report['rpc_counter_after'][method]-report['rpc_counter_before'][method]==report[key]
    assert report['post_sign_rpc_delay_seconds']>report['max_quote_age_seconds']


def exercise(root, binary, base, policy, own, opposite, funding_txid, first_cancel, env, *, all_signer_cases):
    journal = Path(base['journal_path'])
    before = snapshot(journal)
    state = before['trades'][0][2]
    assert state.get('secret_exposure_possible') is not True and 'secret_hex' not in state
    replacement = first_cancel is not None
    assert ('funding_cancel' in state) == replacement
    if replacement:
        assert first_cancel.height is None and first_cancel.raw == state['funding_cancel']['raw_hex']
    packet = {**base, 'operation': 'reprice_cancel_with_quote' if replacement else 'prepare_cancel_with_quote',
              'quote_policy': policy}
    pools = [chain.pending_txids for chain in (own, opposite)]
    tips = [chain.headers[-1] for chain in (own, opposite)]
    broadcasts, quotes, opposite_calls = own.broadcast_calls, own.quote_calls, len(opposite.calls)
    details = []
    command = [binary, '--public-regtest-fixtures']
    if all_signer_cases:
        for mode, flag in [('refusal','reject_on_signer'),('wrong_key','wrong_key'),('wrong_signature','wrong_signature')]:
            result = subprocess.run(command, input=json.dumps({**packet,flag:True}), env=env,
                                    text=True, capture_output=True, timeout=30)
            assert result.returncode == 0, result.stderr
            observed = json.loads(result.stdout)
            assert observed['signer_calls']==1 and observed['error']=='Binding(Contract)', observed
            assert snapshot(journal)==before
            details.append({'mode':mode,'result':observed})
        panic = subprocess.run(command, input=json.dumps({**packet,'panic_on_signer':True}), env=env,
                               text=True, capture_output=True, timeout=30)
        assert panic.returncode==101 and 'existing candidate must not sign again' in panic.stderr
        assert snapshot(journal)==before
        details.append({'mode':'panic','exit_code':panic.returncode})
    modes = ['kill_after_signature','post_electrum_read_expiry'] if all_signer_cases else ['post_electrum_read_expiry']
    short_quote_age = 2
    for mode in modes:
        marker, release = root/(mode+'.marker'), root/(mode+'.release')
        delays = []
        request = {**packet,'signer_funding_confirm_marker':str(marker),'signer_release':str(release)}
        if mode=='post_electrum_read_expiry':
            request['quote_policy'] = {**policy,'max_quote_age_seconds':short_quote_age}

            def delay_utxo_read(method, params):
                if method=='blockchain.scripthash.listunspent' and release.exists() and not delays:
                    assert len(params)==1
                    started = time.monotonic()
                    time.sleep(3.1)
                    delays.append({'method':method,'elapsed_seconds':time.monotonic()-started})

            own.before_answer = delay_utxo_read
        try:
            with subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True) as process:
                try:
                    process.stdin.write(json.dumps(request))
                    process.stdin.close()
                    process.stdin = None
                    deadline = time.monotonic()+30
                    while not marker.exists():
                        assert time.monotonic()<deadline, 'cancel signature marker timeout'
                        if process.poll() is not None:
                            raise AssertionError(process.communicate())
                        time.sleep(.01)
                    assert marker.read_text()==funding_txid
                    if mode=='kill_after_signature':
                        process.kill()
                        process.communicate(timeout=15)
                        assert process.returncode==-9 and snapshot(journal)==before
                        details.append({'mode':mode,'exit_code':process.returncode})
                    else:
                        release.touch()
                        stdout, stderr = process.communicate(timeout=30)
                        assert process.returncode==0, stderr
                        observed = json.loads(stdout)
                        assert observed['signer_calls']==1 and observed['error']=='Binding(Risk)', observed
                        assert len(delays)==1 and delays[0]['elapsed_seconds']>short_quote_age
                        details.append({'mode':mode,'result':observed,'delays':delays})
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.communicate(timeout=15)
        finally:
            own.before_answer = None
    after = snapshot(journal)
    assert len(before['trades'])==len(after['trades'])==1
    expected = copy.deepcopy(state)
    expected.setdefault('watch_reorg_pending',{})[base['leg']] = True
    assert after['trades'][0][2]==expected, (details[-1]['result'],after['trades'][0][1]-before['trades'][0][1])
    assert after['trades'][0][1]==before['trades'][0][1]+1
    assert after['outbox']==before['outbox']
    assert [chain.pending_txids for chain in (own, opposite)]==pools
    assert [chain.headers[-1] for chain in (own, opposite)]==tips
    assert own.broadcast_calls==broadcasts and len(opposite.calls)==opposite_calls
    assert own.quote_calls-quotes==len(details)
    if replacement:
        assert own.transactions[first_cancel.txid] is first_cancel and first_cancel.height is None
    with os.fdopen(os.open(root/'cancel-signer-private.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as private:
        json.dump({'before':before,'after':after,'details':details},private)
    return {'scope':'cancel-signer-electrum-v1','status':'passed','source':'electrum_fixture',
            'leg':base['leg'],'replacement':replacement,'cases':[entry['mode'] for entry in details],
            'details':details,'unchanged_failure_snapshots':len(details)-1,'outbox_preserved':True,
            'mempools_preserved':True,'tips_preserved':True,'exposure_state_preserved':True,
            'only_own_risk_pause_added':True,'revision_delta':1,'candidate_count_before':int(replacement),
            'candidate_count_after':int(replacement),'broadcast_calls':0,'opposite_electrum_calls':0,
            'post_sign_electrum_delay_seconds':details[-1]['delays'][0]['elapsed_seconds'],
            'max_quote_age_seconds':short_quote_age,
            'quote_calls':own.quote_calls-quotes,'funding_txid':funding_txid,
            'previous_cancel_txid':first_cancel.txid if replacement else None,
            'state_before_sha256':hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest(),
            'state_after_sha256':hashlib.sha256(json.dumps(after,sort_keys=True).encode()).hexdigest()}
