"""Actual native control sender, real relay ACK faults and continuous supervision."""
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time

from checkpoint_matrix import snapshot
from durable_agent_process import call
from durable_funding_dispatch import supervisor_records
from electrum_fixture import wire_hash
from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay


def accepted_ready_cycle(records,trade,message_type='READY'):
    expected=[{'trade_id':trade,'status':{'message_type':message_type,'status':'transport_accepted',
        'attempts':2,'accepted_relays':2}}]
    return next((row for row in records if row.get('relay_outbox')==expected),None)


def exercise(root,party,trade,event,contact,agent_config,agent,chains):
    _,config,_=party
    kind=event['message_type']
    assert kind in ['READY','ABORT','ABORT_ACK','FUNDING_NOTICE']
    byte=Path(config['journal_key_path']).read_bytes()[0]
    assert byte in [41,42]
    folder=root/f'native-{kind.lower()}-dispatch-{byte}';folder.mkdir()
    source_before=snapshot(config['journal_path'],config['checkpoint_path'])
    rows=[]
    def tips():
        positions = {name:chain.query('blockchain.headers.subscribe') for name,chain in chains.items()}
        return {name:{'height':position['height'],'hash':wire_hash(position['hex'])}
                for name,position in positions.items()}
    for mode in ['single_accept','unknown_response','supervised_kill']:
        case=folder/mode;case.mkdir()
        selected={key:agent_config[key] for key in ['config_version','journal_path','checkpoint_path',
            'journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat',
            'quote_dust_sat','max_blocks','purity','bitcoin']}
        selected['interval_ms']=60000
        for field in ['journal_path','checkpoint_path']:
            selected[field]=str(case/Path(config[field]).name)
            with sqlite3.connect(config[field]) as src,sqlite3.connect(selected[field]) as dst:
                src.backup(dst)
        before=snapshot(selected['journal_path'],selected['checkpoint_path'])
        assert next(row for row in before['outbox'] if row['trade']==trade and row['id']==event['event_id'])['sent']==0
        chain_tips=tips()
        relays=[Relay(case/f'relay-{index}.log') for index in range(2)]
        proxies=[];supervisor=None;invocations=[];supervision=[]
        try:
            for relay in relays:relay.start()
            modes={'single_accept':['forward','reject'],'unknown_response':['drop_ack','drop_ack'],
                   'supervised_kill':['hold_first_ack','forward']}[mode]
            for index,(relay,fault) in enumerate(zip(relays,modes)):
                proxy_folder=case/f'proxy-{index}';proxy_folder.mkdir()
                proxies.append(RelayFaultProxy(relay.url,fault,proxy_folder))
            selected['relay_outbox']=[{'trade_id':trade,'relay_urls':[proxy.url for proxy in proxies],
                'identity_key_path':config['identity_key_path']}]
            path=case/'agent.json';path.write_text(json.dumps(selected))
            def invoke():
                started=int(time.time());initial=snapshot(selected['journal_path'],selected['checkpoint_path'])
                cycle=call(agent,path)
                ended=int(time.time());final=snapshot(selected['journal_path'],selected['checkpoint_path'])
                invocations.append({'window_utc':[started,ended],'before_disk':initial,
                    'after_disk':final,'cycle':cycle,'exit_code':0})
                return cycle
            def status(cycle):
                assert cycle['backend_errors']==0 and cycle['safety_paused_trades']==0
                assert len(cycle['relay_outbox'])==1 and cycle['relay_outbox'][0]['trade_id']==trade
                return cycle['relay_outbox'][0]['status']
            started=int(time.time())
            if mode=='supervised_kill':
                log=case/'supervisor.jsonl'
                with log.open('w') as output,(case/'supervisor.stderr').open('w') as errors:
                    supervisor=subprocess.Popen([sys.executable,'tools/supervise_regtest_agent.py',
                        '--agent',str(Path(agent).resolve()),'--config',str(path),
                        '--restart-delay','3','--max-restarts','1'],stdout=output,stderr=errors)
                    held=proxies[0].wait(lambda records:next((r for r in records
                        if r.get('disposition')=='held' and r.get('accepted') is True),None))
                    starts=[r for r in supervisor_records(log) if r.get('event')=='agent_started']
                    assert len(starts)==1 and supervisor.poll() is None
                    os.kill(starts[0]['pid'],signal.SIGKILL)
                    deadline=time.monotonic()+.8
                    while not any(r.get('event')=='agent_exited' for r in supervisor_records(log)):
                        assert time.monotonic()<deadline
                        time.sleep(.005)
                    killed=snapshot(selected['journal_path'],selected['checkpoint_path'])
                    assert killed['sealed_rows'][2]==before['sealed_rows'][2]
                    invocations.append({'window_utc':[started,int(time.time())],'before_disk':before,
                        'after_disk':killed,'cycle':None,'exit_code':-9})
                    first=[relay.fetch_private(contact) for relay in relays]
                    assert len(first[0])==1 and first[0][0]['outer']['event_id']==held['event_id'] and first[1]==[]
                    resumed_at=int(time.time());proxies[0].forward()
                    deadline=time.monotonic()+30
                    while time.monotonic()<deadline:
                        cycle=accepted_ready_cycle(supervisor_records(log),trade,kind)
                        if cycle is not None:break
                        assert supervisor.poll() is None,f'{kind} supervisor exited before recovery'
                        time.sleep(.01)
                    else:raise RuntimeError(f'{kind} supervised recovery observation timed out')
                    supervisor.terminate();assert supervisor.wait(timeout=15)==0
                    invocations.append({'window_utc':[resumed_at,int(time.time())],'before_disk':killed,
                        'after_disk':snapshot(selected['journal_path'],selected['checkpoint_path']),
                        'cycle':cycle,'exit_code':None,'termination':'supervisor_stopped'})
                supervision=supervisor_records(log)
                starts=[r for r in supervision if r.get('event')=='agent_started']
                exits=[r for r in supervision if r.get('event')=='agent_exited']
                assert len(starts)==2 and starts[0]['pid']!=starts[1]['pid']
                assert len(exits)==1 and exits[0]['exit_code']==-9
                assert any(r.get('event')=='stopped' and r.get('pid')==starts[1]['pid'] for r in supervision)
            else:
                cycle=invoke()
                assert status(cycle)=={'message_type':kind,
                    'status':'transport_accepted' if mode=='single_accept' else 'retryable',
                    'attempts':2,'accepted_relays':int(mode=='single_accept')}
                first=[relay.fetch_private(contact) for relay in relays]
                if mode=='unknown_response':
                    assert invocations[-1]['after_disk']['sealed_rows'][2]==before['sealed_rows'][2]
                    assert all(len(items)==1 and items[0]['inner']==event for items in first)
                    for proxy in proxies:proxy.forward()
                    cycle=invoke()
            assert status(cycle)=={'message_type':kind,'status':'transport_accepted','attempts':2,
                'accepted_relays':1 if mode=='single_accept' else 2}
            deliveries=[relay.fetch_private(contact) for relay in relays]
            counts={'single_accept':[1,0],'unknown_response':[2,2],'supervised_kill':[2,1]}[mode]
            assert [len(items) for items in deliveries]==counts
            assert all(item['inner']==event for items in deliveries for item in items)
            repeated=invoke()
            assert status(repeated)=={'message_type':'READY','status':'no_pending','attempts':0,'accepted_relays':0}
            assert [relay.fetch_private(contact) for relay in relays]==deliveries
            finished=int(time.time())
            assert finished<int(event['expires_at']) and finished<int(json.loads(Path(config['order_path']).read_text())['expires_at'])
            assert tips()==chain_tips
            rows.append({'mode':mode,'before_disk':before,'invocations':invocations,
                'first_deliveries':first,'deliveries':deliveries,'supervision':supervision,
                'proxies':[proxy.records() for proxy in proxies],'window_utc':[started,finished],
                'chain_tips':chain_tips})
        finally:
            if supervisor is not None and supervisor.poll() is None:
                supervisor.terminate();supervisor.wait(timeout=15)
            for proxy in proxies:proxy.close()
            for relay in relays:relay.stop()
    source_after=snapshot(config['journal_path'],config['checkpoint_path'])
    assert source_after==source_before
    return {'message_type':kind,'event':event,'storage_id':trade,'key_byte':byte,'contact':contact,
        'rows':rows,'source_before':source_before,'source_after':source_after}
