import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/ci-timeout.sh'


def run(limit, *command, cwd=ROOT):
    started = time.monotonic()
    result = subprocess.run(['bash', str(SCRIPT), str(limit), *command], cwd=cwd,
                            capture_output=True, text=True, timeout=180)
    return result, time.monotonic() - started


def remaining(marker):
    listing = subprocess.run(['ps', '-A', '-o', 'args='], capture_output=True, text=True).stdout
    return [line for line in listing.splitlines() if marker in line and 'ps -A' not in line]


class CiTimeout(unittest.TestCase):
    def test_exit_status_and_output_pass_through_without_diagnostics(self):
        result, _ = run(30, 'bash', '-c', 'echo ci-timeout-pass; exit 3')
        self.assertEqual(result.returncode, 3)
        self.assertIn('ci-timeout-pass', result.stdout)
        self.assertNotIn('timed out', result.stdout + result.stderr)

    def test_waiting_node_process_reports_its_handles_and_is_stopped(self):
        marker = 'ci-timeout-waiting-marker'
        result, elapsed = run(2, 'node', '-e', f'setInterval(()=>{{}},1000);"{marker}"')
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 124)
        self.assertLess(elapsed, 90)
        self.assertIn('timed out after 2 s', output)
        self.assertIn(marker, output.split('process tree', 1)[1])
        report = output.split('Node.js diagnostic report', 1)[1]
        self.assertIn(marker, report)
        self.assertIn('timer', report)
        self.assertEqual(remaining(marker), [])

    def test_blocked_node_process_shows_its_child_in_the_process_tree(self):
        result, _ = run(2, 'node', '-e', "require('child_process').spawnSync('sleep',['37'])")
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 124)
        tree = output.split('process tree', 1)[1]
        self.assertIn('sleep 37', tree)
        self.assertIn('spawnSync', tree)
        self.assertEqual([line for line in remaining('sleep 37') if line.strip() == 'sleep 37'], [])

    def test_node_test_runner_names_the_hanging_file_and_prints_finished_results(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, 'a-done.test.mjs').write_text(
                "import test from 'node:test';test('ci-timeout finished first',()=>{});\n")
            Path(directory, 'b-hang.test.mjs').write_text(
                "import test from 'node:test';test('ci-timeout hangs',async()=>{await new Promise(()=>setInterval(()=>{},1000));});\n")
            result, _ = run(4, 'node', '--test', 'a-done.test.mjs', 'b-hang.test.mjs', cwd=directory)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 124)
        self.assertIn('b-hang.test.mjs', output.split('process tree', 1)[1].split('Node.js diagnostic', 1)[0])
        report = output.split('Node.js diagnostic reports:', 1)[1]
        self.assertRegex(report.split('\n', 1)[0], r'^\s*2 of 2 Node processes')
        interrupted = output.split('=== interrupting', 1)[1]
        self.assertIn('b-hang.test.mjs', interrupted)
        self.assertIn('ci-timeout finished first', output)
        self.assertEqual(remaining('b-hang.test.mjs'), [])


if __name__ == '__main__':
    unittest.main()
