"""Reject funding after the signed deadline even when given an earlier UTC."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from electrum_fixture import (ElectrumFixture, funding_dispatch_request, funding_preparation_request,
                              publish_guarded_funding, queue_guarded_funding, run_public_fixture)


def prepare(stack, args, root, leg):
    root.mkdir()
    now = int(time.time())
    first = stack.enter_context(ElectrumFixture('purity', root, now, 131))
    second = stack.enter_context(ElectrumFixture('bitcoin', root, now, 132))
    vectors = root/'vectors'
    vectors.mkdir()
    env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
           'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(now-243),
           'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_FUNDING_DEADLINE_OFFSETS':'274,282'}
    for flag in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS'):
        env.pop(flag,None)
    subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True, timeout=30)
    for label, chain in (('first', first), ('second', second)):
        account = run_public_fixture(args.helper, env=env, operation='describe', leg=label)
        chain.index_coinbase(1, account['owner_script_pubkey'], 5_000_000_000)
    risk = {'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
            'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
            'min_refund_headroom_seconds':300}
    policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
    fields = {}
    own, binary = first, args.first_stage_helper
    if leg == 'second':
        parent, _, _ = publish_guarded_funding(root, first, second, 'first', policy, args.stage_helper, env)
        notice = run_public_fixture(args.helper, env=env, operation='first_notice',
                                    leg='first', txid=parent.txid, vout=0)
        fields['first_notice'] = notice['event']
        own, binary = second, args.second_stage_helper
    funding, paths = queue_guarded_funding(root, first, second, leg, policy, args.stage_helper, env, **fields)
    events = json.loads((vectors/'events.json').read_text())
    deadline = int(events[2]['event']['payload']['settlement']['deadlines'][f'{leg}_funding_utc'])
    observed = int(time.time())
    assert observed < deadline and own.broadcast_calls == 0 and own.pending_txids == []
    packet = {**funding_dispatch_request(paths, first, second, funding, risk), 'observed_at_utc':observed}
    poll = {**funding_preparation_request(root, first, second, leg, policy, **fields),
            'initialize':False,'operation':'poll'}

    def dispatch(**overrides):
        current = run_public_fixture(args.stage_helper, env=env, **poll)
        assert current['result'] == {'Ok':'Inspected'}, current
        return subprocess.run([binary,'--public-regtest-fixtures','--dispatch'],
                              input=json.dumps({**packet, **overrides}), env=env,
                              text=True, capture_output=True, timeout=20)

    control = dispatch(approved_wtxid='ff'*32)
    assert control.returncode == 0 and json.loads(control.stdout) == {'status':'local_policy_rejected'}, (
        control.stdout, control.stderr,
    )
    assert int(time.time()) < deadline and own.broadcast_calls == 0
    return deadline, observed, own, dispatch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper', default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--first-stage-helper', default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper', default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--report', default='target/funding-dispatch-clock-report.json', type=Path)
    args = parser.parse_args()
    checks = []
    with tempfile.TemporaryDirectory(prefix='purity-electrum-funding-clock-') as temp, ExitStack() as stack:
        cases = [(leg, prepare(stack, args, Path(temp)/leg, leg)) for leg in ('first','second')]
        for leg, (deadline, observed, own, dispatch) in cases:
            while time.time() < deadline:
                time.sleep(min(.2, max(0, deadline-time.time())))
            rejected = dispatch()
            assert rejected.returncode != 0 and 'Risk' in rejected.stderr, (rejected.stdout, rejected.stderr)
            assert observed < deadline <= int(time.time())
            assert own.broadcast_calls == 0 and own.pending_txids == []
            checks.append({'leg':leg,'supplied_utc':observed,'deadline_utc':deadline,'broadcast_calls':0})
    report = {'status':'passed','source':'electrum','checks':checks}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
