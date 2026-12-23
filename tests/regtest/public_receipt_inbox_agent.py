"""Native public intake and fresh pair review on two settled independent journals."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

from relay_transport import Relay


def exercise(root, requests, peer_proposals, configs, candidates, identities, agent, helper):
    folder = root / ('public-inbox-' + requests[0]['trade_id'])
    folder.mkdir()
    fields = ['journal_path', 'checkpoint_path']
    sources = [{k: hashlib.sha256(Path(r[k]).read_bytes()).hexdigest() for k in fields}
               for r in requests]
    local, native, seeded = [], [], []
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]
    rows = []

    def snapshot(party, seed=False):
        request = dict(local[party])
        if seed:
            request.update({'peer_proposal': peer_proposals[party], 'public_receipt': {
                'identity_scalar': identities[party], 'lifetime_seconds': 3600,
                'approve': True, 'expected_receipt_id': candidates[party]['receipt_id']}})
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(request),
            text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def once(kind, party):
        before = snapshot(party)
        config = folder / f'agent-{party}.json'
        config.write_text(json.dumps(native[party]))
        config.chmod(0o600)
        result = subprocess.run([agent, '--config', str(config), '--once'],
            text=True, capture_output=True, timeout=60)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        row = {'kind': kind, 'party': party, 'cycle': json.loads(result.stdout),
               'before': before, 'snapshot': snapshot(party),
               'configuration': json.loads(json.dumps(native[party])),
               'stored': [r.fetch_public_receipts() for r in relays]}
        rows.append(row)
        return row

    try:
        for party, request in enumerate(requests):
            copied = json.loads(json.dumps(request))
            for field in fields:
                path = folder / (str(party) + '-' + Path(request[field]).name)
                with sqlite3.connect(request[field]) as src, sqlite3.connect(path) as dst:
                    src.backup(dst)
                path.chmod(0o600)
                copied[field] = str(path)
            local.append(copied)
            config = {k: configs[party][k] for k in ['config_version', 'journal_key_path',
                'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat',
                'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
            config.update({k: copied[k] for k in fields})
            native.append(config)
            seeded.append(snapshot(party, True))
        events = [s['receipt']['public_event'] for s in seeded]
        assert events[0]['payload'] == events[1]['payload']
        for relay in relays:
            relay.start()
        urls = [r.url for r in relays]
        for party in range(2):
            once('default_disabled_' + str(party), party)
            native[party]['relay_outbox'] = [{'trade_id': requests[party]['trade_id'],
                'relay_urls': urls, 'identity_key_path': configs[party]['identity_key_path'],
                'public_receipt_publication': {'policy': local[party]['policy'],
                    'approve': {'event_id': events[party]['event_id']}, 'send': True}}]
            once('queue_' + str(party), party)
            if party == 0:
                once('publish_0', party)
        for party in range(2):
            native[party].pop('relay_outbox')
            native[party]['public_receipt_inbox'] = [{'trade_id': requests[party]['trade_id'],
                'relay_urls': urls, 'max_events': 8, 'policy': local[party]['policy']}]
        assert once('await_peer_0', 0)['cycle']['public_receipt_inbox'][0]['status'] == 'waiting_for_signatures'
        first = once('receive_pair_1', 1)
        assert first['cycle']['public_receipt_inbox'][0]['status'] == 'verified_pair'
        assert len(first['snapshot']['peer_public_receipts']) == 1
        assert first['snapshot']['latest_public_receipt_unacked'] is True
        native[1]['relay_outbox'] = [{'trade_id': requests[1]['trade_id'], 'relay_urls': urls,
            'identity_key_path': configs[1]['identity_key_path'],
            'public_receipt_publication': {'policy': local[1]['policy'], 'send': True}}]
        once('publish_1', 1)
        native[1].pop('relay_outbox')
        assert once('receive_pair_0', 0)['cycle']['public_receipt_inbox'][0]['status'] == 'verified_pair'
        for party in range(2):
            once('restart_pair_' + str(party), party)
            # A matching, authentic claim is still insufficient under a stricter
            # local chain risk policy. No signature or publication grants exist.
            native[party]['public_receipt_inbox'][0]['policy'] = json.loads(json.dumps(local[party]['policy']))
            native[party]['public_receipt_inbox'][0]['policy']['settlement']['first']['min_confirmations'] = 10000
            denied = once('risk_rejected_' + str(party), party)
            assert denied['cycle']['public_receipt_inbox'][0]['status'] == 'review_rejected'
            native[party]['public_receipt_inbox'][0]['policy'] = local[party]['policy']
            once('risk_restored_' + str(party), party)
            native[party].pop('public_receipt_inbox')
            disabled = once('revoked_' + str(party), party)
            assert disabled['cycle']['public_receipt_inbox'] == []
        for row in rows:
            party = row['party']
            assert row['snapshot']['local_public_receipts'] == seeded[party]['local_public_receipts']
            assert row['before']['non_public_outbox_after'] == row['snapshot']['non_public_outbox_after']
            assert row['cycle']['public_receipts'] == []
            assert row['cycle']['receipt_proposals'] == []
        assert all(hashlib.sha256(Path(r[k]).read_bytes()).hexdigest() == sources[i][k]
                   for i, r in enumerate(requests) for k in fields)
        return {'cases': rows, 'events': events, 'seeded': seeded, 'source_unchanged': True}
    finally:
        for relay in reversed(relays):
            relay.stop()
