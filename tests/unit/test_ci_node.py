import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/check.yml'


def install(version):
    with tempfile.TemporaryDirectory() as temporary:
        for name, body in (('node', f'echo {version}'), ('curl', 'echo "$@" >&2; exit 22')):
            tool = Path(temporary, name)
            tool.write_text(f'#!/bin/sh\n{body}\n')
            tool.chmod(0o755)
        path = Path(temporary, 'path')
        environment = {**os.environ, 'PATH': f"{temporary}:{os.environ['PATH']}", 'HOME': temporary, 'GITHUB_PATH': str(path)}
        result = subprocess.run(['bash', str(ROOT / 'tools/ci-node.sh')], env=environment, capture_output=True, text=True)
        return result, path.exists()


class CiNode(unittest.TestCase):
    def test_every_node_job_installs_node_from_the_repository_script(self):
        workflow = WORKFLOW.read_text()
        self.assertNotIn('actions/setup-node', workflow)
        jobs = [job for job in workflow.split('    runs-on: ')[1:] if 'npm ' in job]
        self.assertEqual(len(jobs), 4)
        for job in jobs:
            self.assertLess(job.index('bash tools/ci-node.sh'), job.index('npm '))

    def test_a_present_node_24_is_kept(self):
        result, path_changed = install('v24.0.0')
        self.assertEqual((result.returncode, result.stderr, path_changed), (0, '', False))

    def test_another_version_is_replaced_and_a_failed_download_stops_the_job(self):
        result, path_changed = install('v22.24.0')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('https://nodejs.org/dist/v24.', result.stderr)
        self.assertFalse(path_changed)


if __name__ == '__main__':
    unittest.main()
