import ast
import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


class CoreBrowserRuntimeContracts(unittest.TestCase):
    regtest = Path(__file__).parents[1] / 'regtest'
    owned = Path('/private/tmp/purity-owned-browser-unit')

    def selection(self, driver=None, engine='chromium', environment=None, discovered=None, peer_engine=None):
        path = self.regtest / (driver or 'browser_runtime.py')
        spec = importlib.util.spec_from_file_location('runtime_driver_contract', path)
        module = importlib.util.module_from_spec(spec)
        with patch.object(sys, 'path', [str(self.regtest), *sys.path]):
            spec.loader.exec_module(module)
        if driver is None:
            with patch.dict(os.environ, environment or {}, clear=True), patch(
                    'subprocess.check_output', return_value=str(discovered)):
                executable, runtime_root = module.resolve_browser_runtime(engine)
                resolved = {'executable': executable, 'runtime_root': runtime_root, 'programs': {engine: executable}}
                if peer_engine:
                    peer_executable, peer_root = module.resolve_browser_runtime(peer_engine)
                    resolved['programs'][peer_engine] = peer_executable
                    resolved['peer_runtime_root'] = peer_root
                return resolved
        main = next(n for n in ast.parse(path.read_text()).body
                    if isinstance(n, ast.FunctionDef) and n.name == 'main')
        statements = []
        for node in ast.walk(main):
            if isinstance(node, ast.ImportFrom) and node.module == 'browser_runtime':
                statements.append(node)
            if not isinstance(node, ast.Assign):
                continue
            targets = {n.id for target in node.targets for n in ast.walk(target)
                       if isinstance(n, ast.Name)}
            browser_env = (targets == {'env'} and isinstance(node.value, ast.Dict)
                           and any(isinstance(k, ast.Constant)
                                   and k.value == 'PURITY_WALLET_BALANCE_FIXTURE'
                                   for k in node.value.keys if k is not None))
            if targets & {'executable', 'runtime_root', 'peer_executable', 'peer_runtime_root', 'programs'} or browser_env:
                statements.append(node)
        statements.sort(key=lambda n: n.lineno)
        namespace = {**vars(module), 'args': SimpleNamespace(
            browser=engine, peer_browser=peer_engine, bitcoin='/unit/bitcoin', purity='/unit/purity',
            chain_access='/unit/chain-access', helper='/unit/regtest-fixture'),
            'fixture': Path('/unit/public-fixture.json'), 'directory': Path('/unit')}
        with patch.dict(os.environ, environment or {}, clear=True), patch(
                'subprocess.check_output', return_value=str(discovered)), patch(
                'shutil.which', return_value='/unit/node'), patch.object(
                sys, 'path', [str(self.regtest), *sys.path]):
            exec(compile(ast.Module(statements, type_ignores=[]), str(path), 'exec'), namespace)
        return namespace

    def test_owned_chromium_primary_and_firefox_peer_record_distinct_programs(self):
        chrome = self.owned / 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome'
        firefox = self.owned / 'firefox-1509/firefox/firefox'
        selected = self.selection(None, 'chromium', {
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_CHROMIUM_EXECUTABLE': str(chrome)},
            firefox, 'firefox')
        self.assertEqual(selected['programs']['chromium'], str(chrome))
        self.assertEqual(selected['programs']['firefox'], str(firefox))
        self.assertEqual(selected['peer_runtime_root'], self.owned / 'firefox-1509')

    def test_owned_firefox_primary_preserves_chromium_peer_executable_override(self):
        chrome = self.owned / 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome'
        firefox = self.owned / 'firefox-1509/firefox/firefox'
        selected = self.selection(None, 'firefox', {
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_CHROMIUM_EXECUTABLE': str(chrome)},
            firefox, 'chromium')
        self.assertEqual(selected['programs']['firefox'], str(firefox))
        self.assertEqual(selected['programs']['chromium'], str(chrome))
        self.assertEqual(selected['peer_runtime_root'], self.owned / 'chromium-1208')

    def owned_case(self, engine, executable):
        executable = self.owned / executable
        environment = {'PLAYWRIGHT_BROWSERS_PATH': str(self.owned)}
        if engine == 'chromium':
            environment['PURITY_CHROMIUM_EXECUTABLE'] = str(executable)
        selected = self.selection(None, engine, environment, executable)
        self.assertEqual(selected['executable'], str(executable))
        self.assertEqual(selected['programs'][engine], str(executable))
        self.assertEqual(selected['runtime_root'], self.owned / executable.relative_to(self.owned).parts[0])

    def test_funding_uses_explicit_owned_chromium_and_engine_directory(self):
        self.owned_case('chromium', 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome')

    def test_funding_discovers_owned_chromium_when_override_is_absent(self):
        executable = self.owned / 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome'
        selected = self.selection(None, environment={
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned)}, discovered=executable)
        self.assertEqual(selected['executable'], str(executable))
        self.assertEqual(selected['runtime_root'], self.owned / 'chromium-1208')

    def test_funding_discovers_owned_firefox_without_cache_directory_name(self):
        self.owned_case('firefox', 'firefox-1509/firefox/Nightly.app/Contents/MacOS/firefox')

    def test_funding_discovers_owned_webkit_without_cache_directory_name(self):
        self.owned_case('webkit', 'webkit-2248/pw_run.sh')

    def test_balance_records_configured_chromium_binary(self):
        executable = str(self.owned / 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome')
        selected = self.selection('browser_wallet_balance_live.py', environment={
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_CHROMIUM_EXECUTABLE': executable})
        self.assertEqual(selected['programs']['chromium'], executable)

    def test_balance_launches_the_exact_recorded_chromium_binary(self):
        executable = str(self.owned / 'chromium-1208/chrome/Testing.app/Contents/MacOS/Chrome')
        selected = self.selection('browser_wallet_balance_live.py', environment={
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_CHROMIUM_EXECUTABLE': executable})
        self.assertEqual(selected['env']['PURITY_CHROMIUM_EXECUTABLE'], executable)
        self.assertEqual(selected['env']['PURITY_CHROMIUM_EXECUTABLE'], selected['programs']['chromium'])

    def test_default_chromium_contract_remains_compatible(self):
        selected = self.selection()
        self.assertEqual(selected['executable'], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
        self.assertEqual(selected['runtime_root'], Path('/Applications/Google Chrome.app'))

    def test_explicit_chromium_without_shared_browser_path_uses_its_own_bundle(self):
        executable = '/private/tmp/owned/Testing.app/Contents/MacOS/Chrome'
        selected = self.selection(None, environment={
            'PURITY_CHROMIUM_EXECUTABLE': executable})
        self.assertEqual(selected['executable'], executable)
        self.assertEqual(selected['runtime_root'], Path('/private/tmp/owned/Testing.app'))

    def test_legacy_firefox_cache_contract_remains_compatible(self):
        executable = '/private/tmp/unit/ms-playwright/firefox-1509/firefox/firefox'
        selected = self.selection(None, 'firefox', discovered=executable)
        self.assertEqual(selected['executable'], executable)
        self.assertEqual(selected['runtime_root'], Path('/private/tmp/unit/ms-playwright/firefox-1509'))

    def test_legacy_webkit_cache_contract_remains_compatible(self):
        executable = '/private/tmp/unit/ms-playwright/webkit-2248/pw_run.sh'
        selected = self.selection(None, 'webkit', discovered=executable)
        self.assertEqual(selected['executable'], executable)
        self.assertEqual(selected['runtime_root'], Path('/private/tmp/unit/ms-playwright/webkit-2248'))

    def test_conflicting_owned_root_and_executable_cannot_select_a_system_browser(self):
        with self.assertRaises(ValueError):
            self.selection(None, environment={
                'PLAYWRIGHT_BROWSERS_PATH': str(self.owned),
                'PURITY_CHROMIUM_EXECUTABLE': '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})

    def test_balance_driver_captures_the_shared_runtime_selector_source(self):
        tree = ast.parse((self.regtest / 'browser_wallet_balance_live.py').read_text())
        self.assertIn('tests/regtest/browser_runtime.py', [n.value for n in ast.walk(tree)
                      if isinstance(n, ast.Constant) and isinstance(n.value, str)])

    def test_default_check_executes_runtime_contracts(self):
        scripts = json.loads(Path('package.json').read_text())['scripts']
        self.assertIn('npm run test:fixtures', scripts['check'])
        self.assertIn('test_browser_runtime.py', scripts['test:fixtures'])

    def test_explicit_owned_stock_firefox_is_recorded_as_primary(self):
        stock = self.owned / 'stock-firefox-147/Firefox.app/Contents/MacOS/firefox'
        selected = self.selection(None, 'firefox', {
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_FIREFOX_EXECUTABLE': str(stock)},
            self.owned / 'firefox-1509/firefox/firefox')
        self.assertEqual(selected['programs']['firefox'], str(stock))
        self.assertEqual(selected['runtime_root'], self.owned / 'stock-firefox-147')

    def test_explicit_owned_stock_firefox_is_recorded_as_peer(self):
        stock = self.owned / 'stock-firefox-147/Firefox.app/Contents/MacOS/firefox'
        selected = self.selection(None, 'chromium', {
            'PLAYWRIGHT_BROWSERS_PATH': str(self.owned), 'PURITY_FIREFOX_EXECUTABLE': str(stock),
            'PURITY_CHROMIUM_EXECUTABLE': str(self.owned / 'chromium-1208/chrome')},
            self.owned / 'firefox-1509/firefox/firefox', 'firefox')
        self.assertEqual(selected['programs']['firefox'], str(stock))
        self.assertEqual(selected['peer_runtime_root'], self.owned / 'stock-firefox-147')

    def test_stock_firefox_outside_owned_root_cannot_be_recorded_as_bundled(self):
        with self.assertRaises(ValueError):
            self.selection(None, 'firefox', {
                'PLAYWRIGHT_BROWSERS_PATH': str(self.owned),
                'PURITY_FIREFOX_EXECUTABLE': '/Applications/Firefox.app/Contents/MacOS/firefox'},
                self.owned / 'firefox-1509/firefox/firefox')

    def test_explicit_stock_firefox_without_owned_root_uses_its_exact_bundle(self):
        stock = '/private/tmp/stock-firefox/Firefox.app/Contents/MacOS/firefox'
        selected = self.selection(None, 'firefox', {
            'PURITY_FIREFOX_EXECUTABLE': stock},
            '/private/tmp/unit/ms-playwright/firefox-1509/firefox/firefox')
        self.assertEqual(selected['programs']['firefox'], stock)
        self.assertEqual(selected['runtime_root'], Path('/private/tmp/stock-firefox/Firefox.app'))

    def test_explicit_invalid_stock_firefox_path_is_rejected(self):
        for executable in ['', 'relative/firefox']:
            with self.subTest(executable=executable), self.assertRaises(ValueError):
                self.selection(None, 'firefox', {
                    'PLAYWRIGHT_BROWSERS_PATH': str(self.owned),
                    'PURITY_FIREFOX_EXECUTABLE': executable},
                    self.owned / 'firefox-1509/firefox/firefox')
