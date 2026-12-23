import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1]/'regtest'/'durable_second_redeem_dispatch.py'


class RevealCheckpointFixtureTests(unittest.TestCase):
    def test_checkpoint_mode_cannot_mix_with_broadcast_or_replacement_faults(self):
        for flags in (['--broadcast-crash'], ['--second-redeem-replacement', 'normal'],
                      ['--mempool-eviction'], ['--supervised-broadcast-crash']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--report', '/tmp/unused-reveal-report.json',
                    '--checkpoint-first-reveal', *flags], capture_output=True, text=True, timeout=20)
                self.assertEqual(p.returncode, 2)
                self.assertIn('checkpoint reveal runs separately', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_checkpoint_failure_retains_original_private_directory(self):
        with tempfile.TemporaryDirectory(prefix='purity-reveal-safety-') as temporary:
            root = Path(temporary)
            p = subprocess.run([sys.executable, str(SCRIPT), '--spend-helper', str(root/'missing-helper'),
                '--report', str(root/'report.json'),
                '--checkpoint-first-reveal', '--keep-failure'],
                env={**os.environ, 'TMPDIR':str(root)}, capture_output=True, text=True, timeout=30)
            self.assertNotEqual(p.returncode, 0)
            fixtures = list(root.glob('purity-durable-reveal-*'))
            self.assertEqual(len(fixtures), 1)
            self.assertEqual(fixtures[0].stat().st_mode & 0o777, 0o700)
            self.assertIn(f'failed fixture retained at {fixtures[0]}', p.stderr)
            self.assertEqual(p.stdout, '')
            self.assertFalse((root/'report.json').exists())


if __name__ == '__main__':
    unittest.main()
