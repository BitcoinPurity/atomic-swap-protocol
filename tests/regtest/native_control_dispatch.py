"""Real native negotiation dispatch through loopback relay fault proxies."""
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time

from checkpoint_matrix import snapshot
from durable_funding_dispatch import supervisor_records
from relay_transport import Relay


class RelayFaultProxy:
    def __init__(self, url, mode, folder):
        self.path = folder/'proxy.jsonl'
        self.output = self.path.open('w')
        self.errors = (folder/'proxy.stderr').open('w')
        self.process = subprocess.Popen(['node','tests/regtest/relay_fault_proxy.mjs',url,mode],
            stdin=subprocess.PIPE,stdout=self.output,stderr=self.errors,text=True,
            env={**os.environ,'PURITY_PUBLIC_REGTEST_FIXTURES':'1'})
        try:
            self.url = self.wait(lambda rows: next((row['url'] for row in rows
                if row['event']=='listening'),None))
        except BaseException:
            self.close()
            raise

    def records(self):
        return supervisor_records(self.path)

    def wait(self, select):
        deadline=time.monotonic()+10
        while time.monotonic()<deadline:
            result=select(self.records())
            if result:return result
            assert self.process.poll() is None,'relay proxy exited'
            time.sleep(.005)
        raise RuntimeError('relay proxy observation timed out')

    def forward(self):
        self.process.stdin.write(json.dumps({'mode':'forward'})+'\n')
        self.process.stdin.flush()
        self.wait(lambda rows:any(row.get('event')=='mode' and row.get('mode')=='forward' for row in rows))

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
        self.process.wait(timeout=15)
        self.process.stdin.close()
        self.output.close()
        self.errors.close()


def exercise(root, party, storage, event, contact, negotiator):
    _,config,_=party
    assert event['message_type'] in ['TAKE','ACCEPT']
    kind=event['message_type']
    folder=root/f'native-dispatch-{kind}'
    folder.mkdir()
    source_before=snapshot(config['journal_path'],config['checkpoint_path'])
    rows=[]
    for mode in ['single_accept','unknown_response','supervised_kill']:
        case=folder/mode;case.mkdir()
        copied={**config}
        for field in ['journal_path','checkpoint_path']:
            copied[field]=str(case/Path(config[field]).name)
            with sqlite3.connect(config[field]) as src,sqlite3.connect(copied[field]) as dst:
                src.backup(dst)
        before=snapshot(copied['journal_path'],copied['checkpoint_path'])
        target=next(row for row in before['outbox'] if row['trade']==storage and row['id']==event['event_id'])
        assert target['sent']==0
        relays=[Relay(case/f'relay-{index}.log') for index in range(2)]
        proxies=[];supervisor=None
        try:
            for relay in relays:relay.start()
            modes={'single_accept':['forward','reject'],'unknown_response':['drop_ack','drop_ack'],
                   'supervised_kill':['hold_first_ack','forward']}[mode]
            for index,(relay,fault) in enumerate(zip(relays,modes)):
                proxy_folder=case/f'proxy-{index}';proxy_folder.mkdir()
                proxies.append(RelayFaultProxy(relay.url,fault,proxy_folder))
            command={'operation':'send_take','storage_id':storage} if kind=='TAKE' else {'operation':'send_accepts'}
            path=case/'native.json'
            path.write_text(json.dumps({**copied,'relay_urls':[p.url for p in proxies],'command':command}))
            def invoke(unknown=False):
                result=subprocess.run([negotiator,'--config',str(path)],text=True,capture_output=True,timeout=40)
                if unknown and kind=='ACCEPT':
                    assert result.returncode==1 and not result.stdout and result.stderr.startswith('local negotiation rejected;')
                    return {'exit_code':1,'local_negotiation_rejected':True}
                assert result.returncode==0,'native negotiation dispatch failed'
                return json.loads(result.stdout)
            started=int(time.time());first=None;killed=None;supervision=[];initial=None
            if mode=='supervised_kill':
                log=case/'supervisor.jsonl'
                with log.open('w') as output,(case/'supervisor.stderr').open('w') as errors:
                    supervisor=subprocess.Popen([sys.executable,'tools/supervise_regtest_agent.py',
                        '--agent',str(Path(negotiator).resolve()),'--config',str(path),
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
                    killed=snapshot(copied['journal_path'],copied['checkpoint_path'])
                    assert killed['sealed_rows'][1:]==before['sealed_rows'][1:]
                    first=[relay.fetch_private(contact) for relay in relays]
                    assert len(first[0])==1 and first[0][0]['outer']['event_id']==held['event_id']
                    assert first[1]==[]
                    proxies[0].forward()
                    assert supervisor.wait(timeout=30)==0
                supervision=supervisor_records(log)
                starts=[r for r in supervision if r.get('event')=='agent_started']
                exits=[r for r in supervision if r.get('event')=='agent_exited']
                assert len(starts)==2 and starts[0]['pid']!=starts[1]['pid']
                assert [r['exit_code'] for r in exits]==[-9,0]
                result=next(r for r in supervision if 'events_acked' in r)
            else:
                result=invoke(unknown=mode=='unknown_response')
                initial=result
                expected=({'exit_code':1,'local_negotiation_rejected':True} if mode=='unknown_response' and kind=='ACCEPT'
                    else {'events_acked':int(mode=='single_accept'),'attempts':2,
                          'accepted_relays':int(mode=='single_accept')})
                assert result==expected
                first=[relay.fetch_private(contact) for relay in relays]
                if mode=='unknown_response':
                    killed=snapshot(copied['journal_path'],copied['checkpoint_path'])
                    assert killed['sealed_rows'][1:]==before['sealed_rows'][1:]
                    assert all(len(deliveries)==1 and deliveries[0]['inner']==event for deliveries in first)
                    for proxy in proxies:proxy.forward()
                    result=invoke()
            assert result=={'events_acked':1,'attempts':2,'accepted_relays':1 if mode=='single_accept' else 2}
            after=snapshot(copied['journal_path'],copied['checkpoint_path'])
            assert after['sealed_rows'][1]==before['sealed_rows'][1]
            expected_rows=[list(row) for row in before['sealed_rows'][2]]
            next(row for row in expected_rows if row[:2]==[storage,event['event_id']])[3]=1
            assert [list(row) for row in after['sealed_rows'][2]]==expected_rows
            assert after['pending'] is None and after['actual_digest']==after['current_digest']
            deliveries=[relay.fetch_private(contact) for relay in relays]
            expected_counts={'single_accept':[1,0],'unknown_response':[2,2],'supervised_kill':[2,1]}[mode]
            assert [len(items) for items in deliveries]==expected_counts
            assert all(item['inner']==event for items in deliveries for item in items)
            repeated=invoke()
            assert repeated=={'events_acked':0,'attempts':0,'accepted_relays':0}
            assert [relay.fetch_private(contact) for relay in relays]==deliveries
            finished=int(time.time())
            assert finished<int(event['expires_at']) and finished<int(json.loads(Path(config['order_path']).read_text())['expires_at'])
            rows.append({'mode':mode,'before_disk':before,'interrupted_disk':killed,'after_disk':after,
                'first_deliveries':first,'deliveries':deliveries,'initial_result':initial,'result':result,'repeated':repeated,
                'supervision':supervision,'proxies':[proxy.records() for proxy in proxies],
                'window_utc':[started,finished]})
        finally:
            if supervisor is not None and supervisor.poll() is None:
                supervisor.terminate();supervisor.wait(timeout=15)
            for proxy in proxies:proxy.close()
            for relay in relays:relay.stop()
    source_after=snapshot(config['journal_path'],config['checkpoint_path'])
    assert source_before==source_after
    return {'message_type':kind,'event':event,'storage_id':storage,
            'key_byte':Path(config['journal_key_path']).read_bytes()[0],
            'contact':contact,'rows':rows,'source_before':source_before,'source_after':source_after}
