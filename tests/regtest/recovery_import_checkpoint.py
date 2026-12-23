"""Actual import CLI exits on new targets; source backup is never overwritten."""
import hashlib
import json
import os
import subprocess
from pathlib import Path

from checkpoint_matrix import PHASES, snapshot


def exercise(root, config, package, trade, label, fault_binary, normal_binary):
    folder = root / f'{label}-import-checkpoints'
    folder.mkdir(mode=0o700)
    raw_package = package.read_bytes()
    package_hash = hashlib.sha256(raw_package).hexdigest()
    source = snapshot(config['journal_path'], config['checkpoint_path'])
    rows = []

    def call(binary, path, settings):
        raw = json.dumps(settings).encode()
        path.write_bytes(raw)
        path.chmod(0o600)
        result = subprocess.run([str(binary), '--config', str(path)], capture_output=True, timeout=45)
        assert path.read_bytes() == raw
        assert b'private_marker' not in result.stdout + result.stderr
        return {'exit_code':result.returncode,
                'records':[json.loads(line) for line in result.stdout.splitlines()],
                'stderr':result.stderr.decode(), 'children_reaped':True}

    for phase, code in PHASES.items():
        case = folder / phase
        case.mkdir(mode=0o700)
        settings = {**config, 'journal_path':str(case/'journal.sqlite'),
                    'checkpoint_path':str(case/'checkpoint.sqlite'),
                    'command':{'operation':'import','package_path':str(package),
                               'backup_key_path':str(root/'mixed-backup.key')}}
        packet = {'phase':phase, 'trade_id':trade, 'package_sha256':package_hash}
        settings['public_regtest_import_fault'] = packet
        path = case/'config.json'
        default_refusal = call(normal_binary,path,settings)
        assert default_refusal['exit_code']==1 and not default_refusal['records']
        assert 'stage=configuration' in default_refusal['stderr']
        assert not Path(settings['journal_path']).exists() and not Path(settings['checkpoint_path']).exists()
        faulted = call(fault_binary,path,settings)
        assert faulted['exit_code']==code and not faulted['stderr']
        assert faulted['records']==[{'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}}]
        crashed = snapshot(settings['journal_path'],settings['checkpoint_path'])
        repeated = call(fault_binary,path,settings)
        assert repeated['exit_code']==1 and not repeated['records']
        assert 'stage=files_and_keys' in repeated['stderr']
        assert snapshot(settings['journal_path'],settings['checkpoint_path'])==crashed
        normal = {k:v for k,v in settings.items() if k!='public_regtest_import_fault'}
        normal['command'] = {'operation':'inspect','trade_id':trade}
        reopens = []
        for _ in range(2):
            result = call(normal_binary,path,normal)
            disk = snapshot(normal['journal_path'],normal['checkpoint_path'])
            if phase=='after_prepare':
                assert result['exit_code']==1 and not result['records']
                assert 'stage=guarded_writer' in result['stderr'] and disk==crashed
            elif phase=='before_prepare':
                assert result['exit_code']==1 and not result['records']
                assert 'stage=inspection' in result['stderr'] and not disk['trades'] and not disk['outbox']
            else:
                assert result['exit_code']==0 and len(result['records'])==1
                assert result['records'][0]['recovery_only'] and result['records'][0]['pending_count']==0
                assert disk['trades']==crashed['trades'] and not disk['outbox']
            reopens.append({'episode':result,'disk':disk})
        fresh = {**normal,'journal_path':str(case/'fresh.sqlite'),
                 'checkpoint_path':str(case/'fresh-checkpoint.sqlite'),'command':settings['command']}
        retried = call(normal_binary,path,fresh)
        assert retried['exit_code']==0 and retried['records'][0]['recovery_only']
        fresh_disk = snapshot(fresh['journal_path'],fresh['checkpoint_path'])
        assert not fresh_disk['outbox'] and fresh_disk['pending'] is None
        assert package.read_bytes()==raw_package
        assert snapshot(config['journal_path'],config['checkpoint_path'])==source
        for name in ['journal_path','checkpoint_path']:
            assert os.stat(settings[name]).st_mode & 0o777 == 0o600
        rows.append({'phase':phase,'packet':packet,'default_refusal':default_refusal,
                     'faulted':faulted,'crashed_disk':crashed,'repeated':repeated,
                     'reopens':reopens,'fresh_retry':retried,'fresh_disk':fresh_disk})
    return {'scope':'recovery-import-checkpoints-v1','label':label,'package_sha256':package_hash,
            'source_before':source,'source_after':snapshot(config['journal_path'],config['checkpoint_path']),
            'rows':rows,'actual_checkpoint_exits':4,'ordinary_inspect_reopens':8,
            'same_config_import_refusals':4,'fresh_target_imports':4,
            'children_reaped':sum(4+len(row['reopens']) for row in rows)}
