"""Exact current-chain receipt approval through the native agent on journal copies."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

from relay_transport import Relay


def exercise(root, request, config, candidate, contact, identity, agent, helper):
    folder = root / ('receipt-agent-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir()
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest()
              for k in ['journal_path', 'checkpoint_path']}
    local = json.loads(json.dumps(request))
    for field in source:
        destination = folder / Path(request[field]).name
        with sqlite3.connect(request[field]) as src, sqlite3.connect(destination) as dst:
            src.backup(dst)
        destination.chmod(0o600)
        local[field] = str(destination)
    fields = ['config_version', 'journal_key_path', 'base_asset_profile_path', 'quote_asset_profile_path',
              'base_dust_sat', 'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']
    native = {k: config[k] for k in fields}
    native.update({k: local[k] for k in source})
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]
    rows = []

    def snapshot():
        data = {**local, 'receipt_transport': {'identity_scalar': identity, 'relay_urls': []}}
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
                                text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def once(kind):
        path = folder / 'agent.json'
        path.write_text(json.dumps(native))
        result = subprocess.run([agent, '--config', str(path), '--once'],
                                text=True, capture_output=True, timeout=60)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        cycle = json.loads(result.stdout)
        packets = [relay.fetch_private(contact) for relay in relays]
        record = {'kind': kind, 'cycle': cycle, 'snapshot': snapshot(), 'decoded': packets,
                  'receipt_config': json.loads(json.dumps(native['relay_outbox'][0]))}
        rows.append(record)
        return record

    try:
        for relay in relays:
            relay.start()
        outbox = {'trade_id': request['trade_id'], 'identity_key_path': config['identity_key_path'],
                  'relay_urls': [relay.url for relay in relays]}
        native['relay_outbox'] = [outbox]
        disabled = once('default_disabled')
        assert disabled['cycle']['receipt_proposals'] == []
        assert not disabled['snapshot']['local_receipt_proposals']
        outbox['receipt_proposal'] = {'policy': request['policy']}
        readonly = once('review_only')
        review = readonly['cycle']['receipt_proposals'][0]
        assert review['status'] == 'candidate', review
        assert review['receipt_id'] == candidate['receipt_id']
        assert review['receipt_body'] == candidate['receipt_body']
        assert not readonly['snapshot']['local_receipt_proposals']
        outbox['receipt_proposal']['approve'] = {'receipt_id': 'ab'*32, 'lifetime_seconds': 3600}
        wrong = once('wrong_approval')
        assert wrong['cycle']['receipt_proposals'][0]['status'] == 'approval_mismatch'
        assert not wrong['snapshot']['local_receipt_proposals']
        outbox['receipt_proposal']['approve']['receipt_id'] = candidate['receipt_id']
        outbox['send_receipt_proposals'] = True
        made = once('created_not_sent')
        created = made['cycle']['receipt_proposals'][0]
        assert created['status'] == 'prepared', created
        event = created['event']
        assert event['payload']['receipt_id'] == candidate['receipt_id']
        assert event['payload']['receipt_body'] == candidate['receipt_body']
        assert made['snapshot']['latest_proposal_unacked'] is True
        assert len(made['snapshot']['local_receipt_proposals']) == 1
        assert all(not messages for row in rows for messages in row['decoded'])
        assert all(item['status'].get('message_type') != 'RECEIPT_PROPOSE'
                   for item in made['cycle']['relay_outbox'])
        del outbox['receipt_proposal']['approve']
        outbox['send_receipt_proposals'] = False
        revoked = once('creation_revoked')
        assert revoked['cycle']['receipt_proposals'][0]['status'] == 'candidate'
        outbox['receipt_proposal']['approve'] = {'receipt_id': candidate['receipt_id'], 'lifetime_seconds': 600}
        cached = once('cached_not_renewed')
        assert cached['cycle']['receipt_proposals'][0]['status'] == 'already_prepared'
        assert cached['cycle']['receipt_proposals'][0]['event'] == event
        del outbox['receipt_proposal']['approve']
        outbox['send_receipt_proposals'] = True
        sent = once('send_only')
        status = next(item['status'] for item in sent['cycle']['relay_outbox']
                      if item['status'].get('message_type') == 'RECEIPT_PROPOSE')
        assert status['status'] == 'transport_accepted' and status['accepted_relays'] == 2
        assert sent['cycle']['receipt_proposals'][0]['status'] == 'candidate'
        assert sent['snapshot']['latest_proposal_unacked'] is False
        assert [len(messages) for messages in sent['decoded']] == [1, 1]
        assert all(message['inner'] == event for messages in sent['decoded'] for message in messages)
        outbox['send_receipt_proposals'] = False
        restarted = once('restart_revoked')
        for row in rows[4:]:
            assert row['snapshot']['local_receipt_proposals'] == made['snapshot']['local_receipt_proposals']
        assert restarted['decoded'] == sent['decoded']
        assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() == source[k] for k in source)
        return {'cases': rows, 'source_unchanged': True}
    finally:
        for relay in reversed(relays):
            relay.stop()
