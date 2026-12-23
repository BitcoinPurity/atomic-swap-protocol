"""Real refund signer failure/exit and post-sign Electrum quote expiry checks."""
import json
import subprocess
import time
from pathlib import Path

from checkpoint_matrix import read_public_trade_state, snapshot
from electrum_fixture import run_fixture_callback, script_hash, wire_hash


def verify_report(report):
    assert report['status']=='passed' and report['scope']=='refund-signer-boundary-v1'
    cases=['refusal','wrong_key','wrong_signature','panic','kill_after_signature','post_rpc_expiry']
    assert report['cases']==cases and [entry['mode'] for entry in report['details']]==cases
    for entry in report['details'][:3]:
        assert entry['result']['error']=='Binding(Contract)' and entry['result']['signer_calls']==1
    assert report['details'][3]['exit_code']==101 and report['details'][4]['exit_code']==-9
    assert report['details'][5]['result']['error']=='Backend'
    assert report['details'][5]['result']['signer_calls']==1
    delays=report['details'][5]['delays']
    assert len(delays)==1 and delays[0]['method']=='gettxout' and delays[0]['same_confirmed_utxo'] is True
    assert delays[0]['elapsed_seconds']==report['post_sign_rpc_delay_seconds']
    assert report['unchanged_failure_snapshots']==5
    assert all(report[name] for name in ['outbox_preserved','mempool_preserved','tips_preserved','only_own_risk_pause_added'])
    assert report['broadcast_calls']==report['preflight_calls']==0
    for method,key in [('broadcast','broadcast_calls'),('preflight','preflight_calls')]:
        assert report['rpc_counter_after'][method]-report['rpc_counter_before'][method]==report[key]
    assert report['post_sign_rpc_delay_seconds']>report['max_quote_age_seconds']
    assert report['candidate_count_before']==report['candidate_count_after']==int(report['replacement'])


def exercise(root, binary, base, env, invoke, own, funding, position, replacement):
    operation = 'reprice_refund_with_quote' if replacement else 'advance_refund_with_quote'
    journal,checkpoint = base['journal_path'],base['checkpoint_path']
    if replacement:
        original = invoke()
        assert original['signer_calls']==original['refund_attempts']==1 and original['error'] is None,original
        assert not own.pending_txids
        own.estimate_sat_per_kvb = 4000
    before = read_public_trade_state(journal)
    disk = snapshot(journal,checkpoint)
    tip = wire_hash(own.headers[-1])
    broadcasts = own.broadcast_calls
    details = []
    for mode,flag in (('refusal','reject_on_signer'),('wrong_key','wrong_key'),('wrong_signature','wrong_signature')):
        result = invoke(operation,**{flag:True})
        assert result['signer_calls']==1 and result['error']=='Binding(Contract)',result
        assert read_public_trade_state(journal)==before
        details.append({'mode':mode,'result':result})
    invoke(operation,exit_code=101,panic_on_signer=True)
    assert read_public_trade_state(journal)==before
    details.append({'mode':'panic','exit_code':101})

    marker,release = root/'refund-signature.marker',root/'refund-signature.release'
    request = {**base,'operation':operation,'observed_at_utc':int(time.time()),'reorg_on_sign':True}
    with subprocess.Popen([binary,'--public-regtest-fixtures'],env=env,text=True,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE) as worker:
        try:
            worker.stdin.write(json.dumps({**request,'signer_reorg_marker':str(marker),'signer_reorg_release':str(release)}))
            worker.stdin.close()
            worker.stdin = None
            deadline = time.monotonic()+10
            while not marker.is_file() and worker.poll() is None and time.monotonic()<deadline:
                time.sleep(.01)
            assert marker.read_text()==position['block_hash']
            worker.kill()
            assert worker.wait(10)==-9
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.wait(10)
    assert read_public_trade_state(journal)==before and snapshot(journal,checkpoint)['trades']==disk['trades']
    details.append({'mode':'kill_after_signature','exit_code':-9})

    timings = []
    original_hook = own.before_answer
    requested_script = script_hash(funding.outputs[0][0])

    def delay(method,params):
        if method=='blockchain.scripthash.get_history' and params==[requested_script] and not timings:
            at = time.monotonic()
            time.sleep(3.2)
            timings.append(time.monotonic()-at)

    try:
        expired = run_fixture_callback(binary,root,{**request,'quote_policy':{**base['quote_policy'],'max_quote_age_seconds':2}},
            lambda:setattr(own,'before_answer',delay),fields=('signer_reorg_marker','signer_reorg_release'),env=env)
    finally:
        own.before_answer = original_hook
    assert expired['signer_calls']==1 and expired['error']=='Backend',expired
    assert len(timings)==1 and timings[0]>3,timings
    assert read_public_trade_state(journal)==before
    after = snapshot(journal,checkpoint)
    assert after['trades']==disk['trades'] and after['outbox']==disk['outbox']
    assert own.broadcast_calls==broadcasts and not own.pending_txids and wire_hash(own.headers[-1])==tip
    details.append({'mode':'post_index_expiry','result':expired,'elapsed_seconds':timings[0]})
    return {'mode':'refund-signer-boundary','replacement':replacement,'details':details,'broadcasts':0}
