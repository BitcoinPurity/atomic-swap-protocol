import subprocess
import sys
import unittest
from pathlib import Path


class NativeLateRedeemFixtureTests(unittest.TestCase):
    def test_late_redeem_requires_native_settlement_before_connecting(self):
        script = Path(__file__).resolve().parents[1] / 'regtest' / 'continuous_negotiation.py'
        base = [sys.executable, str(script), '--report', '/private/tmp/unused-native-late.json']
        for mode in ['equal', 'mature']:
            for flags in [[], ['--native-secret'], ['--native-secret', '--prepare-funding']]:
                with self.subTest(mode=mode, flags=flags):
                    result = subprocess.run(base + ['--late-first-redeem', mode] + flags,
                        text=True, capture_output=True, timeout=30)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn('--late-first-redeem requires --native-secret --prepare-funding --settle',
                                  result.stderr)
                    self.assertEqual(result.stdout, '')

    def test_late_redeem_rejects_conflicting_modes_before_connecting(self):
        script = Path(__file__).resolve().parents[1] / 'regtest' / 'continuous_negotiation.py'
        base = [sys.executable, str(script), '--report', '/private/tmp/unused-native-late.json',
            '--native-secret', '--prepare-funding', '--settle', '--late-first-redeem', 'equal']
        for flags in [
            ['--native-stale-recovery'], ['--native-unspent-recovery'],
            ['--native-secret-checkpoint'], ['--native-reveal-checkpoint'],
            ['--native-funding-checkpoint'], ['--native-funding-sign-checkpoint'],
            ['--checkpoint-funding-notice'], ['--native-funding-notice-dispatch'],
            ['--checkpoint-funding-notice-intake', 'first'], ['--inventory-resolution'],
            ['--settled-inventory-checkpoint'], ['--native-inventory-checkpoint'],
            ['--unreleased-inventory'], ['--unreleased-inventory-checkpoint'],
            ['--refund-inventory'], ['--funded-abort'], ['--refund-inventory-checkpoint'],
            ['--cancel-inventory'], ['--cancel-inventory-checkpoint'], ['--cancel-late-refund'],
            ['--cancel-counterparty-refund'], ['--inventory-reorg-leg', 'second'],
            ['--restore-review'], ['--recovery-cli', '/missing-recovery'], ['--buy'],
        ]:
            with self.subTest(flags=flags):
                result = subprocess.run(base + flags, text=True, capture_output=True, timeout=30)
                self.assertEqual(result.returncode, 2)
                self.assertIn('--late-first-redeem runs separately from other financial/recovery modes',
                              result.stderr)
                self.assertEqual(result.stdout, '')
