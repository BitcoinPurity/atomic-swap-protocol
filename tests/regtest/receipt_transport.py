"""Approved private proposals through native agents and actual relay ACK faults."""
import json
from pathlib import Path
import sqlite3
import subprocess

from native_control_dispatch import RelayFaultProxy
from relay_transport import Relay


def exercise(root, request, peer_request, config, event, contact, identity, agent, helper):
    folder = root / ('receipt-transport-' + event['event_id'])
    folder.mkdir()
    rows = []

    def copied(original, target):
        target.mkdir()
        result = json.loads(json.dumps(original))
        for field in ['journal_path', 'checkpoint_path']:
            destination = target / Path(original[field]).name
            with sqlite3.connect(original[field]) as src, sqlite3.connect(destination) as dst:
                src.backup(dst)
            destination.chmod(0o600)
            result[field] = str(destination)
        return result

    def invoke(data):
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
                                text=True, capture_output=True, timeout=180)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    for mode in ['single_accept', 'unknown_response', 'kill_before_ack']:
        case = folder / mode
        case.mkdir()
        sender = copied(request, case / 'sender')
        recipient = copied(peer_request, case / 'recipient')
        relays = [Relay(case / f'relay-{i}.log') for i in range(2)]
        proxies = []
        child = None
        try:
            for relay in relays:
                relay.start()
            faults = {'single_accept': ['forward', 'reject'],
                      'unknown_response': ['drop_ack', 'drop_ack'],
                      'kill_before_ack': ['hold_first_ack', 'forward']}[mode]
            for i, (relay, fault) in enumerate(zip(relays, faults)):
                proxy_folder = case / f'proxy-{i}'
                proxy_folder.mkdir()
                proxies.append(RelayFaultProxy(relay.url, fault, proxy_folder))
            urls = [p.url for p in proxies]
            transport = {**sender, 'receipt_transport': {'identity_scalar': identity, 'relay_urls': urls}}
            baseline = invoke({**transport, 'receipt_transport': {'identity_scalar': identity, 'relay_urls': []}})
            assert 'error' in baseline['receipt'] and baseline['latest_proposal_unacked'] is True
            assert baseline['state_before'] == baseline['state_after']
            assert baseline['outbox_before'] == baseline['outbox_after']
            wrong = invoke({**transport, 'receipt_transport': {'identity_scalar': 2 if identity == 1 else 1,
                                                              'relay_urls': urls}})
            assert 'error' in wrong['receipt'] and wrong['latest_proposal_unacked'] is True
            isolated = invoke({**transport, 'recovery_copy': True})
            assert isolated['receipt']['transport']['status'] == 'isolated'
            assert isolated['state_before'] == isolated['state_after']
            assert not any(p.records()[1:] for p in proxies)

            fields = ['config_version', 'journal_key_path', 'base_asset_profile_path', 'quote_asset_profile_path',
                      'base_dust_sat', 'quote_dust_sat', 'max_blocks', 'interval_ms', 'bitcoin', 'purity']
            native = {k: config[k] for k in fields}
            native.update({k: sender[k] for k in ['journal_path', 'checkpoint_path']})
            native['relay_outbox'] = [{'trade_id': sender['trade_id'], 'relay_urls': urls,
                                      'identity_key_path': config['identity_key_path']}]
            path = case / 'agent.json'

            def once():
                path.write_text(json.dumps(native))
                result = subprocess.run([agent, '--config', str(path), '--once'],
                                        text=True, capture_output=True, timeout=40)
                assert result.returncode == 0, result.stderr
                return json.loads(result.stdout)

            disabled = once()
            assert all(row['status'].get('message_type') != 'RECEIPT_PROPOSE'
                       for row in disabled['relay_outbox'] if isinstance(row['status'], dict))
            assert not any(p.records()[1:] for p in proxies)
            native['relay_outbox'][0]['send_receipt_proposals'] = True
            first = None
            if mode == 'kill_before_ack':
                path.write_text(json.dumps(native))
                with (case / 'killed.stdout').open('w') as output, (case / 'killed.stderr').open('w') as errors:
                    child = subprocess.Popen([agent, '--config', str(path), '--once'], stdout=output, stderr=errors)
                    proxies[0].wait(lambda records: any(r.get('disposition') == 'held' for r in records))
                    assert child.poll() is None
                    child.kill()
                    child.wait(timeout=15)
                    assert child.returncode < 0
            else:
                first = once()
                status = next(row['status'] for row in first['relay_outbox']
                              if row['status']['message_type'] == 'RECEIPT_PROPOSE')
                assert status['attempts'] == 2
                assert status['status'] == ('transport_accepted' if mode == 'single_accept' else 'retryable')
                assert status['accepted_relays'] == (1 if mode == 'single_accept' else 0)
            pending = invoke({**transport, 'receipt_transport': {'identity_scalar': identity, 'relay_urls': []}})
            assert pending['latest_proposal_unacked'] is (mode != 'single_accept')
            assert pending['local_receipt_proposals'] == baseline['local_receipt_proposals']
            native['relay_outbox'][0]['send_receipt_proposals'] = False
            revoked = once()
            assert all(row['status'].get('message_type') != 'RECEIPT_PROPOSE'
                       for row in revoked['relay_outbox'] if isinstance(row['status'], dict))
            before_retry = sum(r.get('event') == 'publish' for p in proxies for r in p.records())
            native['relay_outbox'][0]['send_receipt_proposals'] = True
            for proxy in proxies:
                proxy.forward()
            retry = once()
            if mode != 'single_accept':
                status = next(row['status'] for row in retry['relay_outbox']
                              if row['status']['message_type'] == 'RECEIPT_PROPOSE')
                assert status['status'] == 'transport_accepted' and status['accepted_relays'] == 2
            after = invoke(transport)
            assert after['receipt']['transport']['status'] == 'no_pending'
            assert after['latest_proposal_unacked'] is False
            assert after['local_receipt_proposals'] == baseline['local_receipt_proposals']
            assert after['state_before'] == after['state_after']
            assert after['outbox_before'] == after['outbox_after']
            decoded = [relay.fetch_private(contact) for relay in relays]
            assert all(message['inner'] == event for messages in decoded for message in messages)
            assert len(decoded[0]) == (1 if mode == 'single_accept' else 2)
            assert len(decoded[1]) == (0 if mode == 'single_accept' else 1 if mode == 'kill_before_ack' else 2)
            receptions = []
            for relay in relays:
                received = invoke({**recipient, 'receipt_inbox': {'relay_url': relay.url,
                                                                 'mailbox_scalar': 20 + (1 if identity != 1 else int(peer_request['fixture_identity']))}})
                assert 'error' not in received['receipt']
                assert len(received['peer_receipt_proposals']) == 1
                assert received['peer_receipt_proposals'][0]['event'] == event
                receptions.append(received)
            published = [r for p in proxies for r in p.records() if r.get('event') == 'publish']
            assert len(published) == before_retry + (0 if mode == 'single_accept' else 2)
            rows.append({'mode': mode, 'disabled': disabled['relay_outbox'], 'revoked': revoked['relay_outbox'],
                         'first': first['relay_outbox'] if first else None, 'retry': retry['relay_outbox'],
                         'killed_exit': child.returncode if child else None, 'pending': pending, 'after': after,
                         'guards': [baseline, wrong, isolated], 'publications': published,
                         'decoded': decoded, 'receptions': receptions})
        finally:
            if child is not None and child.poll() is None:
                child.kill()
                child.wait(timeout=15)
            for proxy in reversed(proxies):
                proxy.close()
            for relay in reversed(relays):
                relay.stop()
    return rows
