"""Serve two loopback Electrum indexes for browser chain regressions."""
import argparse
from collections import deque
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from electrum_fixture import (ElectrumFixture, IndexedTransaction, chain_access, index_frozen_funding,
                              inspect_funding, run_public_fixture, wire_hash)


def generate_transcript(vectors, profiles, now, side='SELL', initiator='maker'):
    vectors.mkdir()
    events_path = vectors/'events.json'
    env = {**os.environ, 'PURITY_VECTOR_OUTPUT_DIR':str(vectors), 'PURITY_REGTEST_PROFILE_DIR':str(profiles),
           'PURITY_REGTEST_EVENTS_PATH':str(events_path), 'PURITY_REGTEST_ANCHOR_UTC':str(now-30),
           'PURITY_REGTEST_BUY_ORDER':str(int(side=='BUY')), 'PURITY_REGTEST_REVERSE_LEGS':str(int(initiator=='taker'))}
    subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True,timeout=20)
    events = [row['event'] for row in json.loads(events_path.read_text())]
    order, take, accept = events[:3]
    identity = order['payload']['context']
    limits = {key:identity[key] for key in ('base_asset_profile','quote_asset_profile',
                                           'base_chain_profile','quote_chain_profile')}
    limits.update(base_decimals='8',quote_decimals='8',base_max_money='2100000000000000',
                  quote_max_money='2100000000000000',base_dust='546',quote_dust='546')
    return env, events, {'order':order,'take':take,'accept':accept,'asset_limits':limits,'now_utc':str(now)}


def funding_request(events, leg, coinbase):
    script, amount = coinbase.outputs[0]
    return {'leg':leg,'inputs':[{'txid':coinbase.txid,'vout':'0','amount':str(amount),'script_pubkey':script}],
            'change_script':script,'fee_sat':'1000','local_fee_cap':'1000','local_cpfp_reserve':'10000',
            'initiator_ready':events[6],'participant_ready':events[7]}


def signing_matrix(signer, root, now, purity, bitcoin):
    cases = []
    for side in ('BUY','SELL'):
        for initiator in ('maker','taker'):
            env, events, context = generate_transcript(root/f'{side}-{initiator}',root,now,side,initiator)
            terms = context['accept']['payload']['settlement']
            for leg in ('first','second'):
                index = purity if terms[leg]['chain_profile'] == context['asset_limits']['base_chain_profile'] else bitcoin
                root_tx = index.transactions[index.coinbases[1]]
                signed = run_public_fixture(signer,env=env,operation='funding',leg=leg,source=root_tx.raw,source_vout=0)
                raw = signed['funding_raw']
                decoded = inspect_funding({'frozen_funding':{'raw_hex':raw}})
                assert decoded['txid'] == signed['funding_txid']
                assert decoded['inputs'] == [{'txid':root_tx.txid,'vout':0}]
                cases.append({'side':side,'initiator':initiator,'leg':leg,'context':context,
                              'request':funding_request(events,leg,root_tx),
                              'built':{'unsigned_tx_hex':decoded['unsigned_tx_hex']},
                              'signatures':decoded['signatures'],'change_pubkey':decoded['owner_pubkey'],
                              'expected':{'signed_tx_hex':raw,'txid':decoded['txid'],'wtxid':wire_hash(raw),
                                          'vsize':str((decoded['signed_weight']+3)//4),'fee_sat':'1000',
                                          'change_amount':str(decoded['outputs'][1]['amount_sat'])}})
    return cases


def control_funding(chain, funding, spending):
    actions = deque(['confirm','remove','reinclude','spend','remove_spend','reinclude_spend'])
    discarded_timestamp = None
    for command in sys.stdin:
        action = json.loads(command)
        assert actions and action == actions.popleft()
        assert chain.broadcast_calls == 1
        row = spending if 'spend' in action else funding
        if action in ('remove','remove_spend'):
            assert row.height == len(chain.headers)-1
            discarded = chain.headers.pop()
            discarded_timestamp = int.from_bytes(bytes.fromhex(discarded[136:144]),'little')
            row.height = None
            position = None
        else:
            if action != 'confirm':
                assert row.height is None
                row.height = 0
            timestamp = discarded_timestamp+1 if action.startswith('reinclude') else None
            position = chain.confirm(row.txid,timestamp=timestamp)
        print(json.dumps({'action':action,'position':position,'txid':row.txid,'wtxid':wire_hash(row.raw)}),flush=True)
    assert not actions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--gateway', default='target/debug/purity-chain-access')
    parser.add_argument('--signer', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--signing-matrix', action='store_true')
    parser.add_argument('--unfunded-watch', action='store_true')
    parser.add_argument('--funding-lifecycle', action='store_true')
    args = parser.parse_args()
    now = int(time.time())
    with tempfile.TemporaryDirectory(prefix='purity-electrum-browser-isolation-') as temp, ExitStack() as stack:
        root = Path(temp)
        purity = stack.enter_context(ElectrumFixture('purity', root, now, 151))
        bitcoin = stack.enter_context(ElectrumFixture('bitcoin', root, now, 152))
        env, events, context = generate_transcript(root/'vectors',root,now)
        chains = []
        descendants = []
        for leg, index in (('first',purity),('second',bitcoin)):
            description = run_public_fixture(args.signer,env=env,operation='describe',leg=leg)
            root_id = index.index_coinbase(1,description['owner_script_pubkey'],5_000_000_000)
            spent_id = index.index_coinbase(2,description['owner_script_pubkey'],5_000_000_000)
            coinbase = index.transactions[root_id]
            spent = index.transactions[spent_id]
            signed = run_public_fixture(args.signer,env=env,operation='funding',leg=leg,
                                        source=spent.raw,source_vout=0)
            descendant, _ = index_frozen_funding(index,{'frozen_funding':{
                'txid':signed['funding_txid'],'raw_hex':signed['funding_raw'],
            }})
            assert descendant.inputs == ((spent_id,0),)
            assert descendant.outputs[1][0] == spent.outputs[0][0]
            # The fixture seeds indexed facts. No transaction is submitted to a chain.
            index.append_position()
            descendant.height = len(index.headers)-1
            descendants.append(descendant)
            if leg == 'first':
                first_funding = {'txid':descendant.txid,'vout':'0','height':str(descendant.height),
                                 'block_hash':wire_hash(index.headers[-1])}
            endpoint = stack.enter_context(chain_access(args.gateway,index.connection,origin=args.origin))
            chain = {'chain':index.chain,'tip_hash':wire_hash(index.headers[-1]),'tip_height':str(len(index.headers)-1),
                     'config':{'endpoint':endpoint,'profile_json':index.profile_path.read_text(),
                               'max_age_seconds':'30','timeout_ms':10000}}
            for name, row, vout, root_height in (('root',coinbase,0,1),('spent_root',spent,0,2),
                                                   ('descendant',descendant,1,2)):
                script, amount = row.outputs[vout]
                chain[name] = {'txid':row.txid,'vout':str(vout),'height':str(row.height),'root_height':str(root_height),
                               'block_hash':wire_hash(index.headers[row.height]),'script_pubkey':script,
                               'amount_sat':str(amount)}
            chains.append(chain)
        notice = run_public_fixture(args.signer,env=env,operation='first_notice',leg='first',
                                    txid=first_funding['txid'],vout=0)['event']
        coinbase = bitcoin.transactions[bitcoin.coinbases[1]]
        candidate = run_public_fixture(args.signer,env=env,operation='funding',leg='second',
                                       source=coinbase.raw,source_vout=0)
        funding, decoded = index_frozen_funding(bitcoin,{'frozen_funding':{
            'raw_hex':candidate['funding_raw'],'txid':candidate['funding_txid'],
        }})
        assert funding.height is None and funding.inputs == ((coinbase.txid,0),)
        policy = {'max_own_amount':'100000000','min_root_depth':'100','min_first_confirmations':'1',
                  'min_first_chainwork_delta':'1','max_fee_sat':'1000','max_tip_age_seconds':'30',
                  'min_refund_headroom_seconds':'600'}
        request = {'funding':funding_request(events,'second',coinbase),
                   'candidate':{'signed_tx_hex':funding.raw,'change_pubkey':decoded['owner_pubkey']},
                   'policy':policy,'first_notice':notice}
        review = {'context':context,'request':request,'actor':context['take']['author_pubkey'],'first_funding':first_funding,
                  'expected_second':{'txid':funding.txid,'wtxid':wire_hash(funding.raw)},
                  'input_locators':[{'root_height':'1','root_vout':'0','outpoint_txid':coinbase.txid,
                                     'outpoint_vout':'0','steps':[]}]}
        manifest = {'source':'electrum','chains':chains,'funding_review_case':review}
        if args.signing_matrix:
            manifest['funding_candidates'] = signing_matrix(args.signer,root,now,purity,bitcoin)
        if args.unfunded_watch:
            for descendant in descendants:
                descendant.height = None
        if args.funding_lifecycle:
            manifest_path, spend_path = root/'manifest.json', root/'spend.json'
            manifest_path.write_text(json.dumps(manifest))
            subprocess.run(['node','tests/regtest/browser_public_spend_prepare.mjs',str(manifest_path),str(spend_path)],
                           check=True,capture_output=True,timeout=20)
            spend_info = json.loads(spend_path.read_text())
            second_terms = context['accept']['payload']['settlement']['second']
            spending = IndexedTransaction(spend_info['txid'],spend_info['raw'],
                                          ((second_terms['payout_script'],int(second_terms['amount'])-1000),),
                                          ((funding.txid,0),))
            bitcoin.transactions[spending.txid] = spending
        print(json.dumps(manifest), flush=True)
        if args.funding_lifecycle:
            control_funding(bitcoin,funding,spending)
        else:
            sys.stdin.read()
        assert purity.broadcast_calls == 0 and bitcoin.broadcast_calls == int(args.funding_lifecycle)
        allowed = {'server.version','blockchain.headers.subscribe','blockchain.block.header',
                   'blockchain.block.headers','blockchain.transaction.id_from_pos','blockchain.transaction.get',
                   'blockchain.scripthash.listunspent','blockchain.scripthash.get_history','blockchain.estimatefee'}
        if args.funding_lifecycle:
            allowed.add('blockchain.transaction.broadcast')
        assert set(purity.calls + bitcoin.calls) <= allowed


if __name__ == '__main__':
    main()
