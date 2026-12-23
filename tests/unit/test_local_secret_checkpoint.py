import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / 'regtest' / 'local_secret_checkpoint.py'


class LocalSecretCheckpointSafetyTests(unittest.TestCase):
    def test_mixed_refund_verifier_does_not_echo_input(self):
        verifier=SCRIPT.with_name('verify_mixed_refund_history.mjs')
        canary='private-mixed-refund-test-input'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'canary':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('mixed refund history verification rejected',result.stderr)

    def test_native_stale_recovery_verifier_never_echoes_decrypted_packages(self):
        verifier=SCRIPT.with_name('verify_native_stale_recovery.mjs')
        canary='private-old-recovery-package-preimage'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'private_package':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('native stale recovery verification rejected',result.stderr)

    def test_mixed_cancel_verifier_never_echoes_private_state(self):
        verifier=SCRIPT.with_name('verify_mixed_cancel_history.mjs')
        canary='private-cancel-recovery-package-and-signatures'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'private_package':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('mixed cancel history verification rejected',result.stderr)

    def test_native_funding_sign_verifier_never_echoes_private_signatures(self):
        verifier=SCRIPT.with_name('verify_native_funding_sign_checkpoint.mjs')
        canary='private-native-signing-batch-and-preimage'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'groups':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('native funding signing verification rejected',result.stderr)

    def test_native_funding_verifier_never_echoes_private_preimages(self):
        verifier=SCRIPT.with_name('verify_native_funding_checkpoint.mjs')
        canary='private-native-funding-vault-preimage'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'groups':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('native funding verification rejected',result.stderr)

    def test_native_reveal_verifier_never_echoes_preimage_or_witness(self):
        verifier = SCRIPT.with_name('verify_native_reveal_checkpoint.mjs')
        canary='unbroadcast-witness-and-private-preimage'
        result=subprocess.run(['node',str(verifier),'--local-input'],input=json.dumps({'groups':canary}),
            text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertNotIn(canary,result.stderr);self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('native reveal verification rejected',result.stderr)

    def test_native_private_verifier_never_echoes_assertion_or_secret_values(self):
        verifier = SCRIPT.with_name('verify_native_secret_checkpoint.mjs')
        secret = 'native-non-public-preimage-marker'
        result = subprocess.run(['node',str(verifier),'--local-input'],
            input=json.dumps({'groups':secret}),text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn(secret,result.stderr)
        self.assertNotIn('AssertionError',result.stderr)
        self.assertIn('native secret verification rejected',result.stderr)
        self.assertEqual(result.stdout,'')

    def test_missing_helper_retains_private_fixture_without_publishing_report(self):
        with tempfile.TemporaryDirectory(prefix='purity-secret-safety-') as directory:
            root = Path(directory)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), '--helper', str(root/'missing-helper'),
                 '--report', str(root/'report.json'), '--keep-failure'],
                text=True, capture_output=True, timeout=30)
            self.assertNotEqual(result.returncode, 0)
            fixtures = list(root.glob('purity-local-secret-*'))
            self.assertEqual(len(fixtures), 1)
            self.assertEqual(fixtures[0].stat().st_mode & 0o777, 0o700)
            self.assertIn(f'failed fixture retained at {fixtures[0].resolve()}', result.stderr)
            self.assertNotIn('Traceback', result.stderr)
            self.assertEqual(result.stdout, '')
            self.assertFalse((root/'report.json').exists())

    def test_private_verifier_errors_never_print_assertion_values(self):
        verifier = SCRIPT.with_name('verify_local_secret_checkpoint.mjs')
        secret = 'non-public-preimage-marker'
        result = subprocess.run(
            ['node', str(verifier), '--local-input'],
            input=json.dumps({'groups': secret}), text=True, capture_output=True, timeout=20)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(secret, result.stderr)
        self.assertNotIn('AssertionError', result.stderr)
        self.assertIn('local secret verification rejected', result.stderr)
        self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()
