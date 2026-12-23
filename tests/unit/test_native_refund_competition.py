import subprocess
import sys
import unittest
from pathlib import Path
import tempfile
import json
from unittest import mock


class NativeRefundCompetitionTests(unittest.TestCase):
    def test_persistent_pinning_requires_isolated_always_mode_and_no_reset_scenarios_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        base=[sys.executable,str(script),'--bitcoin','/missing-btc','--purity','/missing-pur',
            '--report','/private/tmp/unused-persistent.json','--native-secret','--prepare-funding',
            '--settle','--refund-first','always','--protective-refund-persistent-pinning']
        for flags,message in [([], 'requires --protective-refund-cli --refund-first always'),
                (['--protective-refund-cli','/missing-cli','--protective-refund-pinning'],
                 'runs separately from reset/affordable/fault scenarios'),
                (['--protective-refund-cli','/missing-cli','--protective-refund-dispatch-faults'],
                 'runs separately from reset/affordable/fault scenarios')]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--protective-refund-persistent-pinning '+message,result.stderr)
            self.assertEqual(result.stdout,'')

    def test_protective_fault_matrix_dependencies_are_rejected_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        base=[sys.executable,str(script),'--bitcoin','/missing-btc','--purity','/missing-pur',
            '--report','/private/tmp/unused-competition.json','--native-secret','--prepare-funding',
            '--settle','--refund-first','always','--protective-refund-dispatch-faults']
        for flags,message in [([], 'requires --protective-refund-cli --refund-first always'),
                (['--protective-refund-cli','/missing-cli','--protective-refund-pinning'],
                 'runs separately from descendant scenarios')]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--protective-refund-dispatch-faults '+message,result.stderr)
            self.assertEqual(result.stdout,'')

    def test_competition_requires_native_funded_settlement_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        for flags in [[],['--native-secret'],['--native-secret','--prepare-funding']]:
            result=subprocess.run([sys.executable,str(script),'--bitcoin','/missing-btc',
                '--purity','/missing-pur','--report','/private/tmp/unused-competition.json',
                '--refund-first','always',*flags],text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--refund-first requires --native-secret --prepare-funding --settle',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_competition_never_mode_cannot_claim_bitcoin_support(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        result=subprocess.run([sys.executable,str(script),'--bitcoin','/missing-btc',
            '--purity','/missing-pur','--report','/private/tmp/unused-competition.json',
            '--native-secret','--prepare-funding','--settle','--reverse','--refund-first','never'],
            text=True,capture_output=True,timeout=30)
        self.assertEqual(result.returncode,2)
        self.assertIn('--refund-first never targets Bitcoin Purity first; Bitcoin Core 31 has no disabling fixture',result.stderr)

    def test_competition_rejects_other_financial_modes_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        base=[sys.executable,str(script),'--bitcoin','/missing-btc','--purity','/missing-pur',
            '--report','/private/tmp/unused-competition.json','--native-secret','--prepare-funding',
            '--settle','--refund-first','always']
        for flags in [['--late-first-redeem','mature'],['--native-stale-recovery'],
            ['--native-reveal-checkpoint'],['--native-funding-sign-checkpoint'],
            ['--refund-inventory'],['--cancel-inventory'],['--inventory-resolution'],
            ['--restore-review'],['--buy']]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--refund-first runs separately from other financial/recovery modes',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_protective_cli_requires_refund_first_mode_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        result=subprocess.run([sys.executable,str(script),'--bitcoin','/missing-btc',
            '--purity','/missing-pur','--report','/private/tmp/unused-protective.json',
            '--native-secret','--prepare-funding','--settle','--protective-refund-cli','/missing-cli'],
            text=True,capture_output=True,timeout=30)
        self.assertEqual(result.returncode,2)
        self.assertIn('--protective-refund-cli requires --refund-first',result.stderr)
        self.assertEqual(result.stdout,'')

    def test_pinning_requires_explicit_protective_always_mode_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        base=[sys.executable,str(script),'--bitcoin','/missing-btc','--purity','/missing-pur',
            '--report','/private/tmp/unused-pinning.json','--native-secret','--prepare-funding',
            '--settle','--protective-refund-pinning']
        for flags in [[],['--refund-first','always'],
                      ['--refund-first','never','--protective-refund-cli','/missing-cli']]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--protective-refund-pinning requires --protective-refund-cli --refund-first always',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_affordable_descendant_requires_full_pinning_mode_before_nodes(self):
        script=Path(__file__).resolve().parents[1]/'regtest/continuous_negotiation.py'
        base=[sys.executable,str(script),'--bitcoin','/missing-btc','--purity','/missing-pur',
            '--report','/private/tmp/unused-affordable.json','--native-secret','--prepare-funding',
            '--settle','--protective-refund-affordable-descendant']
        for flags in [[],['--refund-first','always','--protective-refund-cli','/missing-cli']]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--protective-refund-affordable-descendant requires --protective-refund-pinning',result.stderr)
            self.assertEqual(result.stdout,'')
