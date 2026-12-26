import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from decimal import Decimal, ROUND_CEILING
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from queue import Empty, Full, LifoQueue
import re
import socket
import ssl
from threading import BoundedSemaphore, Lock
from time import monotonic


SIGNET_ELECTRUM = {
    'bitcoin': ('node202.fra.mempool.space', 60602,
                '00000007deafc2100a30b01024a48470df1a73bd5c957df746cc173d7ee9dc2a'),
    'purity': ('electrum.bitcoinpurity.org', 60002,
               '00000004b42cf68f94be9dd89b65e44cae31eee382137221b83b5b261d3e3c20'),
}
MAINNET_ACTIVATION = {
    'bitcoin': '00000000000000000002188327f2e64d8fceede5b727e8bb6e7bd21617ca12bb',
    'purity': '0000000000000000003ea74f4dafdda7ed4e02c4c1ccb9768e0ca4f9e1a35159',
}
# The operator supplies the Bitcoin mainnet service at start-up.
MAINNET_ELECTRUM = {'purity': ('electrum.bitcoinpurity.org', 50002, MAINNET_ACTIVATION['purity'])}
ELECTRUM_IDLE = {(network, chain): LifoQueue(maxsize=2) for network in ('signet', 'mainnet') for chain in SIGNET_ELECTRUM}
SIGNET_FORK_HEIGHT = 327022
FORK_HEIGHT = {'signet': SIGNET_FORK_HEIGHT, 'mainnet': 961637}
MAX_HEADER_PAGE = 2016
# A mainnet browser derives positions and times from the headers it authenticated.
SIGNET_ONLY_READS = {'window', 'positions', 'spend-time', 'ancestry', 'ancestry-walk', 'mempool'}
HASH = re.compile('[0-9a-f]{64}')
MAX_TRANSACTION_HEX = 8_000_000
# Anyone can pay to a public script, so script lists are bounded by size
# rather than by the number of outputs a contract expects.
MAX_SCRIPT_LIST_ROWS = 16_384
MAX_SCRIPT_LIST_BYTES = 2 * 1024 * 1024
SCRIPT_LISTS = ('blockchain.scripthash.get_history', 'blockchain.scripthash.listunspent')
ANCESTOR_LOOKBACK = 32
TIP_CACHE_SECONDS = 3
TIP_CACHE = {network: {'lock': Lock(), 'read_at': None, 'tips': None} for network in FORK_HEIGHT}
ANCESTRY_WALK_LIMIT = 16
ANCESTRY_WALK_HEX_BUDGET = 2 * 1024 * 1024


def electrum_service(chain, network):
    return (SIGNET_ELECTRUM if network == 'signet' else MAINNET_ELECTRUM)[chain]


def header_id(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{160}', value):
        raise ValueError('invalid Electrum header identity')
    return sha256(sha256(bytes.fromhex(value)).digest()).digest()[::-1].hex()


@contextmanager
def _electrum_connection(identity, deadline, network):
    host, port, activation = identity
    context = ssl.create_default_context()
    with socket.create_connection((host, port), timeout=5) as raw:
        with context.wrap_socket(raw, server_hostname=host) as stream, stream.makefile('rb') as replies:
            request_id = 0

            def call(method, params, *, deadline, batch=False):
                nonlocal request_id
                remaining = deadline - monotonic()
                if remaining <= 0:
                    raise TimeoutError('Electrum request expired')
                script_list = method in SCRIPT_LISTS
                stream.settimeout(remaining if batch else min(12 if script_list else 5, remaining))
                def message(index, arguments):
                    return {'jsonrpc': '2.0', 'id': index, 'method': method, 'params': arguments}
                first_id = request_id + 1
                request_id += len(params) if batch else 1
                request = [message(index, args) for index, args in enumerate(params, first_id)] if batch else message(request_id, params)
                stream.sendall(json.dumps(request).encode() + b'\n')
                limit = MAX_TRANSACTION_HEX + 4096 if method == 'blockchain.transaction.get' else 65_536
                if method == 'blockchain.block.headers':
                    limit = 160 * params[1] + 2176
                elif script_list:
                    limit = MAX_SCRIPT_LIST_BYTES
                for _ in range(16):
                    line = replies.readline(limit + 1)
                    if not line:
                        raise ConnectionResetError('Electrum connection closed')
                    if script_list and len(line) > limit:
                        raise ValueError('Electrum script history is too large')
                    if not line.endswith(b'\n') or len(line) > limit:
                        raise ValueError('invalid Electrum frame')
                    reply = json.loads(line)
                    if batch and isinstance(reply, list):
                        if len(reply) != len(params) or not all(isinstance(row, dict) and type(row.get('id')) is int for row in reply):
                            break
                        by_id = {row['id']: row for row in reply}
                        if set(by_id) != set(range(first_id, request_id + 1)):
                            break
                        results = []
                        for index in range(first_id, request_id + 1):
                            row = by_id[index]
                            error = row.get('error')
                            if error is None and 'result' in row:
                                results.append(row['result'])
                            elif (isinstance(error, dict) and error.get('code') == -32603 and
                                  error.get('message') == 'invalid confirmation height provided'):
                                results.append(None)
                            else:
                                raise ValueError('invalid Electrum batch reply')
                        return results
                    if not batch and isinstance(reply, dict) and reply.get('id') == request_id and reply.get('error') is None:
                        return reply['result']
                    if not isinstance(reply, dict) or reply.get('id') is not None or reply.get('method') != 'blockchain.headers.subscribe':
                        break
                raise ValueError('invalid Electrum reply')

            # Protocol 1.6 changes the header page format, so arbitrary mainnet servers are held to 1.4.
            call('server.version', ['Atomicswap', ['1.4', '1.7' if network == 'signet' else '1.4.5']], deadline=deadline)
            if header_id(call('blockchain.block.header', [FORK_HEIGHT[network]], deadline=deadline)) != activation:
                raise ValueError('unexpected Electrum chain')
            yield call


@contextmanager
def signet_electrum_call(chain: str, network: str = 'signet'):
    identity = electrum_service(chain, network)
    pool = ELECTRUM_IDLE[network, chain]
    deadline = monotonic() + 18
    connection = None
    while connection is None:
        try:
            returned, peer, stack, connection = pool.get_nowait()
        except Empty:
            break
        if peer != identity or monotonic() - returned >= 60:
            stack.close()
            connection = None
    reused = connection is not None
    if not reused:
        stack = ExitStack()
    healthy = False
    try:
        if not reused:
            connection = stack.enter_context(_electrum_connection(identity, deadline, network))

        def call(method, params, *, batch=False):
            nonlocal connection, reused, healthy
            healthy = False
            try:
                result = connection(method, params, deadline=deadline, batch=batch)
            except OSError:
                # Only reconnect for the first, read-only tip probe on an idle socket.
                if not reused or method != 'blockchain.headers.subscribe' or batch:
                    raise
                stack.close()
                connection = stack.enter_context(_electrum_connection(identity, deadline, network))
                result = connection(method, params, deadline=deadline)
            finally:
                reused = False
            healthy = True
            return result

        yield call
        if healthy:
            try:
                pool.put_nowait((monotonic(), identity, stack, connection))
                stack = None
            except Full:
                pass
    finally:
        if stack is not None:
            stack.close()


def tip_identity(tip, network='signet'):
    if not isinstance(tip, dict) or type(tip.get('height')) is not int or not FORK_HEIGHT[network] <= tip['height'] <= 0xffffffff:
        raise ValueError('invalid Electrum tip')
    return tip['height'], header_id(tip.get('hex'))


def signet_electrum_tip(chain: str, *, network: str = 'signet') -> int:
    with signet_electrum_call(chain, network) as call:
        height, _ = tip_identity(call('blockchain.headers.subscribe', []), network)
        return height


def signet_electrum_window(chain: str):
    with signet_electrum_call(chain) as call:
        height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []))
        page = call('blockchain.block.headers', [height - 11, 12])
        headers = page.get('hex') if isinstance(page, dict) and type(page.get('count')) is int and page['count'] == 12 else None
        if (not isinstance(headers, str) or not re.fullmatch('[0-9a-f]{1920}', headers) or
                header_id(headers[-160:]) != tip_hash or tip_identity(call('blockchain.headers.subscribe', [])) != (height, tip_hash)):
            raise ValueError('invalid or moved Electrum tip window')
    return dict(chain=chain, activation_block_hash=SIGNET_ELECTRUM[chain][2], tip_height=height,
                tip_hash=tip_hash, headers_hex=headers)


def validate_signet_positions(height, tip_hash, heights):
    if (type(height) is not int or not SIGNET_FORK_HEIGHT <= height <= 0xffffffff or
            not isinstance(tip_hash, str) or not HASH.fullmatch(tip_hash) or
            not isinstance(heights, list) or not 1 <= len(heights) <= 32 or
            any(type(at) is not int or not SIGNET_FORK_HEIGHT <= at <= height for at in heights) or
            heights != sorted(set(heights))):
        raise ValueError('invalid Electrum positions request')


def signet_electrum_positions(chain: str, height: int, tip_hash: str, heights: list[int]):
    validate_signet_positions(height, tip_hash, heights)
    pinned = height, tip_hash
    with signet_electrum_call(chain) as call:
        if tip_identity(call('blockchain.headers.subscribe', [])) != pinned:
            raise ValueError('Electrum tip changed')
        positions = [dict(height=at, block_hash=tip_hash if at == height else
                          header_id(call('blockchain.block.header', [at]))) for at in heights]
        if tip_identity(call('blockchain.headers.subscribe', [])) != pinned:
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=SIGNET_ELECTRUM[chain][2], tip_height=height,
                tip_hash=tip_hash, positions=positions)


def signet_electrum_spend_time(chain: str, height: int, tip_hash: str, spend_height: int, spend_hash: str):
    validate_signet_positions(height, tip_hash, [spend_height])
    pinned = height, tip_hash
    with signet_electrum_call(chain) as call:
        if tip_identity(call('blockchain.headers.subscribe', [])) != pinned:
            raise ValueError('Electrum tip changed')
        page = call('blockchain.block.headers', [spend_height - 11, 12])
        headers = page.get('hex') if isinstance(page, dict) and type(page.get('count')) is int and page['count'] == 12 else None
        if (not isinstance(headers, str) or not re.fullmatch('[0-9a-f]{1920}', headers) or
                header_id(headers[-160:]) != spend_hash):
            raise ValueError('Electrum spend position changed')
        if tip_identity(call('blockchain.headers.subscribe', [])) != pinned:
            raise ValueError('Electrum tip changed')
    times = [int.from_bytes(bytes.fromhex(headers[at + 136:at + 144]), 'little') for at in range(0, len(headers), 160)]
    return dict(chain=chain, activation_block_hash=SIGNET_ELECTRUM[chain][2], tip_height=height, tip_hash=tip_hash,
                height=spend_height, block_hash=spend_hash, parent_mtp=sorted(times[:-1])[5], block_mtp=sorted(times[1:])[5])


def signet_electrum_tip_state(chain: str, known_tip: str, known_height: int, tip_only: bool, *, network: str = 'signet'):
    if (tip_only is not True or not isinstance(known_tip, str) or not HASH.fullmatch(known_tip) or
            type(known_height) is not int or not FORK_HEIGHT[network] <= known_height <= 0xffffffff):
        raise ValueError('invalid Electrum tip check')
    with signet_electrum_call(chain, network) as call:
        height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], tip_height=height,
                tip_hash=tip_hash, headers_start=None, headers_hex=None)


def signet_electrum_outputs(chain: str, scripthash: str, include_positions: bool = False, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        rows = call('blockchain.scripthash.listunspent', [scripthash])
        if not isinstance(rows, list):
            raise ValueError('invalid Electrum output list')
        if len(rows) > MAX_SCRIPT_LIST_ROWS:
            raise ValueError('Electrum script history is too large')
        seen = set()
        outputs = []
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError('invalid Electrum output')
            txid, index, created, value = (row.get(key) for key in ('tx_hash', 'tx_pos', 'height', 'value'))
            if (not isinstance(txid, str) or not HASH.fullmatch(txid) or type(index) is not int or not 0 <= index <= 0xffffffff or
                    type(created) is not int or not -1 <= created <= height or type(value) is not int or not 0 <= value <= 2_100_000_000_000_000 or
                    (txid, index) in seen):
                raise ValueError('invalid Electrum output')
            seen.add((txid, index))
            if created > 0 and value > 0:
                outputs.append(dict(txid=txid, vout=index, height=created, amount_sat=value))
        if include_positions:
            positions = {height: tip_hash}
            heights = sorted({output['height'] for output in outputs if FORK_HEIGHT[network] <= output['height'] < height})
            for start in range(0, len(heights), 32):
                group = heights[start:start + 32]
                headers = call('blockchain.block.header', [[at] for at in group], batch=True)
                positions.update((at, header_id(header)) for at, header in zip(group, headers, strict=True))
            for output in outputs:
                output['block_hash'] = positions.get(output['height'])
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], scripthash=scripthash,
                tip_hash=tip_hash, height=height, outputs=outputs)


def checked_transaction_hex(raw):
    if (not isinstance(raw, str) or not 20 <= len(raw) <= MAX_TRANSACTION_HEX or len(raw) % 2 or
            not re.fullmatch('[0-9a-f]+', raw)):
        raise ValueError('invalid Electrum transaction bytes')
    return raw


def transaction_hex(call, txid):
    return checked_transaction_hex(call('blockchain.transaction.get', [txid]))


def signet_electrum_ancestry(chain: str, txid: str, *, walk: bool = False):
    if chain != 'purity':
        raise ValueError('verbose ancestry is only available on Bitcoin Purity Signet')
    with signet_electrum_call(chain) as call:
        tip_height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []))
        pending, seen, transactions = [txid], {txid}, []
        remaining = ANCESTRY_WALK_HEX_BUDGET
        for current in pending:
            reply = call('blockchain.transaction.get', [current, True])
            if not isinstance(reply, dict) or reply.get('txid') != current or reply.get('in_active_chain') is not True:
                raise ValueError('invalid Electrum ancestor identity')
            depth, block_hash = reply.get('confirmations'), reply.get('blockhash')
            if (type(depth) is not int or not 1 <= depth <= tip_height or
                    not isinstance(block_hash, str) or not HASH.fullmatch(block_hash)):
                raise ValueError('invalid Electrum ancestor confirmation')
            raw = checked_transaction_hex(reply.get('hex'))
            if walk:
                remaining -= len(raw)
                if remaining < 0:
                    if not transactions:
                        raise ValueError('Electrum ancestor exceeds the walk byte budget')
                    break
            height = tip_height - depth + 1
            if height == tip_height and block_hash != tip_hash:
                raise ValueError('Electrum ancestor is outside the selected tip')
            transactions.append(dict(txid=current, height=height, tx_hex=raw, block_hash=block_hash))
            if walk and height > SIGNET_FORK_HEIGHT:
                inputs = reply.get('vin')
                if not isinstance(inputs, list):
                    raise ValueError('invalid Electrum ancestor inputs')
                for item in inputs:
                    if len(pending) >= ANCESTRY_WALK_LIMIT:
                        break
                    parent = item.get('txid') if isinstance(item, dict) else None
                    if isinstance(parent, str) and HASH.fullmatch(parent) and parent not in seen:
                        seen.add(parent)
                        pending.append(parent)
        targets = [[row['txid'], row['height']] for row in transactions]
        inclusions = (call('blockchain.transaction.get_merkle', targets, batch=True) if len(targets) > 1
                      else [call('blockchain.transaction.get_merkle', targets[0])])
        for row, inclusion in zip(transactions, inclusions, strict=True):
            if (not isinstance(inclusion, dict) or type(inclusion.get('block_height')) is not int or
                    inclusion['block_height'] != row['height'] or type(inclusion.get('pos')) is not int or
                    not 0 <= inclusion['pos'] <= 0xffffffff):
                raise ValueError('invalid Electrum ancestor position')
            row['position'] = inclusion['pos']
        if tip_identity(call('blockchain.headers.subscribe', [])) != (tip_height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=SIGNET_ELECTRUM[chain][2], tip_hash=tip_hash, tip_height=tip_height,
                **(dict(transactions=transactions) if walk else transactions[0]))


def inclusion_proofs(call, rows):
    proofs, unclear = [], {}
    for txid, height, inclusion in rows:
        if (not isinstance(inclusion, dict) or type(inclusion.get('block_height')) is not int or
                inclusion['block_height'] != height or type(inclusion.get('pos')) is not int or not 0 <= inclusion['pos'] <= 0xffffffff):
            raise ValueError('invalid Electrum transaction placement')
        proof = dict(position=inclusion['pos'], branch=merkle_branch(inclusion))
        proofs.append(proof)
        node = bytes.fromhex(txid)[::-1]
        for level, sibling in enumerate(proof['branch']):
            sibling = bytes.fromhex(sibling)[::-1]
            pair = sibling + node if inclusion['pos'] >> level & 1 else node + sibling
            script = pair[41]
            # The verifier needs the tree depth when a node has the form of a 64-byte transaction.
            if pair[4] == 1 and script <= 4 and pair[46 + script] == 1 and pair[55 + script] == 4 - script:
                unclear.setdefault(height, []).append(proof)
                break
            node = sha256(sha256(pair).digest()).digest()
    firsts = list(batched(call, 'blockchain.transaction.id_from_pos', [[height, 0, True] for height in unclear]))
    if not all(isinstance(first, dict) and isinstance(first.get('tx_hash'), str) and HASH.fullmatch(first['tx_hash']) for first in firsts):
        raise ValueError('invalid Electrum coinbase identity')
    coinbases = batched(call, 'blockchain.transaction.get', [[first['tx_hash']] for first in firsts])
    for unclear_proofs, first, raw in zip(unclear.values(), firsts, coinbases, strict=True):
        for proof in unclear_proofs:
            proof['coinbase'] = dict(tx_hex=checked_transaction_hex(raw), branch=merkle_branch(first))
    return proofs


def merkle_branch(reply):
    branch = reply.get('merkle')
    if not isinstance(branch, list) or len(branch) > 32 or not all(isinstance(item, str) and HASH.fullmatch(item) for item in branch):
        raise ValueError('invalid Electrum Merkle branch')
    return branch


def mainnet_electrum_header_page(chain: str, start: int, count: int, *, network: str = 'mainnet'):
    with signet_electrum_call(chain, network) as call:
        height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        if start > height:
            raise ValueError('header page starts above the Electrum tip')
        page = call('blockchain.block.headers', [start, count])
        headers = page.get('hex') if isinstance(page, dict) else None
        if (not isinstance(headers, str) or type(page.get('count')) is not int or not 1 <= page['count'] <= count or
                not re.fullmatch('[0-9a-f]{%d}' % (page['count'] * 160), headers)):
            raise ValueError('invalid Electrum header page')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], tip_height=height,
                tip_hash=tip_hash, start=start, headers_hex=headers)


def signet_electrum_raw(chain: str, txid: str, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        tip_height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        raw = transaction_hex(call, txid)
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (tip_height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], txid=txid,
                tip_hash=tip_hash, tip_height=tip_height, tx_hex=raw)


def signet_electrum_position(chain: str, txid: str, scripthash: str, vout: int | None = None, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        tip_height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        rows = call('blockchain.scripthash.get_history', [scripthash])
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError('invalid Electrum script history')
        if len(rows) > MAX_SCRIPT_LIST_ROWS:
            raise ValueError('Electrum script history is too large')
        matches = [row.get('height') for row in rows if row.get('tx_hash') == txid]
        if len(matches) > 1 or (matches and (type(matches[0]) is not int or not -1 <= matches[0] <= tip_height)):
            raise ValueError('invalid Electrum transaction placement')
        height = matches[0] if matches and matches[0] > 0 else None
        block_hash = tip_hash if height == tip_height else None
        if height is not None and block_hash is None:
            block_hash = header_id(call('blockchain.block.header', [height]))
        proof = {}
        if network == 'mainnet' and height is not None:
            [merkle] = inclusion_proofs(call, [(txid, height, call('blockchain.transaction.get_merkle', [txid, height]))])
            proof = dict(merkle=merkle)
        availability = {}
        if vout is not None:
            outputs = call('blockchain.scripthash.listunspent', [scripthash])
            if not isinstance(outputs, list) or not all(isinstance(row, dict) for row in outputs):
                raise ValueError('invalid Electrum output list')
            if len(outputs) > MAX_SCRIPT_LIST_ROWS:
                raise ValueError('Electrum script history is too large')
            matching_outputs = [row for row in outputs if row.get('tx_hash') == txid and row.get('tx_pos') == vout]
            expected_height = height if height is not None else (0 if matches else None)
            if len(matching_outputs) > 1 or (matching_outputs and
                    (expected_height is None or type(matching_outputs[0].get('height')) is not int or
                     matching_outputs[0]['height'] != expected_height)):
                raise ValueError('inconsistent Electrum output placement')
            availability = dict(vout=vout, available=len(matching_outputs) == 1)
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (tip_height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], txid=txid, scripthash=scripthash,
                tip_hash=tip_hash, tip_height=tip_height, height=height, block_hash=block_hash,
                mempool=bool(matches and height is None), **availability, **proof)


def signet_electrum_transaction(chain: str, height: int, txid: str | None = None, ancestor_lookback: bool = False, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        tip_height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        if height > tip_height:
            raise ValueError('transaction height is above the Electrum tip')
        if txid is None:
            reply = call('blockchain.transaction.id_from_pos', [height, 0, network == 'mainnet'])
            if network == 'mainnet':
                merkle = dict(position=0, branch=merkle_branch(reply))
            txid = reply['tx_hash'] if isinstance(reply, dict) and set(reply) <= {'tx_hash', 'merkle'} else reply
            if not isinstance(txid, str) or not HASH.fullmatch(txid):
                raise ValueError('invalid Electrum coinbase identity')
            position = 0
        else:
            if ancestor_lookback:
                heights = range(height - 1, max(FORK_HEIGHT[network] - 1, height - ANCESTOR_LOOKBACK - 1), -1)
                matches = [(at, result) for at, result in zip(heights, call('blockchain.transaction.get_merkle',
                    [[txid, at] for at in heights], batch=True), strict=True) if result is not None]
                if len(matches) != 1:
                    raise ValueError('Electrum ancestor position unavailable')
                height, inclusion = matches[0]
            else:
                inclusion = call('blockchain.transaction.get_merkle', [txid, height])
            if (not isinstance(inclusion, dict) or type(inclusion.get('block_height')) is not int or
                    inclusion['block_height'] != height or type(inclusion.get('pos')) is not int or not 0 <= inclusion['pos'] <= 0xffffffff):
                raise ValueError('invalid Electrum transaction placement')
            position = inclusion['pos']
            if network == 'mainnet':
                [merkle] = inclusion_proofs(call, [(txid, height, inclusion)])
        raw = transaction_hex(call, txid)
        block_hash = header_id(call('blockchain.block.header', [height])) if height != tip_height else tip_hash
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (tip_height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], txid=txid, height=height,
                tip_hash=tip_hash, tip_height=tip_height, tx_hex=raw, block_hash=block_hash, position=position,
                **(dict(merkle=merkle) if network == 'mainnet' else {}))


def batched(call, method, arguments, size=32):
    for start in range(0, len(arguments), size):
        group = arguments[start:start + size]
        try:
            replies = call(method, group, batch=True)
        except ValueError:
            # Some services limit the total size of one reply.
            if len(group) == 1:
                raise
            replies = batched(call, method, group, (len(group) + 1) // 2)
        yield from replies


def signet_electrum_history(chain: str, scripthash: str, height: int | None = None, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        tip_height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        if height is not None and height > tip_height:
            raise ValueError('history start height is above the Electrum tip')
        history = call('blockchain.scripthash.get_history', [scripthash])
        if not isinstance(history, list):
            raise ValueError('invalid Electrum script history')
        if len(history) > MAX_SCRIPT_LIST_ROWS:
            raise ValueError('Electrum script history is too large')
        seen = set()
        selected = []
        for row in history:
            if not isinstance(row, dict):
                raise ValueError('invalid Electrum history entry')
            txid, created = row.get('tx_hash'), row.get('height')
            if (not isinstance(txid, str) or not HASH.fullmatch(txid) or txid in seen or
                    type(created) is not int or not -1 <= created <= tip_height):
                raise ValueError('invalid Electrum history entry')
            seen.add(txid)
            if (height is None and created <= 0) or (height is not None and created >= height):
                selected.append((txid, created))
        if height is None and len(selected) > 32:
            raise ValueError('too many unconfirmed contract transactions')
        transactions = []
        remaining = 7_900_000
        for (txid, _), raw in zip(selected, batched(call, 'blockchain.transaction.get', [[txid] for txid, _ in selected]), strict=True):
            remaining -= len(checked_transaction_hex(raw))
            if remaining < 0:
                raise ValueError('Electrum history exceeds transaction byte budget')
            transactions.append(dict(txid=txid, tx_hex=raw))
        if height is not None:
            heights = sorted({created for _, created in selected} - {tip_height})
            headers = batched(call, 'blockchain.block.header', [[at] for at in heights])
            blocks = {tip_height: tip_hash} | {at: header_id(header) for at, header in zip(heights, headers, strict=True)}
            for row, (_, created) in zip(transactions, selected, strict=True):
                row.update(height=created, block_hash=blocks[created])
        if network == 'mainnet':
            inclusions = batched(call, 'blockchain.transaction.get_merkle', [[row['txid'], row['height']] for row in transactions])
            rows = [(row['txid'], row['height'], inclusion) for row, inclusion in zip(transactions, inclusions, strict=True)]
            for row, merkle in zip(transactions, inclusion_proofs(call, rows), strict=True):
                row['merkle'] = merkle
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (tip_height, tip_hash):
            raise ValueError('Electrum tip changed')
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], scripthash=scripthash, height=height,
                tip_hash=tip_hash, tip_height=tip_height, transactions=transactions)


def signet_electrum_broadcast(chain: str, txid: str, raw: str, height: int, tip_hash: str, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (height, tip_hash):
            raise ValueError('Electrum tip changed before broadcast')
        try:
            receipt = call('blockchain.transaction.broadcast', [raw])
        except (OSError, ValueError, KeyError):
            receipt = None
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2], txid=txid,
                tip_height=height, tip_hash=tip_hash, state='accepted' if receipt == txid else 'unknown')


def signet_electrum_fee(chain: str, *, network: str = 'signet'):
    with signet_electrum_call(chain, network) as call:
        height, tip_hash = tip_identity(call('blockchain.headers.subscribe', []), network)
        estimate = call('blockchain.estimatefee', [6])
        relay = call('blockchain.relayfee', [])
        if tip_identity(call('blockchain.headers.subscribe', []), network) != (height, tip_hash):
            raise ValueError('Electrum tip changed')
    if type(estimate) not in (float, int) or type(relay) not in (float, int):
        raise ValueError('invalid Electrum fee rate')
    rates = tuple(Decimal(str(value)) for value in (estimate, relay))
    if any(not value.is_finite() for value in rates) or not 0 <= rates[1] <= 21_000_000 or not (
            rates[0] == -1 or 0 <= rates[0] <= 21_000_000):
        raise ValueError('invalid Electrum fee rate')
    sats = max(1, int((max(rates) * 100_000).to_integral_value(rounding=ROUND_CEILING)))
    return dict(chain=chain, activation_block_hash=electrum_service(chain, network)[2],
                tip_height=height, tip_hash=tip_hash, sat_per_vbyte=sats)


class BrowserStaticHandler(SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    # Headers and body are separate writes. Nagle would hold the body for about 40 ms per request.
    disable_nagle_algorithm = True

    def __init__(self, *args, electrum_networks=(), **kwargs):
        self.electrum_networks = electrum_networks
        super().__init__(*args, **kwargs)

    def send_head(self):
        # Local builds can replace assets without advancing their Last-Modified timestamp.
        del self.headers['If-Modified-Since']
        return super().send_head()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "frame-ancestors 'none'")
        self.send_header('X-Frame-Options', 'DENY')
        super().end_headers()

    def local_electrum_request(self, *, require_origin=False):
        hosts = self.headers.get_all('Host', [])
        origins = self.headers.get_all('Origin', [])
        sites = self.headers.get_all('Sec-Fetch-Site', [])
        port = self.server.server_port
        # A cross-site page can send a credential-less GET without Origin, so a
        # request without the exact Origin must prove it is same-origin.
        return (len(hosts) == 1 and hosts[0] in {f'127.0.0.1:{port}', f'localhost:{port}'} and
                sites in ([], ['same-origin']) and
                (origins == [f'http://{hosts[0]}'] or (not origins and not require_origin and sites == ['same-origin'])))

    def electrum_route(self):
        prefix, _, name = self.path.rpartition('/')
        network = prefix.removeprefix('/electrum/')
        return (network, name) if prefix == '/electrum/' + network and network in self.electrum_networks else (None, None)

    def do_GET(self):
        network, name = self.electrum_route()
        if name != 'tips':
            return super().do_GET()
        if not self.local_electrum_request():
            self.send_error(403, 'Electrum read requires the local application host')
            return
        try:
            cache = TIP_CACHE[network]
            with cache['lock']:
                if cache['read_at'] is None or monotonic() - cache['read_at'] >= TIP_CACHE_SECONDS:
                    with ThreadPoolExecutor(max_workers=2) as pool:
                        tips = dict(zip(SIGNET_ELECTRUM, pool.map(partial(signet_electrum_tip, network=network), SIGNET_ELECTRUM), strict=True))
                    cache.update(read_at=monotonic(), tips=tips)
                tips = cache['tips']
        except (OSError, ValueError, KeyError):
            self.send_error(502, 'Electrum tips unavailable')
            return
        self.send_json(tips)

    def do_POST(self):
        operations = {
            'fee': (signet_electrum_fee, {'chain'}, None),
            'window': (signet_electrum_window, {'chain'}, None),
            'positions': (signet_electrum_positions, {'chain', 'height', 'tip_hash', 'heights'}, None),
            'spend-time': (signet_electrum_spend_time, {'chain', 'height', 'tip_hash', 'spend_height', 'spend_hash'}, 'spend_hash'),
            'headers': (signet_electrum_tip_state, {'chain', 'known_tip', 'known_height', 'tip_only'}, 'known_tip'),
            'outputs': (signet_electrum_outputs, {'chain', 'scripthash'}, 'scripthash'),
            'transaction': (signet_electrum_transaction, {'chain', 'txid', 'height'}, 'txid'),
            'coinbase': (signet_electrum_transaction, {'chain', 'height'}, None),
            'ancestry': (signet_electrum_ancestry, {'chain', 'txid'}, 'txid'),
            'ancestry-walk': (signet_electrum_ancestry, {'chain', 'txid'}, 'txid'),
            'raw': (signet_electrum_raw, {'chain', 'txid'}, 'txid'),
            'position': (signet_electrum_position, {'chain', 'txid', 'scripthash'}, 'txid'),
            'status': (signet_electrum_position, {'chain', 'txid', 'scripthash', 'vout'}, 'txid'),
            'mempool': (signet_electrum_history, {'chain', 'scripthash'}, 'scripthash'),
            'history': (signet_electrum_history, {'chain', 'scripthash', 'height'}, 'scripthash'),
            'header-page': (mainnet_electrum_header_page, {'chain', 'start', 'count'}, None),
            'broadcast': (signet_electrum_broadcast, {'chain', 'txid', 'raw', 'height', 'tip_hash'}, 'txid'),
        }
        network, name = self.electrum_route()
        if name not in operations or name in ({'header-page'} if network == 'signet' else SIGNET_ONLY_READS):
            self.send_error(404)
            return
        operation, expected, key_name = operations[name]
        broadcast = operation is signet_electrum_broadcast
        if not self.local_electrum_request(require_origin=broadcast):
            self.send_error(403, 'Electrum requests require the local application host and origin')
            return
        try:
            lengths = self.headers.get_all('Content-Length', [])
            if len(lengths) != 1 or 'Transfer-Encoding' in self.headers:
                raise ValueError('invalid request framing')
            length = int(lengths[0])
            if self.headers.get_content_type() != 'application/json' or not 0 < length <= (800_512 if broadcast else 512):
                raise ValueError('invalid request')
            body = bytearray()
            deadline = monotonic() + 5
            while len(body) < length:
                remaining = deadline - monotonic()
                if remaining <= 0:
                    raise TimeoutError
                self.connection.settimeout(remaining)
                chunk = self.rfile.read1(length - len(body))
                if not chunk:
                    raise ValueError('incomplete request')
                body.extend(chunk)
            self.connection.settimeout(10)
            request = json.loads(body)
            if not isinstance(request, dict):
                raise ValueError('invalid request')
            required = set(request)
            if operation is signet_electrum_outputs:
                required.discard('include_positions')
                if type(request.get('include_positions', False)) is not bool:
                    raise ValueError('invalid output position request')
            if name == 'transaction' and network == 'signet' and 'ancestor_lookback' in request:
                required.discard('ancestor_lookback')
                if (request['ancestor_lookback'] is not True or request.get('chain') != 'bitcoin' or
                        type(request.get('height')) is not int or request['height'] <= SIGNET_FORK_HEIGHT):
                    raise ValueError('invalid ancestor position request')
            if (required != expected or
                    not isinstance(request['chain'], str) or request['chain'] not in SIGNET_ELECTRUM):
                raise ValueError('invalid request')
            if operation is signet_electrum_ancestry and request['chain'] != 'purity':
                raise ValueError('invalid ancestor chain')
            if key_name is not None:
                key = request[key_name]
                if not isinstance(key, str) or not HASH.fullmatch(key):
                    raise ValueError('invalid request')
            if 'scripthash' in expected and key_name != 'scripthash' and (
                    not isinstance(request['scripthash'], str) or not HASH.fullmatch(request['scripthash'])):
                raise ValueError('invalid script identity')
            if 'vout' in expected and (type(request['vout']) is not int or not 0 <= request['vout'] <= 0xffffffff):
                raise ValueError('invalid output index')
            if 'height' in expected and (type(request['height']) is not int or not 1 <= request['height'] <= 0xffffffff):
                raise ValueError('invalid request')
            if operation is signet_electrum_tip_state and (request['tip_only'] is not True or
                    type(request['known_height']) is not int or not FORK_HEIGHT[network] <= request['known_height'] <= 0xffffffff):
                raise ValueError('invalid tip check')
            if operation is mainnet_electrum_header_page and (
                    type(request['start']) is not int or not FORK_HEIGHT[network] <= request['start'] <= 0xffffffff or
                    type(request['count']) is not int or not 1 <= request['count'] <= MAX_HEADER_PAGE):
                raise ValueError('invalid header page')
            if operation is signet_electrum_positions:
                validate_signet_positions(request['height'], request['tip_hash'], request['heights'])
            if broadcast:
                raw, tip = request['raw'], request['tip_hash']
                if (not isinstance(raw, str) or not 20 <= len(raw) <= 800_000 or len(raw) % 2 or
                        not re.fullmatch('[0-9a-f]+', raw) or not isinstance(tip, str) or not HASH.fullmatch(tip)):
                    raise ValueError('invalid Electrum broadcast request')
        except TimeoutError:
            self.send_error(408, 'Electrum request timed out')
            return
        except (ValueError, RecursionError):
            self.send_error(400, 'Invalid Electrum request')
            return
        try:
            if name == 'ancestry-walk':
                request['walk'] = True
            if network == 'mainnet':
                request['network'] = network
            result = operation(**request)
        except (OSError, ValueError, KeyError):
            self.send_error(502, 'Electrum observation unavailable')
            return
        self.send_json(result)

    def send_json(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class BrowserStaticServer(ThreadingHTTPServer):
    request_queue_size = 128

    def __init__(self, *args):
        self.slots = BoundedSemaphore(64)
        super().__init__(*args)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(10)
        return connection, address

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def electrum_endpoint(value):
    match = re.fullmatch(r'ssl://([A-Za-z0-9.-]{1,253}):([0-9]{1,5})', value)
    if not match or not 0 < int(match[2]) <= 0xffff:
        raise argparse.ArgumentTypeError('expected ssl://host:port')
    return match[1], int(match[2])


def create_server(directory: Path, port: int, signet_electrum=False, mainnet_electrum=None) -> ThreadingHTTPServer:
    networks = {'signet'} if signet_electrum else set()
    if mainnet_electrum:
        MAINNET_ELECTRUM.update((chain, (*service, MAINNET_ACTIVATION[chain])) for chain, service in mainnet_electrum.items())
        networks.add('mainnet')
    handler = partial(BrowserStaticHandler, directory=str(directory.resolve()), electrum_networks=networks)
    return BrowserStaticServer(('127.0.0.1', port), handler)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('port', type=int, nargs='?', default=18080)
    parser.add_argument('--directory', type=Path, default=Path('web'))
    parser.add_argument('--signet-electrum', action='store_true')
    parser.add_argument('--mainnet-electrum-bitcoin', type=electrum_endpoint, metavar='ssl://HOST:PORT')
    parser.add_argument('--mainnet-electrum-purity', type=electrum_endpoint, metavar='ssl://HOST:PORT')
    args = parser.parse_args()
    services = dict(bitcoin=args.mainnet_electrum_bitcoin, purity=args.mainnet_electrum_purity)
    mainnet = {chain: service for chain, service in services.items() if service}
    if mainnet and 'bitcoin' not in mainnet:
        parser.error('mainnet requires --mainnet-electrum-bitcoin')
    with create_server(args.directory, args.port, args.signet_electrum, mainnet) as server:
        server.serve_forever()
