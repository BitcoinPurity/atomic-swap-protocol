"""Independent public-signature grants through real native agent processes."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay


def exercise(root, request, peer, config, candidate, contact, identity, agent, helper):
    folder = root / ('public-receipt-agent-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir()
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest()
              for k in ['journal_path', 'checkpoint_path']}
    local = json.loads(json.dumps(request))
    for field in source:
        target = folder / Path(request[field]).name
        with sqlite3.connect(request[field]) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        target.chmod(0o600)
        local[field] = str(target)
    fields = ['config_version', 'journal_key_path', 'base_asset_profile_path', 'quote_asset_profile_path',
              'base_dust_sat', 'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']
    native = {k: config[k] for k in fields}
    native.update({k: local[k] for k in source})
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]
    proxies, rows = [], []

    def snapshot(seed=False):
        data = {**local, 'receipt_transport': {'identity_scalar': identity, 'relay_urls': []}}
        if seed:
            data['peer_proposal'] = peer
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
                                text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def once(kind):
        before = snapshot()
        path = folder / 'agent.json'
        path.write_text(json.dumps(native))
        result = subprocess.run([agent, '--config', str(path), '--once'],
                                text=True, capture_output=True, timeout=60)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        row = {'kind':kind, 'cycle':json.loads(result.stdout), 'before':before, 'snapshot':snapshot(),
               'receipt_config':json.loads(json.dumps(native['relay_outbox'][0])),
               'publications':[r for proxy in proxies for r in proxy.records() if r.get('event')=='publish']}
        rows.append(row)
        return row

    try:
        for i, relay in enumerate(relays):
            relay.start()
            proxy_folder = folder / f'proxy-{i}'
            proxy_folder.mkdir()
            proxies.append(RelayFaultProxy(relay.url, 'forward', proxy_folder))
        native['relay_outbox'] = [{'trade_id':request['trade_id'], 'identity_key_path':config['identity_key_path'],
                                  'relay_urls':[p.url for p in proxies]}]
        seeded = snapshot(True)
        assert seeded['peer_receipt_proposals'][-1]['event'] == peer
        outbox = native['relay_outbox'][0]
        disabled = once('default_disabled')
        assert disabled['cycle']['public_receipts'] == []
        outbox['receipt_proposal'] = {'policy':request['policy'],
            'approve':{'receipt_id':candidate['receipt_id'],'lifetime_seconds':3600}}
        private = once('private_grant_only')
        assert private['cycle']['public_receipts'] == []
        assert not private['snapshot']['local_public_receipts']
        del outbox['receipt_proposal']
        outbox['public_receipt'] = {'policy':request['policy']}
        review = once('review_only')
        assert review['cycle']['public_receipts'][0]['status'] == 'candidate'
        outbox['public_receipt']['approve'] = {'receipt_id':'ab'*32,'lifetime_seconds':3600}
        wrong = once('wrong_approval')
        assert wrong['cycle']['public_receipts'][0]['status'] == 'approval_mismatch'
        outbox['public_receipt']['approve']['receipt_id'] = candidate['receipt_id']
        made = once('created_not_sent')
        created = made['cycle']['public_receipts'][0]
        assert created['status'] == 'prepared', created
        event = created['event']
        assert event['payload']['receipt_body'] == candidate['receipt_body']
        assert len(made['snapshot']['local_public_receipts']) == 1
        assert made['before']['outbox_after'] == made['snapshot']['outbox_after']
        del outbox['public_receipt']['approve']
        revoked = once('creation_revoked')
        assert revoked['cycle']['public_receipts'][0]['status'] == 'candidate'
        outbox['public_receipt']['approve'] = {'receipt_id':candidate['receipt_id'],'lifetime_seconds':600}
        cached = once('cached_not_renewed')
        assert cached['cycle']['public_receipts'][0]['status'] == 'already_prepared'
        assert cached['cycle']['public_receipts'][0]['event'] == event
        del outbox['public_receipt']
        restarted = once('restart_disabled')
        assert restarted['cycle']['public_receipts'] == []
        assert all(not row['publications'] for row in rows)
        outbox['send_receipt_proposals'] = True
        private_sent = once('private_send_only')
        assert private_sent['cycle']['public_receipts'] == []
        private_sent['decoded'] = [relay.fetch_private(contact) for relay in relays]
        assert all(len(messages)==1 for messages in private_sent['decoded'])
        assert all(message['inner']['message_type']=='RECEIPT_PROPOSE' for messages in private_sent['decoded'] for message in messages)
        assert len(private_sent['publications']) == 2
        assert all(r['outer']['message_type'] == 'PRIVATE' for r in private_sent['publications'])
        for row in rows[:4]:
            assert not row['snapshot']['local_public_receipts']
        for row in rows[4:]:
            assert row['snapshot']['local_public_receipts'] == made['snapshot']['local_public_receipts']
        assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest()==digest for k,digest in source.items())
        return {'cases':rows,'source_unchanged':True}
    finally:
        for proxy in reversed(proxies):
            proxy.close()
        for relay in reversed(relays):
            relay.stop()
