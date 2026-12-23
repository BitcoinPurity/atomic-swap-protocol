"""Native secret commit exits and same-config supervision on private source copies."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

from checkpoint_matrix import PHASES, snapshot
from native_inventory_checkpoint import BASE_FIELDS


def capture(root, label, party, config):
    folder = root/label
    folder.mkdir(mode=0o700)
    before = snapshot(party[0]/'journal.sqlite', party[0]/'checkpoint.sqlite')
    for name in ('journal.sqlite', 'checkpoint.sqlite'):
        with sqlite3.connect(f'file:{party[0]/name}?mode=ro',uri=True) as source, sqlite3.connect(folder/name) as target:
            source.backup(target)
        (folder/name).chmod(0o600)
    assert snapshot(folder/'journal.sqlite',folder/'checkpoint.sqlite') == before
    assert snapshot(party[0]/'journal.sqlite',party[0]/'checkpoint.sqlite') == before
    return folder, json.loads(json.dumps(config))


def exercise(root, source, config, selection, fault_agent, normal_agent, order, reference, operation):
    folder=root/f'native-secret-{operation}-windows';folder.mkdir(mode=0o700)
    source_before=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite')
    rows=[]
    for phase,code in PHASES.items():
        case=folder/phase;case.mkdir(mode=0o700)
        for name in ('journal.sqlite','checkpoint.sqlite'):
            with sqlite3.connect(f'file:{source/name}?mode=ro',uri=True) as src,sqlite3.connect(case/name) as dst:
                src.backup(dst)
            (case/name).chmod(0o600)
        marker,continuation=case/'marker.json',case/'continue.json'
        packet={'phase':phase,'operation':operation,'order_id':order['event_id'],
                'reference_id':reference,'fault_id':os.urandom(32).hex()}
        grant=json.loads(json.dumps(selection));grant['publish_negotiation']=False
        grant['send_ready']=False;grant.pop('ready_lifetime_seconds',None)
        agent_config={field:config[field] for field in BASE_FIELDS}
        agent_config.update(journal_path=str(case/'journal.sqlite'),checkpoint_path=str(case/'checkpoint.sqlite'),
            order_negotiation=[grant],public_regtest_secret_fault={**packet,'marker_path':str(marker),'continue_path':str(continuation)})
        path=case/'agent.json';raw=json.dumps(agent_config).encode();path.write_bytes(raw);path.chmod(0o600)
        copied=snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])
        default_refusal=None;invalid=[]
        if phase=='before_prepare':
            result=subprocess.run([os.path.abspath(normal_agent),'--config',str(path),'--once'],text=True,capture_output=True,timeout=30)
            assert result.returncode==1 and not result.stdout and result.stderr.strip()=='invalid agent config'
            assert snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])==copied
            default_refusal={'exit_code':1,'unknown_field_rejected':True,'disk_unchanged':True}
            wrong_key=case/'wrong-public.key';wrong_key.write_bytes(bytes([43])*32);wrong_key.chmod(0o600)
            for label,edit,message in [
                ('extra_funds',lambda c:c.update(funding_queue={'trades':[]}), 'forbids extra grants'),
                ('extra_relay',lambda c:c.update(relay_inbox=[]),'forbids extra grants'),
                ('publish',lambda c:c['order_negotiation'][0].update(publish_negotiation=True),'forbids extra grants'),
                ('ready',lambda c:c['order_negotiation'][0].update(ready_lifetime_seconds=300),'forbids extra grants'),
                ('wrong_reference',lambda c:c['public_regtest_secret_fault'].update(reference_id='00'*32),'forbids extra grants'),
                ('wrong_order',lambda c:c['public_regtest_secret_fault'].update(order_id='00'*32),'creator rejected'),
                ('checkpoint_control',lambda c:c['public_regtest_secret_fault'].update(marker_path=c['checkpoint_path']),'invalid public secret fault scope'),
                ('wrong_key',lambda c:c.update(journal_key_path=str(wrong_key)),'invalid public secret fault scope'),
            ]:
                bad=json.loads(raw);edit(bad);rejected=case/'rejected.json';rejected.write_text(json.dumps(bad));rejected.chmod(0o600)
                result=subprocess.run([os.path.abspath(fault_agent),'--config',str(rejected),'--once'],text=True,capture_output=True,timeout=30)
                assert result.returncode==1 and not result.stdout and message in result.stderr, label
                assert snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])==copied,label
                invalid.append({'case':label,'exit_code':1,'disk_unchanged':True})
        log=case/'supervisor.jsonl';log.touch(mode=0o600);supervisor=None
        def records():
            return [json.loads(line) for line in log.read_text().splitlines(keepends=True)
                    if line.startswith('{') and line.endswith('\n')]
        def wait(predicate,label,timeout=30):
            deadline=time.monotonic()+timeout
            while time.monotonic()<deadline:
                found=predicate(records())
                if found:return found
                if supervisor.poll() is not None:raise RuntimeError('native secret '+label+' exited')
                time.sleep(.01)
            raise RuntimeError('native secret '+label+' timeout')
        try:
            with log.open('w') as output:
                supervisor=subprocess.Popen([sys.executable,'tools/supervise_regtest_agent.py',
                    '--agent',os.path.abspath(fault_agent),'--config',str(path),
                    '--restart-delay','4','--max-restarts','1'],stdout=output,stderr=subprocess.STDOUT)
            ready=wait(lambda rs:next((r for r in rs if r.get('fixture_secret_ready',{}).get('packet')==packet),None),'pause')
            before=snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])
            assert before['pending'] is None and before['current_digest']==before['actual_digest']
            assert len([r for r in records() if r.get('event')=='agent_started'])==1
            temp=continuation.with_suffix('.tmp');temp.write_text(json.dumps(packet));temp.chmod(0o600)
            with temp.open('rb') as src:os.fsync(src.fileno())
            temp.rename(continuation)
            exited=wait(lambda rs:next((r for r in rs if r.get('event')=='agent_exited'),None),'exit')
            assert exited['exit_code']==code
            crashed=snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])
            assert len([r for r in records() if r.get('event')=='agent_started'])==1
            recovered=[]
            if phase=='after_prepare':
                assert supervisor.wait(timeout=30)==1
                assert 'guarded journal cannot be opened: conflict' in log.read_text()
            else:
                def recovery(rs):
                    starts=[i for i,r in enumerate(rs) if r.get('event')=='agent_started']
                    if len(starts)!=2:return None
                    cycles=[r for r in rs[starts[1]+1:] if 'order_negotiations' in r]
                    return cycles[:2] if len(cycles)>=2 else None
                recovered=wait(recovery,'recovery')
                for cycle in recovered:
                    assert cycle['backend_errors']==0
                    for field in ('funding_preparations','funding_queues','cpfp_dispatches','relay_inbox','relay_outbox',
                        'control_preparations','ready_preparations','funding_notice_preparations',
                        'maker_inventory','maker_cancel_inventory','maker_unreleased_inventory'):
                        assert cycle[field]==[],field
                    assert all(item['operation'] in ('prepare_secret','prepare_take','prepare_accept') for item in cycle['order_negotiations'])
                    assert all(isinstance(item['status'],dict) for item in cycle['order_negotiations'])
                    for field in ('funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches'):
                        assert cycle[field]==[],field
                supervisor.terminate();assert supervisor.wait(timeout=15)==0
            final=snapshot(agent_config['journal_path'],agent_config['checkpoint_path'])
            values=records();events=[r for r in values if 'event' in r]
            expected=['agent_started','agent_exited','restarting','agent_started']+(
                ['agent_exited','restart_budget_exhausted'] if phase=='after_prepare' else ['stopped'])
            assert [r['event'] for r in events]==expected
            assert events[0]['pid']!=events[3]['pid']
            for pid in (events[0]['pid'],events[3]['pid']):
                try:os.kill(pid,0)
                except ProcessLookupError:pass
                else:raise RuntimeError('native secret child left running')
            if phase=='after_prepare':assert events[4]['exit_code']==1 and final==crashed
            assert path.read_bytes()==raw
            assert json.loads(marker.read_text())==packet==json.loads(continuation.read_text())
            rows.append({'phase':phase,'exit_code':code,'ready':ready,'packet':packet,
                'config_sha256':hashlib.sha256(raw).hexdigest(),'config_unchanged':True,
                'config_fields':list(agent_config),'grant':grant,
                'default_refusal':default_refusal,'invalid':invalid,'supervisor_events':events,
                'records':values,'children_reaped':True,'copied_disk':copied,'before_disk':before,
                'crashed_disk':crashed,'final_disk':final,'recovered':recovered,
                'ambiguous_refused_without_write':phase=='after_prepare'})
        finally:
            if supervisor is not None and supervisor.poll() is None:
                supervisor.terminate();supervisor.wait(timeout=15)
    source_after=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite');assert source_after==source_before
    return {'operation':operation,'reference_id':reference,'source_before':source_before,'source_after':source_after,
        'rows':rows,'same_config_supervision':True,'no_network_or_funds_grants':True}
