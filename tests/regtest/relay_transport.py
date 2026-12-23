"""Real loopback Nostr relays and independent JS HPKE public fixtures for regtest."""
import json
import os
import shutil
import socket
import subprocess
import time


def nak_binary():
    found = os.environ.get('PURITY_NAK') or shutil.which('nak') or os.path.expanduser('~/go/bin/nak')
    if not os.path.isfile(found):
        raise RuntimeError('nak relay binary required; see docs/development.md')
    return found


class Relay:
    def __init__(self, root, binary=None):
        self.root, self.binary = root, binary or nak_binary()
        self.url, self.process, self.log = None, None, None

    def start(self):
        if self.url:
            port = int(self.url.removeprefix('ws://127.0.0.1:').removesuffix('/ws'))
        else:
            with socket.socket() as probe:
                probe.bind(('127.0.0.1', 0))
                port = probe.getsockname()[1]
        self.log = self.root.open('w')
        self.process = subprocess.Popen([self.binary, 'serve', '--hostname', '127.0.0.1', '--port', str(port)],
            stdin=subprocess.DEVNULL, stdout=self.log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError('regtest relay exited during startup')
            try:
                socket.create_connection(('127.0.0.1', port), timeout=0.2).close()
                self.url = f'ws://127.0.0.1:{port}/ws'
                return
            except OSError:
                time.sleep(0.05)
        raise RuntimeError('regtest relay startup timeout')

    def stop(self):
        if self.process is not None:
            self.process.terminate()
            self.process.wait(timeout=15)
            self.process = None
        if self.log is not None:
            self.log.close()
            self.log = None

    def publish(self, inner=None, contact=None, outer=None, corrupt=False):
        result = subprocess.run(['node','tests/regtest/private_relay_publish.mjs'],
            input=json.dumps({'url':self.url,'inner':inner,'contact':contact,'outer':outer,'corrupt':corrupt}),
            text=True,capture_output=True,env={**os.environ,'PURITY_PUBLIC_REGTEST_FIXTURES':'1'},timeout=30,check=True)
        return json.loads(result.stdout)['event']

    def fetch_private(self, contact, exclude_event_ids=(), include_cursors=False, after_cursor=None, limit=64):
        result = subprocess.run(['node', 'tests/regtest/private_relay_publish.mjs'],
            input=json.dumps({'operation':'fetch','url':self.url,'contact':contact,'exclude_event_ids':list(exclude_event_ids),'include_cursors':include_cursors,'after_cursor':after_cursor,'limit':limit}),
            text=True,capture_output=True,env={**os.environ,'PURITY_PUBLIC_REGTEST_FIXTURES':'1'},timeout=30,check=True)
        payload=json.loads(result.stdout)
        return payload if include_cursors else payload['messages']

    def fetch_public_receipts(self):
        result = subprocess.run(['node', 'tests/regtest/public_relay_fetch.mjs'],
            input=json.dumps({'url': self.url}), text=True, capture_output=True,
            env={**os.environ, 'PURITY_PUBLIC_REGTEST_FIXTURES': '1'}, timeout=15, check=True)
        return json.loads(result.stdout)['events']
