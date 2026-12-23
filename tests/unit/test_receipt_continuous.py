import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from receipt_continuous import run_clients


class ContinuousReceiptTests(unittest.TestCase):
    def test_agent_command_preserves_literal_paths_and_explicit_argv(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            agent = root / 'agent with spaces'
            for command, expected in [(str(agent), [str(agent)]),
                    (agent, [agent]), ([sys.executable, str(agent)], [sys.executable, str(agent)])]:
                with patch('receipt_continuous.subprocess.Popen', side_effect=RuntimeError('captured launch')) as launch:
                    with self.assertRaisesRegex(RuntimeError, 'captured launch'):
                        run_clients(root, 'argv', [{}], command, deadline_seconds=3)
                    self.assertEqual(launch.call_args.args[0], [*expected, '--config', str(root / 'argv-0.json')])
                    self.assertNotIn('shell', launch.call_args.kwargs)

    def test_partial_output_is_not_treated_as_a_completed_cycle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); agent = root / 'agent'
            agent.write_text('#!' + sys.executable + '\n' + '''import signal, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
for _ in range(4):
 sys.stdout.write('{"backend_'); sys.stdout.flush()
 time.sleep(.2)
 sys.stdout.write('errors":0}\\n'); sys.stdout.flush()
time.sleep(5)
''')
            agent.chmod(0o700)
            result = run_clients(root, 'partial', [{}], [sys.executable, str(agent)], deadline_seconds=3)
            self.assertEqual(len(result[0]['cycles']), 4)

    def test_actual_persistent_processes_require_four_healthy_cycles_and_clean_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            agent = root / 'agent'
            agent.write_text('#!' + sys.executable + '\n' + '''import json, signal, sys, time
assert '--once' not in sys.argv
assert sys.argv[1] == '--config'
json.load(open(sys.argv[2]))
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
while True:
 print(json.dumps({'backend_errors':0}), flush=True)
 time.sleep(.02)
''')
            agent.chmod(0o700)
            result = run_clients(root, 'healthy', [{}, {}, {}], [sys.executable, str(agent)], deadline_seconds=3)
            self.assertEqual(len(result), 3)
            self.assertEqual(len({row['pid'] for row in result}), 3)
            for row in result:
                self.assertTrue(row['continuous'])
                self.assertEqual(row['exit_code'], 0)
                self.assertEqual(row['observation_budget_seconds'], 3)
                self.assertGreaterEqual(row['gate_cycles'], 4)
                self.assertLessEqual(row['gate_cycles'], len(row['cycles']))
                self.assertLessEqual(row['gate_elapsed_ms'], 3000)
                self.assertGreaterEqual(len(row['cycles']), 4)
                self.assertEqual(len(row['log_sha256']), 64)

    def test_early_exit_and_unhealthy_or_missing_cycles_cannot_pass(self):
        for script, reason, budget in [("sys.exit(1)", 'client exited before its gate', 3),
                ("print(json.dumps({'backend_errors':1}), flush=True); time.sleep(5)", 'backend health failed', 3),
                ("print(json.dumps({}), flush=True); time.sleep(5)", 'backend health failed', 3),
                ("print(json.dumps({'backend_errors':0}), flush=True); time.sleep(5)", 'cycles timed out', .3)]:
            with self.subTest(script=script), tempfile.TemporaryDirectory() as directory:
                root = Path(directory); agent = root / 'agent'
                agent.write_text('#!' + sys.executable + '\nimport sys, time, json, signal\n'
                    + 'signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))\n' + script + '\n')
                agent.chmod(0o700)
                with self.assertRaisesRegex(RuntimeError, reason):
                    run_clients(root, 'invalid', [{}], [sys.executable, str(agent)], deadline_seconds=budget)

    def test_dependencies_are_rejected_before_nodes_start(self):
        command = [sys.executable, 'tests/regtest/multi_taker.py']
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/unused-continuous-' + name]
        for flags, message in [([], 'continuous receipts require receipt probe'),
                (['--receipt-probe', '/missing', '--receipt-proposals'],
                 'continuous receipts run separately from other receipt matrices')]:
            result = subprocess.run(command + ['--receipt-continuous'] + flags,
                text=True, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 2)
            self.assertIn(message, result.stderr)
            self.assertEqual(result.stdout, '')
