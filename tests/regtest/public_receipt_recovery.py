"""Actual funds authorization never reconstructs public receipt permissions."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from checkpoint_matrix import snapshot as disk_snapshot
from native_control_dispatch import RelayFaultProxy
from recovery_cli_transport import run_cli
from relay_transport import Relay


def exercise(root, request, peer, config, candidate, scalars, role, agent, helper, recovery_cli, rpc_proxies):
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest()
              for k in ['journal_path', 'checkpoint_path']}
    branches = []
    for historical in [False, True]:
        folder = root / ('receipt-recovery-' + request['trade_id'] + '-' + str(scalars[0]) + '-' + str(historical))
        folder.mkdir(mode=0o700)
        local = json.loads(json.dumps(request))
        for field in ['journal_path', 'checkpoint_path']:
            target = folder / Path(request[field]).name
            with sqlite3.connect(f'file:{request[field]}?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
                src.backup(dst)
            target.chmod(0o600); local[field] = str(target)
        native = {k: config[k] for k in ['config_version', 'journal_key_path',
            'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat',
            'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
        native.update({k: local[k] for k in ['journal_path', 'checkpoint_path']})
        rows, proxies = [], []
        relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]

        def counts():
            return {k: {'broadcasts': p.broadcast_calls, 'quotes': p.quote_calls} for k, p in rpc_proxies.items()}

        def snapshot(seed=False):
            data = dict(local)
            if seed:
                data['peer_proposal'] = peer
                if historical:
                    data['public_receipt'] = {'identity_scalar': scalars[0], 'lifetime_seconds': 3600,
                        'approve': True, 'expected_receipt_id': candidate['receipt_id']}
            result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
                text=True, capture_output=True, timeout=180)
            assert result.returncode == 0, result.stderr
            return json.loads(result.stdout)

        def disk():
            return disk_snapshot(local['journal_path'], local['checkpoint_path'])

        def once(kind):
            start = int(time.time()); before = snapshot(); before_disk = disk()
            path = folder / 'agent.json'
            path.write_text(json.dumps(native)); path.chmod(0o600)
            result = subprocess.run([agent, '--config', str(path), '--once'], text=True, capture_output=True, timeout=60)
            (folder / (kind + '.stderr')).write_text(result.stderr)
            assert result.returncode == 0, result.stderr
            row = {'kind': kind, 'before': before, 'snapshot': snapshot(),
                'before_disk': before_disk, 'disk': disk(), 'cycle': json.loads(result.stdout),
                'receipt_config': json.loads(json.dumps(native['relay_outbox'][0])),
                'publications': [r for p in proxies for r in p.records() if r.get('event') == 'publish'],
                'window_utc': [start, int(time.time())]}
            rows.append(row)
            return row

        try:
            for i, relay in enumerate(relays):
                relay.start(); directory = folder / f'proxy-{i}'; directory.mkdir()
                proxies.append(RelayFaultProxy(relay.url, 'forward', directory))
            initial_counts = counts()
            seeded = snapshot(True)
            outbox = {'trade_id': request['trade_id'], 'relay_urls': [p.url for p in proxies],
                'identity_key_path': config['identity_key_path']}
            native['relay_outbox'] = [outbox]
            old_event = seeded['receipt'].get('public_event') if historical else None
            if historical:
                outbox['public_receipt_publication'] = {'policy': local['policy'],
                    'approve': {'event_id': old_event['event_id']}, 'send': False}
                assert once('historical_queue')['cycle']['public_receipt_publications'][0]['status'] == 'queued'
                del outbox['public_receipt_publication']
            before_export = disk()
            backup = folder / 'backup.key'; backup.write_bytes(bytes([59]) * 32); backup.chmod(0o600)
            command_path = folder / 'recovery.json'; command_path.touch(mode=0o600)
            base = {k: native[k] for k in ['config_version', 'journal_key_path', 'journal_path', 'checkpoint_path']}
            package = folder / 'package.json'
            exported = run_cli(recovery_cli, command_path, base, {'operation': 'export',
                'trade_id': request['trade_id'], 'package_path': str(package), 'backup_key_path': str(backup)})
            after_export = disk()
            restored = {**base, 'journal_path': str(folder / 'restored.sqlite'),
                'checkpoint_path': str(folder / 'restored-checkpoint.sqlite')}
            imported = run_cli(recovery_cli, command_path, restored, {'operation': 'import',
                'package_path': str(package), 'backup_key_path': str(backup)})
            assert imported['recovery_only'] and imported['pending_count'] == 0
            local.update({k: restored[k] for k in ['journal_path', 'checkpoint_path']})
            native.update({k: local[k] for k in ['journal_path', 'checkpoint_path']})
            once('isolated')
            command = {'operation': 'authorize', 'trade_id': request['trade_id'], 'role': role,
                'chains': {k: config[k] for k in ['base_asset_profile_path', 'quote_asset_profile_path', 'purity', 'bitcoin']}}
            command['chains']['max_blocks'] = 128
            for name, scalar in zip(['identity', 'first', 'second'], scalars):
                key = folder / (name + '.key'); key.write_bytes(scalar.to_bytes(32, 'big')); key.chmod(0o600)
                command[name + '_key_path'] = str(key)
            denied = run_cli(recovery_cli, command_path, restored, command, 'deny')
            assert denied['exit_code'] == 0 and denied['result']['recovery_only']
            denied_disk = disk()
            reviewed_disk = {}
            authorized = run_cli(recovery_cli, command_path, restored, command, 'approve',
                during=lambda: reviewed_disk.update(disk()))
            assert authorized['exit_code'] == 0 and authorized['result']['status'] == 'authorized'
            authorized_disk = disk()
            once('funds_only')
            publication = {'policy': local['policy'], 'send': True}
            outbox['public_receipt_publication'] = publication
            once('send_without_public_queue')
            del outbox['public_receipt_publication']
            if historical:
                outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
                    'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 600}}
                outbox['public_receipt_publication'] = {**publication, 'approve': {'event_id': old_event['event_id']}}
                once('old_config_does_not_reactivate')
                del outbox['public_receipt']; del outbox['public_receipt_publication']
                once('restart_disabled')
                event = old_event
                assert all(not row['publications'] for row in rows)
            else:
                outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
                    'receipt_id': 'ab' * 32, 'lifetime_seconds': 3600}}
                once('wrong_privacy_body')
                outbox['public_receipt']['approve']['receipt_id'] = candidate['receipt_id']
                signed = once('fresh_privacy_consent')
                event = signed['cycle']['public_receipts'][0]['event']
                del outbox['public_receipt']
                outbox['public_receipt_publication'] = {**publication, 'approve': {'event_id': 'ab' * 32}}
                once('wrong_publication_event')
                outbox['public_receipt_publication'] = {'policy': local['policy'],
                    'approve': {'event_id': event['event_id']}, 'send': False}
                once('exact_queue_without_send')
                del outbox['public_receipt_publication']; once('revoked_before_send')
                outbox['public_receipt_publication'] = {'policy': local['policy'], 'send': True}
                sent = once('explicit_send')
                assert sent['cycle']['public_receipt_publications'][0]['transport']['status'] == 'transport_accepted'
                once('acknowledged_restart')
                outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
                    'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 600}}
                once('cached_signature_no_renewal')
                del outbox['public_receipt']; del outbox['public_receipt_publication']
                once('restart_disabled')
            assert counts() == initial_counts
            assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() == digest for k, digest in source.items())
            branches.append({'historical': historical, 'source_unchanged': True, 'seeded': seeded,
                'event': event, 'exported': exported, 'imported': imported, 'denied': denied,
                'authorized': authorized, 'before_export': before_export, 'after_export': after_export,
                'denied_disk': denied_disk, 'reviewed_disk': reviewed_disk, 'authorized_disk': authorized_disk, 'cases': rows,
                'stored': [relay.fetch_public_receipts() for relay in relays],
                'runtime_calls_before': initial_counts, 'runtime_calls_after': counts()})
        finally:
            for proxy in reversed(proxies): proxy.close()
            for relay in reversed(relays): relay.stop()
    return {'branches': branches}
