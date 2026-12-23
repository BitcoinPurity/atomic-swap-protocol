"""Independent native queue/send grants over actual loopback public relays."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay


def exercise(root, request, peer, config, candidate, identity, agent, helper):
    folder = root / ('public-publication-agent-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir()
    fields = ['journal_path', 'checkpoint_path']
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() for k in fields}
    local = json.loads(json.dumps(request))
    for field in fields:
        target = folder / Path(request[field]).name
        with sqlite3.connect(request[field]) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        target.chmod(0o600)
        local[field] = str(target)
    native = {k: config[k] for k in ['config_version', 'journal_key_path',
        'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat',
        'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
    native.update({k: local[k] for k in fields})
    rows, proxies = [], []
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]

    def snapshot(seed=False):
        data = dict(local)
        if seed:
            data.update({'peer_proposal': peer, 'public_receipt': {
                'identity_scalar': identity, 'lifetime_seconds': 3600,
                'approve': True, 'expected_receipt_id': candidate['receipt_id']}})
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
            text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def once(kind):
        before = snapshot()
        path = folder / 'agent.json'
        path.write_text(json.dumps(native))
        path.chmod(0o600)
        result = subprocess.run([agent, '--config', str(path), '--once'],
            text=True, capture_output=True, timeout=60)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        row = {'kind': kind, 'cycle': json.loads(result.stdout), 'before': before,
            'snapshot': snapshot(), 'receipt_config': json.loads(json.dumps(native['relay_outbox'][0])),
            'publications': [r for proxy in proxies for r in proxy.records() if r.get('event') == 'publish']}
        rows.append(row)
        return row

    try:
        for relay in relays:
            relay.start()
        for i, relay in enumerate(relays):
            directory = folder / f'reject-{i}'
            directory.mkdir()
            proxies.append(RelayFaultProxy(relay.url, 'reject', directory))
        seeded = snapshot(True)
        event = seeded['receipt']['public_event']
        outbox = {'trade_id': request['trade_id'], 'relay_urls': [p.url for p in proxies],
            'identity_key_path': config['identity_key_path']}
        native['relay_outbox'] = [outbox]
        once('default_disabled')
        outbox['receipt_proposal'] = {'policy': local['policy']}
        outbox['send_receipt_proposals'] = True
        once('private_grant_only')
        del outbox['receipt_proposal']
        outbox['send_receipt_proposals'] = False
        outbox['public_receipt'] = {'policy': local['policy'], 'approve': {
            'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 600}}
        once('signature_grant_only')
        del outbox['public_receipt']
        publication = {'policy': local['policy']}
        outbox['public_receipt_publication'] = publication
        once('review_only')
        publication['send'] = True
        once('send_without_queue')
        publication['approve'] = {'event_id': 'ab' * 32}
        once('wrong_approval')
        publication['approve'] = {'event_id': event['event_id']}
        queued = once('queue_and_send_same_cycle')
        report = queued['cycle']['public_receipt_publications'][0]
        assert report['status'] == 'queued' and report['transport']['status'] == 'no_pending', report
        assert queued['snapshot']['latest_public_receipt_unacked'] is True
        publication.pop('approve')
        publication['send'] = False
        once('queue_revoked')
        del outbox['public_receipt_publication']
        once('restart_disabled')
        outbox['public_receipt_publication'] = publication
        publication.update({'approve': {'event_id': 'ab' * 32}, 'send': True})
        once('pending_wrong_approval')
        assert all(not any(p['outer']['message_type'] == 'TRADE_RECEIPT' for p in row['publications']) for row in rows)
        assert len(rows[1]['publications']) == 2
        assert all(p['outer']['message_type'] == 'PRIVATE' for p in rows[1]['publications'])
        del publication['approve']
        rejected = once('exact_rejected_retry')
        assert rejected['cycle']['public_receipt_publications'][0]['transport'] == {
            'status': 'retryable', 'attempts': 2, 'accepted_relays': 0}
        assert rejected['snapshot']['latest_public_receipt_unacked'] is True
        assert all(not relay.fetch_public_receipts() for relay in relays)
        for proxy in proxies:
            proxy.close()
        for i, relay in enumerate(relays):
            directory = folder / f'accept-{i}'
            directory.mkdir()
            proxies.append(RelayFaultProxy(relay.url, 'forward', directory))
        outbox['relay_urls'] = [p.url for p in proxies[-2:]]
        accepted = once('exact_accepted_retry')
        assert accepted['cycle']['public_receipt_publications'][0]['transport'] == {
            'status': 'transport_accepted', 'attempts': 2, 'accepted_relays': 2}
        assert accepted['snapshot']['latest_public_receipt_unacked'] is False
        publication['approve'] = {'event_id': event['event_id']}
        reused = once('acknowledged_not_reactivated')
        report = reused['cycle']['public_receipt_publications'][0]
        assert report['status'] == 'already_authorized' and report['transport']['status'] == 'no_pending'
        del outbox['public_receipt_publication']
        once('restart_revoked')
        for row in rows:
            assert row['snapshot']['local_public_receipts'] == seeded['local_public_receipts']
            assert row['before']['non_public_outbox_after'] == row['snapshot']['non_public_outbox_after']
            assert all(p['outer']['message_type'] in ['PRIVATE', 'TRADE_RECEIPT'] for p in row['publications'])
            assert all(p['outer'] == event for p in row['publications'] if p['outer']['message_type'] == 'TRADE_RECEIPT')
        stored = [relay.fetch_public_receipts() for relay in relays]
        assert stored == [[event], [event]]
        assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() == h for k, h in source.items())
        denied = []
        for kind, patch in [('uppercase_approval', {'approve': {'event_id': 'AB' * 32}}),
                            ('non_boolean_send', {'send': 'true'}),
                            ('unknown_approval_field', {'approve': {'event_id': event['event_id'], 'lifetime_seconds': 60}}),
                            ('invalid_policy', {'policy': {**local['policy'], 'settlement': {
                                **local['policy']['settlement'], 'first': {
                                    **local['policy']['settlement']['first'], 'min_confirmations': 0}}}})]:
            bad = json.loads(json.dumps(native))
            bad['relay_outbox'][0]['public_receipt_publication'] = {'policy': local['policy'], **patch}
            path = folder / (kind + '.json')
            path.write_text(json.dumps(bad))
            path.chmod(0o600)
            before = {k: hashlib.sha256(Path(local[k]).read_bytes()).hexdigest() for k in fields}
            result = subprocess.run([agent, '--config', str(path), '--once'],
                text=True, capture_output=True, timeout=60)
            after = {k: hashlib.sha256(Path(local[k]).read_bytes()).hexdigest() for k in fields}
            assert result.returncode == 1 and not result.stdout and before == after
            (folder / (kind + '.stderr')).write_text(result.stderr)
            denied.append({'kind': kind, 'configuration': bad['relay_outbox'][0],
                'exit_code': result.returncode, 'hashes_before': before, 'hashes_after': after,
                'stdout_empty': not result.stdout})
        return {'cases': rows, 'seeded': seeded, 'event': event, 'stored': stored,
                'configuration_rejections': denied, 'source_unchanged': True}
    finally:
        for proxy in reversed(proxies):
            proxy.close()
        for relay in reversed(relays):
            relay.stop()
