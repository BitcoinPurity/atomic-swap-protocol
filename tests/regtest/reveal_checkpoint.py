"""Exercise all three first-reveal commits against indexed Electrum positions."""
from contextlib import closing
import json
import sqlite3
import subprocess

from checkpoint_matrix import PHASES, snapshot
from electrum_fixture import GENESIS, observe_confirmation, wire_hash
from guarded_secret_reveal import reveal_policy
from watch_poll import poll


def exercise(root, spend, terms, events, first, second, fund_first, fund_second, helper, watch_helper, env):
    journal, checkpoint = spend['journal_path'], spend['checkpoint_path']
    policy = {'reveal_policy':reveal_policy(terms),'quote_policy':{'target_blocks':2,'max_fee_sat':1000,
        'min_net_amount_sat':int(terms['second']['min_net_amount']),'max_quote_age_seconds':30},
        'use_bound_local_secret':True}
    source_before = snapshot(journal,checkpoint)
    rows = []
    broadcast_calls = (first.broadcast_calls,second.broadcast_calls)
    for ordinal in (1,2,3):
        for phase, code in PHASES.items():
            folder = root/f'reveal-{ordinal}-{phase}'
            folder.mkdir()
            for path,name in ((journal,'journal.sqlite'),(checkpoint,'checkpoint.sqlite')):
                with closing(sqlite3.connect(path)) as src,closing(sqlite3.connect(folder/name)) as dst:
                    src.backup(dst)
            request = {**spend,'operation':'advance_second_redeem_with_quote',
                'journal_path':str(folder/'journal.sqlite'),'checkpoint_path':str(folder/'checkpoint.sqlite'),
                'backend':second.connection,'preparation_policy':policy}
            copied_disk = snapshot(request['journal_path'],request['checkpoint_path'])
            revision = next(r['revision'] for r in copied_disk['trades'] if r['id']==terms['trade_id'])
            refreshed = []
            for name,node in (('first',first),('second',second)):
                progress = poll(watch_helper,request['journal_path'],node,
                    wire_hash(GENESIS),name,revision,
                    checkpoint_path=request['checkpoint_path'],env=env)
                assert progress['caught_up'] and not progress['reorg_pending']
                refreshed.append(progress);revision=progress['journal_revision']
            def invoke(fields, success=True):
                p = subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps({**request,**fields}),
                    text=True,capture_output=True,timeout=60,env=env)
                if not success:return p
                if p.returncode:raise RuntimeError('reveal checkpoint helper rejected')
                return json.loads(p.stdout)
            before = invoke({'operation':'inspect_second_redeem_preparation'})
            assert before=={'second_redeem_preparation':False,'secret_exposure_possible':False,
                'queued_second_redeem':False,'template_has_witness':False}
            before_disk = snapshot(request['journal_path'],request['checkpoint_path'])
            quotes = second.quote_calls
            fault = invoke({'checkpoint_exit_phase':phase,'crash_after_state_commit_count':ordinal},False)
            for name,content in (('fault.stdout',fault.stdout),('fault.stderr',fault.stderr)):
                log=folder/name;log.write_text(content);log.chmod(0o600)
            if fault.returncode!=code:raise RuntimeError('reveal commit ordinal or phase mismatch')
            marker = json.loads(fault.stdout)
            assert marker=={'fixture_checkpoint_exit':{'phase':phase,'ordinal':ordinal}}
            assert second.quote_calls-quotes==1
            crashed = snapshot(request['journal_path'],request['checkpoint_path'])
            recovered = recovered_disk = retry = retry_disk = repeated = None
            if phase=='after_prepare':
                refusal = invoke({'operation':'inspect_second_redeem_preparation'},False)
                assert refusal.returncode!=0 and 'Conflict' in refusal.stderr and not refusal.stdout
                final = snapshot(request['journal_path'],request['checkpoint_path'])
                assert final==crashed
                refused = {'helper_conflict':True,'disk_unchanged':True}
                retry_quotes = None
            else:
                refused = None
                recovered = invoke({'operation':'inspect_second_redeem_preparation'})
                recovered_disk = snapshot(request['journal_path'],request['checkpoint_path'])
                quotes = second.quote_calls
                retry = invoke({'panic_on_signer':ordinal>1 or phase in ('after_state_commit','after_finish')})
                assert retry['error'] is None and retry['queued_second_redeem']
                retry_quotes = second.quote_calls-quotes
                retry_disk = snapshot(request['journal_path'],request['checkpoint_path'])
                repeated = invoke({'panic_on_signer':True})
                assert repeated['error'] is None and repeated['signer_calls']==0
                assert second.quote_calls-quotes==retry_quotes
                final = snapshot(request['journal_path'],request['checkpoint_path'])
            assert broadcast_calls==(first.broadcast_calls,second.broadcast_calls)
            assert not first.pending_txids and not second.pending_txids
            rows.append({'ordinal':ordinal,'phase':phase,'exit_code':code,'marker':marker,
                'before':before,'before_disk':before_disk,'crashed_disk':crashed,
                'copied_disk':copied_disk,'watch_refresh':refreshed,
                'recovered':recovered,'recovered_disk':recovered_disk,'retry':retry,'retry_disk':retry_disk,
                'repeated':repeated,'final_disk':final,'refused':refused,
                'fault_quote_calls':1,'retry_quote_calls':retry_quotes,'broadcast_calls':0})
    tips, funding, inputs = {}, {}, {}
    for leg,chain,tx in (('first',first,fund_first),('second',second,fund_second)):
        observed = chain.query('blockchain.headers.subscribe')
        height = observed['height']
        timestamps = sorted(int.from_bytes(bytes.fromhex(header)[68:72],'little') for header in chain.headers[-11:])
        tips[leg] = {'bestblockhash':wire_hash(observed['hex']),'mediantime':timestamps[len(timestamps)//2],'height':height}
        confirmation = observe_confirmation(chain,tx,{'height':tx.height,'block_hash':wire_hash(chain.headers[tx.height])})
        (prev_txid,prev_vout), = tx.inputs
        prev = chain.transactions[prev_txid]
        assert chain.query('blockchain.transaction.get',prev_txid)==prev.raw
        script,amount = prev.outputs[prev_vout]
        inputs[leg] = {'txid':prev_txid,'amount_sat':str(amount),'script_pubkey':script}
        funding[leg] = {**confirmation,'hex':tx.raw,'confirmations':height-tx.height+1,
                        'vin':[{'txid':prev_txid,'vout':prev_vout}]}
    return {'scope':'first-reveal-library-checkpoint-v1','source':'electrum','first_chain':first.chain,
        'second_chain':second.chain,'trade_id':terms['trade_id'],
        'events':[events[i]['event'] for i in (0,1,2,6,7)],'preparation_policy':policy,'source_before':source_before,
        'source_after':snapshot(journal,checkpoint),'rows':rows,'chain_tips':tips,'funding':funding,'inputs':inputs}
