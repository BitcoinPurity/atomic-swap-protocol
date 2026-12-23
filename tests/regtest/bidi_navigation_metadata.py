"""Project pinned Playwright BiDi debug lines into navigation metadata only."""
import json
import math
import re
from urllib.parse import urlsplit


COMMANDS = {'browsingContext.navigate', 'browsingContext.create', 'browsingContext.close',
            'browser.createUserContext', 'browser.removeUserContext', 'session.subscribe'}
EVENTS = {'browsingContext.contextCreated', 'browsingContext.contextDestroyed',
          'browsingContext.navigationStarted', 'browsingContext.navigationCommitted',
          'browsingContext.domContentLoaded', 'browsingContext.load',
          'browsingContext.navigationAborted', 'browsingContext.navigationFailed',
          'browsingContext.userPromptOpened', 'browsingContext.userPromptClosed',
          'network.beforeRequestSent', 'network.responseStarted',
          'network.responseCompleted', 'network.fetchError'}


class NavigationMetadata:
    def __init__(self, public_paths):
        self.public_paths = frozenset(public_paths)
        self.pending = {}

    def parse(self, line):
        match = re.search(r'pw:protocol (SEND ►|◀ RECV) (\{.*\})\s*$', line)
        if not match:
            return None
        try:
            value = json.loads(match[2])
        except (ValueError, TypeError):
            return None
        sending = match[1] == 'SEND ►'
        command_id = value.get('id')
        valid_id = type(command_id) is int and 0 <= command_id <= 2**53 - 1
        if sending:
            method = value.get('method')
            if method not in COMMANDS or not valid_id:
                return None
            self.pending[command_id] = method
            data = value.get('params', {})
        elif value.get('type') == 'event':
            method = value.get('method')
            if method not in EVENTS:
                return None
            data = value.get('params', {})
        else:
            if not valid_id or value.get('type') not in {'success', 'error'}:
                return None
            method = self.pending.pop(command_id, None)
            if method is None:
                return None
            data = value.get('result', {}) if value['type'] == 'success' else {}
        if not isinstance(data, dict):
            data = {}
        row = {'direction': 'send' if sending else 'receive', 'method': method}
        if valid_id:
            row['id'] = command_id
        if not sending and value.get('type') in {'success', 'error'}:
            row['type'] = value['type']
        for key in ['context', 'navigation', 'userContext']:
            candidate = data.get(key)
            if isinstance(candidate, str) and re.fullmatch(
                    r'(?:[0-9]{1,20}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|default)', candidate):
                row[key] = candidate
        timestamp = data.get('timestamp')
        if type(timestamp) in {int, float} and math.isfinite(timestamp) and timestamp >= 0:
            row['timestamp'] = timestamp
        request = data.get('request', {})
        url = data.get('url', request.get('url') if isinstance(request, dict) else None)
        if isinstance(url, str):
            try:
                parsed = urlsplit(url)
                if (parsed.scheme == 'http' and parsed.netloc == '127.0.0.1:18080'
                        and parsed.path in self.public_paths):
                    row['path'] = parsed.path
                elif url == 'about:blank':
                    row['path'] = url
            except ValueError:
                pass
        response = data.get('response', {})
        status = response.get('status') if isinstance(response, dict) else None
        if type(status) is int and 100 <= status <= 599:
            row['status'] = status
        if method == 'browsingContext.navigate' and data.get('wait') in {'none', 'interactive', 'complete'}:
            row['wait'] = data['wait']
        if method == 'browsingContext.userPromptOpened' and data.get('type') in {'alert', 'beforeunload', 'confirm', 'prompt'}:
            row['prompt_type'] = data['type']
        if method == 'session.subscribe' and isinstance(data.get('events'), list):
            row['events'] = sorted({v for v in data['events'] if isinstance(v, str) and v in EVENTS})
        return row
