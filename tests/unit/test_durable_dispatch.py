import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
import durable_funding_dispatch as funding


class DispatchFixtureTests(unittest.TestCase):
    def test_cancel_descendant_history_requires_mixed_mode_and_excludes_cpfp(self):
        script=Path(__file__).resolve().parents[1]/'regtest'/'emergency_refund.py'
        command=[sys.executable,str(script),'--leg','first','--cancel-descendant-history','--report','/missing-report']
        for flags,message in [([], '--cancel-descendant-history requires --mixed-cancel-history'),
            (['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel'], '--cancel-descendant-history excludes --cpfp-before-cancel')]:
            result=subprocess.run([*command,*flags],text=True,capture_output=True,timeout=20)
            self.assertEqual(result.returncode,2);self.assertIn(message,result.stderr)

    def test_cancel_descendant_verifier_requires_evidence(self):
        root=Path(__file__).resolve().parents[2]
        report=root/'tests/fixtures/protocol-history/mixed-cancel-history-artifacts-2026-10-06/verified-first.json'
        result=subprocess.run(['node',str(root/'tests/regtest/verify_mixed_cancel_history.mjs'),
            '--public-report',str(report),'--require-descendants'],text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertIn('mixed cancel history verification rejected',result.stderr)

    def test_cpfp_verifier_requires_cpfp_evidence(self):
        root=Path(__file__).resolve().parents[2]
        report=root/'tests/fixtures/protocol-history/mixed-cancel-history-artifacts-2026-10-06/verified-first.json'
        result=subprocess.run(['node',str(root/'tests/regtest/verify_mixed_cancel_history.mjs'),
            '--public-report',str(report),'--require-cpfp'],text=True,capture_output=True,timeout=20)
        self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,'')
        self.assertIn('mixed cancel history verification rejected',result.stderr)

    def test_cpfp_before_cancel_requires_mixed_cancel_history(self):
        script=Path(__file__).resolve().parents[1]/'regtest'/'emergency_refund.py'
        result=subprocess.run([sys.executable,str(script),'--leg','first','--cancel-reactivate','--cpfp-before-cancel',
            '--report','/missing-report'],text=True,capture_output=True,timeout=20)
        self.assertEqual(result.returncode,2)
        self.assertIn('--cpfp-before-cancel requires --mixed-cancel-history',result.stderr)

    def test_mixed_cancel_history_requires_its_mode_and_fresh_report(self):
        script=Path(__file__).resolve().parents[1]/'regtest'/'emergency_refund.py'
        command=[sys.executable,str(script),'--leg','first','--mixed-cancel-history']
        for flags,diagnostic in [([], '--mixed-cancel-history requires --cancel-reactivate'),
            (['--cancel-reactivate','--ordinary-history'], '--mixed-cancel-history excludes other history selectors')]:
            result=subprocess.run([*command,*flags,'--report','/missing-report'],text=True,capture_output=True,timeout=20)
            self.assertEqual(result.returncode,2);self.assertIn(diagnostic,result.stderr)
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'existing.json';report.write_text('unchanged')
            result=subprocess.run([*command,'--cancel-reactivate','--report',str(report)],text=True,capture_output=True,timeout=20)
            self.assertEqual(result.returncode,2);self.assertIn('mixed cancel report must be new',result.stderr)
            self.assertEqual(report.read_text(),'unchanged')

    def test_mixed_refund_history_requires_reactivation_and_fresh_report(self):
        script=Path(__file__).resolve().parents[1]/'regtest'/'emergency_refund.py'
        result=subprocess.run([sys.executable,str(script),'--leg','first','--report','/missing-report',
            '--mixed-refund-history'],text=True,capture_output=True,timeout=20)
        self.assertEqual(result.returncode,2)
        self.assertIn('--mixed-refund-history requires --reactivate',result.stderr)
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'existing.json';report.write_text('unchanged')
            result=subprocess.run([sys.executable,str(script),'--leg','first','--reactivate','--mixed-refund-history',
                '--report',str(report)],text=True,capture_output=True,timeout=20)
            self.assertEqual(result.returncode,2);self.assertIn('mixed refund report must be new',result.stderr)
            self.assertEqual(report.read_text(),'unchanged')

    def test_cpfp_selector_does_not_accept_a_funding_cycle(self):
        expected = [{'trade_id':'public-fixture', 'status':'in_mempool'}]
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/'supervisor.jsonl'
            wrong = {'funding_dispatches':expected, 'cpfp_dispatches':[]}
            right = {'funding_dispatches':[], 'cpfp_dispatches':expected}
            path.write_text(json.dumps(wrong)+'\n'+json.dumps(right)+'\n')
            result = funding.supervised_cycle(None, path, expected, dispatch_field='cpfp_dispatches')
            self.assertEqual(result, right)

    def test_default_selector_keeps_funding_semantics(self):
        expected = [{'trade_id':'public-fixture', 'status':'confirmed'}]
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/'supervisor.jsonl'
            wrong = {'funding_dispatches':[], 'cpfp_dispatches':expected}
            right = {'funding_dispatches':expected, 'cpfp_dispatches':[]}
            path.write_text(json.dumps(wrong)+'\n'+json.dumps(right)+'\n')
            self.assertEqual(funding.supervised_cycle(None, path, expected), right)

    def test_incomplete_tail_and_plain_diagnostics_are_not_cycles(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/'supervisor.jsonl'
            record = {'event':'agent_started', 'pid':123}
            path.write_text('guarded journal cannot be opened: conflict\n'+json.dumps(record)+'\n{"funding_dispatches":')
            self.assertEqual(funding.supervisor_records(path), [record])


if __name__ == '__main__':
    unittest.main()
