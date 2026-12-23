"""Actual loopback multi-page intake with independent receiver journal copies."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from checkpoint_matrix import snapshot


def exercise(root, party, creator, kind, delivery, relays, helper, negotiator, proposal_path, storage_id=None):
    _, config, _ = party
    order = json.loads(Path(config['order_path']).read_text())
    folder = root/f'pagination-{kind}'
    folder.mkdir()
    byte = Path(config['journal_key_path']).read_bytes()[0]
    assert byte in [41, 42] and Path(config['journal_key_path']).read_bytes() == bytes([byte])*32
    paths = {name: str(folder/Path(config[name]).name) for name in ['journal_path', 'checkpoint_path']}
    for name, path in paths.items():
        with sqlite3.connect(config[name]) as source, sqlite3.connect(path) as target:
            source.backup(target)
    if kind == 'TAKE':
        h = hashlib.sha256(b'Purity/LocalOrderInbox/v1').digest()
        body = json.dumps({'order_id':order['event_id']}, sort_keys=True, separators=(',', ':')).encode()
        storage_id = hashlib.sha256(h+h+body).hexdigest()
        contact = order['payload']['contact']
    else:
        assert storage_id
    packet = {**paths, 'order_path':config['order_path'], 'message_type':kind, 'storage_id':storage_id,
              'operation':f'poll_{kind.lower()}', 'receive_mode':True, 'public_fixture_journal_key_byte':byte,
              'take_id':delivery['inner']['event_id'] if kind == 'TAKE' else delivery['inner']['payload']['take_id']}
    if kind == 'ACCEPT':
        packet['intent_id'] = '11'*32
        # The contact comes from the same native TAKE stored by this local intent.
        query = folder/'inspect.json'
        query.write_text(json.dumps({**config, **paths, 'command':{'operation':'inspect','storage_id':storage_id}}))
        result = subprocess.run([negotiator,'--config',str(query)], capture_output=True,text=True,timeout=40,check=True)
        contact = json.loads(result.stdout)['take']['payload']['contact']
    commands = []
    if kind == 'TAKE':
        c = folder/'creator';c.mkdir()
        creation_config = dict(creator[1])
        for name in ['journal_path','checkpoint_path']:
            creation_config[name] = str(c/Path(creation_config[name]).name)
            with sqlite3.connect(creator[1][name]) as source,sqlite3.connect(creation_config[name]) as target:
                source.backup(target)
        def make_take(n):
            operation = {'operation':'take','intent_id':f'{n:02x}'*32,'proposal_path':str(proposal_path),'lifetime_seconds':300}
            path = c/'native.json';path.write_text(json.dumps({**creation_config,'command':operation}))
            result = subprocess.run([negotiator,'--config',str(path)],capture_output=True,text=True,timeout=40,check=True)
            event = json.loads(result.stdout)['event'];commands.append({'command':operation,'event':event})
            return event
    messages = [delivery]
    steps = []
    cursors = {}
    def poll(label, relay):
        before = snapshot(paths['journal_path'], paths['checkpoint_path'])
        page = relay.fetch_private(contact,include_cursors=True,after_cursor=cursors.get(relay.url),limit=1)
        start = int(time.time())
        result = subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps({**packet,'relay_url':relay.url}),
                                text=True,capture_output=True,timeout=90,check=True)
        end = int(time.time());assert start <= end < int(order['expires_at'])
        output = json.loads(result.stdout)
        expected = {'received':len(page['messages']), 'rejected':0, 'cursor_reset':page['cursor_reset']}
        for field, value in expected.items():assert output['poll_report'][field] == value
        cursors[relay.url] = page['messages'][-1]['cursor'] if len(page['messages']) == 1 else page['boundary_cursor']
        steps.append({'label':label,'relay_url':relay.url,'wire_page':page,'output':output,'native_window_utc':[start,end],
                      'before_disk':before,'after_disk':snapshot(paths['journal_path'],paths['checkpoint_path'])})
    a, b = relays
    try:
        second = make_take(0x22) if kind == 'TAKE' else delivery['inner']
        messages.append({'outer':a.publish(second,contact), 'inner':second})
        messages.append({'outer':a.publish(delivery['inner'],contact), 'inner':delivery['inner']})
        poll('A:first',a)
        late = make_take(0x33) if kind == 'TAKE' else delivery['inner']
        messages.append({'outer':a.publish(late,contact),'inner':late})
        for label in ['A:second','A:duplicate','A:boundary','A:late','A:late-boundary']:poll(label,a)
        poll('B:first',b);poll('B:boundary',b)
        for item in [messages[1],messages[3]]:b.publish(outer=item['outer'])
        for label in ['B:second','B:late','B:final-boundary']:poll(label,b)
        a.stop();a.start()
        for item in [messages[0],messages[1],messages[3]]:a.publish(outer=item['outer'])
        for label in ['A:restart-first','A:restart-second','A:restart-late','A:restart-boundary']:poll(label,a)
        b.stop()
        before = snapshot(paths['journal_path'],paths['checkpoint_path']);start=int(time.time())
        failed = subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps({**packet,'relay_url':b.url}),
                                text=True,capture_output=True,timeout=90)
        end=int(time.time());assert start <= end < int(order['expires_at'])
        assert failed.returncode == 1 and not failed.stdout and 'Relay(Transport)' in failed.stderr,failed.stderr
        after=snapshot(paths['journal_path'],paths['checkpoint_path']);assert after['sealed_rows'][1:]==before['sealed_rows'][1:]
        steps.append({'label':'B:offline','relay_url':b.url,'transport_unavailable':True,'native_window_utc':[start,end],
                      'before_disk':before,'after_disk':after})
    finally:
        # Restore normal caches before the independent native baseline continues.
        for relay in relays:
            relay.stop();relay.start();relay.publish(outer=delivery['outer'])
    return {'order':order,'message_type':kind,'key_byte':byte,'storage_id':storage_id,'command':packet,'delivery':delivery,
            'contact':contact,'messages':messages,'creator_commands':commands,'steps':steps,
            'relay_urls':[a.url,b.url],'restored_baseline_cache':True}
