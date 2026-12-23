"""Persistent native receipt exchange between three settled regtest clients."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay


def run_clients(folder, kind, configurations, agent, deadline_seconds=180):
    processes, streams, paths = [], [], []
    command = [agent] if isinstance(agent, (str, Path)) else list(agent)
    try:
        for client, config in enumerate(configurations):
            path = folder / f'{kind}-{client}.json'
            path.write_text(json.dumps(config)); path.chmod(0o600)
            log = folder / f'{kind}-{client}.jsonl'
            errors = folder / f'{kind}-{client}.stderr'
            out, err = log.open('w'), errors.open('w')
            log.chmod(0o600); errors.chmod(0o600)
            streams.extend([out, err]); paths.append(log)
            processes.append(subprocess.Popen([*command, '--config', str(path)], stdout=out, stderr=err))
        started = time.monotonic()
        deadline = started + deadline_seconds
        while time.monotonic() < deadline:
            if any(p.poll() is not None for p in processes):
                raise RuntimeError('continuous receipt client exited before its gate')
            rows = []
            for path in paths:
                data = path.read_text()
                lines = data.splitlines()
                if lines and not data.endswith('\n'):
                    lines.pop()
                rows.append([json.loads(line) for line in lines])
            if any(row.get('backend_errors') != 0 for rows_ in rows for row in rows_):
                raise RuntimeError('continuous receipt client backend health failed')
            if all(len(rows_) >= 4 for rows_ in rows) and time.monotonic() < deadline:
                gate_cycles = [len(rows_) for rows_ in rows]
                gate_elapsed_ms = int((time.monotonic() - started) * 1000)
                break
            time.sleep(.1)
        else:
            raise RuntimeError('continuous receipt cycles timed out')
    finally:
        for p in processes:
            if p.poll() is None:
                p.terminate()
        for p in processes:
            p.wait(timeout=30)
        for stream in streams:
            stream.close()
    assert all(p.returncode == 0 for p in processes), 'receipt client did not stop cleanly'
    rows = [[json.loads(line) for line in path.read_text().splitlines()] for path in paths]
    assert all(len(rows_) >= 4 and all(row['backend_errors'] == 0 for row in rows_) for rows_ in rows)
    return [{'continuous': True, 'pid': p.pid, 'exit_code': p.returncode, 'cycles': cycles,
             'gate_cycles': gate, 'gate_elapsed_ms': gate_elapsed_ms, 'observation_budget_seconds': deadline_seconds,
             'log_sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
            for p, path, cycles, gate in zip(processes, paths, rows, gate_cycles)]


def exercise(root, requests, configs, candidates, parties, order, takes, agent, helper, funding_probe, rpc_proxies):
    folder = root / 'continuous-receipts'
    folder.mkdir(mode=0o700)
    local, native, participants, rows = [], [], [], []
    fields = ['journal_path', 'checkpoint_path']
    unique = [requests[0][0], requests[0][1], requests[1][1]]
    sources = [{k: hashlib.sha256(Path(r[k]).read_bytes()).hexdigest() for k in fields} for r in unique]
    initial_counts = {k: {'broadcasts': p.broadcast_calls, 'quotes': p.quote_calls} for k, p in rpc_proxies.items()}
    relays = [Relay(folder / f'relay-{i}.log') for i in range(2)]
    proxies = []

    def snapshot(position):
        data = local[position]
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
            text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, 'receipt snapshot failed; inspect private fixture'
        fund = subprocess.run([funding_probe, '--public-regtest-fixtures'],
            input=json.dumps({**{k: data[k] for k in [*fields, 'journal_key_path', 'trade_id']},
                              'include_inventory': participants[position]['party'] == 0}),
            text=True, capture_output=True, timeout=40)
        assert fund.returncode == 0, 'receipt funding snapshot failed; inspect private fixture'
        funds = json.loads(fund.stdout); funds.pop('revision')
        return {'snapshot': json.loads(result.stdout), 'funds': funds}

    def phase(kind):
        offsets = [len(p.records()) for p in proxies]
        processes = run_clients(folder, kind, native, agent,
            deadline_seconds=300 if kind == 'cached_reapproval' else 180)
        decoded = [[relay.fetch_private(contact) for contact in contacts] for relay in relays]
        packets = {message['outer']['event_id']: message for by_client in decoded for messages in by_client for message in messages}
        publications, private = [], []
        for relay_index, proxy in enumerate(proxies):
            for record in proxy.records()[offsets[relay_index]:]:
                if record.get('event') != 'publish':
                    continue
                record = {'relay_index': relay_index, **record}
                if record['outer']['message_type'] == 'PRIVATE':
                    assert record['event_id'] in packets, 'published private event missing from relay'
                    private.append({**record, 'inner': packets[record['event_id']]['inner']})
                else:
                    publications.append(record)
        result = {'kind': kind, 'processes': processes,
            'configurations': [json.loads(json.dumps({k: v for k, v in c.items() if k in ['relay_outbox', 'relay_inbox', 'public_receipt_inbox']})) for c in native],
            'snapshots': [snapshot(i) for i in range(4)],
            'publications': publications, 'private_publications': private, 'decoded': decoded,
            'stored': [relay.fetch_public_receipts() for relay in relays]}
        evidence = folder / (kind + '-report.json')
        evidence.write_text(json.dumps(result)); evidence.chmod(0o600)
        rows.append(result)
        return result

    try:
        for client, source in enumerate(unique):
            copied = {}
            for field in fields:
                target = folder / f'{client}-{Path(source[field]).name}'
                with sqlite3.connect('file:' + source[field] + '?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
                    src.backup(dst)
                target.chmod(0o600); copied[field] = str(target)
            config = {k: configs[client][k] for k in ['config_version', 'journal_key_path',
                'base_asset_profile_path', 'quote_asset_profile_path', 'base_dust_sat', 'quote_dust_sat',
                'max_blocks', 'interval_ms', 'bitcoin', 'purity']}
            native.append({**config, **copied})
        for index, pair in enumerate(requests):
            for party, request in enumerate(pair):
                client = 0 if party == 0 else index + 1
                local.append({**request, **{k: native[client][k] for k in fields}})
                participants.append({'trade_index': index, 'party': party, 'client': client, 'trade_id': request['trade_id']})
        contacts = [order['payload']['contact'], takes[0]['payload']['contact'], takes[1]['payload']['contact']]
        for i, relay in enumerate(relays):
            relay.start()
            directory = folder / f'proxy-{i}'; directory.mkdir(mode=0o700)
            proxies.append(RelayFaultProxy(relay.url, 'forward', directory))
        urls = [p.url for p in proxies]
        baseline = phase('default_disabled')
        assert all(not v['snapshot']['local_receipt_proposals'] and not v['snapshot']['local_public_receipts']
                   for v in baseline['snapshots']), 'continuous receipt copies must precede creation'
        outboxes = []
        for i, p in enumerate(participants):
            outbox = {'trade_id': p['trade_id'], 'relay_urls': urls,
                'identity_key_path': parties[p['client']][1]['identity_key_path'],
                'receipt_proposal': {'policy': local[i]['policy']}}
            native[p['client']].setdefault('relay_outbox', []).append(outbox)
            outboxes.append(outbox)
        phase('review_only')
        for i, outbox in enumerate(outboxes):
            outbox['receipt_proposal']['approve'] = {'receipt_id': candidates[i]['receipt_id'], 'lifetime_seconds': 3600}
        phase('private_created')
        for i, p in enumerate(participants):
            outboxes[i].pop('receipt_proposal'); outboxes[i]['send_receipt_proposals'] = True
            native[p['client']].setdefault('relay_inbox', []).append({'trade_id': p['trade_id'],
                'relay_urls': urls, 'key_path': parties[p['client']][1]['mailbox_key_path'], 'max_events': 64})
        phase('private_delivered')
        for i, outbox in enumerate(outboxes):
            outbox.pop('send_receipt_proposals')
            outbox['public_receipt'] = {'policy': local[i]['policy'],
                'approve': {'receipt_id': candidates[i]['receipt_id'], 'lifetime_seconds': 3600}}
        signed = phase('public_signed')
        events = [r['snapshot']['local_public_receipts'][0]['event'] for r in signed['snapshots']]
        for i, outbox in enumerate(outboxes):
            outbox.pop('public_receipt')
            outbox['public_receipt_publication'] = {'policy': local[i]['policy'],
                'approve': {'event_id': events[i]['event_id']}, 'send': False}
        phase('public_queued')
        for outbox in outboxes:
            outbox['public_receipt_publication'].pop('approve')
            outbox['public_receipt_publication']['send'] = True
        phase('public_sent')
        for c in native:
            c.pop('relay_outbox'); c.pop('relay_inbox')
        for i, p in enumerate(participants):
            native[p['client']].setdefault('public_receipt_inbox', []).append({'trade_id': p['trade_id'],
                'relay_urls': urls, 'max_events': 64, 'policy': local[i]['policy']})
        phase('public_received')
        for c in native:
            c.pop('public_receipt_inbox')
        for i, p in enumerate(participants):
            outbox = outboxes[i]
            outbox['receipt_proposal'] = {'policy': local[i]['policy'], 'approve': {
                'receipt_id': candidates[i]['receipt_id'], 'lifetime_seconds': 600}}
            outbox['public_receipt'] = json.loads(json.dumps(outbox['receipt_proposal']))
            outbox['public_receipt_publication'] = {'policy': local[i]['policy'],
                'approve': {'event_id': events[i]['event_id']}, 'send': False}
            native[p['client']].setdefault('relay_outbox', []).append(outbox)
        phase('cached_reapproval')
        for c in native:
            c.pop('relay_outbox')
        phase('revoked_restart')
        after = {k: {'broadcasts': p.broadcast_calls, 'quotes': p.quote_calls} for k, p in rpc_proxies.items()}
        assert after == initial_counts, 'receipt loop performed funding RPC actions'
        assert all(hashlib.sha256(Path(r[k]).read_bytes()).hexdigest() == sources[i][k]
                   for i, r in enumerate(unique) for k in fields), 'source funding journal changed'
        return {'measurement_version': 2, 'participants': participants, 'phases': rows, 'source_unchanged': True,
                'runtime_calls_before': initial_counts, 'runtime_calls_after': after}
    finally:
        for proxy in reversed(proxies):
            proxy.close()
        for relay in reversed(relays):
            relay.stop()
