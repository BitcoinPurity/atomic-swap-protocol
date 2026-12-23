"""Reconcile moved funding positions against Electrum before allowing further action."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from electrum_fixture import (ElectrumFixture, funding_dispatch_request, observe_confirmation,
                              publish_guarded_funding, run_public_fixture, wire_hash)


def replace_tip(chain, funding):
    assert funding.height==len(chain.headers)-1
    discarded = chain.headers.pop()
    funding.height = None
    timestamp = int.from_bytes(bytes.fromhex(discarded)[68:72],'little')+1
    chain.append_position(timestamp=timestamp)
    assert chain.headers[-1]!=discarded and not chain.pending_txids


def exercise(args, root, leg):
    clock = int(time.time())
    anchor = clock-30
    with ExitStack() as stack:
        first = stack.enter_context(ElectrumFixture('purity',root,clock,121))
        second = stack.enter_context(ElectrumFixture('bitcoin',root,clock,122))
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_ANCHOR_UTC':str(anchor),'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
        for flag in ('PURITY_REGTEST_BUY_ORDER','PURITY_REGTEST_REVERSE_LEGS'):
            env.pop(flag,None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=30)
        env['PURITY_REGTEST_EVENTS_PATH']=str(vectors/'events.json')
        events = json.loads((vectors/'events.json').read_text())
        terms = events[2]['event']['payload']['settlement']
        for label,chain in (('first',first),('second',second)):
            desc = run_public_fixture(args.helper,env=env,operation='describe',leg=label)
            chain.index_coinbase(1,desc['owner_script_pubkey'],5_000_000_000)
        risk = {'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
            'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,'min_refund_headroom_seconds':300}
        policy = {'risk':risk,'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        funding,original,paths = publish_guarded_funding(root,first,second,'first',policy,args.stage_helper,env)
        own, binary = first,args.first_stage_helper
        if leg=='second':
            notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg='first',txid=funding.txid,vout=0)
            funding,original,paths = publish_guarded_funding(root,first,second,leg,policy,args.stage_helper,env,
                first_notice=notice['event'])
            own,binary = second,args.second_stage_helper
        dispatch = funding_dispatch_request(paths, first, second, funding, risk)

        def call(operation):
            result = subprocess.run([binary,'--public-regtest-fixtures',operation],
                input=json.dumps({**dispatch,'observed_at_utc':int(time.time())}),env=env,
                text=True,capture_output=True,check=True,timeout=30)
            return json.loads(result.stdout)

        def inspect():
            return run_public_fixture(args.cancel_helper,env=env,**paths,operation='inspect',agreement_at_utc=anchor+1)

        assert call('--reconcile-funding')['status']=='confirmed'
        calls = own.broadcast_calls
        replace_tip(own,funding)
        paused = call('--dispatch')
        assert paused['status']=='reorg_pending' and own.broadcast_calls==calls, paused
        state = inspect()
        assert state['watch_reorg_pending'][leg] is True
        assert state['funding_confirmation']['block_hash']==original['block_hash']
        report = {'leg':leg,'original':original,'paused':paused,'broadcast_calls':calls}
        if leg=='second':
            return report
        review = {**paths,'operation':'review_funded','backends':{'purity':first.connection,'bitcoin':second.connection},
            'approve':True,'utc_reserve_seconds':60}

        def check_review(**fields):
            return subprocess.run([args.watch_helper,'--public-regtest-fixtures'],
                input=json.dumps({**review,**fields}),env=env,text=True,capture_output=True,timeout=30)

        orphan = check_review()
        assert orphan.returncode!=0 and inspect()['watch_reorg_pending']['first'] is True, orphan.stderr
        funding.height = 0
        returned = observe_confirmation(own,funding,own.confirm(funding.txid))
        assert returned['block_hash']!=original['block_hash'] and returned['wtxid']==original['wtxid']
        reserve = int(terms['deadlines']['second_funding_utc'])-int(time.time())-6
        assert reserve>0
        late = check_review(utc_reserve_seconds=reserve,review_delay_ms=7500)
        assert late.returncode!=0 and 'funded review approval callback invoked' in late.stderr, late.stderr
        assert inspect()['watch_reorg_pending']['first'] is True
        refused = check_review(approve=False)
        assert refused.returncode==0 and json.loads(refused.stdout)['status']=='not_approved', refused.stderr
        assert inspect()['watch_reorg_pending']['first'] is True
        approved = check_review()
        assert approved.returncode==0 and json.loads(approved.stdout)['status']=='cleared', approved.stderr
        saved = inspect()
        assert saved['watch_reorg_pending']['first'] is False
        assert saved['funding_confirmation']['block_hash']==original['block_hash']
        assert call('--reconcile-funding')['status']=='confirmed'
        replace_tip(own,funding)
        again = call('--reconcile-funding')
        assert again['status']=='not_found', again
        assert inspect()['watch_reorg_pending']['first'] is True
        assert call('--dispatch')['status']=='local_policy_rejected'
        assert own.broadcast_calls==calls==1
        return {**report,'reconfirmed':returned,'second_reorg':again,'orphan_review_rejected':True,
            'late_approval_rejected':True,'declined_approval_preserved_pause':True,'explicit_review_cleared':True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--first-stage-helper',default='target/debug/examples/regtest_stage_first_funding')
    parser.add_argument('--second-stage-helper',default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--watch-helper',default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--cancel-helper',default='target/debug/examples/regtest_funding_cancel')
    parser.add_argument('--report',default='target/funding-dispatch-reorg-report.json',type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='purity-electrum-funding-dispatch-reorg-') as temp:
        results = []
        for leg in ('first','second'):
            root = Path(temp)/leg
            root.mkdir()
            results.append(exercise(args,root,leg))
        report = {'status':'passed','source':'electrum','funding_reorgs':results}
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps({'status':'passed','source':'electrum','legs':[row['leg'] for row in results]}))


if __name__ == '__main__':
    main()
