import contextlib
import importlib.util
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
from pathlib import Path

SUPERVISOR = Path(__file__).resolve().parents[2] / 'tools' / 'supervise_regtest_agent.py'
STARTUP_TIMEOUT = 90


class SupervisorTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='purity-supervisor-unit-')
        self.root = Path(self.temporary.name)
        self.journal = self.root / 'journal.sqlite'
        self.journal.write_bytes(b'unit fixture')
        self.launches = self.root / 'launches.jsonl'
        self.config = self.root / 'config.json'
        self.agent = self.root / 'agent'
        self.agent.write_text('#!' + sys.executable + '\n' + '''import json, os, sys, time
from pathlib import Path
config = json.loads(Path(sys.argv[2]).read_text())
log = Path(config['launches'])
previous = len(log.read_text().splitlines()) if log.exists() else 0
with log.open('a') as output:
    output.write(json.dumps({'pid':os.getpid(), 'args':sys.argv[1:]}) + '\\n')
if previous < config['failures']:
    raise SystemExit(7)
if config['hold']:
    while True:
        time.sleep(.1)
''')
        self.agent.chmod(0o700)
        self.configure()
        self.processes = []

    def tearDown(self):
        for process in self.processes:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
        self.temporary.cleanup()

    def configure(self, failures=0, hold=False):
        self.config.write_text(json.dumps({'journal_path':str(self.journal),
            'launches':str(self.launches), 'failures':failures, 'hold':hold}))

    def command(self, restarts=3, delay='.05', config=None):
        return [sys.executable, str(SUPERVISOR), '--agent', sys.executable, '--agent-arg', str(self.agent),
            '--config', str(config or self.config), '--restart-delay', delay,
            '--max-restarts', str(restarts)]

    def run_supervisor(self, **kwargs):
        return subprocess.run(self.command(**kwargs), capture_output=True, text=True, timeout=STARTUP_TIMEOUT)

    def start(self, **kwargs):
        output = (self.root / f'supervisor-{len(self.processes)}.log').open('w')
        try:
            process = subprocess.Popen(self.command(**kwargs), stdout=output,
                                       stderr=subprocess.STDOUT, text=True)
        finally:
            output.close()
        self.processes.append(process)
        return process

    def wait_launches(self, count):
        deadline = time.monotonic() + STARTUP_TIMEOUT
        while time.monotonic() < deadline:
            if self.launches.exists():
                rows = [json.loads(line) for line in self.launches.read_text().splitlines()]
                if len(rows) >= count:
                    return rows
            if self.processes and all(p.poll() is not None for p in self.processes):
                break
            time.sleep(.02)
        logs = {path.name:path.read_text() for path in self.root.glob('supervisor-*.log')}
        states = [(process.pid, process.poll()) for process in self.processes]
        self.fail(f'supervised child did not start; processes={states}; logs={logs}')

    def test_native_command_without_prefix_preserves_original_argv(self):
        spec = importlib.util.spec_from_file_location('supervisor_under_test', SUPERVISOR)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        child = Mock(pid=4242)
        child.poll.return_value = 0
        child.wait.return_value = 0
        command = [str(SUPERVISOR), '--agent', sys.executable,
                   '--config', str(self.config), '--restart-delay', '.05', '--max-restarts', '3']
        with patch.object(sys, 'argv', command), patch.object(module.subprocess, 'Popen', return_value=child) as spawn, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(module.main(), 0)
        spawn.assert_called_once_with([sys.executable, '--config', str(self.config)])

    def test_interpreter_prefix_preserves_script_path_spaces_and_restarts(self):
        script = self.root / 'agent with spaces.py'
        script.write_bytes(self.agent.read_bytes())
        self.configure(failures=2)
        command = [sys.executable, str(SUPERVISOR), '--agent', sys.executable,
                   '--agent-arg=-I', '--agent-arg', str(script), '--config', str(self.config),
                   '--restart-delay', '.05', '--max-restarts', '3']
        result = subprocess.run(command, capture_output=True, text=True, timeout=STARTUP_TIMEOUT)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = [json.loads(line) for line in self.launches.read_text().splitlines()]
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(row['args'] == ['--config', str(self.config)] for row in rows))
        self.assertEqual(len({row['pid'] for row in rows}), 3)

    def test_crashes_restart_same_config_then_normal_exit_stops(self):
        self.configure(failures=2)
        result = self.run_supervisor()
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = [json.loads(line) for line in self.launches.read_text().splitlines()]
        self.assertEqual(len(rows), 3)
        self.assertEqual(len({row['pid'] for row in rows}), 3)
        self.assertTrue(all(row['args'] == ['--config', str(self.config)] for row in rows))
        events = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(sum(e['event'] == 'restarting' for e in events), 2)
        self.assertEqual(events[-1]['event'], 'agent_exited')
        self.assertEqual(events[-1]['exit_code'], 0)

    def test_restart_budget_exhaustion_is_visible_and_bounded(self):
        self.configure(failures=5)
        result = self.run_supervisor(restarts=1)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(self.launches.read_text().splitlines()), 2)
        events = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(events[-1]['event'], 'restart_budget_exhausted')

    def test_sigterm_reaps_child_and_does_not_restart(self):
        self.configure(hold=True)
        parent = self.start()
        child = self.wait_launches(1)[0]['pid']
        parent.send_signal(signal.SIGTERM)
        self.assertEqual(parent.wait(timeout=5), 0)
        self.assertEqual(len(self.launches.read_text().splitlines()), 1)
        with self.assertRaises(ProcessLookupError):
            os.kill(child, 0)

    def test_two_configs_for_same_journal_cannot_spawn_two_supervisors(self):
        self.configure(hold=True)
        parent = self.start()
        self.wait_launches(1)
        alias = self.root / 'second-config.json'
        alias.write_bytes(self.config.read_bytes())
        second = self.run_supervisor(config=alias)
        self.assertEqual(second.returncode, 1)
        self.assertIn('already supervised', second.stderr)
        self.assertIsNone(parent.poll())
        self.assertEqual(len(self.launches.read_text().splitlines()), 1)

    def test_relative_config_is_rejected_before_start(self):
        result = self.run_supervisor(config=Path('relative.json'))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.launches.exists())

    def test_symlink_or_shared_lock_is_rejected_before_start(self):
        lock = self.journal.with_name(self.journal.name + '.supervisor.lock')
        target = self.root / 'target'
        target.write_text('untouched')
        lock.symlink_to(target)
        result = self.run_supervisor()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.launches.exists())
        self.assertEqual(target.read_text(), 'untouched')
        lock.unlink()
        lock.write_bytes(b'')
        lock.chmod(0o644)
        result = self.run_supervisor()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.launches.exists())

    def test_stop_during_backoff_prevents_next_start(self):
        self.configure(failures=5)
        parent = self.start(delay='5')
        self.wait_launches(1)
        log = self.root / 'supervisor-0.log'
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if 'restarting' in log.read_text():
                break
            time.sleep(.02)
        self.assertIn('restarting', log.read_text())
        parent.terminate()
        self.assertEqual(parent.wait(timeout=5), 0)
        self.assertEqual(len(self.launches.read_text().splitlines()), 1)

    def test_config_change_between_restarts_requires_review(self):
        self.configure(failures=5)
        parent = self.start(delay='1')
        self.wait_launches(1)
        changed = json.loads(self.config.read_text())
        changed['failures'] = 0
        self.config.write_text(json.dumps(changed))
        self.assertEqual(parent.wait(timeout=5), 1)
        self.assertEqual(len(self.launches.read_text().splitlines()), 1)
        self.assertIn('config changed', (self.root / 'supervisor-0.log').read_text())


if __name__ == '__main__':
    unittest.main()
