import concurrent.futures
from contextlib import closing, contextmanager
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, patch

SPEC = importlib.util.spec_from_file_location('browser_static_server', Path(__file__).parents[2] / 'tools/browser_static_server.py')
SERVER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SERVER)


class BrowserStaticTransport(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.data = b'export const value = 1;\n' * 32000
        (self.root / 'module.js').write_bytes(self.data)
        self.server = SERVER.create_server(self.root, 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.address = self.server.server_address

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.tmp.cleanup()

    def test_same_socket_serves_complete_modules_and_head(self):
        with closing(http.client.HTTPConnection(*self.address, timeout=10)) as client:
            client.request('GET', '/module.js')
            response = client.getresponse()
            self.assertEqual(response.version, 11)
            self.assertEqual(response.status, 200)
            self.assertFalse(response.will_close)
            self.assertIn('javascript', response.getheader('Content-Type'))
            self.assertEqual(int(response.getheader('Content-Length')), len(self.data))
            self.assertEqual(response.read(), self.data)
            sock = client.sock
            client.request('HEAD', '/module.js')
            response = client.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.read(), b'')
            self.assertIs(client.sock, sock)
            client.request('GET', '/module.js')
            self.assertEqual(client.getresponse().read(), self.data)
            self.assertIs(client.sock, sock)

    def test_static_reload_returns_current_module_even_with_cached_timestamp(self):
        with closing(http.client.HTTPConnection(*self.address, timeout=10)) as client:
            client.request('GET', '/module.js')
            original = client.getresponse()
            cached_modified = original.getheader('Last-Modified')
            self.assertEqual(original.read(), self.data)
            module = self.root / 'module.js'
            modified = module.stat()
            updated = b'export const value = 2;\n'
            module.write_bytes(updated)
            os.utime(module, ns=(modified.st_atime_ns, modified.st_mtime_ns))
            client.request('GET', '/module.js', headers={'If-Modified-Since': cached_modified})
            response = client.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            self.assertEqual(response.getheader('Content-Security-Policy'), "frame-ancestors 'none'")
            self.assertEqual(response.getheader('X-Frame-Options'), 'DENY')
            self.assertEqual(response.read(), updated)

    def test_parallel_module_fanout_and_404_do_not_truncate_or_poison_connections(self):
        def read(_):
            with closing(http.client.HTTPConnection(*self.address, timeout=10)) as client:
                client.request('GET', '/missing.js')
                response = client.getresponse()
                self.assertEqual(response.status, 404)
                response.read()
                client.request('GET', '/module.js')
                response = client.getresponse()
                self.assertEqual(response.status, 200)
                self.assertEqual(response.read(), self.data)
        with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
            list(pool.map(read, range(32)))
        self.assertEqual(self.address[0], '127.0.0.1')


class ElectrumWalletOutputs(unittest.TestCase):
    def setUp(self):
        pools = {chain: SERVER.LifoQueue(maxsize=2) for chain in SERVER.SIGNET_ELECTRUM}
        self.enterContext(patch.object(SERVER, 'ELECTRUM_IDLE', pools))
        def close_idle():
            for pool in pools.values():
                while not pool.empty():
                    pool.get_nowait()[2].close()
        self.addCleanup(close_idle)

    def test_reuses_verified_tls_but_reads_each_tip_and_never_replays_a_broadcast(self):
        chain = 'purity'
        header = '55' * 80
        old_tip = {'height': 332000, 'hex': '11' * 80}
        new_tip = {'height': 332001, 'hex': '22' * 80}
        def connection(replies):
            stream = MagicMock()
            data = b''.join(json.dumps({'id': index, 'result': value}).encode() + b'\n'
                            for index, value in enumerate(replies, 1))
            stream.makefile.return_value.__enter__.return_value = io.BytesIO(data)
            return stream
        # The first idle socket closes before the next read. The second drops the broadcast reply.
        first = connection([['fixture', '1.4'], header, old_tip, new_tip])
        second = connection([['fixture', '1.4'], header, new_tip, new_tip])
        third = connection([['fixture', '1.4'], header, new_tip])
        with (patch.object(SERVER, 'SIGNET_ELECTRUM', {chain: ('fixture', 60002, SERVER.header_id(header))}),
              patch.object(SERVER.socket, 'create_connection') as connect,
              patch.object(SERVER.ssl, 'create_default_context') as tls):
            tls.return_value.wrap_socket.side_effect = [MagicMock(__enter__=lambda _, s=s: s) for s in (first, second, third)]
            self.assertEqual(SERVER.signet_electrum_tip(chain), old_tip['height'])
            self.assertEqual(SERVER.signet_electrum_tip(chain), new_tip['height'])
            self.assertEqual(connect.call_count, 1)
            self.assertEqual(SERVER.signet_electrum_tip(chain), new_tip['height'])
            result = SERVER.signet_electrum_broadcast(chain, '33' * 32, '44' * 20,
                                                     new_tip['height'], SERVER.header_id(new_tip['hex']))
            self.assertEqual(result['state'], 'unknown')
            self.assertEqual(connect.call_count, 2)
            self.assertEqual(SERVER.signet_electrum_tip(chain), new_tip['height'])
            self.assertEqual(connect.call_count, 3)
        methods = [json.loads(item.args[0])['method'] for s in (first, second, third) for item in s.sendall.call_args_list]
        self.assertEqual(methods.count('blockchain.transaction.broadcast'), 1)
        self.assertEqual(methods.count('blockchain.headers.subscribe'), 6)
        self.assertEqual(methods.count('blockchain.block.header'), 3)

    def test_idle_connection_is_exclusive_chain_bound_and_expires(self):
        opened, closed = [], []

        @contextmanager
        def connect(identity, deadline):
            serial = len(opened)
            opened.append(identity)
            try:
                yield lambda *args, **kwargs: serial
            finally:
                closed.append(serial)

        with patch.object(SERVER, '_electrum_connection', connect), patch.object(SERVER, 'monotonic', return_value=1) as clock:
            with SERVER.signet_electrum_call('purity') as a, SERVER.signet_electrum_call('purity') as b:
                self.assertEqual(a('blockchain.headers.subscribe', []), 0)
                self.assertEqual(b('blockchain.headers.subscribe', []), 1)
            with SERVER.signet_electrum_call('bitcoin') as c:
                self.assertEqual(c('blockchain.headers.subscribe', []), 2)
            with SERVER.signet_electrum_call('purity') as warm:
                self.assertEqual(warm('blockchain.headers.subscribe', []), 0)
            clock.return_value = 62
            with SERVER.signet_electrum_call('purity') as fresh:
                self.assertEqual(fresh('blockchain.headers.subscribe', []), 3)
        self.assertEqual(set(closed), {0, 1})
        self.assertEqual(opened, [SERVER.SIGNET_ELECTRUM[c] for c in ('purity', 'purity', 'bitcoin', 'purity')])

    def test_reads_only_the_two_median_time_windows_at_the_reported_spend(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        spend_height = 331000
        timestamps = [80, 30, 110, 40, 90, 10, 100, 60, 50, 70, 20, 120]
        headers = ['00' * 68 + timestamp.to_bytes(4, 'little').hex() + '00' * 8 for timestamp in timestamps]
        tip_hash = SERVER.header_id(tip['hex'])
        spend_hash = SERVER.header_id(headers[-1])
        for end in [tip, {**tip, 'hex': '22' * 80}]:
            with patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, {'count': 12, 'hex': ''.join(headers)}, end]
                if end is tip:
                    result = SERVER.signet_electrum_spend_time('bitcoin', 332000, tip_hash, spend_height, spend_hash)
                    self.assertEqual(result['parent_mtp'], 60)
                    self.assertEqual(result['block_mtp'], 60)
                    self.assertEqual(result['block_hash'], spend_hash)
                else:
                    with self.assertRaisesRegex(ValueError, 'tip changed'):
                        SERVER.signet_electrum_spend_time('bitcoin', 332000, tip_hash, spend_height, spend_hash)
                self.assertEqual([entry.args for entry in request.call_args_list], [
                    ('blockchain.headers.subscribe', []), ('blockchain.block.headers', [spend_height - 11, 12]),
                    ('blockchain.headers.subscribe', []),
                ])

    def test_requests_only_the_distinct_confirmed_positions_needed_by_the_wallet(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        prior = '44' * 80
        point = '22' * 32
        rows = [{'tx_hash': point, 'tx_pos': vout, 'height': height, 'value': 1234}
                for vout, height in enumerate([331999, 331999, 331998, 332000, 0, SERVER.SIGNET_FORK_HEIGHT - 1])]
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            request = connection.return_value.__enter__.return_value
            request.side_effect = [tip, rows, ['55' * 80, prior], tip]
            result = SERVER.signet_electrum_outputs('bitcoin', '33' * 32, include_positions=True)
        self.assertEqual([entry.args for entry in request.call_args_list], [
            ('blockchain.headers.subscribe', []), ('blockchain.scripthash.listunspent', ['33' * 32]),
            ('blockchain.block.header', [[331998], [331999]]), ('blockchain.headers.subscribe', []),
        ])
        self.assertEqual(request.call_args_list[2].kwargs, {'batch': True})
        self.assertEqual([output['block_hash'] for output in result['outputs']], [
            SERVER.header_id(prior), SERVER.header_id(prior), SERVER.header_id('55' * 80), SERVER.header_id(tip['hex']), None,
        ])

    def test_reads_confirmed_outputs_at_a_stable_tip(self):
        header = '11' * 80
        point = '22' * 32
        tip = {'height': 332000, 'hex': header}
        rows = [
            {'tx_hash': point, 'tx_pos': 1, 'height': 331999, 'value': 1234},
            {'tx_hash': point, 'tx_pos': 2, 'height': 0, 'value': 50},
        ]
        with patch.object(SERVER, 'signet_electrum_call', create=True) as connection:
            request = connection.return_value.__enter__.return_value
            request.side_effect = [tip, rows, tip]
            result = SERVER.signet_electrum_outputs('bitcoin', '33' * 32)
        self.assertEqual([args.args[0] for args in request.call_args_list], [
            'blockchain.headers.subscribe', 'blockchain.scripthash.listunspent', 'blockchain.headers.subscribe',
        ])
        self.assertEqual(request.call_args_list[1].args[1], ['33' * 32])
        self.assertEqual(result['height'], 332000)
        self.assertEqual(result['outputs'], [{'txid': point, 'vout': 1, 'height': 331999, 'amount_sat': 1234}])
        self.assertEqual(result['activation_block_hash'], SERVER.SIGNET_ELECTRUM['bitcoin'][2])

    def test_rejects_moved_tips_and_malformed_or_duplicate_outputs(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        row = {'tx_hash': '22' * 32, 'tx_pos': 1, 'height': 331999, 'value': 1234}
        for after, rows in [({**tip, 'hex': '22' * 80}, [row]), (tip, [row, row]),
                            (tip, [{**row, 'height': 332001}]), (tip, [{**row, 'value': -1}])]:
            with self.subTest(after=after, rows=rows), patch.object(SERVER, 'signet_electrum_call', create=True) as connection:
                connection.return_value.__enter__.return_value.side_effect = [tip, rows, after]
                with self.assertRaises(ValueError):
                    SERVER.signet_electrum_outputs('bitcoin', '33' * 32)

    def test_serves_only_exact_chain_and_script_hash_requests(self):
        with tempfile.TemporaryDirectory() as directory, SERVER.create_server(Path(directory), 0, True) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(SERVER, 'signet_electrum_outputs', create=True, return_value={'outputs': []}) as read:
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=5)) as client:
                        for body, expected in [({'chain': 'other', 'scripthash': '33' * 32}, 400),
                                               ({'chain': 'bitcoin', 'scripthash': '00'}, 400),
                                               ({'chain': 'purity', 'scripthash': '33' * 32}, 200)]:
                            client.request('POST', '/electrum/signet/outputs', json.dumps(body),
                                           {'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin'})
                            response = client.getresponse()
                            self.assertEqual(response.status, expected)
                            payload = response.read()
                            if expected == 200:
                                self.assertEqual(json.loads(payload), {'outputs': []})
                    read.assert_called_once_with(chain='purity', scripthash='33' * 32)
                    read.reset_mock()
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=5)) as client:
                        for include_positions, expected in [('true', 400), (True, 200)]:
                            client.request('POST', '/electrum/signet/outputs', json.dumps({
                                'chain': 'purity', 'scripthash': '33' * 32, 'include_positions': include_positions,
                            }), {'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin'})
                            response = client.getresponse()
                            self.assertEqual(response.status, expected)
                            response.read()
                    read.assert_called_once_with(chain='purity', scripthash='33' * 32, include_positions=True)
            finally:
                server.shutdown()
                thread.join()

    def test_transaction_uses_indexed_inclusion_and_raw_transaction_at_a_stable_tip(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, raw, height = '22' * 32, '44' * 22, 331999
        inclusion = {'block_height': height, 'pos': 1, 'merkle': []}
        header = '55' * 80
        for current, returned, valid in [(tip, inclusion, True), ({**tip, 'height': 332001}, inclusion, False),
                                         (tip, {**inclusion, 'block_height': height + 1}, False)]:
            with self.subTest(current=current, returned=returned), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, returned, raw, header, current]
                if not valid:
                    with self.assertRaises(ValueError):
                        SERVER.signet_electrum_transaction('bitcoin', height, txid)
                    continue
                result = SERVER.signet_electrum_transaction('bitcoin', height, txid)
                self.assertEqual(result['tx_hex'], raw)
                self.assertEqual(result['height'], height)
                self.assertEqual(result['position'], 1)
                self.assertEqual(result['block_hash'], SERVER.header_id(header))
                self.assertEqual([args.args[0] for args in request.call_args_list], [
                    'blockchain.headers.subscribe', 'blockchain.transaction.get_merkle', 'blockchain.transaction.get',
                    'blockchain.block.header', 'blockchain.headers.subscribe',
                ])

    def test_purity_ancestry_returns_exact_transaction_and_position_in_one_observation(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, raw, height = '22' * 32, '44' * 22, 331999
        block = SERVER.header_id('55' * 80)
        verbose = dict(txid=txid, hex=raw, confirmations=2, blockhash=block, in_active_chain=True)
        inclusion = {'block_height': height, 'pos': 2}
        for current, returned, position, valid in [
            (tip, verbose, inclusion, True), ({**tip, 'hex': '66' * 80}, verbose, inclusion, False),
            (tip, {**verbose, 'txid': 'aa' * 32}, inclusion, False),
            (tip, {**verbose, 'in_active_chain': False}, inclusion, False),
            (tip, verbose, {**inclusion, 'block_height': height - 1}, False),
        ]:
            with self.subTest(valid=valid, position=position), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, returned, position, current]
                if not valid:
                    with self.assertRaises(ValueError):
                        SERVER.signet_electrum_ancestry('purity', txid)
                    continue
                result = SERVER.signet_electrum_ancestry('purity', txid)
                self.assertEqual((result['txid'], result['height'], result['position'], result['tx_hex'], result['block_hash']),
                                 (txid, height, 2, raw, block))
                self.assertEqual([entry.args for entry in request.call_args_list], [
                    ('blockchain.headers.subscribe', []), ('blockchain.transaction.get', [txid, True]),
                    ('blockchain.transaction.get_merkle', [txid, height]), ('blockchain.headers.subscribe', []),
                ])

    def test_purity_ancestry_walk_pins_one_tip_and_batches_positions(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        child, parent, raw = '22' * 32, '33' * 32, '44' * 22
        block = SERVER.header_id('55' * 80)
        common = dict(hex=raw, blockhash=block, in_active_chain=True)
        chain = [dict(common, txid=child, confirmations=2, vin=[{'txid': parent}, {'txid': parent}]),
                 dict(common, txid=parent, confirmations=102, vin=[{'coinbase': '1234'}])]
        for after in [tip, {**tip, 'hex': '66' * 80}]:
            with self.subTest(stable=after == tip), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, *chain, [{'block_height': 331999, 'pos': 2},
                                                     {'block_height': 331899, 'pos': 0}], after]
                if after != tip:
                    with self.assertRaisesRegex(ValueError, 'tip changed'):
                        SERVER.signet_electrum_ancestry('purity', child, walk=True)
                    continue
                result = SERVER.signet_electrum_ancestry('purity', child, walk=True)
                self.assertEqual([(row['txid'], row['height'], row['position']) for row in result['transactions']],
                                 [(child, 331999, 2), (parent, 331899, 0)])
                connection.assert_called_once_with('purity')
                self.assertEqual([entry.args for entry in request.call_args_list], [
                    ('blockchain.headers.subscribe', []), ('blockchain.transaction.get', [child, True]),
                    ('blockchain.transaction.get', [parent, True]),
                    ('blockchain.transaction.get_merkle', [[child, 331999], [parent, 331899]]),
                    ('blockchain.headers.subscribe', []),
                ])
                self.assertEqual(request.call_args_list[3].kwargs, {'batch': True})

    def test_coinbase_reads_only_position_zero_at_a_stable_tip(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, raw, height = '22' * 32, '44' * 22, 331999
        for chain, position in [('bitcoin', txid), ('purity', {'tx_hash': txid})]:
            with self.subTest(chain=chain), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, position, raw, '55' * 80, tip]
                result = SERVER.signet_electrum_transaction(chain, height)
                self.assertEqual((result['txid'], result['position'], result['tx_hex']), (txid, 0, raw))
                self.assertEqual(request.call_args_list[1].args, ('blockchain.transaction.id_from_pos', [height, 0, False]))

    def test_nearby_ancestor_resolves_only_an_exact_earlier_confirmation(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, raw, header = '22' * 32, '33' * 20, '44' * 80
        reference, confirmed = 331652, 331621
        heights = list(range(reference - 1, reference - 33, -1))
        replies = [dict(id=i, result=result) for i,result in enumerate([
            ['fixture', '1.4'], '55' * 80, tip,
        ], start=1)]
        replies.append([dict(id=i, result={'block_height': confirmed, 'pos': 198}) if height == confirmed else
                        dict(id=i, error={'code': -32603, 'message': 'invalid confirmation height provided'})
                        for i,height in reversed(list(enumerate(heights, start=4)))])
        replies.extend(dict(id=i, result=result) for i,result in enumerate([raw, header, tip], start=36))
        with (patch.object(SERVER, 'SIGNET_ELECTRUM', {'bitcoin': ('fixture', 60602, SERVER.header_id('55' * 80))}),
              patch.object(SERVER, 'monotonic', return_value=0), patch.object(SERVER.socket, 'create_connection'),
              patch.object(SERVER.ssl, 'create_default_context') as tls):
            stream = tls.return_value.wrap_socket.return_value.__enter__.return_value
            stream.makefile.return_value.__enter__.return_value = io.BytesIO(b''.join(json.dumps(row).encode()+b'\n' for row in replies))
            result = SERVER.signet_electrum_transaction('bitcoin', reference, txid, ancestor_lookback=True)
        self.assertEqual((result['txid'], result['height'], result['position']), (txid, confirmed, 198))
        sent = [json.loads(call.args[0]) for call in stream.sendall.call_args_list]
        self.assertEqual([row['params'] for row in sent[3]], [[txid, height] for height in heights])
        self.assertEqual(sent[5]['params'], [confirmed])

    def test_script_status_reports_only_an_exact_confirmed_unspent_output(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, script = '22' * 32, '33' * 32
        history = [{'tx_hash': txid, 'height': tip['height']}]
        coin = {'tx_hash': txid, 'tx_pos': 1, 'height': tip['height'], 'value': 1000}
        for outputs, available in [([coin], True), ([{**coin, 'tx_pos': 2}], False), ([], False)]:
            with self.subTest(outputs=outputs), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, history, outputs, tip]
                result = SERVER.signet_electrum_position('purity', txid, script, 1)
                self.assertEqual((result['height'], result['vout'], result['available']), (tip['height'], 1, available))
                self.assertFalse(result['mempool'])
                self.assertEqual(request.call_args_list[1].args, ('blockchain.scripthash.get_history', [script]))
                self.assertEqual(request.call_args_list[2].args, ('blockchain.scripthash.listunspent', [script]))

    def test_position_finds_exact_transaction_in_large_mining_script_history(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, script, height = '22' * 32, '33' * 32, 327483
        block = '44' * 80
        history = [{'tx_hash': f'{index:064x}', 'height': height} for index in range(5343)]
        history.append({'tx_hash': txid, 'height': height})
        replies = b''.join(json.dumps({'id': index, 'result': result}).encode() + b'\n'
                           for index, result in enumerate([
                               ['fixture', '1.4'], '55' * 80, tip, history, block, tip,
                           ], start=1))
        self.assertGreater(len(replies), 65_536)
        with (patch.object(SERVER, 'SIGNET_ELECTRUM', {'purity': ('fixture', 60002, SERVER.header_id('55' * 80))}),
              patch.object(SERVER, 'monotonic', return_value=0), patch.object(SERVER.socket, 'create_connection'),
              patch.object(SERVER.ssl, 'create_default_context') as tls):
            stream = tls.return_value.wrap_socket.return_value.__enter__.return_value
            stream.makefile.return_value.__enter__.return_value = io.BytesIO(replies)
            result = SERVER.signet_electrum_position('purity', txid, script)
        self.assertEqual((result['height'], result['block_hash']), (height, SERVER.header_id(block)))
        self.assertFalse(result['mempool'])
        self.assertEqual([call.args[0] for call in stream.settimeout.call_args_list], [5, 5, 5, 12, 5, 5])

    def test_dusted_script_lists_stay_readable_and_overflow_is_reported_as_too_large(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        dust = [{'tx_hash': f'{index:064x}', 'tx_pos': 0, 'height': 331999, 'value': 330} for index in range(1, 301)]
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            connection.return_value.__enter__.return_value.side_effect = [tip, dust, tip]
            self.assertEqual(len(SERVER.signet_electrum_outputs('bitcoin', '33' * 32)['outputs']), 300)
        history = [{'tx_hash': row['tx_hash'], 'height': 331999} for row in dust]
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            connection.return_value.__enter__.return_value.side_effect = [tip, history, '44' * 22, '55' * 80, *['44' * 22] * 299, tip]
            self.assertEqual(len(SERVER.signet_electrum_history('purity', '77' * 32, 331999)['transactions']), 300)
        flood = [{'tx_hash': f'{index:064x}', 'tx_pos': 0, 'height': 331999, 'value': 330}
                 for index in range(1, SERVER.MAX_SCRIPT_LIST_ROWS + 2)]
        for read, rows in [(lambda: SERVER.signet_electrum_outputs('bitcoin', '33' * 32), flood),
                           (lambda: SERVER.signet_electrum_history('purity', '77' * 32, 331999), flood)]:
            with patch.object(SERVER, 'signet_electrum_call') as connection:
                connection.return_value.__enter__.return_value.side_effect = [tip, rows, tip]
                with self.assertRaisesRegex(ValueError, 'too large'):
                    read()

    def test_contract_mempool_fetches_only_unconfirmed_raw_from_selected_services_script_index(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        ids = ['22' * 32, '33' * 32]
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            request = connection.return_value.__enter__.return_value
            request.side_effect = [tip, [dict(tx_hash='66' * 32, height=331999),
                                         *(dict(tx_hash=txid, height=-i) for i, txid in enumerate(ids))],
                                   '44' * 22, '55' * 22, tip]
            result = SERVER.signet_electrum_history('bitcoin', '77' * 32)
        self.assertEqual(result['transactions'], [dict(txid=txid, tx_hex=raw * 22)
                                                  for txid, raw in zip(ids, ['44', '55'], strict=True)])
        self.assertEqual([call.args[0] for call in request.call_args_list], [
            'blockchain.headers.subscribe', 'blockchain.scripthash.get_history', 'blockchain.transaction.get',
            'blockchain.transaction.get', 'blockchain.headers.subscribe',
        ])

    def test_script_history_requests_only_confirmed_transactions_in_range(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        history = [{'tx_hash': '22' * 32, 'height': 331999}, {'tx_hash': '33' * 32, 'height': 0},
                   {'tx_hash': '66' * 32, 'height': 331998}]
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            request = connection.return_value.__enter__.return_value
            request.side_effect = [tip, history, '44' * 22, '55' * 80, tip]
            result = SERVER.signet_electrum_history('purity', '77' * 32, 331999)
        self.assertEqual(result['transactions'], [{'txid': '22' * 32, 'height': 331999, 'tx_hex': '44' * 22,
                                                  'block_hash': SERVER.header_id('55' * 80)}])
        self.assertEqual([call.args[0] for call in request.call_args_list], [
            'blockchain.headers.subscribe', 'blockchain.scripthash.get_history', 'blockchain.transaction.get',
            'blockchain.block.header', 'blockchain.headers.subscribe',
        ])

    def test_broadcast_binds_tip_and_reports_exact_receipt_or_unknown_without_retry(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        txid, raw = '22' * 32, '44' * 22
        tip_hash = SERVER.header_id(tip['hex'])
        for receipt, outcome in [(txid, 'accepted'), ('33' * 32, 'unknown'), (TimeoutError(), 'unknown')]:
            with self.subTest(outcome=outcome), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, receipt]
                result = SERVER.signet_electrum_broadcast('bitcoin', txid, raw, tip['height'], tip_hash)
                self.assertEqual(result['state'], outcome)
                self.assertEqual(result['txid'], txid)
                self.assertEqual([call.args[0] for call in request.call_args_list], [
                    'blockchain.headers.subscribe', 'blockchain.transaction.broadcast',
                ])
                self.assertEqual(request.call_args_list[1].args[1], [raw])
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            request = connection.return_value.__enter__.return_value
            request.return_value = tip
            with self.assertRaises(ValueError):
                SERVER.signet_electrum_broadcast('bitcoin', txid, raw, tip['height'], '55' * 32)
            request.assert_called_once_with('blockchain.headers.subscribe', [])

    def test_broadcast_http_requires_same_origin(self):
        with tempfile.TemporaryDirectory() as directory, SERVER.create_server(Path(directory), 0, True) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(SERVER, 'signet_electrum_broadcast', create=True, return_value={'state': 'accepted'}) as send:
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=5)) as client:
                        body = {'chain':'bitcoin', 'txid':'22' * 32, 'raw':'44' * 22, 'height':332000, 'tip_hash':'55' * 32}
                        origin = f'http://127.0.0.1:{server.server_port}'
                        for source, expected in [('https://elsewhere.invalid', 403), (origin, 200)]:
                            client.request('POST', '/electrum/signet/broadcast', json.dumps(body),
                                           {'Content-Type': 'application/json', 'Origin': source})
                            response = client.getresponse()
                            self.assertEqual(response.status, expected)
                            response.read()
                    send.assert_called_once_with(**body)
            finally:
                server.shutdown()
                thread.join()

    def test_tip_reads_require_same_origin_and_are_briefly_cached(self):
        with tempfile.TemporaryDirectory() as directory, SERVER.create_server(Path(directory), 0, True) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(SERVER, 'signet_electrum_tip', return_value=327024) as tip:
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=5)) as client:
                        origin = f'http://127.0.0.1:{server.server_port}'
                        cases = [({}, 403), ({'Sec-Fetch-Site': 'cross-site'}, 403),
                                 ({'Sec-Fetch-Site': 'same-site'}, 403),
                                 ({'Sec-Fetch-Site': 'same-origin'}, 200), ({'Origin': origin}, 200),
                                 ({'Origin': origin, 'Sec-Fetch-Site': 'cross-site'}, 403)]
                        for headers, expected in cases:
                            client.request('GET', '/electrum/signet/tips', headers=headers)
                            response = client.getresponse()
                            self.assertEqual(response.status, expected, headers)
                            response.read()
                        self.assertEqual(tip.call_count, 2, 'tips are read once per chain while cached')
                        client.request('POST', '/electrum/signet/fee', json.dumps({'chain': 'bitcoin'}),
                                       {'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site'})
                        response = client.getresponse()
                        self.assertEqual(response.status, 403)
                        response.read()
            finally:
                server.shutdown()
                thread.join()

    def test_fee_rate_rounds_up_and_uses_relay_floor(self):
        tip = {'height': 332000, 'hex': '11' * 80}
        for estimate, relay, rate in [(0.0000125, 0.00001, 2), (-1, 0.000031, 4), (0.00001, 0.000031, 4)]:
            with self.subTest(estimate=estimate, relay=relay), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, estimate, relay, tip]
                result = SERVER.signet_electrum_fee('bitcoin')
                self.assertEqual(result['sat_per_vbyte'], rate)
                self.assertEqual(result['tip_height'], 332000)
                self.assertEqual([call.args[0] for call in request.call_args_list], [
                    'blockchain.headers.subscribe', 'blockchain.estimatefee', 'blockchain.relayfee', 'blockchain.headers.subscribe',
                ])

    def test_signet_window_reads_twelve_headers_without_backfilling_the_fork(self):
        height, last = SERVER.SIGNET_FORK_HEIGHT + 25_000, '33' * 80
        tip = {'height': height, 'hex': last}
        window = '11' * (80 * 11) + last
        for chain in ('bitcoin', 'purity'):
            with patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, {'hex': window, 'count': 12}, tip]
                self.assertEqual(SERVER.signet_electrum_window(chain), {
                    'chain': chain, 'activation_block_hash': SERVER.SIGNET_ELECTRUM[chain][2],
                    'tip_height': height, 'tip_hash': SERVER.header_id(last), 'headers_hex': window,
                })
                self.assertEqual([call.args for call in request.call_args_list], [
                    ('blockchain.headers.subscribe', []), ('blockchain.block.headers', [height - 11, 12]),
                    ('blockchain.headers.subscribe', []),
                ])
            with patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                request.side_effect = [tip, {'hex': window, 'count': 12}, {'height': height, 'hex': '44' * 80}]
                with self.assertRaises(ValueError):
                    SERVER.signet_electrum_window(chain)

    def test_signet_positions_fetch_only_requested_heights_at_the_pinned_tip(self):
        height = SERVER.SIGNET_FORK_HEIGHT + 25_000
        indexed = [SERVER.SIGNET_FORK_HEIGHT + 81, height - 500]
        raw = ['11' * 80, '22' * 80]
        tip = {'height': height, 'hex': '33' * 80}
        tip_hash = SERVER.header_id(tip['hex'])
        with patch.object(SERVER, 'signet_electrum_call') as connection:
            request = connection.return_value.__enter__.return_value
            request.side_effect = [tip, *raw, tip]
            result = SERVER.signet_electrum_positions('purity', height, tip_hash, indexed)
            self.assertEqual(result['positions'], [dict(height=at, block_hash=SERVER.header_id(header))
                                                   for at, header in zip(indexed, raw, strict=True)])
            self.assertEqual([entry.args for entry in request.call_args_list], [
                ('blockchain.headers.subscribe', []), ('blockchain.block.header', [indexed[0]]),
                ('blockchain.block.header', [indexed[1]]), ('blockchain.headers.subscribe', []),
            ])
            request.reset_mock()
            request.side_effect = [tip, *raw, {'height': height + 1, 'hex': '44' * 80}]
            with self.assertRaises(ValueError):
                SERVER.signet_electrum_positions('purity', height, tip_hash, indexed)
            request.reset_mock()
            with self.assertRaises(ValueError):
                SERVER.signet_electrum_positions('purity', height, tip_hash, indexed[:1] * 2)
            request.assert_not_called()

    def test_electrum_tip_check_never_fetches_history_when_the_tip_changes(self):
        first = SERVER.SIGNET_FORK_HEIGHT
        for height in (first, first + 5_000, first + 25_000):
            with self.subTest(height=height), patch.object(SERVER, 'signet_electrum_call') as connection:
                request = connection.return_value.__enter__.return_value
                tip = {'height': height, 'hex': '33' * 80}
                request.return_value = tip
                observed = SERVER.signet_electrum_tip_state('bitcoin', '44' * 32, first + 1, tip_only=True)
                request.assert_called_once_with('blockchain.headers.subscribe', [])
                self.assertEqual(observed['tip_height'], height)
                self.assertEqual(observed['tip_hash'], SERVER.header_id(tip['hex']))
                self.assertIsNone(observed['headers_hex'])
                self.assertIsNone(observed['headers_start'])

    def test_gateway_passes_the_tip_only_flag_as_a_boolean(self):
        base = {'chain': 'purity', 'known_tip': '44' * 32, 'known_height': 332022}
        tip = {'height': 352023, 'hex': '33' * 80}
        with tempfile.TemporaryDirectory() as directory, SERVER.create_server(Path(directory), 0, True) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(SERVER, 'signet_electrum_call') as connection:
                    request = connection.return_value.__enter__.return_value
                    request.return_value = tip
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=5)) as client:
                        for value, status in [([], 400), (base, 400), ({**base, 'tip_only': False}, 400),
                                              ({**base, 'tip_only': 'true'}, 400),
                                              ({**base, 'tip_only': True}, 200)]:
                            client.request('POST', '/electrum/signet/headers', json.dumps(value),
                                           {'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin'})
                            response = client.getresponse()
                            self.assertEqual(response.status, status)
                            raw = response.read()
                            if status == 200:
                                self.assertEqual(json.loads(raw)['tip_height'], tip['height'])
                    request.assert_called_once_with('blockchain.headers.subscribe', [])
            finally:
                server.shutdown()
                thread.join()
