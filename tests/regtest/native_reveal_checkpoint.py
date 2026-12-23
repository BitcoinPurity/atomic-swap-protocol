"""Actual native reveal commits and same-config supervision; copies never broadcast."""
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


def exercise(root,source,config,preparation,fault_agent,normal_agent,trade,proxies,second_chain):
    folder=root/'native-reveal-windows';folder.mkdir(mode=0o700)
    source_before=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite');rows=[]
    for stage in ('template','exposure','queue'):
        for phase,code in PHASES.items():
            case=folder/f'{stage}-{phase}';case.mkdir(mode=0o700)
            for name in ('journal.sqlite','checkpoint.sqlite'):
                with sqlite3.connect(f'file:{source/name}?mode=ro',uri=True) as src,sqlite3.connect(case/name) as dst:src.backup(dst)
                (case/name).chmod(0o600)
            marker,continuation=case/'marker.json',case/'continue.json'
            packet={'stage':stage,'phase':phase,'trade_id':trade,'fault_id':os.urandom(32).hex()}
            grant=json.loads(json.dumps(preparation))
            cfg={name:config[name] for name in BASE_FIELDS}
            cfg.update(journal_path=str(case/'journal.sqlite'),checkpoint_path=str(case/'checkpoint.sqlite'),
                second_redeem_preparation=grant,public_regtest_reveal_fault={**packet,'marker_path':str(marker),'continue_path':str(continuation)})
            path=case/'agent.json';raw=json.dumps(cfg).encode();path.write_bytes(raw);path.chmod(0o600)
            copied=snapshot(cfg['journal_path'],cfg['checkpoint_path']);invalid=[];default=None
            if phase=='before_prepare':
                result=subprocess.run([os.path.abspath(normal_agent),'--config',str(path),'--once'],capture_output=True,text=True,timeout=30)
                assert result.returncode==1 and not result.stdout and result.stderr.strip()=='invalid agent config'
                assert snapshot(cfg['journal_path'],cfg['checkpoint_path'])==copied
                default={'exit_code':1,'disk_unchanged':True,'unknown_field_rejected':True}
                wrong=case/'wrong.key';wrong.write_bytes(bytes([43])*32);wrong.chmod(0o600)
                for label,edit in [
                    ('extra_funds',lambda c:c.update(funding_queue={'trades':[]})),
                    ('extra_dispatch',lambda c:c.update(second_redeem_dispatch_policy=c['second_redeem_preparation']['preparation_policy']['reveal_policy'])),
                    ('extra_relay',lambda c:c.update(relay_inbox=[])),
                    ('unbound_secret',lambda c:c['second_redeem_preparation']['preparation_policy'].update(use_bound_local_secret=False)),
                    ('secret_file',lambda c:c['second_redeem_preparation']['trades'][0].update(secret_path='/public/unneeded-secret')),
                    ('wrong_trade',lambda c:c['public_regtest_reveal_fault'].update(trade_id='00'*32)),
                    ('checkpoint_control',lambda c:c['public_regtest_reveal_fault'].update(marker_path=c['checkpoint_path'])),
                    ('wrong_key',lambda c:c.update(journal_key_path=str(wrong))),
                ]:
                    bad=json.loads(raw);edit(bad);rejected=case/'rejected.json';rejected.write_text(json.dumps(bad));rejected.chmod(0o600)
                    result=subprocess.run([os.path.abspath(fault_agent),'--config',str(rejected),'--once'],capture_output=True,text=True,timeout=30)
                    assert result.returncode==1 and not result.stdout and ('public reveal fault' in result.stderr)
                    assert snapshot(cfg['journal_path'],cfg['checkpoint_path'])==copied
                    invalid.append({'case':label,'exit_code':1,'disk_unchanged':True})
            quote_start={n:p.quote_calls for n,p in proxies.items()};broadcast_start={n:p.broadcast_calls for n,p in proxies.items()}
            log=case/'supervisor.jsonl';log.touch(mode=0o600);supervisor=None
            def records():
                return [json.loads(line) for line in log.read_text().splitlines(keepends=True) if line.startswith('{') and line.endswith('\n')]
            def wait(predicate,label,timeout=40):
                deadline=time.monotonic()+timeout
                while time.monotonic()<deadline:
                    value=predicate(records())
                    if value:return value
                    if supervisor.poll() is not None:raise RuntimeError('native reveal '+label+' exited')
                    time.sleep(.01)
                raise RuntimeError('native reveal '+label+' timeout')
            try:
                with log.open('w') as output:
                    supervisor=subprocess.Popen([sys.executable,'tools/supervise_regtest_agent.py','--agent',os.path.abspath(fault_agent),
                        '--config',str(path),'--restart-delay','4','--max-restarts','1'],stdout=output,stderr=subprocess.STDOUT)
                ready=wait(lambda rs:next((r for r in rs if r.get('fixture_reveal_ready',{}).get('packet')==packet),None),'pause')
                before=snapshot(cfg['journal_path'],cfg['checkpoint_path'])
                assert before['pending'] is None and before['actual_digest']==before['current_digest']
                assert next(row['revision'] for row in before['trades'] if row['id']==trade)==ready['fixture_reveal_ready']['revision']
                assert len([r for r in records() if r.get('event')=='agent_started'])==1
                temp=continuation.with_suffix('.tmp');temp.write_text(json.dumps(packet));temp.chmod(0o600)
                with temp.open('rb') as src:os.fsync(src.fileno())
                temp.rename(continuation)
                exited=wait(lambda rs:next((r for r in rs if r.get('event')=='agent_exited'),None),'exit')
                assert exited['exit_code']==code
                crashed=snapshot(cfg['journal_path'],cfg['checkpoint_path'])
                assert len([r for r in records() if r.get('event')=='agent_started'])==1
                recovered=[]
                if phase=='after_prepare':
                    assert supervisor.wait(timeout=40)==1
                    assert 'guarded journal cannot be opened: conflict' in log.read_text()
                else:
                    def recovery(rs):
                        starts=[i for i,r in enumerate(rs) if r.get('event')=='agent_started']
                        if len(starts)!=2:return None
                        cycles=[r for r in rs[starts[1]+1:] if 'second_redeem_preparations' in r]
                        return cycles[:2] if len(cycles)>=2 else None
                    recovered=wait(recovery,'recovery')
                    for cycle in recovered:
                        assert cycle['backend_errors']==0
                        for field in ('funding_preparations','funding_queues','cpfp_dispatches','relay_inbox','relay_outbox',
                            'control_preparations','ready_preparations','funding_notice_preparations',
                            'maker_inventory','maker_cancel_inventory','maker_unreleased_inventory','order_negotiations',
                            'first_redeem_dispatches','refund_dispatches','cancel_dispatches'):
                            assert cycle[field]==[],field
                        assert cycle['second_redeem_dispatches'] in ([],[{'trade_id':trade,'status':'no_local_policy'}])
                        assert len(cycle['second_redeem_preparations'])<=1
                        for item in cycle['second_redeem_preparations']:
                            assert item['trade_id']==trade and isinstance(item['status'],dict)
                            assert next(iter(item['status'])) in ('queued','already_queued')
                    assert any(c['second_redeem_dispatches'] for c in recovered)
                    supervisor.terminate();assert supervisor.wait(timeout=15)==0
                final=snapshot(cfg['journal_path'],cfg['checkpoint_path']);values=records();events=[r for r in values if 'event' in r]
                expected=['agent_started','agent_exited','restarting','agent_started']+(['agent_exited','restart_budget_exhausted'] if phase=='after_prepare' else ['stopped'])
                assert [r['event'] for r in events]==expected and events[0]['pid']!=events[3]['pid']
                for pid in (events[0]['pid'],events[3]['pid']):
                    try:os.kill(pid,0)
                    except ProcessLookupError:pass
                    else:raise RuntimeError('native reveal child left running')
                if phase=='after_prepare':assert final==crashed and events[4]['exit_code']==1
                quotes={n:p.quote_calls-quote_start[n] for n,p in proxies.items()}
                broadcasts={n:p.broadcast_calls-broadcast_start[n] for n,p in proxies.items()}
                expected_quotes=2 if stage=='template' and phase=='before_prepare' else 1
                assert quotes=={n:expected_quotes if n==second_chain else 0 for n in proxies}
                assert all(count==0 for count in broadcasts.values())
                signs=[r['fixture_reveal_sign'] for r in values if 'fixture_reveal_sign' in r]
                assert signs==[{'trade_id':trade}]*expected_quotes
                assert path.read_bytes()==raw and json.loads(marker.read_text())==packet==json.loads(continuation.read_text())
                rows.append({'stage':stage,'phase':phase,'exit_code':code,'ready':ready,'packet':packet,
                    'config_fields':list(cfg),'grant':grant,'config_sha256':hashlib.sha256(raw).hexdigest(),'config_unchanged':True,
                    'default_refusal':default,'invalid':invalid,'supervisor_events':events,'records':values,
                    'children_reaped':True,'copied_disk':copied,'before_disk':before,'crashed_disk':crashed,'final_disk':final,
                    'recovered':recovered,'ambiguous_refused_without_write':phase=='after_prepare','quotes':quotes,'broadcasts':broadcasts,
                    'signer_calls':len(signs)})
            finally:
                if supervisor is not None and supervisor.poll() is None:
                    supervisor.terminate();supervisor.wait(timeout=15)
    source_after=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite');assert source_after==source_before
    return {'source_before':source_before,'source_after':source_after,'rows':rows,'same_config_supervision':True,'no_broadcast_or_network_grants':True}
