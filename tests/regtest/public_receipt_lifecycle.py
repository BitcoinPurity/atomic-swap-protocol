"""Real UTC expiry and recovery isolation of native public receipt permissions."""
import hashlib
import json
import sqlite3
import subprocess
import time
from pathlib import Path

from native_control_dispatch import RelayFaultProxy
from recovery_cli_transport import run_cli
from relay_transport import Relay


def exercise(root, request, peer, config, candidate, identity, agent, helper, recovery_cli):
    folder = root / ('public-receipt-lifecycle-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir(mode=0o700)
    fields = ['journal_path', 'checkpoint_path']
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() for k in fields}
    local = json.loads(json.dumps(request))
    for field in fields:
        target = folder / Path(request[field]).name
        with sqlite3.connect(f'file:{request[field]}?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        target.chmod(0o600)
        local[field] = str(target)
    native = {k: config[k] for k in ['config_version', 'journal_key_path',
        'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat',
        'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
    native.update({k: local[k] for k in fields})
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]
    proxies, rows = [], []

    def snapshot(seed=False):
        data = dict(local)
        if seed:
            data.update(peer_proposal=peer, public_receipt={'identity_scalar': identity,
                'lifetime_seconds': 60, 'approve': True, 'expected_receipt_id': candidate['receipt_id']})
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
            text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def once(kind):
        start = int(time.time())
        before = snapshot()
        path = folder / 'agent.json'
        path.write_text(json.dumps(native)); path.chmod(0o600)
        result = subprocess.run([agent, '--config', str(path), '--once'],
            text=True, capture_output=True, timeout=60)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        row = {'kind': kind, 'window_utc': [start, int(time.time())],
            'before': before, 'snapshot': snapshot(), 'cycle': json.loads(result.stdout),
            'publications': [r for proxy in proxies for r in proxy.records() if r.get('event') == 'publish']}
        row['window_utc'][1] = int(time.time())
        rows.append(row)
        return row

    try:
        for i, relay in enumerate(relays):
            relay.start()
            directory = folder / f'proxy-{i}'
            directory.mkdir()
            proxies.append(RelayFaultProxy(relay.url, 'forward', directory))
        seeded = snapshot(True)
        event = seeded['receipt']['public_event']
        assert int(event['expires_at']) - int(event['created_at']) == 60
        outbox = {'trade_id': request['trade_id'], 'relay_urls': [p.url for p in proxies],
            'identity_key_path': config['identity_key_path']}
        native['relay_outbox'] = [outbox]
        outbox['public_receipt_publication'] = {'policy': local['policy'],
            'approve': {'event_id': event['event_id']}, 'send': False}
        queued = once('queued')
        assert queued['cycle']['public_receipt_publications'][0]['status'] == 'queued'
        del outbox['public_receipt_publication']
        once('revoked')
        backup = folder / 'backup.key'
        backup.write_bytes(bytes([59]) * 32); backup.chmod(0o600)
        command_path = folder / 'recovery-config.json'
        command_path.touch(mode=0o600)
        base = {k: native[k] for k in ['config_version', 'journal_key_path', *fields]}
        package = folder / 'package.json'
        run_cli(recovery_cli, command_path, base, {'operation': 'export', 'trade_id': request['trade_id'],
            'package_path': str(package), 'backup_key_path': str(backup)})
        exported_at = int(time.time())
        assert exported_at < int(event['expires_at'])
        imported_paths = {'journal_path': str(folder / 'imported.sqlite'),
                          'checkpoint_path': str(folder / 'imported-checkpoint.sqlite')}
        imported = run_cli(recovery_cli, command_path, {**base, **imported_paths},
            {'operation': 'import', 'package_path': str(package), 'backup_key_path': str(backup)})
        assert imported['recovery_only'] and imported['pending_count'] == 0
        original_paths = {k: local[k] for k in fields}
        local.update(imported_paths); native.update(imported_paths)
        once('recovery_default')
        outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
            'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 3600}}
        outbox['public_receipt_publication'] = {'policy': local['policy'],
            'approve': {'event_id': event['event_id']}, 'send': True}
        once('recovery_old_grants')
        del outbox['public_receipt']; del outbox['public_receipt_publication']
        once('recovery_restart')
        assert all(row['window_utc'][1] < int(event['expires_at']) for row in rows)
        local.update(original_paths); native.update(original_paths)
        while int(time.time()) <= int(event['expires_at']):
            time.sleep(0.2)
        outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
            'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 3600}}
        once('expired_cached')
        del outbox['public_receipt']
        outbox['public_receipt_publication'] = {'policy': local['policy'], 'send': True}
        once('expired_send')
        outbox['public_receipt_publication']['approve'] = {'event_id': event['event_id']}
        once('expired_requeue')
        del outbox['public_receipt_publication']
        once('expired_revoked')
        assert all(not row['publications'] for row in rows)
        assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() == digest
                   for k, digest in source.items())
        return {'cases': rows, 'source_unchanged': True, 'seeded': seeded, 'event': event,
            'imported': imported, 'exported_before_expiry_utc': exported_at,
            'stored': [relay.fetch_public_receipts() for relay in relays]}
    finally:
        for proxy in reversed(proxies):
            proxy.close()
        for relay in reversed(relays):
            relay.stop()
