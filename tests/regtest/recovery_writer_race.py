"""Actual overlapping Inspect writers at four checkpoint boundaries, on copies."""
import hashlib
import json
import os
import select
import sqlite3
import subprocess
import time
from pathlib import Path
from checkpoint_matrix import PHASES, snapshot


class Writer:
    def __init__(self, binary, path, config):
        self.path = path
        self.raw = json.dumps(config).encode()
        path.write_bytes(self.raw)
        path.chmod(0o600)
        self.child = subprocess.Popen([str(binary), '--config', str(path)], stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE)
        self.buffer = b''
        self.records = []

    def line(self, timeout):
        until = time.monotonic() + timeout
        while b'\n' not in self.buffer:
            remaining = until - time.monotonic()
            if remaining <= 0 or not select.select([self.child.stdout], [], [], remaining)[0]:
                return None
            data = os.read(self.child.stdout.fileno(), 65536)
            assert data, 'writer exited before expected marker'
            self.buffer += data
        raw, self.buffer = self.buffer.split(b'\n', 1)
        value = json.loads(raw)
        self.records.append(value)
        return value

    def finish(self):
        code = self.child.wait(timeout=45)
        tail = self.buffer + self.child.stdout.read()
        self.records.extend(json.loads(line) for line in tail.splitlines())
        self.buffer = b''
        error = self.child.stderr.read().decode()
        assert self.path.read_bytes() == self.raw
        assert 'private_marker' not in error + json.dumps(self.records)
        return {'exit_code':code, 'records':self.records.copy(), 'stderr':error, 'children_reaped':True}

    def close(self):
        if self.child.poll() is None:
            self.child.kill()
        self.child.wait(timeout=10)
        self.child.stdout.close()
        self.child.stderr.close()


def exercise(root, config, package, trade, label, fault_binary, normal_binary):
    folder=root/f'{label}-writer-races';folder.mkdir(mode=0o700)
    source=snapshot(config['journal_path'],config['checkpoint_path'])
    package_bytes=package.read_bytes();rows=[]
    def call(binary,path,settings):
        child=Writer(binary,path,settings)
        try:return child.finish()
        finally:child.close()
    for phase,code in PHASES.items():
        case=folder/phase;case.mkdir(mode=0o700)
        normal={**config,'command':{'operation':'inspect','trade_id':trade}}
        for field in ('journal_path','checkpoint_path'):
            target=case/Path(config[field]).name
            with sqlite3.connect(f'file:{config[field]}?mode=ro',uri=True) as src,sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600);normal[field]=str(target)
        image=lambda:snapshot(normal['journal_path'],normal['checkpoint_path'])
        before=image();assert before==source
        epoch,trades,actions=before['sealed_rows']
        next_digest=hashlib.sha256(json.dumps([epoch+1,trades,actions],separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        fault_id=hashlib.sha256(f'{label}/{phase}/writer-race-v1'.encode()).hexdigest()
        packet={'operation':'writer_takeover','phase':phase,'trade_id':trade,
                'checkpoint_digest':before['current_digest'],'fault_id':fault_id}
        continuation=case/'continue.json';marker=case/'pause.json'
        settings={**normal,'public_regtest_writer_fault':{k:packet[k] for k in ('phase','trade_id','checkpoint_digest')}}
        settings['public_regtest_writer_fault']['pause']={'fault_id':fault_id,'marker_path':str(marker),'continue_path':str(continuation)}
        default=call(normal_binary,case/'default.json',settings)
        assert default['exit_code']==1 and not default['records'] and 'stage=configuration' in default['stderr']
        assert image()==before
        first=Writer(fault_binary,case/'first.json',settings);second=None
        try:
            assert first.line(10)=={'fixture_writer_pause':packet}
            assert json.loads(marker.read_bytes())==packet and marker.stat().st_mode & 0o777==0o600
            paused=image()
            probe={'trade_id':trade,'checkpoint_digest':paused['current_digest'],'pending_checkpoint':paused['pending']}
            observer={**normal,'public_regtest_writer_probe':probe}
            default_probe=call(normal_binary,case/'default-probe.json',observer)
            assert default_probe['exit_code']==1 and not default_probe['records'] and 'stage=configuration' in default_probe['stderr']
            assert image()==paused
            second=Writer(fault_binary,case/'second.json',observer)
            assert second.line(10)=={'fixture_writer_open_ready':probe}
            first_alive=first.child.poll() is None;second_alive=second.child.poll() is None
            assert first_alive
            start=time.monotonic()
            early=phase=='after_finish'
            if early:
                second_result=second.finish()
                assert second_result['exit_code']==0 and len(second_result['records'])==2 and not second_result['stderr']
                assert first.child.poll() is None
            else:
                assert second_alive and second.line(.15) is None and second.child.poll() is None and first.child.poll() is None
                second_result=None
            held_ms=int((time.monotonic()-start)*1000);held=image()
            if not early:assert held==paused
            temporary=case/'continue.tmp'
            with os.fdopen(os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'wb') as control:
                control.write(json.dumps(packet).encode());control.flush();os.fsync(control.fileno())
            temporary.rename(continuation)
            first_result=first.finish()
            assert first_result['exit_code']==code and not first_result['stderr']
            assert first_result['records']==[{'fixture_writer_pause':packet},{'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}}]
            if second_result is None:second_result=second.finish()
            assert second_result['exit_code']==0 and not second_result['stderr'] and len(second_result['records'])==2
            assert second_result['records'][0]=={'fixture_writer_open_ready':probe}
            assert second_result['records'][1]['status']=='inspected' and second_result['records'][1]['recovery_only'] and second_result['records'][1]['pending_count']==0
            observer_disk=image()
        finally:
            first.close()
            if second is not None:second.close()
        reopened=call(normal_binary,case/'reopen.json',normal)
        assert reopened['exit_code']==0 and len(reopened['records'])==1 and not reopened['stderr']
        final=image()
        reused=call(fault_binary,case/'reuse.json',settings)
        assert reused['exit_code']==1 and not reused['records'] and 'stage=files_and_keys' in reused['stderr']
        stale=call(fault_binary,case/'stale-probe.json',observer)
        assert stale['exit_code']==1 and not stale['records'] and 'stage=guarded_writer' in stale['stderr']
        assert image()==final
        assert snapshot(config['journal_path'],config['checkpoint_path'])==source and package.read_bytes()==package_bytes
        rows.append({'phase':phase,'packet':packet,'copied_disk':before,'expected_next_digest':next_digest,
            'default_refusal':default,'default_probe_refusal':default_probe,'paused_disk':paused,'probe':probe,
            'first_pid':first.child.pid,'second_pid':second.child.pid,'first_alive_at_probe':first_alive,
            'second_alive_at_probe':second_alive,'second_completed_before_release':early,'held_ms':held_ms,
            'held_disk':held,'continuation':json.loads(continuation.read_bytes()),'first':first_result,
            'second':second_result,'observer_disk':observer_disk,'reopened':reopened,'final_disk':final,
            'reuse_refusal':reused,'stale_probe_refusal':stale,'after_refusals_disk':image()})
    return {'scope':'recovery-writer-races-v1','label':label,'package_sha256':hashlib.sha256(package_bytes).hexdigest(),
        'source_before':source,'source_after':snapshot(config['journal_path'],config['checkpoint_path']),
        'rows':rows,'actual_writer_exits':4,'competing_writer_successes':4,'ordinary_inspect_reopens':4,
        'default_field_refusals':8,'reused_control_refusals':4,'stale_probe_refusals':4,'children_reaped':28}
