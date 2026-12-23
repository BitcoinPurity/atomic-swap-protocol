"""Actual export publication exits on copies of mixed-history guarded journals."""
import hashlib
import json
import sqlite3
import subprocess
from pathlib import Path
from checkpoint_matrix import snapshot

PHASES = {'after_temp_create':91, 'after_write':92, 'after_file_sync':93,
          'after_publish':94, 'after_directory_sync':95}


def exercise(root, config, trade, label, fault_binary, normal_binary):
    folder=root/f'{label}-export-boundaries';folder.mkdir(mode=0o700)
    source=snapshot(config['journal_path'],config['checkpoint_path']);rows=[]
    def call(binary,path,settings):
        raw=json.dumps(settings).encode();path.write_bytes(raw);path.chmod(0o600)
        result=subprocess.run([str(binary),'--config',str(path)],capture_output=True,timeout=45)
        assert path.read_bytes()==raw and b'private_marker' not in result.stdout+result.stderr
        return {'exit_code':result.returncode,'records':[json.loads(line) for line in result.stdout.splitlines()],
                'stderr':result.stderr.decode(),'children_reaped':True}
    def capture(path):
        raw=path.read_bytes()
        value={'name':path.name,'mode':path.stat().st_mode&0o777,'size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()}
        assert value['mode']==0o600 and b'private_marker' not in raw
        if raw:
            assert raw.endswith(b'\n');value['private_package']=json.loads(raw)
            assert set(value['private_package'])=={'version','trade_id','ciphertext'}
        return value
    for phase,code in PHASES.items():
        case=folder/phase;case.mkdir(mode=0o700);settings=dict(config)
        for field in ('journal_path','checkpoint_path'):
            target=case/('journal.sqlite' if field=='journal_path' else 'checkpoint.sqlite')
            with sqlite3.connect(f'file:{config[field]}?mode=ro',uri=True) as src,sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600);settings[field]=str(target)
        package=case/'package.json';path=case/'config.json'
        settings['command']={'operation':'export','trade_id':trade,'package_path':str(package),
                             'backup_key_path':str(root/'mixed-backup.key')}
        before=snapshot(settings['journal_path'],settings['checkpoint_path']);assert before==source
        packet={'phase':phase,'trade_id':trade,'checkpoint_digest':before['current_digest']}
        settings['public_regtest_export_fault']=packet
        rejected=call(normal_binary,path,settings)
        assert rejected['exit_code']==1 and not rejected['records'] and 'stage=configuration' in rejected['stderr']
        after_default=snapshot(settings['journal_path'],settings['checkpoint_path']);assert after_default==before
        assert not package.exists() and not list(case.glob('.purity-recovery-*'))
        faulted=call(fault_binary,path,settings)
        assert faulted['exit_code']==code and faulted['records']==[{'fixture_export_exit':{'phase':phase}}] and not faulted['stderr']
        crashed=snapshot(settings['journal_path'],settings['checkpoint_path'])
        assert crashed['writer_epoch']==before['writer_epoch']+1 and crashed['pending'] is None
        assert crashed['trades']==before['trades'] and crashed['outbox']==before['outbox']
        published=phase in ('after_publish','after_directory_sync');assert package.exists()==published
        files=[capture(p) for p in sorted(case.glob('.purity-recovery-*'))]
        if published:files.append(capture(package))
        assert files
        normal={k:v for k,v in settings.items() if k!='public_regtest_export_fault'}
        retry=call(normal_binary,path,normal);retried=snapshot(normal['journal_path'],normal['checkpoint_path'])
        assert retry['exit_code']==(1 if published else 0)
        if published:assert not retry['records'] and 'stage=files_and_keys' in retry['stderr']
        else:assert retry['records'][0]['status']=='exported' and not retry['stderr']
        assert retried['writer_epoch']==crashed['writer_epoch']+int(not published)
        assert retried['trades']==before['trades'] and retried['outbox']==before['outbox']
        final=capture(package)
        if published:assert final==next(f for f in files if f['name']=='package.json')
        import_config={**normal,'journal_path':str(case/'imported.sqlite'),'checkpoint_path':str(case/'imported-checkpoint.sqlite'),
                       'command':{'operation':'import','package_path':str(package),'backup_key_path':str(root/'mixed-backup.key')}}
        imported=call(normal_binary,path,import_config)
        assert imported['exit_code']==0 and imported['records'][0]['recovery_only'] and imported['records'][0]['pending_count']==0
        imported_disk=snapshot(import_config['journal_path'],import_config['checkpoint_path'])
        assert imported_disk['pending'] is None and not imported_disk['outbox']
        assert capture(package)==final and snapshot(normal['journal_path'],normal['checkpoint_path'])==retried
        assert snapshot(config['journal_path'],config['checkpoint_path'])==source
        rows.append({'phase':phase,'packet':packet,'copied_disk':before,'default_refusal':rejected,'after_default_disk':after_default,
                     'faulted':faulted,'crashed_disk':crashed,'published':published,'files':files,'retry':retry,'retried_disk':retried,
                     'final':final,'imported':imported,'imported_disk':imported_disk})
    return {'scope':'recovery-export-boundaries-v1','label':label,'source_before':source,
            'source_after':snapshot(config['journal_path'],config['checkpoint_path']),'rows':rows,
            'actual_export_exits':5,'default_field_refusals':5,'fresh_imports':5,'children_reaped':20}
