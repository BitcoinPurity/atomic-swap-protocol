"""Actual recovery CLI exits on independent copies of mixed regtest history."""
import hashlib
import json
import os
import select
import sqlite3
import subprocess
import time
from pathlib import Path

from checkpoint_matrix import PHASES, snapshot
from electrum_fixture import wire_hash


PHASE_CODES = {**PHASES, 'before_decision':91, 'after_decision':92}


def episode(binary, path, config, approval=None, pause=None, during_review=None):
    before = path.read_bytes()
    command = [binary] if isinstance(binary, (str, Path)) else list(binary)
    process = subprocess.Popen([*(str(part) for part in command), '--config', str(path)], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    records = []
    reviewed = None
    try:
        deadline = time.monotonic() + 45
        while True:
            left = deadline - time.monotonic()
            assert left > 0 and select.select([process.stdout], [], [], left)[0], 'recovery CLI output timeout'
            line = process.stdout.readline()
            if not line:
                break
            record = json.loads(line)
            records.append(record)
            if record.get('status') == 'awaiting_approval':
                assert approval is not None, 'unexpected repeat authorization prompt'
                assert reviewed is None, 'duplicate authorization prompt'
                reviewed = snapshot(config['journal_path'], config['checkpoint_path'])
                if during_review:
                    during_review(record)
                process.stdin.write(json.dumps({'approve':approval, 'context':record['context']}).encode()+b'\n')
                process.stdin.flush()
            elif 'fixture_recovery_authorization_ready' in record:
                assert pause is not None, 'unexpected repeat fault'
                pause(record)
        code = process.wait(timeout=10)
        stderr = process.stderr.read().decode()
        assert 'private_marker' not in stderr, 'private diagnostic leak'
        assert path.read_bytes() == before, 'CLI configuration changed'
        return {'pid':process.pid, 'exit_code':code, 'records':records,
                'reviewed_disk':reviewed, 'stderr':stderr, 'children_reaped':True}
    finally:
        if process.poll() is None:
            process.kill()
        process.wait(timeout=10)
        for stream in (process.stdin, process.stdout, process.stderr):
            stream.close()


def exercise(root, config, command, own, other, fault_binary, normal_binary):
    folder = root/'recovery-authorization-checkpoints'
    folder.mkdir(mode=0o700)
    started = int(time.time())
    source_before = snapshot(config['journal_path'], config['checkpoint_path'])
    def indexed_state(node):
        tip = node.query('blockchain.headers.subscribe')
        return {'tip':{'height':tip['height'],'hash':wire_hash(tip['hex'])},'mempool':node.pending_txids}

    services = {'own':own,'other':other}
    chain_before = {name:indexed_state(node) for name,node in services.items()}
    counters = {node.chain:(node.broadcast_calls,node.quote_calls) for node in services.values()}
    authorization = command
    rows = []
    for phase,code in PHASE_CODES.items():
        case = folder/phase
        case.mkdir(mode=0o700)
        clone = {name:config[name] for name in ('config_version','journal_key_path')}
        for name in ('journal_path','checkpoint_path'):
            target = case/('journal.sqlite' if name=='journal_path' else 'checkpoint.sqlite')
            with sqlite3.connect(f'file:{config[name]}?mode=ro',uri=True) as src, sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600)
            clone[name] = str(target)
        packet = {'operation':'recovery_authorization','phase':phase,
                  'trade_id':command['trade_id'],'fault_id':os.urandom(32).hex()}
        marker,continuation = case/'marker.json',case/'continue.json'
        fault = {k:v for k,v in packet.items() if k!='operation'}
        fault.update(marker_path=str(marker),continue_path=str(continuation))
        settings = {**clone,'command':authorization,'public_regtest_recovery_fault':fault}
        path = case/'cli.json'
        raw = json.dumps(settings).encode()
        path.write_bytes(raw)
        path.chmod(0o600)
        copied = snapshot(clone['journal_path'],clone['checkpoint_path'])
        assert copied == source_before
        default_refusal = None
        if phase == 'before_prepare':
            refused = subprocess.run([str(normal_binary),'--config',str(path)],capture_output=True,timeout=45)
            assert refused.returncode==1 and not refused.stdout and b'stage=configuration' in refused.stderr
            assert snapshot(clone['journal_path'],clone['checkpoint_path'])==copied
            default_refusal = {'exit_code':1,'disk_unchanged':True,'unknown_field_rejected':True}
        paused = []
        def release(record):
            ready = record['fixture_recovery_authorization_ready']
            assert ready['fault']==packet
            paused.append(snapshot(clone['journal_path'],clone['checkpoint_path']))
            temporary = continuation.with_suffix('.tmp')
            with temporary.open('xb') as stream:
                os.chmod(temporary,0o600)
                stream.write(json.dumps(packet).encode())
                stream.flush()
                os.fsync(stream.fileno())
            temporary.rename(continuation)
            descriptor = os.open(case,os.O_RDONLY)
            try:os.fsync(descriptor)
            finally:os.close(descriptor)
        faulted = episode(fault_binary,path,clone,True,release)
        assert faulted['exit_code']==code and len(paused)==1
        assert paused[0]==faulted['reviewed_disk']
        crashed = snapshot(clone['journal_path'],clone['checkpoint_path'])
        restart_before = crashed
        committed = phase in ('after_state_commit','after_finish')
        denied = None
        if not committed and phase!='after_prepare':
            denied = episode(fault_binary,path,clone,False)
            assert denied['exit_code']==0 and denied['records'][-1]['status']=='not_approved'
            assert len(denied['records'])==2
            denied_disk = snapshot(clone['journal_path'],clone['checkpoint_path'])
        else:denied_disk=None
        resumed = episode(fault_binary,path,clone,None if committed or phase=='after_prepare' else True)
        final = snapshot(clone['journal_path'],clone['checkpoint_path'])
        if phase=='after_prepare':
            assert resumed['exit_code']==1 and 'stage=guarded_writer' in resumed['stderr']
            assert resumed['records']==[] and final==restart_before
        elif committed:
            assert resumed['exit_code']==1 and 'stage=review' in resumed['stderr'] and resumed['records']==[]
        else:
            assert resumed['exit_code']==0 and resumed['records'][-1]['status']=='authorized'
            assert len(resumed['records'])==2
        assert path.read_bytes()==raw
        assert json.loads(marker.read_text())==packet==json.loads(continuation.read_text())
        episodes=[faulted,*([denied] if denied else []),resumed]
        assert len({e['pid'] for e in episodes})==len(episodes)
        rows.append({'phase':phase,'exit_code':code,'packet':packet,'copied_disk':copied,
            'before_disk':paused[0],'crashed_disk':crashed,'denied_disk':denied_disk,'final_disk':final,
            'faulted':faulted,'denied':denied,'resumed':resumed,'default_refusal':default_refusal,
            'config_fields':list(settings),'config_sha256':hashlib.sha256(raw).hexdigest(),
            'config_unchanged':True,'controls_bound':True,'children_reaped':True})
    races=[]
    for approved in (False,True):
        case=folder/('writer-approved' if approved else 'writer-denied');case.mkdir(mode=0o700)
        clone={name:config[name] for name in ('config_version','journal_key_path')}
        for name in ('journal_path','checkpoint_path'):
            target=case/('journal.sqlite' if name=='journal_path' else 'checkpoint.sqlite')
            with sqlite3.connect(f'file:{config[name]}?mode=ro',uri=True) as src, sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600);clone[name]=str(target)
        copied=snapshot(clone['journal_path'],clone['checkpoint_path']);assert copied==source_before
        settings={**clone,'command':authorization};raw=json.dumps(settings).encode()
        paths=[case/(name+'.json') for name in ('stale','winner','fresh')]
        for path in paths:path.write_bytes(raw);path.chmod(0o600)
        winner=[]
        def takeover(record):
            result=episode(normal_binary,paths[1],clone,approved)
            assert result['exit_code']==0
            assert result['records'][-1]['status']==('authorized' if approved else 'not_approved')
            winner.append({'episode':result,'disk':snapshot(clone['journal_path'],clone['checkpoint_path'])})
        stale=episode(normal_binary,paths[0],clone,True,during_review=takeover)
        rejected=snapshot(clone['journal_path'],clone['checkpoint_path'])
        assert stale['exit_code']==1 and 'stage=authorization' in stale['stderr']
        assert len(stale['records'])==1 and rejected==winner[0]['disk']
        fresh=None
        if not approved:
            fresh=episode(normal_binary,paths[2],clone,True)
            assert fresh['exit_code']==0 and fresh['records'][-1]['status']=='authorized'
        final=snapshot(clone['journal_path'],clone['checkpoint_path'])
        assert all(path.read_bytes()==raw for path in paths)
        races.append({'approved':approved,'copied_disk':copied,'stale':stale,'winner':winner[0]['episode'],
            'winner_disk':winner[0]['disk'],'rejected_disk':rejected,'fresh':fresh,'final_disk':final,
            'config_sha256':hashlib.sha256(raw).hexdigest(),'config_unchanged':True})
    calls = {node.chain:{'broadcasts':node.broadcast_calls-counters[node.chain][0],
                         'quotes':node.quote_calls-counters[node.chain][1]} for node in services.values()}
    assert all(value=={'broadcasts':0,'quotes':0} for value in calls.values())
    source_after = snapshot(config['journal_path'], config['checkpoint_path'])
    chain_after = {name:indexed_state(node) for name,node in services.items()}
    assert source_after==source_before and chain_after==chain_before
    return {'scope':'recovery-authorization-cli-checkpoint-v1','started_utc':started,'finished_utc':int(time.time()),
            'source_before':source_before,'source_after':source_after,'chain_before':chain_before,'chain_after':chain_after,
            'same_config_restarts':True,'runtime_broadcasts':calls,'rows':rows,'writer_races':races}
