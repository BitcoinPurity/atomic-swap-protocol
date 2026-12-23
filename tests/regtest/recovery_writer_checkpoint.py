"""Actual Inspect writer takeover exits on copies; no funding or authorization."""
import hashlib
import json
import sqlite3
import subprocess
from pathlib import Path
from checkpoint_matrix import PHASES, snapshot


def exercise(root, config, package, trade, label, fault_binary, normal_binary):
    folder=root/f'{label}-writer-checkpoints';folder.mkdir(mode=0o700)
    source=snapshot(config['journal_path'],config['checkpoint_path'])
    package_bytes=package.read_bytes();rows=[]
    def call(binary,path,settings):
        raw=json.dumps(settings).encode();path.write_bytes(raw);path.chmod(0o600)
        child=subprocess.run([str(binary),'--config',str(path)],capture_output=True,timeout=45)
        assert path.read_bytes()==raw and b'private_marker' not in child.stdout+child.stderr
        return {'exit_code':child.returncode,'records':[json.loads(line) for line in child.stdout.splitlines()],
                'stderr':child.stderr.decode(),'children_reaped':True}
    for phase,code in PHASES.items():
        case=folder/phase;case.mkdir(mode=0o700)
        settings={**config,'command':{'operation':'inspect','trade_id':trade}}
        for field in ('journal_path','checkpoint_path'):
            target=case/Path(config[field]).name
            with sqlite3.connect(f'file:{config[field]}?mode=ro',uri=True) as src,sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600);settings[field]=str(target)
        before=snapshot(settings['journal_path'],settings['checkpoint_path']);assert before==source
        epoch,trades,actions=before['sealed_rows']
        next_digest=hashlib.sha256(json.dumps([epoch+1,trades,actions],separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        packet={'phase':phase,'trade_id':trade,'checkpoint_digest':before['current_digest']}
        settings['public_regtest_writer_fault']=packet;path=case/'config.json'
        default=call(normal_binary,path,settings)
        assert default['exit_code']==1 and not default['records'] and 'stage=configuration' in default['stderr']
        after_default=snapshot(settings['journal_path'],settings['checkpoint_path']);assert after_default==before
        faulted=call(fault_binary,path,settings)
        assert faulted['exit_code']==code and not faulted['stderr']
        assert faulted['records']==[{'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}}]
        crashed=snapshot(settings['journal_path'],settings['checkpoint_path'])
        normal={k:v for k,v in settings.items() if k!='public_regtest_writer_fault'};reopens=[]
        for _ in range(2):
            result=call(normal_binary,path,normal)
            assert result['exit_code']==0 and len(result['records'])==1
            assert result['records'][0]['recovery_only'] and result['records'][0]['pending_count']==0
            image=snapshot(normal['journal_path'],normal['checkpoint_path'])
            assert image['trades']==before['trades'] and image['outbox']==before['outbox'] and image['pending'] is None
            reopens.append({'episode':result,'disk':image})
        stale=call(fault_binary,path,settings)
        assert stale['exit_code']==1 and not stale['records'] and 'stage=guarded_writer' in stale['stderr']
        stale_disk=snapshot(settings['journal_path'],settings['checkpoint_path']);assert stale_disk==reopens[-1]['disk']
        assert snapshot(config['journal_path'],config['checkpoint_path'])==source and package.read_bytes()==package_bytes
        rows.append({'phase':phase,'packet':packet,'copied_disk':before,'expected_next_digest':next_digest,
            'default_refusal':default,'after_default_disk':after_default,'faulted':faulted,'crashed_disk':crashed,
            'reopens':reopens,'stale':stale,'stale_disk':stale_disk})
    return {'scope':'recovery-writer-checkpoints-v1','label':label,'package_sha256':hashlib.sha256(package_bytes).hexdigest(),
        'source_before':source,'source_after':snapshot(config['journal_path'],config['checkpoint_path']),
        'rows':rows,'actual_writer_exits':4,'ordinary_inspect_reopens':8,'stale_binding_refusals':4,
        'default_field_refusals':4,'children_reaped':sum(3+len(r['reopens']) for r in rows)}
