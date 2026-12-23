import argparse
import ast
import base64
import copy
import contextlib
import importlib
import io
import json
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
DRIVER = ROOT / 'tests/regtest/browser_chain_live.py'


class ReaderRuntimeEvidenceTests(unittest.TestCase):
    def setUp(self):
        with patch.object(sys, 'path', [str(DRIVER.parent), *sys.path]):
            self.validate = getattr(importlib.import_module('browser_chain_live'), 'validate_reader_runtime_results')
        self.runtime = {'engine': 'chromium', 'version': 'reader-unit-version', 'user_agent': 'owned-reader-unit',
                        **{k: True for k in ['secure_context', 'web_crypto', 'indexed_db', 'web_locks', 'websocket', 'native_wallet']}}

    def results(self, runtime=None):
        record = self.runtime if runtime is None else runtime
        body = base64.b64encode(json.dumps(record).encode()).decode()
        return [{'status': 'passed', 'attachments': [
            {'name': 'verified-reader-runtime', 'contentType': 'application/json', 'body': body},
            {'name': 'other-existing-evidence', 'body': 'retained'},
        ]} for _ in range(11)]

    def test_all_eleven_runtime_records_bind_the_requested_engine(self):
        for engine in ['chromium', 'firefox', 'webkit']:
            with self.subTest(engine=engine):
                runtime = {**self.runtime, 'engine': engine}
                self.assertEqual(self.validate(self.results(runtime), engine), [runtime] * 11)

    def test_global_runtime_coverage_must_be_exact(self):
        values = self.results()
        for result in [None, {}, [], values[:-1], values + [values[0]]]:
            with self.subTest(result_type=type(result).__name__), self.assertRaises(ValueError):
                self.validate(result, 'chromium')

    def test_each_test_requires_one_runtime_attachment(self):
        for mode in ['missing', 'duplicate', 'not-list', 'wrong-content-type']:
            results = self.results()
            if mode == 'missing': results[0]['attachments'].pop(0)
            elif mode == 'duplicate': results[0]['attachments'].append(copy.deepcopy(results[0]['attachments'][0]))
            elif mode == 'not-list': results[0]['attachments'] = None
            else: results[0]['attachments'][0]['contentType'] = 'text/plain'
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                self.validate(results, 'chromium')

    def test_failed_skipped_or_missing_test_status_is_not_runtime_acceptance(self):
        for status in ['failed', 'skipped', 'timedOut', None]:
            results = self.results(); results[3]['status'] = status
            with self.subTest(status=status), self.assertRaises(ValueError):
                self.validate(results, 'chromium')

    def test_invalid_runtime_body_is_rejected(self):
        for body in [None, {}, '***', base64.b64encode(b'not json').decode(), base64.b64encode(b'null').decode()]:
            results = self.results(); results[4]['attachments'][0]['body'] = body
            with self.subTest(body_type=type(body).__name__), self.assertRaises(ValueError):
                self.validate(results, 'chromium')

    def test_report_cannot_claim_a_different_engine(self):
        for expected in ['firefox', 'webkit', 'safari', '']:
            with self.subTest(expected=expected), self.assertRaises(ValueError):
                self.validate(self.results(), expected)

    def test_capabilities_and_record_shape_remain_strict(self):
        for field in ['secure_context', 'web_crypto', 'indexed_db', 'web_locks', 'websocket', 'native_wallet']:
            for value in [False, 1, None]:
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    self.validate(self.results({**self.runtime, field: value}), 'chromium')
        for runtime in [{k: v for k, v in self.runtime.items() if k != 'version'},
                        {**self.runtime, 'version': ''}, {**self.runtime, 'user_agent': ''},
                        {**self.runtime, 'unrecognized': True}]:
            with self.assertRaises(ValueError):
                self.validate(self.results(runtime), 'chromium')

    def test_runtime_cannot_change_version_or_agent_between_cases(self):
        for field in ['version', 'user_agent']:
            results = self.results()
            replacement = {**self.runtime, field: 'other-reader-runtime'}
            results[-1] = self.results(replacement)[-1]
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.validate(results, 'chromium')
