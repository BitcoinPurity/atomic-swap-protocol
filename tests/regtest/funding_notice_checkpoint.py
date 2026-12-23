"""Frozen native funding notice windows; private snapshots stay local."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import time

from checkpoint_matrix import read_public_trade_state
from durable_agent_process import call
from durable_second_redeem_dispatch import fixture_directory
from electrum_fixture import ElectrumFixture, funding_preparation_request, index_frozen_funding, run_public_fixture
from native_ready_dispatch import exercise as exercise_native_dispatch
from relay_transport import Relay


def public_report(value):
    if isinstance(value,dict):
        if 'secret_hex' in value:
            raise ValueError('plaintext secret forbidden in fixture report')
        return {key:public_report(item) for key,item in value.items() if key!='sealed_rows'}
    if isinstance(value,list):
        return [public_report(item) for item in value]
    return value


def run_electrum(args):
    target = Path(args.report)
    if target.exists():
        raise ValueError('funding notice report must be new')
    with fixture_directory(args.keep_failure, prefix='purity-funding-notice-electrum-') as directory, ExitStack() as stack:
        root = Path(directory)
        now = int(time.time())
        chains = {name:stack.enter_context(ElectrumFixture(name,root,now,marker))
                  for name,marker in [('purity',174),('bitcoin',175)]}
        purity, bitcoin = chains['purity'], chains['bitcoin']
        first, second = (bitcoin,purity) if args.reverse else (purity,bitcoin)
        vectors = root/'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
               'PURITY_REGTEST_EVENTS_PATH':str(vectors/'events.json'),'PURITY_REGTEST_ANCHOR_UTC':str(now-30),
               'PURITY_REGTEST_READY_TTL_SECONDS':'3600','PURITY_REGTEST_REVERSE_LEGS':str(int(args.reverse))}
        for key in ('PURITY_SIGNET_VECTOR_PROFILES','PURITY_REGTEST_BUY_ORDER'):
            env.pop(key,None)
        subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=25)
        order, take, accept = [entry['event'] for entry in json.loads((vectors/'events.json').read_text())[:3]]
        terms = accept['payload']['settlement']
        trade = terms['trade_id']
        assets = json.loads((vectors/'context.json').read_text())['assets']
        for name,asset in assets.items():
            (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
        order_path = root/'order.json'
        order_path.write_text(json.dumps(order))
        journal_key = root/'journal.key'
        journal_key.write_bytes(bytes([42])*32)
        journal_key.chmod(0o600)
        relay = Relay(root/'creation-relay.log')
        stack.callback(relay.stop)
        relay.start()
        helpers = Path(args.notice_creator).resolve().parent
        agreement = str(helpers/'regtest_agreement_fixture')
        stage = str(helpers/'regtest_funding_preparation')
        policy = {'risk':{'max_own_amount':100_000_000,'min_root_depth':101,'min_first_confirmations':1,
                          'min_first_chainwork_delta':1,'max_fee_sat':1000,'max_tip_age_seconds':30,
                          'min_refund_headroom_seconds':300},
                  'quote':{'target_blocks':2,'max_fee_sat':1000,'max_quote_age_seconds':30}}
        for leg,chain in [('first',first),('second',second)]:
            owner = run_public_fixture(agreement,env=env,operation='describe',leg=leg)
            assert owner['chain']==chain.chain
            chain.index_coinbase(1,owner['owner_script_pubkey'],5_000_000_000)
        results = []
        fields = {}
        for leg,chain in [('first',first),('second',second)]:
            request = funding_preparation_request(root,first,second,leg,policy,**fields)
            saved = run_public_fixture(stage,env=env,**request)
            assert 'Frozen' in saved['result']['Ok'] and not saved['funding_released'], saved
            funding,_ = index_frozen_funding(chain,saved)
            paths = {key:request[key] for key in ('journal_path','checkpoint_path')}
            author_is_maker = (leg=='first') != args.reverse
            identity = root/f'{leg}-identity.key'
            identity.write_bytes((1 if author_is_maker else 2).to_bytes(32,'big'))
            identity.chmod(0o600)
            actor = {**paths,'order_path':str(order_path),'journal_key_path':str(journal_key),
                     'identity_key_path':str(identity)}
            config = {'config_version':'1',**paths,'journal_key_path':str(journal_key),
                      'base_asset_profile_path':str(root/'purity-asset.json'),'quote_asset_profile_path':str(root/'bitcoin-asset.json'),
                      'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':100,
                      'bitcoin':bitcoin.connection,'purity':purity.connection}
            config_file = root/f'{leg}-prepare-notice.json'
            config_file.write_text(json.dumps({**config,'relay_outbox':[{'trade_id':trade,'relay_urls':[relay.url],
                'identity_key_path':str(identity),'funding_notice_lifetime_seconds':300}]}))
            sends = [item.broadcast_calls for item in (first,second)]
            prepared = call(args.agent,config_file)
            assert prepared['funding_notice_preparations']==[{'trade_id':trade,'status':'prepared'}], prepared
            assert [item.broadcast_calls for item in (first,second)]==sends
            state = read_public_trade_state(paths['journal_path'])
            event = state['local_funding_notice_event']
            assert event['payload']['leg']==leg and event['payload']['txid']==funding.txid
            assert event['author_pubkey']==(order if author_is_maker else take)['author_pubkey']
            assert state.get('funding_released') is not True
            contact = (take if author_is_maker else order)['payload']['contact']
            delivery_root = root/f'{leg}-notice-delivery'
            delivery_root.mkdir()
            delivered = exercise_native_dispatch(delivery_root,(root,actor,None),trade,event,contact,config,args.agent,chains)
            assert [item.broadcast_calls for item in (first,second)]==sends
            results.append({'leg':leg,'chain':chain.chain,'txid':funding.txid,'notice_event_id':event['event_id'],
                'delivery':{row['mode']:[len(relay_rows) for relay_rows in row['deliveries']] for row in delivered['rows']},
                'funding_released_before_notice':False,'broadcast_calls_during_notice':0})
            if leg=='first':
                resume = {**request,'initialize':False}
                polled = run_public_fixture(stage,env=env,**resume,operation='poll')
                assert polled['result']=={'Ok':'Inspected'}, polled
                queued = run_public_fixture(stage,env=env,**resume,operation='queue')
                assert queued['result']=={'Ok':{'Queued':{'txid':funding.txid}}}, queued
                assert first.query('blockchain.transaction.broadcast',funding.raw)==funding.txid
                first.confirm(funding.txid)
                fields['first_notice'] = event
    report = {'status':'passed','source':'electrum','trade_id':trade,'reverse':args.reverse,'notices':results}
    target.parent.mkdir(parents=True,exist_ok=True)
    with target.open('x') as output:
        json.dump(report,output,indent=2)
        output.write('\n')
    print(json.dumps(report))
