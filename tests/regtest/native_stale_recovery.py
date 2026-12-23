"""Old encrypted exports remain isolated after native settlement advances."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

from checkpoint_matrix import snapshot
from native_inventory_checkpoint import BASE_FIELDS
from recovery_cli_transport import run_cli


MONEY_FIELDS = ('funding_preparation', 'funding_queue', 'funding_dispatch_policy',
                'first_redeem_preparation', 'second_redeem_preparation',
                'second_redeem_dispatch_policy')


def capture(root, age, configs, trade, binary):
    entries = []
    for index, config in enumerate(configs):
        folder = root/f'stale-{age}-{index}'
        folder.mkdir(mode=0o700)
        live = snapshot(config['journal_path'], config['checkpoint_path'])
        for name, field in [('journal.sqlite', 'journal_path'), ('checkpoint.sqlite', 'checkpoint_path')]:
            with sqlite3.connect(f'file:{config[field]}?mode=ro', uri=True) as source, sqlite3.connect(folder/name) as target:
                source.backup(target)
            (folder/name).chmod(0o600)
        copied = snapshot(folder/'journal.sqlite', folder/'checkpoint.sqlite')
        assert copied == live
        key = folder/'backup.key'
        key.write_bytes(bytes([57])*32); key.chmod(0o600)
        cli = {name:config[name] for name in ('config_version', 'journal_key_path')}
        cli.update(journal_path=str(folder/'journal.sqlite'), checkpoint_path=str(folder/'checkpoint.sqlite'))
        package = folder/'package.json'
        exported = run_cli(binary, folder/'export.json', cli, {'operation':'export', 'trade_id':trade,
            'backup_key_path':str(key), 'package_path':str(package)})
        after = snapshot(cli['journal_path'], cli['checkpoint_path'])
        assert after['writer_epoch'] == copied['writer_epoch']+1
        assert after['trades'] == copied['trades'] and after['outbox'] == copied['outbox']
        assert snapshot(config['journal_path'], config['checkpoint_path']) == live
        assert package.stat().st_mode & 0o777 == 0o600
        entries.append({'age':age, 'party':index, 'key_byte':41+index, 'folder':str(folder),
            'package_path':str(package), 'backup_key_path':str(key), 'exported':exported,
            'private_package':json.loads(package.read_text()), 'package_sha256':hashlib.sha256(package.read_bytes()).hexdigest(),
            'copied_disk':copied, 'exported_disk':after, 'source_before':live, 'source_after':live})
    return entries


def exercise(root, packages, configs, trade, binary, agent, proxies):
    entries = []
    source_before = [snapshot(c['journal_path'], c['checkpoint_path']) for c in configs]
    for package in packages:
        index = package['party']; config = configs[index]
        folder = root/f"stale-import-{package['age']}-{index}"
        folder.mkdir(mode=0o700)
        key = folder/'wrong-backup.key'
        key.write_bytes(bytes([58])*32); key.chmod(0o600)
        base = {name:config[name] for name in ('config_version', 'journal_key_path', 'journal_path', 'checkpoint_path')}
        command = {'operation':'import', 'package_path':package['package_path'], 'backup_key_path':package['backup_key_path']}
        path = folder/'recovery.json'
        refusals = []
        for label, cli, request in [
            ('existing_source', base, command),
            ('wrong_backup_key', {**base, 'journal_path':str(folder/'wrong.sqlite'),
                                 'checkpoint_path':str(folder/'wrong-checkpoint.sqlite')},
             {**command, 'backup_key_path':str(key)})]:
            path.write_text(json.dumps({**cli, 'command':request})); path.chmod(0o600)
            result = subprocess.run([binary, '--config', str(path)], text=True, capture_output=True, timeout=45)
            assert result.returncode == 1 and result.stdout == ''
            stage = 'files_and_keys' if label == 'existing_source' else 'import_validation'
            assert result.stderr.strip() == f'local recovery rejected at stage={stage}; check private paths, signed terms, current chains and approval'
            assert [snapshot(c['journal_path'], c['checkpoint_path']) for c in configs] == source_before
            absent = label != 'wrong_backup_key' or not any(Path(cli[field]).exists() for field in ('journal_path', 'checkpoint_path'))
            assert absent
            refusals.append({'case':label, 'exit_code':1, 'source_unchanged':True, 'no_new_storage':absent, 'stage':stage})
        restored = {**base, 'journal_path':str(folder/'restored.sqlite'),
                    'checkpoint_path':str(folder/'restored-checkpoint.sqlite')}
        imported = run_cli(binary, path, restored, command)
        assert imported['recovery_only'] and imported['pending_count'] == 0 and imported['authorization_count'] == 0
        imported_disk = snapshot(restored['journal_path'], restored['checkpoint_path'])
        cfg = {name:config[name] for name in BASE_FIELDS}
        grants = {name:config[name] for name in MONEY_FIELDS if name in config}
        assert 'funding_dispatch_policy' in grants
        assert any(name in grants for name in ('first_redeem_preparation', 'second_redeem_preparation'))
        cfg.update(journal_path=restored['journal_path'], checkpoint_path=restored['checkpoint_path'], **grants)
        agent_path = folder/'agent.json'
        raw = json.dumps(cfg).encode(); agent_path.write_bytes(raw); agent_path.chmod(0o600)
        quotes = {name:p.quote_calls for name,p in proxies.items()}
        broadcasts = {name:p.broadcast_calls for name,p in proxies.items()}
        cycles = []; disks = []; processes = []
        for _ in range(2):
            process = subprocess.Popen([agent, '--config', str(agent_path), '--once'],
                                       text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                output, _ = process.communicate(timeout=90)
            finally:
                if process.poll() is None:
                    process.kill(); process.wait(timeout=15)
            if process.returncode:
                raise RuntimeError('isolated native recovery agent rejected')
            processes.append({'pid':process.pid, 'exit_code':process.returncode, 'reaped':True})
            cycle = json.loads(output)
            assert cycle['backend_errors'] == 0 and cycle['safety_paused_trades'] >= 1
            for field in ('relay_inbox', 'relay_outbox', 'order_negotiations', 'maker_inventory',
                          'maker_cancel_inventory', 'maker_unreleased_inventory', 'watch_reviews'):
                assert cycle[field] == []
            cycles.append(cycle); disks.append(snapshot(restored['journal_path'], restored['checkpoint_path']))
        assert agent_path.read_bytes() == raw
        assert quotes == {name:p.quote_calls for name,p in proxies.items()}
        assert broadcasts == {name:p.broadcast_calls for name,p in proxies.items()}
        assert [snapshot(c['journal_path'], c['checkpoint_path']) for c in configs] == source_before
        entries.append({'age':package['age'], 'party':index, 'key_byte':41+index,
            'refusals':refusals, 'imported':imported, 'imported_disk':imported_disk,
            'agent_config_fields':list(cfg), 'money_grants':grants, 'agent_config_unchanged':True,
            'cycles':cycles, 'observed_disks':disks, 'agent_processes':processes,
            'quotes':{name:p.quote_calls-quotes[name] for name,p in proxies.items()},
            'broadcasts':{name:p.broadcast_calls-broadcasts[name] for name,p in proxies.items()}})
    return {'packages':packages, 'imports':entries, 'source_before':source_before,
            'source_after':[snapshot(c['journal_path'], c['checkpoint_path']) for c in configs]}
