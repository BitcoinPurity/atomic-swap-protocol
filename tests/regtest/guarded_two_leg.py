"""Reconcile funded legs and refund exact candidates from guarded Electrum journals."""
import argparse
from contextlib import ExitStack, closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

from checkpoint_matrix import read_public_trade_state
from electrum_fixture import (ElectrumFixture, IndexedTransaction, observe_confirmation,
                              publish_guarded_funding, run_public_fixture, script_hash, wire_hash)


def copy_journal(source, target):
    with closing(sqlite3.connect(f'file:{source}?mode=ro',uri=True)) as src, closing(sqlite3.connect(target)) as dst:
        src.backup(dst)


def assert_checkpoint_refusals(invoke, request, stale_journal):
    previous = {**request,'journal_path':str(stale_journal)}
    missing = {key:value for key,value in request.items() if key!='checkpoint_path'}
    for packet in (previous,missing):
        result = invoke(packet)
        assert result.returncode != 0 and 'Conflict' in result.stderr, result.stderr


def verify_funding_resolution(binary, env, chains, anchor, funding=None):
    for leg, chain in zip(('first','second'), chains):
        txid = '11'*32 if funding is None else funding[leg]
        packet = {'operation':'observe_resolution','leg':leg,'funding_txid':txid,'refund':False,
                  'vout':0,'observed_at_utc':anchor+1,'backend':chain.connection}
        command = [binary,'--public-regtest-fixtures']
        result = subprocess.run(command,input=json.dumps(packet),env=env,text=True,capture_output=True,timeout=15)
        assert result.returncode==0,(leg,chain.chain,result.stderr)
        observed = json.loads(result.stdout)
        expected = 'funding_not_confirmed' if funding is None else 'unspent'
        assert observed['status']['state']==expected, observed
        if funding is None:
            wrong = chains[1] if leg=='first' else chains[0]
            result = subprocess.run(command,
                input=json.dumps({**packet,'backend':wrong.connection}),
                env=env,text=True,capture_output=True,timeout=15)
            assert result.returncode != 0 and 'Backend' in result.stderr, result.stderr


def prepare_refund(root, env, helper, leg, terms, chain, funding, paths, anchor, *, broadcast_crash=False):
    lock = int(terms['refund_locktime'])
    request = {**paths,'leg':leg,'refund':True,'agreement_at_utc':anchor+1,
        'observed_at_utc':int(time.time()),'backend':chain.connection}
    quote = {'target_blocks':2,'max_fee_sat':1000,'min_fee_increment_sat':100,
             'min_net_amount_sat':546,'max_quote_age_seconds':30}
    for _ in range(11):
        chain.append_position(timestamp=lock)
    before = run_public_fixture(helper,env=env,**request,operation='advance_refund_with_quote',quote_policy=quote)
    assert before['txid'] is None and before['signer_calls']==before['refund_attempts']==0, before
    for _ in range(11):
        chain.append_position(timestamp=lock+1)
    stale = root/f'{leg}-before-refund.sqlite'
    copy_journal(paths['journal_path'],stale)
    queued = run_public_fixture(helper,env=env,**request,operation='advance_refund_with_quote',quote_policy=quote)
    assert queued['txid'] is not None and queued['signer_calls']==queued['refund_attempts']==1 and queued['error'] is None, queued
    assert not chain.pending_txids

    saved = read_public_trade_state(paths['journal_path'])['refund_attempts'][-1]
    assert saved['txid']==queued['txid'] and saved['fee_sat']==queued['fee_sat']
    refund = IndexedTransaction(saved['txid'],saved['raw_hex'],
        ((terms['refund_script'],int(terms['amount'])-int(saved['fee_sat'])),),((funding.txid,0),))
    chain.transactions[refund.txid] = refund
    dispatch = {**request,'operation':'dispatch_refund',
        'approved_txid':refund.txid,'approved_wtxid':wire_hash(refund.raw)}

    def invoke(packet):
        return subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),
                              text=True,capture_output=True,env=env,timeout=25)

    calls = chain.broadcast_calls
    assert_checkpoint_refusals(invoke,dispatch,stale)
    assert chain.broadcast_calls==calls and not chain.pending_txids
    wrong = run_public_fixture(helper,env=env,**{**dispatch,'approved_wtxid':'ff'*32})
    assert wrong['status']=='rejected' and wrong['pending_refunds']==1, wrong
    assert chain.broadcast_calls==calls and not chain.pending_txids
    if broadcast_crash:
        stopped = invoke({**dispatch,'operation':'dispatch_refund_crash_after_broadcast'})
        assert stopped.returncode==86 and not stopped.stdout, stopped.stderr
        delivered = run_public_fixture(helper,env=env,**dispatch)
        assert delivered['status']=='in_mempool', delivered
    else:
        delivered = run_public_fixture(helper,env=env,**dispatch)
        assert delivered['status']=='broadcast_accepted', delivered
    assert chain.pending_txids==[refund.txid] and chain.broadcast_calls==calls+1
    confirmed = observe_confirmation(chain,refund,chain.confirm(refund.txid))
    restarted = run_public_fixture(helper,env=env,**dispatch)
    assert restarted['status']=='confirmed' and chain.broadcast_calls==calls+1, restarted
    original = chain.query('blockchain.scripthash.listunspent',script_hash(funding.outputs[0][0]))
    assert not original
    return {'leg':leg,'funding_txid':funding.txid,'refund':confirmed,'reopened':restarted,
        'stale_checkpoint_rejected':True,'missing_checkpoint_rejected':True,'refund_submissions':1,
        'broadcast_crash_reconciled':broadcast_crash}


def exercise(args, root):
    with ExitStack() as stack:
        now = int(time.time())
        anchor = now-30
        purity = stack.enter_context(ElectrumFixture('purity',root,now,111))
        bitcoin = stack.enter_context(ElectrumFixture('bitcoin',root,now,112))
        first, second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_ANCHOR_UTC':str(anchor),'PURITY_REGTEST_READY_TTL_SECONDS':'3600',
               'PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        env.pop('PURITY_REGTEST_BUY_ORDER',None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=30)
        env['PURITY_REGTEST_EVENTS_PATH']=str(vectors/'events.json')
        events = json.loads((vectors/'events.json').read_text())
        terms = events[2]['event']['payload']['settlement']
        for leg,chain in (('first',first),('second',second)):
            desc = run_public_fixture(args.helper,env=env,operation='describe',leg=leg)
            chain.index_coinbase(1,desc['owner_script_pubkey'],5_000_000_000)
        if args.reverse:
            verify_funding_resolution(args.spend_helper,env,(first,second),anchor)
        policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
            'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,'min_refund_headroom_seconds':300},
            'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        funded = {}
        fields = {}
        for leg,chain in (('first',first),('second',second)):
            funded[leg] = publish_guarded_funding(root,first,second,leg,policy,args.stage_helper,env,**fields)
            if leg=='first':
                notice = run_public_fixture(args.helper,env=env,operation='first_notice',leg=leg,txid=funded[leg][0].txid,vout=0)
                fields['first_notice'] = notice['event']
        if args.reverse:
            verify_funding_resolution(args.spend_helper,env,(first,second),anchor,
                                      {leg:value[0].txid for leg,value in funded.items()})
        _,_,paths = funded['second']
        old = root/'old-second.sqlite'
        copy_journal(paths['journal_path'],old)
        packet = {**paths,'observed_at_utc':int(time.time()),'second_backend':second.connection}
        assert first.broadcast_calls==second.broadcast_calls==1

        def reconcile(request):
            return subprocess.run([args.second_stage_helper,'--public-regtest-fixtures','--reconcile-funding'],
                input=json.dumps(request),text=True,capture_output=True,env=env,timeout=25)

        result = reconcile(packet)
        assert result.returncode==0,result.stderr
        assert json.loads(result.stdout)['status']=='confirmed'
        assert_checkpoint_refusals(reconcile,packet,old)
        refunds = {}
        for leg,chain in (('second',second),('first',first)):
            funding,_,paths = funded[leg]
            refunds[leg] = prepare_refund(root,env,args.spend_helper,leg,terms[leg],chain,funding,paths,anchor,
                                          broadcast_crash=args.broadcast_crash)
        return {'status':'passed','source':'electrum','funding':{leg:value[1] for leg,value in funded.items()},
            'chains':{'first':first.chain,'second':second.chain},
            'refunds':refunds,'stale_funding_checkpoint_rejected':True,'missing_funding_checkpoint_rejected':True,
            'broadcast_calls':{chain.chain:chain.broadcast_calls for chain in (first,second)}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper',default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--stage-helper',default='target/debug/examples/regtest_funding_preparation')
    parser.add_argument('--second-stage-helper',default='target/debug/examples/regtest_stage_second_funding')
    parser.add_argument('--spend-helper',default='target/debug/examples/regtest_observed_spend')
    parser.add_argument('--report',default='target/guarded-two-leg-report.json',type=Path)
    parser.set_defaults(reverse=False,broadcast_crash=False)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='purity-guarded-two-leg-') as temp:
        report = exercise(args,Path(temp))
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps({'status':'passed','source':'electrum','refunded_legs':list(report['refunds'])}))


if __name__ == '__main__':
    main()
