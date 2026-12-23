import subprocess
import sys
import unittest
from pathlib import Path


class PublicReceiptLifecycleFixtureTests(unittest.TestCase):
    def test_receipt_offsets_are_per_relay_before_messages_are_merged(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
        from receipt_checkpoint import messages_since
        class Proxy:
            def __init__(self, rows): self.rows = rows
            def records(self): return self.rows
        for kind in ['publish', 'upstream_ack']:
            a = Proxy([{'event':kind, 'event_id':'old-a'}, {'event':'unrelated'},
                {'event':kind, 'event_id':'current'}])
            b = Proxy([{'event':kind, 'event_id':'old-b'}, {'event':kind, 'event_id':'older-b'},
                {'event':kind, 'event_id':'current'}])
            self.assertEqual(messages_since([a,b], kind, [1,2]), [
                {'relay_index':0,'event':kind,'event_id':'current'},
                {'relay_index':1,'event':kind,'event_id':'current'}])
            a.rows.append({'event':kind,'event_id':'current'})
            b.rows.append({'event':kind,'event_id':'current'})
            self.assertEqual([r['relay_index'] for r in messages_since([a,b],kind,[1,2])], [0,0,1,1])
            self.assertTrue(all(r['event_id']=='current' for r in messages_since([a,b],kind,[1,2])))

    def test_agent_guard_refusal_uses_the_native_entrypoint_error(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
        from receipt_checkpoint import guarded_writer_refused
        result = subprocess.CompletedProcess([], 1, stdout='', stderr='guarded journal cannot be opened: conflict\n')
        self.assertTrue(guarded_writer_refused(result))
        for result in [
            subprocess.CompletedProcess([], 0, stdout='', stderr='guarded journal cannot be opened: conflict\n'),
            subprocess.CompletedProcess([], 1, stdout='unexpected output', stderr='guarded journal cannot be opened: conflict\n'),
            subprocess.CompletedProcess([], 1, stdout='', stderr='backend unavailable'),
            subprocess.CompletedProcess([], 1, stdout='', stderr='guarded journal cannot be opened: storage'),
        ]:
            self.assertFalse(guarded_writer_refused(result))

    def test_receipt_checkpoint_dependencies_are_checked_before_starting_nodes(self):
        command = [sys.executable, str(Path(__file__).resolve().parents[1] / 'regtest' / 'multi_taker.py')]
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/checkpoint-receipt-unused-' + name]
        result = subprocess.run(command + ['--public-receipt-checkpoint'], text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 2)
        self.assertIn('receipt checkpoint requires approved proposals', result.stderr)
        self.assertEqual(result.stdout, '')

    def test_receipt_recovery_dependencies_are_checked_before_starting_nodes(self):
        command = [sys.executable, str(Path(__file__).resolve().parents[1] / 'regtest' / 'multi_taker.py')]
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/recovery-receipt-unused-' + name]
        command += ['--public-receipt-recovery']
        for flags, message in [([], 'receipt recovery requires approved proposals'),
                (['--receipt-proposals', '--receipt-probe', '/missing-probe'],
                 'receipt recovery requires recovery CLI')]:
            with self.subTest(flags=flags):
                result = subprocess.run(command + flags, text=True, capture_output=True, timeout=20)
                self.assertEqual(result.returncode, 2)
                self.assertIn(message, result.stderr)
                self.assertEqual(result.stdout, '')

    def test_receipt_lifecycle_dependencies_are_checked_before_starting_nodes(self):
        command = [sys.executable, str(Path(__file__).resolve().parents[1] / 'regtest' / 'multi_taker.py')]
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/lifecycle-unused-' + name]
        command += ['--public-receipt-lifecycle']
        for flags, message in [([], 'receipt lifecycle requires approved proposals'),
                (['--receipt-proposals', '--receipt-probe', '/missing-probe'],
                 'receipt lifecycle requires recovery CLI')]:
            with self.subTest(flags=flags):
                result = subprocess.run(command + flags, text=True, capture_output=True, timeout=20)
                self.assertEqual(result.returncode, 2)
                self.assertIn(message, result.stderr)
                self.assertEqual(result.stdout, '')
