import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from bidi_navigation_metadata import NavigationMetadata


class NavigationMetadataTests(unittest.TestCase):
    def setUp(self):
        self.reader = NavigationMetadata({'/trading.html', '/dist/local-wallet.js'})

    def line(self, message, send=False):
        return '2026-10-24T00:00:00.000Z pw:protocol ' + ('SEND ► ' if send else '◀ RECV ') + json.dumps(message)

    def test_navigation_projects_only_context_wait_and_public_path(self):
        row = self.reader.parse(self.line({'id': 7, 'method': 'browsingContext.navigate', 'params': {
            'context': '12', 'url': 'http://127.0.0.1:18080/trading.html?token=PRIVATE-MARKER',
            'wait': 'complete', 'secret': 'PRIVATE-MARKER'}}, True))
        self.assertEqual(row, {'direction': 'send', 'method': 'browsingContext.navigate', 'id': 7,
                              'context': '12', 'path': '/trading.html', 'wait': 'complete'})

    def test_script_arguments_and_results_are_never_recorded(self):
        self.assertIsNone(self.reader.parse(self.line({'id': 3, 'method': 'script.callFunction',
                          'params': {'functionDeclaration': 'PRIVATE-MARKER'}}, True)))
        self.assertIsNone(self.reader.parse(self.line({'type': 'success', 'id': 3,
                          'result': {'value': 'PRIVATE-MARKER'}})))

    def test_success_response_drops_data_and_is_bound_to_navigation(self):
        self.reader.parse(self.line({'id': 1, 'method': 'browsingContext.navigate', 'params': {}}, True))
        row = self.reader.parse(self.line({'id': 1, 'type': 'success', 'result': {
            'navigation': '123e4567-e89b-12d3-a456-426614174000', 'context': '1',
            'data': 'PRIVATE-MARKER'}}))
        self.assertEqual(set(row), {'direction', 'method', 'id', 'type', 'navigation', 'context'})
        self.assertIsNone(self.reader.parse(self.line({'id': 1, 'type': 'success', 'result': {}})))

    def test_network_metadata_drops_headers_body_query_and_remote_urls(self):
        row = self.reader.parse(self.line({'type': 'event', 'method': 'network.responseCompleted',
              'params': {'context': '2', 'timestamp': 100, 'request': {'url':
              'http://127.0.0.1:18080/dist/local-wallet.js?secret=PRIVATE-MARKER', 'headers':
              ['PRIVATE-MARKER']}, 'response': {'status': 200, 'body': 'PRIVATE-MARKER'}}}))
        self.assertEqual(row, {'direction': 'receive', 'method': 'network.responseCompleted',
                         'context': '2', 'timestamp': 100, 'path': '/dist/local-wallet.js', 'status': 200})
        row = self.reader.parse(self.line({'type': 'event', 'method': 'network.beforeRequestSent',
              'params': {'context': '2', 'request': {'url': 'https://private.invalid/PRIVATE-MARKER'}}}))
        self.assertEqual(row, {'direction': 'receive', 'method': 'network.beforeRequestSent', 'context': '2'})

    def test_load_events_keep_navigation_and_drop_text(self):
        row = self.reader.parse(self.line({'type': 'event', 'method': 'browsingContext.load',
              'params': {'context': '2', 'timestamp': 100, 'url': 'about:blank', 'text': 'PRIVATE-MARKER'}}))
        self.assertEqual(row, {'direction': 'receive', 'method': 'browsingContext.load',
                              'context': '2', 'timestamp': 100, 'path': 'about:blank'})

    def test_invalid_identifiers_and_types_are_not_echoed(self):
        row = self.reader.parse(self.line({'type': 'event', 'method': 'browsingContext.userPromptOpened',
              'params': {'context': 'PRIVATE-MARKER', 'type': 'beforeunload',
                         'message': 'PRIVATE-MARKER', 'timestamp': True}}))
        self.assertEqual(row, {'direction': 'receive', 'method': 'browsingContext.userPromptOpened',
                              'prompt_type': 'beforeunload'})

    def test_error_response_never_exposes_error_text(self):
        self.reader.parse(self.line({'id': 2, 'method': 'browsingContext.close', 'params': {'context': '1'}}, True))
        row = self.reader.parse(self.line({'id': 2, 'type': 'error', 'error': 'PRIVATE-MARKER',
                                         'message': 'PRIVATE-MARKER', 'stacktrace': 'PRIVATE-MARKER'}))
        self.assertEqual(row, {'direction': 'receive', 'method': 'browsingContext.close', 'id': 2, 'type': 'error'})

    def test_unrelated_malformed_or_truncated_logs_are_dropped(self):
        for text in ['PRIVATE-MARKER', 'pw:protocol ◀ RECV {broken',
                     'pw:protocol ◀ RECV {"id":1} <<<<<( LOG TRUNCATED )>>>>> {}',
                     self.line({'type': 'event', 'method': 'script.message', 'params': {'data': 'PRIVATE-MARKER'}})]:
            with self.subTest(text=text): self.assertIsNone(self.reader.parse(text))


if __name__ == '__main__': unittest.main()
