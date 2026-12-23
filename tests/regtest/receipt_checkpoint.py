"""Actual receipt checkpoint exits followed by default and separately approved native reopens."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from checkpoint_matrix import PHASES, snapshot
from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay



def messages_since(proxies, event, offsets):
    return [{'relay_index':i, **r} for i, p in enumerate(proxies)
            for r in [r for r in p.records() if r.get('event') == event][offsets[i]:]]


def guarded_writer_refused(result):
    return result.returncode == 1 and not result.stdout and result.stderr.strip() == 'guarded journal cannot be opened: conflict'

def exercise(root, request, template, peer, config, candidate, identity, agent, helper, rpc_proxies):
    fields = ['journal_path', 'checkpoint_path']
    source = {k: hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() for k in fields}
    template_hashes = {k: hashlib.sha256(Path(template[k]).read_bytes()).hexdigest() for k in fields}
    folder = root / ('receipt-checkpoint-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir(mode=0o700)
    relays = [Relay(folder / ('relay-' + str(i) + '.log')) for i in range(2)]
    proxies, rows = [], []

    def counts():
        return {k: {'broadcasts': p.broadcast_calls, 'quotes': p.quote_calls} for k, p in rpc_proxies.items()}

    def stored():
        return [relay.fetch_public_receipts() for relay in relays]

    def invoke(packet, name):
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(packet),
            text=True, capture_output=True, timeout=180)
        (case_folder / (name + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, 'receipt checkpoint helper failed: ' + name
        parsed = json.loads(result.stdout)
        assert 'error' not in parsed['receipt'], 'receipt checkpoint helper rejected: ' + name
        return parsed

    def once(name):
        path = case_folder / 'agent.json'
        path.write_text(json.dumps(native)); path.chmod(0o600)
        started = int(time.time())
        result = subprocess.run([agent, '--config', str(path), '--once'],
            text=True, capture_output=True, timeout=60)
        (case_folder / (name + '.stderr')).write_text(result.stderr)
        return {'kind': name, 'exit_code': result.returncode,
            'guarded_writer_refused': guarded_writer_refused(result),
            'stdout_empty': not result.stdout, 'cycle': json.loads(result.stdout) if result.returncode == 0 else None,
            'config': json.loads(json.dumps(native['relay_outbox'][0])),
            'disk': snapshot(local['journal_path'], local['checkpoint_path']),
            'publications': messages_since(proxies, 'publish', publish_start), 'upstream_acks': messages_since(proxies, 'upstream_ack', ack_start), 'window_utc': [started, int(time.time())]}

    try:
        for i, relay in enumerate(relays):
            relay.start()
            directory = folder / ('proxy-' + str(i)); directory.mkdir(mode=0o700)
            proxies.append(RelayFaultProxy(relay.url, 'forward', directory))
        initial_counts = counts()
        for operation in ['proposal', 'signature', 'queue', 'ack']:
            for phase, code in PHASES.items():
                case_folder = folder / (operation + '-' + phase); case_folder.mkdir(mode=0o700)
                local = json.loads(json.dumps(template))
                for field in fields:
                    target = case_folder / Path(template[field]).name
                    with sqlite3.connect('file:' + template[field] + '?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
                        src.backup(dst)
                    target.chmod(0o600); local[field] = str(target)
                native = {k: config[k] for k in ['config_version', 'journal_key_path',
                    'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat',
                    'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
                native.update({k: local[k] for k in fields})
                outbox = {'trade_id': request['trade_id'], 'identity_key_path': config['identity_key_path'],
                    'relay_urls': [p.url for p in proxies]}
                native['relay_outbox'] = [outbox]
                seed = {**local}
                if operation != 'proposal':
                    seed['peer_proposal'] = peer
                prepared = invoke(seed, 'seed-peer')
                assert not prepared['local_receipt_proposals'] and not prepared['local_public_receipts']
                event = None
                if operation in ['queue', 'ack']:
                    signed = invoke({**local, 'public_receipt': {'identity_scalar': identity,
                        'lifetime_seconds': 3600, 'approve': True, 'expected_receipt_id': candidate['receipt_id']}}, 'seed-public')
                    event = signed['receipt']['public_event']
                if operation == 'ack':
                    invoke({**local, 'publication': {'operation': 'queue', 'approve': True,
                        'expected_event_id': event['event_id'], 'expected_receipt_id': candidate['receipt_id']}}, 'seed-queue')
                before = invoke(local, 'stable-before')
                assert before['state_before'] == before['state_after']
                before_disk = snapshot(local['journal_path'], local['checkpoint_path'])
                packet = {**local, 'checkpoint_exit_phase': phase, 'crash_after_state_commit_once': True}
                if operation in ['proposal', 'signature']:
                    packet['proposal' if operation == 'proposal' else 'public_receipt'] = {
                        'identity_scalar': identity, 'lifetime_seconds': 3600, 'approve': True,
                        'expected_receipt_id': candidate['receipt_id']}
                elif operation == 'queue':
                    packet['publication'] = {'operation': 'queue', 'approve': True,
                        'expected_event_id': event['event_id'], 'expected_receipt_id': candidate['receipt_id']}
                else:
                    packet['publication'] = {'operation': 'relay_dispatch', 'relay_urls': outbox['relay_urls']}
                publish_start = [sum(r.get('event') == 'publish' for r in p.records()) for p in proxies]
                ack_start = [sum(r.get('event') == 'upstream_ack' for r in p.records()) for p in proxies]
                stored_before = stored()
                private_before = case_folder / 'before.json'
                private_before.write_text(json.dumps({'operation':operation, 'phase':phase, 'packet':packet,
                    'before':before, 'before_disk':before_disk, 'stored_before':stored_before}))
                private_before.chmod(0o600)
                start = int(time.time())
                fault = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(packet),
                    text=True, capture_output=True, timeout=180)
                (case_folder / 'fault.stderr').write_text(fault.stderr)
                assert fault.returncode == code, 'receipt checkpoint wrong exit: ' + operation + '/' + phase
                marker = json.loads(fault.stdout)
                assert marker == {'fixture_checkpoint_exit': {'phase': phase, 'ordinal': 1}}
                crashed_disk = snapshot(local['journal_path'], local['checkpoint_path'])
                fault_publications = messages_since(proxies, 'publish', publish_start)
                fault_acks = messages_since(proxies, 'upstream_ack', ack_start)
                private_fault = case_folder / 'fault.json'
                private_fault.write_text(json.dumps({'exit_code':fault.returncode, 'marker':marker,
                    'crashed_disk':crashed_disk, 'publications':fault_publications, 'upstream_acks':fault_acks}))
                private_fault.chmod(0o600)
                reopened = once('default-reopen')
                if phase == 'after_prepare':
                    assert reopened['exit_code'] == 1 and reopened['guarded_writer_refused']
                    assert reopened['stdout_empty'] and reopened['disk'] == crashed_disk
                    resumed = retried = None
                else:
                    assert reopened['exit_code'] == 0
                    inspected = invoke(local, 'inspect-reopen')
                    field = {'proposal': 'local_receipt_proposals', 'signature': 'local_public_receipts'}.get(operation)
                    committed = phase in ['after_state_commit', 'after_finish']
                    if field:
                        history = inspected[field]
                        assert bool(history) == committed
                        event = history[0]['event'] if committed else None
                        outbox['receipt_proposal' if operation == 'proposal' else 'public_receipt'] = {
                            'policy': local['policy'], 'approve': {'receipt_id': candidate['receipt_id'],
                            'lifetime_seconds': 600 if committed else 3600}}
                    elif operation == 'queue':
                        outbox['public_receipt_publication'] = {'policy': local['policy'],
                            'approve': {'event_id': event['event_id']}, 'send': False}
                    else:
                        outbox['public_receipt_publication'] = {'policy': local['policy'], 'send': True}
                    resumed = once('explicit-resume')
                    assert resumed['exit_code'] == 0
                    kind = {'proposal': 'receipt_proposals', 'signature': 'public_receipts',
                        'queue': 'public_receipt_publications', 'ack': 'public_receipt_publications'}[operation]
                    result = resumed['cycle'][kind][0]
                    if operation in ['proposal', 'signature']:
                        assert result['status'] == ('already_prepared' if committed else 'prepared')
                        if committed:
                            assert result['event'] == event
                        event = result['event']
                    elif operation == 'queue':
                        assert result['status'] == ('already_authorized' if committed else 'queued')
                        assert result['event'] == event
                    else:
                        assert result['transport'] == {'status': 'no_pending' if committed else 'transport_accepted',
                            'attempts': 0 if committed else 2, 'accepted_relays': 0 if committed else 2}
                    retried = once('same-config-retry')
                    assert retried['exit_code'] == 0
                    if operation in ['proposal', 'signature', 'queue']:
                        assert retried['cycle'][kind][0]['status'] == ('already_authorized' if operation == 'queue' else 'already_prepared')
                        assert retried['cycle'][kind][0]['event'] == event
                    else:
                        assert retried['cycle'][kind][0]['transport'] == {'status':'no_pending','attempts':0,'accepted_relays':0}
                    outbox.pop('receipt_proposal', None); outbox.pop('public_receipt', None)
                    outbox.pop('public_receipt_publication', None)
                    revoked = once('restart-revoked')
                    assert revoked['exit_code'] == 0
                assert counts() == initial_counts
                rows.append({'operation': operation, 'phase': phase, 'exit_code': fault.returncode, 'marker': marker,
                    'before': before, 'before_disk': before_disk, 'crashed_disk': crashed_disk,
                    'fault_publications': fault_publications, 'fault_upstream_acks': fault_acks, 'default_reopen': reopened,
                    'explicit_resume': resumed, 'same_config_retry': retried,
                    'revoked_restart': None if phase == 'after_prepare' else revoked, 'event': event,
                    'stored_before': stored_before, 'stored_after': stored(),
                    'runtime_calls_before': initial_counts, 'runtime_calls_after': counts(),
                    'relay_offsets': {'publish': publish_start, 'upstream_ack': ack_start},
                    'window_utc': [start, int(time.time())]})
                private_row = case_folder / 'row.json'
                private_row.write_text(json.dumps(rows[-1])); private_row.chmod(0o600)
        assert all(hashlib.sha256(Path(request[k]).read_bytes()).hexdigest() == source[k] for k in fields)
        assert all(hashlib.sha256(Path(template[k]).read_bytes()).hexdigest() == template_hashes[k] for k in fields)
        return {'rows': rows, 'source_unchanged': True, 'template_unchanged': True,
            'template_hashes': template_hashes}
    finally:
        for proxy in reversed(proxies): proxy.close()
        for relay in reversed(relays): relay.stop()
