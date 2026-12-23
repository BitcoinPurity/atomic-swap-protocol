"""Actual agent inventory exits and same-config supervision on private journal copies."""
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

from checkpoint_matrix import PHASES, snapshot


BASE_FIELDS = ('config_version', 'journal_key_path', 'base_asset_profile_path',
               'quote_asset_profile_path', 'base_dust_sat', 'quote_dust_sat',
               'max_blocks', 'interval_ms', 'bitcoin', 'purity')


def exercise(root, source, config, fault_agent, normal_agent, trade, order, policy, resolution, participant, watch_tips=None):
    grant_field = {'Settled':'maker_inventory', 'RefundConfirmed':'maker_inventory',
                   'CancelConfirmed':'maker_cancel_inventory', 'UnreleasedAborted':'maker_unreleased_inventory'}[resolution]
    grant = {'trades':[trade]} if resolution=='UnreleasedAborted' else {'trades':[{'trade_id':trade, 'policy':policy}]}
    folder = root/'native-inventory-checkpoints'; folder.mkdir(mode=0o700)
    started = int(time.time()); rows = []
    source_before = snapshot(source/'journal.sqlite', source/'checkpoint.sqlite')
    for phase, code in {**PHASES, 'before_decision':91, 'after_decision':92}.items():
        case = folder/phase; case.mkdir(mode=0o700)
        for name in ('journal.sqlite', 'checkpoint.sqlite'):
            with sqlite3.connect(source/name) as src, sqlite3.connect(case/name) as dst:
                src.backup(dst)
            (case/name).chmod(0o600)
        marker, continuation = case/'marker.json', case/'continue.json'
        packet = {'phase':phase, 'trade_id':trade, 'fault_id':os.urandom(32).hex()}
        agent_config = {field:config[field] for field in BASE_FIELDS}
        agent_config.update(journal_path=str(case/'journal.sqlite'), checkpoint_path=str(case/'checkpoint.sqlite'),
            **{grant_field:grant},
            public_regtest_inventory_fault={**packet, 'marker_path':str(marker), 'continue_path':str(continuation)})
        path = case/'agent.json'; raw = json.dumps(agent_config).encode(); path.write_bytes(raw); path.chmod(0o600)
        original = snapshot(agent_config['journal_path'], agent_config['checkpoint_path'])
        default_refusal = None; invalid = []
        if phase == 'before_prepare':
            p = subprocess.run([os.path.abspath(normal_agent), '--config', str(path), '--once'],
                               text=True, capture_output=True, timeout=30)
            assert p.returncode == 1 and not p.stdout and 'invalid agent config' in p.stderr
            assert snapshot(agent_config['journal_path'], agent_config['checkpoint_path']) == original
            default_refusal = {'exit_code':1, 'unknown_field_rejected':True, 'disk_unchanged':True}
            wrong_key = case/'wrong-public.key'; wrong_key.write_bytes(bytes([42])*32); wrong_key.chmod(0o600)
            for label, edit, message in [
                ('extra_inventory', lambda c:c.update(**{('maker_inventory' if grant_field!='maker_inventory' else 'maker_unreleased_inventory'):{'trades':[]}}), 'forbids extra grants'),
                ('relay_grant', lambda c:c.update(relay_inbox=[]), 'forbids extra grants'),
                ('wrong_trade', lambda c:c[grant_field]['trades'].__setitem__(0,'00'*32) if resolution=='UnreleasedAborted' else c[grant_field]['trades'][0].update(trade_id='00'*32), 'forbids extra grants'),
                ('checkpoint_control', lambda c:c['public_regtest_inventory_fault'].update(marker_path=c['checkpoint_path']), 'forbids extra grants'),
                ('wrong_key', lambda c:c.update(journal_key_path=str(wrong_key)), 'invalid public inventory fault scope'),
                ('unknown_phase', lambda c:c['public_regtest_inventory_fault'].update(phase='unknown'), 'invalid agent config'),
            ]:
                bad = json.loads(raw); edit(bad)
                rejected = case/'rejected.json'; rejected.write_text(json.dumps(bad)); rejected.chmod(0o600)
                p = subprocess.run([os.path.abspath(fault_agent), '--config', str(rejected), '--once'],
                                   text=True, capture_output=True, timeout=30)
                assert p.returncode == 1 and not p.stdout and message in p.stderr, (label,p.stderr)
                assert snapshot(agent_config['journal_path'], agent_config['checkpoint_path']) == original
                invalid.append({'case':label, 'exit_code':1, 'disk_unchanged':True})
        log = case/'supervisor.jsonl'; log.touch(mode=0o600)
        supervisor = None
        def records():
            return [json.loads(line) for line in log.read_text().splitlines(keepends=True)
                    if line.startswith('{') and line.endswith('\n')]
        def wait(predicate, label, timeout=30):
            deadline = time.monotonic()+timeout
            while time.monotonic() < deadline:
                values = records()
                found = predicate(values)
                if found: return found
                assert supervisor.poll() is None, (label, supervisor.returncode, log.read_text()[-2000:])
                time.sleep(.01)
            raise RuntimeError('native inventory '+label+' did not finish')
        try:
            with log.open('w') as output:
                supervisor = subprocess.Popen([sys.executable, 'tools/supervise_regtest_agent.py',
                    '--agent', os.path.abspath(fault_agent), '--config', str(path),
                    '--restart-delay', '4', '--max-restarts', '1'], stdout=output, stderr=subprocess.STDOUT)
            ready = wait(lambda rs: next((r for r in rs if r.get('fixture_inventory_ready') == packet), None), 'pause')
            assert len([r for r in records() if r.get('event') == 'agent_started']) == 1
            before = snapshot(agent_config['journal_path'], agent_config['checkpoint_path'])
            assert before['pending'] is None and before['actual_digest'] == before['current_digest']
            temp = continuation.with_suffix('.tmp'); temp.write_text(json.dumps(packet)); temp.chmod(0o600)
            with temp.open('rb') as src: os.fsync(src.fileno())
            temp.rename(continuation)
            exited = wait(lambda rs: next((r for r in rs if r.get('event') == 'agent_exited'), None), 'first exit')
            assert exited['exit_code'] == code, (phase, exited)
            crashed = snapshot(agent_config['journal_path'], agent_config['checkpoint_path'])
            assert len([r for r in records() if r.get('event') == 'agent_started']) == 1
            recovered = None
            if phase == 'after_prepare':
                assert supervisor.wait(timeout=30) == 1
                assert 'guarded journal' in log.read_text() or 'journal' in log.read_text()
            else:
                expected = [{'trade_id':trade, 'status':{'resolution':resolution,
                    'already_recorded':phase in ('after_state_commit', 'after_finish')}}]
                def recovery(rs):
                    starts = [i for i,r in enumerate(rs) if r.get('event') == 'agent_started']
                    if len(starts) != 2: return None
                    return next((r for r in rs[starts[-1]+1:] if r.get(grant_field) == expected), None)
                recovered = wait(recovery, 'recovery')
                assert recovered['backend_errors'] == 0
                for field in ('funding_preparations','funding_queues','cpfp_dispatches',
                              'relay_inbox','relay_outbox','order_negotiations','control_preparations'):
                    assert recovered[field] == [], (field, recovered[field])
                for field in ('maker_inventory','maker_cancel_inventory','maker_unreleased_inventory'):
                    if field!=grant_field: assert recovered[field] == []
                for field in ('funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches'):
                    permitted = ([] if resolution=='UnreleasedAborted' else ['cancel_confirmed'] if field=='cancel_dispatches' and resolution=='CancelConfirmed' else ['confirmed'] if field=='refund_dispatches' and resolution=='RefundConfirmed' else ['no_local_policy']+(['confirmed'] if field=='first_redeem_dispatches' and participant and resolution=='Settled' else []))
                    assert all(item.get('trade_id') == trade and item.get('status') in permitted and set(item)=={'trade_id','status'} for item in recovered[field]), (field,recovered[field])
                supervisor.terminate(); assert supervisor.wait(timeout=15) == 0
            final = snapshot(agent_config['journal_path'], agent_config['checkpoint_path'])
            values = records(); events = [r for r in values if 'event' in r]
            names = ['agent_started','agent_exited','restarting','agent_started']
            assert [r['event'] for r in events] == names+(
                ['agent_exited','restart_budget_exhausted'] if phase == 'after_prepare' else ['stopped'])
            assert events[0]['pid'] != events[3]['pid']
            for pid in (events[0]['pid'], events[3]['pid']):
                try: os.kill(pid, 0)
                except ProcessLookupError: pass
                else: raise AssertionError('native inventory supervisor left child running')
            if phase == 'after_prepare':
                assert events[4]['exit_code'] == 1 and final == crashed
            assert path.read_bytes() == raw
            assert json.loads(marker.read_text()) == packet == json.loads(continuation.read_text())
            rows.append({'phase':phase, 'exit_code':code, 'ready':ready, 'packet':packet,
                'config_sha256':hashlib.sha256(raw).hexdigest(), 'config_unchanged':True,
                'config_fields':list(agent_config), 'default_refusal':default_refusal, 'invalid':invalid,
                'records':values, 'supervisor_events':events, 'children_reaped':True,
                'before_disk':before, 'crashed_disk':crashed, 'final_disk':final,
                'recovered':recovered, 'ambiguous_refused_without_write':phase == 'after_prepare'})
        finally:
            if supervisor is not None and supervisor.poll() is None:
                supervisor.terminate(); supervisor.wait(timeout=15)
    source_after = snapshot(source/'journal.sqlite', source/'checkpoint.sqlite')
    assert source_after == source_before
    return {'scope':'native-agent-inventory-checkpoint-v1', 'resolution':resolution, 'participant':participant,
            'order_id':order, 'trade_id':trade, 'started_utc':started, 'finished_utc':int(time.time()),
            'source_before':source_before, 'source_after':source_after,
            'no_relay_grants':True, 'no_funds_grants':True, 'same_config_supervision':True, 'rows':rows,
            **({'watch_tips':watch_tips} if watch_tips is not None else {})}
