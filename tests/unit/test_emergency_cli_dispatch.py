import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import emergency_refund_cli
import emergency_first_redeem_cli


class EmergencyCLIExecutableTests(unittest.TestCase):
    def test_explicit_executables_require_refund_cli_mode_and_complete_inputs(self):
        project = Path(__file__).resolve().parents[2]
        command = [sys.executable, str(project / 'tests/regtest/emergency_refund.py'),
                   '--leg', 'first', '--report', '/tmp/unused-emergency-report.json']
        with tempfile.TemporaryDirectory() as directory:
            cli = Path(directory) / 'cli'; cli.touch()
            cases = [(['--recovery-cli', str(cli)], 'requires --user-cli'),
                     (['--helper-dir', directory], 'requires --user-cli'),
                     (['--user-cli', '--recovery-cli', '/missing-cli'], 'existing CLI'),
                     (['--user-cli', '--helper-dir', directory], 'regtest_agreement_fixture'),
                     (['--replacement-cli', '--helper-dir', directory], 'regtest_agreement_fixture')]
            for arguments, diagnostic in cases:
                with self.subTest(arguments=arguments):
                    result = subprocess.run(command + arguments, cwd=project,
                                            capture_output=True, text=True, timeout=15)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn(diagnostic, result.stderr)

    def test_refund_exercise_uses_selected_cli_without_fallback(self):
        class FirstCall(Exception):
            pass

        def generate(_command, *, env, **_options):
            vectors = Path(env['PURITY_VECTOR_OUTPUT_DIR'])
            (vectors/'context.json').write_text(json.dumps({'assets':{}}))
            terms = {'trade_id':'trade','initiator_party':'maker','first':{'chain_profile':'purity'}}
            events = [{}, {'event':{'payload':{'keysets':[{'chain_profile':'purity'}]}}},
                      {'event':{'payload':{'settlement':terms}}}]
            (vectors/'events.json').write_text(json.dumps(events))

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            args = SimpleNamespace(leg='first',reverse=False,recovery_cli='/selected/current-cli')
            chains = [MagicMock() for _ in range(2)]
            for name,chain in zip(('purity','bitcoin'),chains):
                chain.__enter__.return_value = chain
                chain.profile_path = root/f'{name}.json'
                chain.connection = {'electrum_url':f'tcp://{name}.fixture:50001'}
            paths = {'journal_path':'journal','checkpoint_path':'checkpoint'}
            with (
                patch.object(emergency_refund_cli,'ElectrumFixture',side_effect=chains),
                patch.object(emergency_refund_cli.subprocess,'run',side_effect=generate),
                patch.object(emergency_refund_cli,'run_public_fixture',return_value={'owner_script_pubkey':'script'}),
                patch.object(emergency_refund_cli,'publish_guarded_funding',return_value=(None,None,paths)),
                patch.object(emergency_refund_cli,'snapshot'),
                patch.object(emergency_refund_cli,'run_cli',side_effect=FirstCall) as runner,
            ):
                with self.assertRaises(FirstCall):
                    emergency_refund_cli.exercise(args,root,root)
            self.assertEqual(runner.call_args.args[0],'/selected/current-cli')
            self.assertEqual(runner.call_args.args[3]['operation'],'export')
            self.assertFalse(chains[1].available)

    def test_emergency_cli_modes_validate_electrum_fixture_helpers(self):
        project = Path(__file__).resolve().parents[2]
        command = [sys.executable, str(project / 'tests/regtest/emergency_refund.py'),
                   '--leg', 'second', '--report', '/tmp/unused-emergency-report.json']
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cli = root / 'cli'; cli.touch()
            for name in ['regtest_agreement_fixture', 'regtest_funding_preparation']:
                (root / name).touch()
            for mode, helper in [('--first-redeem-cli', 'regtest_emergency_first_redeem'),
                                 ('--funding-cancel-cli', 'regtest_emergency_funding_cancel'),
                                 ('--cancel-replacement-cli', 'regtest_emergency_funding_cancel')]:
                with self.subTest(mode=mode):
                    result = subprocess.run(command + [mode,'--keep-failure',
                        '--recovery-cli', str(cli), '--helper-dir', directory], cwd=project,
                        capture_output=True, text=True, timeout=15)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn('missing ' + helper, result.stderr)

    def test_protective_redeem_uses_selected_cli_without_fallback(self):
        class FirstCall(Exception):
            pass
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            vectors = root / 'vectors'; vectors.mkdir()
            (vectors / 'context.json').write_text(json.dumps({'assets': {}}))
            fixture = {'redeem_scalar': 12, 'journal_path': 'journal',
                       'checkpoint_path': 'checkpoint', 'electrum_url': 'tcp://127.0.0.1:50001'}
            with patch.object(emergency_first_redeem_cli, 'run_cli', side_effect=FirstCall) as runner:
                with self.assertRaises(FirstCall):
                    emergency_first_redeem_cli.exercise(root, fixture, None, None, None,
                        {'trade_id': 'trade'}, None, None, False, recovery_cli='/selected/current-cli')
                self.assertEqual(runner.call_args.args[0], '/selected/current-cli')
