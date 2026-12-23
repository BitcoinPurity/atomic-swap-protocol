"""Real process exits at guarded funding commit boundaries; no production hooks."""
from contextlib import closing
import hashlib
import json
import sqlite3
import subprocess
import time
from pathlib import Path
from durable_agent_process import call
from electrum_fixture import script_hash


PHASES = {'before_prepare':81, 'after_prepare':83, 'after_state_commit':82, 'after_finish':84}


def journal_rows(journal):
    """Rows with their real identifiers, in the order the journal digest uses."""
    with closing(sqlite3.connect(f'file:{journal}?mode=ro', uri=True)) as db:
        if db.execute("SELECT count(*) FROM pragma_table_info('trades') WHERE name='name'").fetchone()[0] == 0:
            return (db.execute('SELECT id,revision,state FROM trades ORDER BY id').fetchall(),
                    db.execute('SELECT trade,id,payload,sent FROM outbox ORDER BY trade,id').fetchall())
        packet = {'key_check':db.execute('SELECT key_check FROM journal_meta WHERE id=1').fetchone()[0],
            'trades':db.execute('SELECT id,revision,state,name FROM trades').fetchall(),
            'outbox':db.execute('SELECT trade,id,payload,sent,name FROM outbox').fetchall()}
    rows = json.loads(subprocess.run(['node', str(Path(__file__).with_name('journal_rows.mjs'))],
        input=json.dumps(packet), text=True, capture_output=True, check=True, timeout=30).stdout)
    return [tuple(row) for row in rows['trades']], [tuple(row) for row in rows['outbox']]


def snapshot(journal, checkpoint):
    with sqlite3.connect(f'file:{journal}?mode=ro', uri=True) as db:
        epoch = db.execute('SELECT epoch FROM writer_fence WHERE id=1').fetchone()[0]
    trades, outbox = journal_rows(journal)
    encoded = json.dumps([epoch,trades,outbox],separators=(',',':'),ensure_ascii=False).encode()
    with sqlite3.connect(f'file:{checkpoint}?mode=ro',uri=True) as db:
        current = db.execute('SELECT digest FROM checkpoint WHERE id=1').fetchone()[0].hex()
        pending = db.execute('SELECT previous,next FROM takeover_pending WHERE id=1').fetchone()
    return {'sealed_rows':[epoch,trades,outbox], 'writer_epoch':epoch, 'actual_digest':hashlib.sha256(encoded).hexdigest(),
        'current_digest':current, 'pending':[b.hex() for b in pending] if pending else None,
        'trades':[{'id':row[0],'revision':row[1],'sealed_digest':hashlib.sha256(row[2].encode()).hexdigest()} for row in trades],
        'outbox':[{'trade':row[0],'id':row[1],'sent':row[3],
            'sealed_digest':hashlib.sha256(row[2].encode()).hexdigest()} for row in outbox]}


def read_public_trade_state(journal):
    rows = journal_rows(journal)[0]
    assert len(rows) == 1
    result = subprocess.run(
        ['node','--input-type=module','-e',"""
          import {readFileSync} from 'node:fs';
          import {decryptXChaCha} from './tests/regtest/checkpoint_crypto.mjs';
          const [trade, revision, sealed] = JSON.parse(readFileSync(0, 'utf8'));
          const associated = Buffer.from(JSON.stringify(['state',trade,revision]));
          console.log(decryptXChaCha(Buffer.alloc(32,42),associated,Buffer.from(sealed,'hex')).toString());
        """], input=json.dumps(rows[0]), text=True, capture_output=True, check=True, timeout=20,
    )
    return json.loads(result.stdout)


def exercise(root, base_request, env, own, other, helper, agent, events):
    leg=base_request['leg'];trade=events[2]['event']['payload']['settlement']['trade_id'];rows=[]
    chains = (own, other)
    assets=json.loads(Path(env['PURITY_REGTEST_EVENTS_PATH']).with_name('context.json').read_text())['assets']
    key=root/'checkpoint-fixture.key';key.write_bytes(bytes([42])*32);key.chmod(0o600)
    asset_paths={}
    for chain,entry in assets.items():
        path=root/f'checkpoint-{chain}-asset.json';path.write_text(json.dumps(entry['asset']));asset_paths[chain]=str(path)
    def invoke(packet):
        result=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),text=True,capture_output=True,env=env,timeout=90)
        assert result.returncode==0,result.stderr
        return json.loads(result.stdout)
    for operation in ['prepare','queue']:
        for phase,exit_code in PHASES.items():
            name=f'{leg}-{operation}-{phase}'
            request={**base_request,'journal_path':str(root/f'{name}.sqlite'),'checkpoint_path':str(root/f'{name}-checkpoint.sqlite')}
            initialized=invoke({**request,'operation':'inspect'})
            assert initialized['result']=={'Ok':'Inspected'} and initialized['frozen_funding'] is None,initialized
            prepared=None
            if operation=='queue':
                prepared=invoke({**request,'initialize':False})
                assert 'Frozen' in prepared['result']['Ok'] and prepared['pending_funds']==0,prepared
                while int(time.time())<=int(prepared['staged_at_utc']):time.sleep(.05)
                observed=invoke({**request,'initialize':False,'operation':'poll'})
                assert observed['result']=={'Ok':'Inspected'} and observed['pending_funds']==0,observed
            before=invoke({**request,'initialize':False,'operation':'inspect'})
            before_disk=snapshot(request['journal_path'],request['checkpoint_path'])
            quote_before=sum(p.quote_calls for p in chains);broadcast_before=sum(p.broadcast_calls for p in chains)
            config_refusals=[]
            if operation=='prepare' and phase=='before_prepare':
                invalid=[('unknown_phase',{'checkpoint_exit_phase':'unknown','crash_after_state_commit_once':True},[]),
                    ('nonstring_phase',{'checkpoint_exit_phase':None,'crash_after_state_commit_once':True},[]),
                    ('missing_count',{'checkpoint_exit_phase':phase},[]),
                    ('missing_guard',{'checkpoint_exit_phase':phase,'crash_after_state_commit_once':True},['checkpoint_path']),
                    ('zero_count',{'checkpoint_exit_phase':phase,'crash_after_state_commit_count':0},[]),
                    ('large_count',{'checkpoint_exit_phase':phase,'crash_after_state_commit_count':4},[])]
                for label,fields,omit in invalid:
                    bad={**request,'initialize':False,'operation':'inspect',**fields}
                    for field in omit:bad.pop(field)
                    refused=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(bad),text=True,capture_output=True,env=env,timeout=90)
                    assert refused.returncode==1 and 'fixture' in refused.stderr and not refused.stdout,(label,refused.stderr)
                    assert snapshot(request['journal_path'],request['checkpoint_path'])==before_disk
                    config_refusals.append({'case':label,'exit_code':1,'disk_unchanged':True})
            packet={**request,'initialize':False,'operation':operation,'checkpoint_exit_phase':phase,'crash_after_state_commit_once':True}
            crashed=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),text=True,capture_output=True,env=env,timeout=90)
            assert crashed.returncode==exit_code,(name,crashed.returncode,crashed.stdout,crashed.stderr)
            marker=json.loads(crashed.stdout);assert marker=={'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}},marker
            crashed_disk=snapshot(request['journal_path'],request['checkpoint_path'])
            quote_added=sum(p.quote_calls for p in chains)-quote_before
            assert quote_added==(1 if operation=='prepare' else 0)
            assert sum(p.broadcast_calls for p in chains)==broadcast_before and not own.pending_txids
            committed=phase in ['after_state_commit','after_finish']
            assert len(crashed_disk['trades'])==1 and crashed_disk['trades'][0]['revision']==before['revision']+int(committed)
            assert (crashed_disk['trades'][0]['sealed_digest']!=before_disk['trades'][0]['sealed_digest'])==committed
            pending=crashed_disk['pending']
            if phase in ['before_prepare','after_finish']:
                assert pending is None and crashed_disk['actual_digest']==crashed_disk['current_digest']
            else:
                assert pending and crashed_disk['current_digest']==pending[0] and pending[0]!=pending[1]
                assert crashed_disk['actual_digest']==pending[1 if committed else 0]
            config={'config_version':'1','journal_path':request['journal_path'],'checkpoint_path':request['checkpoint_path'],
                'journal_key_path':str(key),'base_asset_profile_path':asset_paths['purity'],'quote_asset_profile_path':asset_paths['bitcoin'],
                'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':1000}
            config.update({chain.chain: chain.connection for chain in chains})
            config_path=root/f'{name}-agent.json';config_path.write_text(json.dumps(config))
            recovered=None;retry=None;native=None;refusal=None;recovered_disk=None;refusal_disk=None
            if phase=='after_prepare':
                rejected=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps({**request,'initialize':False,'operation':'inspect'}),text=True,capture_output=True,env=env,timeout=90)
                assert rejected.returncode==1 and 'Conflict' in rejected.stderr and not rejected.stdout
                native_process=subprocess.run([agent,'--config',str(config_path),'--once'],text=True,capture_output=True,timeout=90)
                assert native_process.returncode==1 and 'guarded journal cannot be opened: conflict' in native_process.stderr and not native_process.stdout,native_process.stderr
                refusal_disk=snapshot(request['journal_path'],request['checkpoint_path'])
                assert refusal_disk==crashed_disk
                refusal={'helper_exit':rejected.returncode,'helper_conflict':True,'agent_exit':native_process.returncode,'agent_checkpoint_conflict':True,'disk_unchanged':True}
            else:
                recovered=invoke({**request,'initialize':False,'operation':'inspect'})
                recovered_disk=snapshot(request['journal_path'],request['checkpoint_path'])
                assert recovered_disk['sealed_rows'][1:]==crashed_disk['sealed_rows'][1:]
                assert recovered_disk['pending'] is None and recovered_disk['actual_digest']==recovered_disk['current_digest']
                assert recovered['revision']==before['revision']+int(committed)
                if operation=='prepare':
                    assert (recovered['frozen_funding'] is not None)==committed and recovered['pending_funds']==0 and recovered['funding_released'] is False
                else:
                    assert recovered['frozen_funding']==prepared['frozen_funding'] and recovered['pending_funds']==int(committed)
                    assert recovered['funding_released']==committed
                quotes=sum(p.quote_calls for p in chains)
                retry=invoke({**request,'initialize':False,'operation':operation})
                if operation=='prepare':
                    assert ('AlreadyFrozen' if committed else 'Frozen') in retry['result']['Ok'],retry
                    assert retry['signer_calls']==(0 if committed else 1)
                else:
                    assert ('AlreadyQueued' if committed else 'Queued') in retry['result']['Ok'],retry
                    assert retry['frozen_funding']==prepared['frozen_funding']
                assert sum(p.quote_calls for p in chains)-quotes==(1 if operation=='prepare' and not committed else 0)
                native=call(agent,config_path)
                assert native['funding_queues']==[],native
                assert native['funding_dispatches']==[] and native['funding_dispatch_configured'] is False,native
                final=invoke({**request,'initialize':False,'operation':'inspect'})
                assert final['frozen_funding']==retry['frozen_funding']
                assert final['funding_input_locators']==(prepared if operation=='queue' else retry)['funding_input_locators']
                assert final['pending_funds']==(1 if operation=='queue' else 0) and final['funding_released']==(operation=='queue')
                final_disk=snapshot(request['journal_path'],request['checkpoint_path'])
                assert final_disk['pending'] is None and final_disk['actual_digest']==final_disk['current_digest']
            assert sum(p.broadcast_calls for p in chains)==broadcast_before and not own.pending_txids
            unspent = []
            for locator in request['locators']:
                txid, vout = locator['outpoint'].split(':')
                vout = int(vout)
                tx = own.transactions[txid]
                script, amount = tx.outputs[vout]
                unspent.append({'tx_hash': txid, 'tx_pos': vout, 'height': tx.height, 'value': amount}
                               in own.query('blockchain.scripthash.listunspent', script_hash(script)))
            assert all(unspent)
            rows.append({'leg':leg,'operation':operation,'phase':phase,'exit_code':crashed.returncode,'marker':marker,
                'before':before,'before_disk':before_disk,'crashed_disk':crashed_disk,'quote_calls_at_fault':quote_added,
                'broadcast_calls':0,'pool_empty':True,'inputs_unspent':unspent,'prepared':prepared,
                'config_refusals':config_refusals,'recovered_disk':recovered_disk,'refusal_disk':refusal_disk,
                'recovered':recovered,'retry':retry,'native_cycle':native,'refusal':refusal,
                **({'final':final,'final_disk':final_disk} if phase!='after_prepare' else {})})
    return rows
