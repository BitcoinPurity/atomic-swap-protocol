import ast
from pathlib import Path
import re
import unittest


class ElectrumOnlySourceTests(unittest.TestCase):
    root = Path(__file__).resolve().parents[2]

    def test_project_has_no_core_rpc_calls(self):
        calls = []
        for directory in ('tools', 'tests', 'docs'):
            for source in (self.root / directory).rglob('*.py'):
                for node in ast.walk(ast.parse(source.read_bytes(), str(source))):
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'rpc':
                        calls.append(f'{source.relative_to(self.root)}:{node.lineno}')
        self.assertEqual(calls, [])

    def test_application_sources_have_no_core_transport(self):
        legacy = re.compile(r'\b(?:CoreBackend|rpc_url|PURITY_NODE_URL|PURITY_NODE_COOKIE|testmempoolaccept|getblock|bitcoin-cli)\b')
        directories = ('web/src', 'swap/backends/src', 'swap/runtime/src', 'bindings/wasm/src', 'tools')
        matches = []
        for directory in directories:
            for source in (self.root / directory).rglob('*'):
                if source.suffix in {'.rs', '.ts', '.mjs', '.py', '.sh'} and source.is_file():
                    for line, text in enumerate(source.read_text().splitlines(), 1):
                        if legacy.search(text):
                            matches.append(f'{source.relative_to(self.root)}:{line}')
        self.assertEqual(matches, [])
