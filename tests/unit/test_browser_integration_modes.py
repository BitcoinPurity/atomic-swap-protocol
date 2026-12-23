import ast
import hashlib
import importlib.util
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace


class IntegratedMarketModes(unittest.TestCase):
    def test_ci_builds_generated_modules_before_running_checks(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        check_job = workflow.split('  check:\n', 1)[1].split('  fuzz-smoke:', 1)[0]
        commands = re.findall(r'^      - run: (.+)$', check_job, re.MULTILINE)
        wasm = commands.index('bash tools/build-wasm.sh')
        web = commands.index('npm run web:build')
        checks = commands.index('npm run check')
        self.assertLess(wasm, web)
        self.assertLess(web, checks, 'default checks import the generated Web and Node Wasm modules')

    def test_ci_scans_both_lockfiles_and_npm_for_advisories(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:\n|\Z)', workflow.split('\njobs:\n', 1)[1],
                               re.MULTILINE | re.DOTALL))
        commands = re.findall(r'^      - run: (.+)$', jobs['advisories'], re.MULTILINE)
        install = commands.index('cargo install cargo-audit --version 0.23.0 --locked')
        self.assertLess(install, commands.index('cargo audit'))
        self.assertLess(install, commands.index('cargo audit --file fuzz/Cargo.lock'))
        self.assertLess(commands.index('npm ci --ignore-scripts'), commands.index('npm audit'))

    def test_ci_runs_integration_in_its_own_job_and_no_browser_suite(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:\n|\Z)', workflow.split('\njobs:\n', 1)[1],
                               re.MULTILINE | re.DOTALL))
        commands = {name: re.findall(r'^      - run: (.+)$', body, re.MULTILINE) for name, body in jobs.items()}
        self.assertNotIn('npm run test:integration', commands['check'])
        integration = commands['integration']
        run = integration.index('bash tools/ci-timeout.sh 10800 npm run test:integration')
        for prerequisite in ('cargo build --locked -p purity-chain-backends',
                             'bash tools/build-wasm.sh', 'npm run web:build'):
            self.assertLess(integration.index(prerequisite), run)
        for command in [c for job in commands.values() for c in job]:
            for local_only in ('test:browser', 'playwright'):
                self.assertNotIn(local_only, command, 'the browser end-to-end suite runs locally only')

    def test_ci_runs_regtest_scripts_in_their_own_job(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:\n|\Z)', workflow.split('\njobs:\n', 1)[1],
                               re.MULTILINE | re.DOTALL))
        self.assertNotIn('tests/regtest/', jobs['check'].replace('tests/regtest/native_fee_probe_contract.py', '')
                         .replace('tests/regtest/browser_fee_probe_contract.py', ''))
        regtest = jobs['regtest']
        for script in ('tests/regtest/signed_two_leg.py', 'tests/regtest/guarded_cancel.py',
                       'tests/regtest/browser_recovery_pool_live.py', 'tests/regtest/mempool_fee_semantics.py'):
            self.assertIn(script, regtest)
        self.assertLess(regtest.index('cargo build --locked -p purity-chain-backends'),
                        regtest.index('tests/regtest/signed_two_leg.py'))
        self.assertLess(regtest.index('npm run web:build'), regtest.index('tests/regtest/browser_recovery_pool_live.py'))

    def test_ci_builds_regtest_helpers_with_optimization(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:\n|\Z)', workflow.split('\njobs:\n', 1)[1],
                               re.MULTILINE | re.DOTALL))
        regtest = jobs['regtest']
        env = re.search(r'^    env:\n((?:      .+\n)+)', regtest, re.MULTILINE)
        self.assertIsNotNone(env, 'the regtest job sets a job-level environment')
        # The helper binaries are CPU-bound and single-threaded; opt-level 0 makes the job take hours.
        self.assertIn("CARGO_PROFILE_DEV_OPT_LEVEL: '2'", env.group(1))
        self.assertLess(regtest.index('    env:'), regtest.index('    steps:'))
        for name in ('check', 'integration'):
            self.assertNotIn('CARGO_PROFILE_DEV_OPT_LEVEL', jobs[name])

    def test_ci_refund_preparation_modes_pass_the_script_argument_checks(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/check.yml').read_text()
        commands = re.findall(r'python3 (tests/regtest/durable_refund_preparation\.py .+)', workflow)
        self.assertTrue(commands)
        with tempfile.TemporaryDirectory() as folder:
            existing = Path(folder) / 'existing.json'
            existing.write_text('unchanged')
            for command in commands:
                argv = command.split()
                argv[argv.index('--report') + 1] = str(existing)
                result = subprocess.run([sys.executable, *argv], cwd=root, capture_output=True, text=True,
                                        timeout=30)
                # The report check runs after every mode check, so reaching it means the modes are valid.
                self.assertEqual(result.returncode, 2, command)
                self.assertIn('report must be new', result.stderr, command)
            self.assertEqual(existing.read_text(), 'unchanged')
