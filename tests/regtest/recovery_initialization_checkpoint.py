"""Actual Import file creation and initial guard exits; no funding dispatch."""
import hashlib
import json
import os
import sqlite3
import subprocess
from pathlib import Path

from checkpoint_matrix import snapshot

PHASES = {name:101+i for i,name in enumerate(('before_checkpoint_open','after_checkpoint_file_create',
    'after_checkpoint_open','after_journal_file_create','before_initial_cas','after_initial_cas','after_guard_create'))}


def initial_snapshot(config):
    result = {}
    for field in ('journal_path','checkpoint_path'):
        path = Path(config[field])
        if not path.exists():
            result[field] = None
            continue
        mode = path.stat().st_mode & 0o777
        if path.stat().st_size == 0:
            result[field] = {'kind':'empty_file','mode':mode,'size':0,
                             'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
            continue
        with sqlite3.connect(f'file:{path}?mode=ro',uri=True) as db:
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
            if field == 'checkpoint_path':
                current = db.execute('SELECT digest FROM checkpoint WHERE id=1').fetchone()
                pending = db.execute('SELECT previous,next FROM takeover_pending WHERE id=1').fetchone()
                result[field] = {'kind':'checkpoint','mode':mode,'tables':tables,
                    'current':current[0].hex() if current else None,
                    'pending':[v.hex() for v in pending] if pending else None}
            else:
                check = db.execute('SELECT key_check FROM journal_meta WHERE id=1').fetchone()[0]
                result[field] = {'kind':'journal','mode':mode,'tables':tables,
                    'epoch':db.execute('SELECT epoch FROM writer_fence WHERE id=1').fetchone()[0],
                    'guard':db.execute('SELECT mode FROM journal_guard WHERE id=1').fetchone()[0],
                    'trades':db.execute('SELECT count(*) FROM trades').fetchone()[0],
                    'outbox':db.execute('SELECT count(*) FROM outbox').fetchone()[0],
                    'key_check_sha256':hashlib.sha256(check.encode()).hexdigest()}
    return result


def exercise(root, config, package, trade, label, fault_binary, normal_binary):
    folder = root/f'{label}-initialization-checkpoints';folder.mkdir(mode=0o700)
    package_bytes = package.read_bytes();package_hash = hashlib.sha256(package_bytes).hexdigest()
    source = snapshot(config['journal_path'],config['checkpoint_path'])
    rows = []
    def call(binary,path,settings):
        raw = json.dumps(settings).encode();path.write_bytes(raw);path.chmod(0o600)
        child = subprocess.run(['/bin/sh','-c','umask 022; exec "$1" --config "$2"',
            'purity-initialization',str(binary),str(path)],capture_output=True,timeout=45)
        assert path.read_bytes()==raw
        assert b'private_marker' not in child.stdout+child.stderr
        return {'exit_code':child.returncode,'records':[json.loads(line) for line in child.stdout.splitlines()],
            'stderr':child.stderr.decode(),'children_reaped':True}
    for phase,code in PHASES.items():
        case = folder/phase;case.mkdir(mode=0o700)
        command = {'operation':'import','package_path':str(package),'backup_key_path':str(root/'mixed-backup.key')}
        settings = {**config,'journal_path':str(case/'journal.sqlite'),'checkpoint_path':str(case/'checkpoint.sqlite'),'command':command}
        packet = {'phase':phase,'trade_id':trade,'package_sha256':package_hash}
        settings['public_regtest_initialization_fault'] = packet
        path = case/'config.json'
        default = call(normal_binary,path,settings)
        assert default['exit_code']==1 and not default['records'] and 'stage=configuration' in default['stderr']
        assert initial_snapshot(settings)=={'journal_path':None,'checkpoint_path':None}
        faulted = call(fault_binary,path,settings)
        assert faulted['exit_code']==code and not faulted['stderr']
        assert faulted['records']==[{'fixture_initialization_exit':{'phase':phase,'ordinal':1}}]
        crashed = initial_snapshot(settings)
        assert all(file is None or file['mode']==0o600 for file in crashed.values())
        normal = {k:v for k,v in settings.items() if k!='public_regtest_initialization_fault'}
        retry = None
        if phase!='before_checkpoint_open':
            retry = call(normal_binary,path,normal)
            assert retry['exit_code']==1 and not retry['records'] and 'stage=files_and_keys' in retry['stderr']
            assert initial_snapshot(normal)==crashed
        inspected = {**normal,'command':{'operation':'inspect','trade_id':trade}}
        reopens = []
        for _ in range(2):
            result = call(normal_binary,path,inspected)
            assert result['exit_code']==1 and not result['records']
            image = initial_snapshot(inspected)
            if phase not in ('after_initial_cas','after_guard_create'):assert image==crashed
            else:
                assert 'stage=inspection' in result['stderr']
                assert image['journal_path']['trades']==0 and image['journal_path']['outbox']==0
            reopens.append({'episode':result,'disk':image})
        if phase=='before_checkpoint_open':
            retry = call(normal_binary,path,normal)
            assert retry['exit_code']==0 and retry['records'][0]['recovery_only']
            retry_disk = snapshot(normal['journal_path'],normal['checkpoint_path'])
        else:retry_disk = initial_snapshot(normal)
        fresh = {**normal,'journal_path':str(case/'fresh.sqlite'),'checkpoint_path':str(case/'fresh-checkpoint.sqlite')}
        retried = call(normal_binary,path,fresh)
        assert retried['exit_code']==0 and retried['records'][0]['recovery_only'] and retried['records'][0]['pending_count']==0
        fresh_disk = snapshot(fresh['journal_path'],fresh['checkpoint_path'])
        assert not fresh_disk['outbox'] and fresh_disk['pending'] is None
        assert package.read_bytes()==package_bytes and snapshot(config['journal_path'],config['checkpoint_path'])==source
        rows.append({'phase':phase,'packet':packet,'default_refusal':default,'faulted':faulted,'crashed_disk':crashed,
            'same_target_retry':retry,'retry_disk':retry_disk,'reopens':reopens,'fresh_retry':retried,'fresh_disk':fresh_disk})
    return {'scope':'recovery-initialization-checkpoints-v1','label':label,'package_sha256':package_hash,
        'source_before':source,'source_after':snapshot(config['journal_path'],config['checkpoint_path']),
        'rows':rows,'umask':'022','actual_initialization_exits':7,'ordinary_inspect_reopens':14,
        'same_target_import_refusals':6,'same_target_import_successes':1,'fresh_target_imports':7,
        'children_reaped':sum(4+len(row['reopens']) for row in rows)}
