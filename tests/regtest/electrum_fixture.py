"""Local Electrum protocol and publicly signed transaction fixtures."""
from contextlib import contextmanager
from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import re
import select
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
VECTOR = json.loads((ROOT / 'test-vectors/browser-chain.json').read_text())
GENESIS = VECTOR['proof']['headers'][0]
FUNDING_AMOUNT = 100_000
SOURCE_AMOUNT = 300_000
FUNDING_CHANGE = SOURCE_AMOUNT - FUNDING_AMOUNT - 1_000


def wire_hash(raw):
    return hashlib.sha256(hashlib.sha256(bytes.fromhex(raw)).digest()).digest()[::-1].hex()


def script_hash(script):
    return hashlib.sha256(bytes.fromhex(script)).digest()[::-1].hex()


def run_public_fixture(binary, *, env=None, **request):
    result = subprocess.run([binary, '--public-regtest-fixtures'], input=json.dumps(request),
                            text=True, capture_output=True, check=True, timeout=15, env=env)
    return json.loads(result.stdout)


def signed_input_spend(chain, prevout, scalar, fee, **fields):
    request = dict(prevout=prevout,scalar=scalar,fee=fee,**fields)
    result = subprocess.run(['node',str(ROOT/'tests/regtest/electrum_input_fixture.mjs')],
                            input=json.dumps(request),text=True,capture_output=True,check=True,timeout=10)
    decoded = json.loads(result.stdout)
    tx = IndexedTransaction(decoded['txid'],decoded['raw'],(tuple(decoded['output']),),
                            ((prevout['txid'],int(prevout['vout'])),))
    assert tx.txid not in chain.transactions
    chain.transactions[tx.txid] = tx
    return tx


def run_fixture_callback(binary, root, request, during, *, timeout=20, env=None,
                         fields=('callback_marker','callback_continue')):
    with tempfile.TemporaryDirectory(prefix='callback-', dir=root) as directory:
        marker, release = (Path(directory)/name for name in ('entered','release'))
        packet = {**request,fields[0]:str(marker),fields[1]:str(release)}
        with subprocess.Popen([binary,'--public-regtest-fixtures'],stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env) as worker:
            try:
                worker.stdin.write(json.dumps(packet))
                worker.stdin.close()
                worker.stdin = None
                deadline = time.monotonic()+10
                while not marker.exists() and worker.poll() is None and time.monotonic()<deadline:
                    time.sleep(.01)
                assert marker.exists(),f"{request['operation']} {request.get('mode','')} did not reach its callback"
                during()
                release.write_text('resume')
                stdout,stderr = worker.communicate(timeout=timeout)
                assert worker.returncode==0,stderr
                return json.loads(stdout)
            finally:
                if worker.poll() is None:
                    worker.kill()
                    worker.wait(timeout=10)


def exercise_redeem_signer(binary, root, packet, env, chain, funding_block, quote_scope, check_unchanged):
    details=[]
    for mode,flag in [('refusal','reject_on_signer'),('wrong_key','wrong_key'),('wrong_signature','wrong_signature')]:
        result=run_public_fixture(binary,env=env,**packet,observed_at_utc=int(time.time()),**{flag:True})
        assert result['signer_calls']==1 and result['error']=='Binding(Contract)',result
        check_unchanged()
        details.append({'mode':mode,'error':result['error'],'signer_calls':result['signer_calls']})
    command=[binary,'--public-regtest-fixtures']
    panic=subprocess.run(command,input=json.dumps({**packet,'observed_at_utc':int(time.time()),'panic_on_signer':True}),
                         text=True,capture_output=True,timeout=30,env=env)
    assert panic.returncode==101 and 'refund signer must not be called' in panic.stderr
    check_unchanged()
    details.append({'mode':'panic','exit_code':panic.returncode})
    max_age=2
    delays=[]
    read_start=[]
    for mode in ('kill_after_signature','post_electrum_read_expiry'):
        marker,release=root/(mode+'.marker'),root/(mode+'.release')
        request={**packet,'observed_at_utc':int(time.time()),'reorg_on_sign':True,
                 'signer_reorg_marker':str(marker),'signer_reorg_release':str(release)}
        if mode=='post_electrum_read_expiry':
            scope = request if not quote_scope else {**request[quote_scope]}
            scope['quote_policy']={**scope['quote_policy'],'max_quote_age_seconds':max_age}
            if quote_scope:
                request[quote_scope]=scope

            def delay(method, params):
                if method=='blockchain.headers.subscribe' and release.exists() and not delays:
                    tip=chain.headers[-1]
                    started=time.monotonic()
                    time.sleep(3.1)
                    delays.append(time.monotonic()-started)
                    read_start.append(len(chain.calls))
                    assert tip==chain.headers[-1]
            chain.before_answer=delay
        with subprocess.Popen(command,stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env) as worker:
            try:
                worker.stdin.write(json.dumps(request))
                worker.stdin.close()
                worker.stdin=None
                deadline=time.monotonic()+20
                while not marker.exists() and worker.poll() is None and time.monotonic()<deadline:
                    time.sleep(.01)
                assert marker.exists(),worker.communicate(timeout=10)
                assert marker.read_text()==funding_block
                if mode=='kill_after_signature':
                    worker.kill()
                    assert worker.wait(10)==-9
                    check_unchanged()
                    details.append({'mode':mode,'exit_code':worker.returncode})
                else:
                    release.touch()
                    stdout,stderr=worker.communicate(timeout=15)
                    assert worker.returncode==0,stderr
                    result=json.loads(stdout)
                    assert result['signer_wait_released'] and result['signer_calls']==1 and result['error']=='Backend',result
                    assert len(delays)==1 and delays[0]>max_age
                    completed_reads=chain.calls[read_start[0]:]
                    assert {'blockchain.scripthash.get_history','blockchain.scripthash.listunspent'} <= set(completed_reads)
                    details.append({'mode':mode,**{key:result[key] for key in
                                    ('error','signer_calls','signer_wait_released','own_risk_paused')}})
            finally:
                chain.before_answer=None
                if worker.poll() is None:
                    worker.kill()
                    worker.wait(10)
    return details, delays[0], max_age


def prepare_funding(chain, helper, locktime):
    contract = run_public_fixture(helper, operation='script', locktime=locktime)
    script = contract['owner_script_pubkey']
    unique_input = bytes([chain.marker]) * 28 + struct.pack('<I', len(chain.transactions))
    source_raw = ('0200000001' + unique_input.hex() + '0000000000ffffffff01' +
                  struct.pack('<Q', SOURCE_AMOUNT).hex() + '16' + script + '00000000')
    source = IndexedTransaction(wire_hash(source_raw), source_raw, ((script, SOURCE_AMOUNT),), height=2)
    chain.transactions[source.txid] = source
    signed = run_public_fixture(helper, operation='cancel-fixture',
                          source=chain.query('blockchain.transaction.get', source.txid),
                          source_vout=0, locktime=locktime)
    funding = IndexedTransaction(signed['funding_txid'], signed['funding_raw'],
                                 ((contract['script_pubkey'], FUNDING_AMOUNT), (script, FUNDING_CHANGE)),
                                 ((source.txid, 0),))
    chain.transactions[funding.txid] = funding
    return contract, signed, funding


@dataclass
class IndexedTransaction:
    txid: str
    raw: str
    outputs: tuple
    inputs: tuple = ()
    height: int | None = None


@dataclass
class HeldBroadcast:
    raw: str
    boundary: str
    reached: threading.Event = field(default_factory=threading.Event)
    release: threading.Event = field(default_factory=threading.Event)
    reject: bool = False

    def wait_at(self, boundary):
        if self.boundary == boundary:
            self.reached.set()
            assert self.release.wait(30), 'fixture broadcast remained held'
            assert not self.reject, 'fixture broadcast was rejected before acceptance'


def inspect_funding(saved):
    raw = saved['frozen_funding']['raw_hex']
    script = """
      import {parseFunding} from './tests/regtest/verify_funding_preparation.mjs';
      import {readFileSync} from 'node:fs';
      import {createHash} from 'node:crypto';
      const {base, bytes, inputs, outputs} = parseFunding(readFileSync(0, 'utf8'));
      const sha = b => createHash('sha256').update(b).digest();
      console.log(JSON.stringify({
        txid: sha(sha(base)).reverse().toString('hex'),
        unsigned_tx_hex: base.toString('hex'),
        owner_pubkey: inputs[0].publicKey.toString('hex'),
        signatures: inputs.map(i => ({signature_hex: i.signature.toString('hex'), pubkey: i.publicKey.toString('hex')})),
        signed_weight: base.length * 3 + bytes.length,
        inputs: inputs.map(i => ({txid: Buffer.from(i.outpoint.subarray(0, 32)).reverse().toString('hex'),
          vout: i.outpoint.readUInt32LE(32)})),
        outputs: outputs.map(o => ({script_pubkey: o.script.toString('hex'), amount_sat: Number(o.value.readBigUInt64LE())})),
        maximum_weight: base.length * 3 + bytes.length + inputs.reduce((n, i) => n + 73 - i.signature.length, 0),
      }));
    """
    result = subprocess.run(['node', '--input-type=module', '-e', script], input=raw,
                            text=True, capture_output=True, check=True, timeout=15)
    return json.loads(result.stdout)

def index_frozen_funding(chain, saved):
    record = saved['frozen_funding']
    decoded = inspect_funding(saved)
    assert decoded['txid'] == record['txid']
    funding = IndexedTransaction(record['txid'], record['raw_hex'],
                                 tuple((out['script_pubkey'], out['amount_sat']) for out in decoded['outputs']),
                                 tuple((item['txid'], item['vout']) for item in decoded['inputs']))
    assert funding.txid not in chain.transactions
    chain.transactions[funding.txid] = funding
    return funding, decoded


def funding_preparation_request(root, first, second, leg, policy, **fields):
    chain, opposite = (first,second) if leg=='first' else (second,first)
    txid = chain.coinbases[1]
    locator = {'outpoint':f'{txid}:0','root_txid':txid,'root_height':1,'root_vout':0,
        'intended_root_block':wire_hash(chain.headers[1]),'opposite_root_block':wire_hash(opposite.headers[1])}
    return {'initialize':True,'leg':leg,'policy':policy,'first_backend':first.connection,
        'second_backend':second.connection,'locators':[locator],
        'journal_path':str(root/f'{leg}-stage.sqlite'),'checkpoint_path':str(root/f'{leg}-checkpoint.sqlite'),**fields}


def observe_confirmation(chain, transaction, confirmation):
    assert chain.query('blockchain.transaction.get',transaction.txid)==transaction.raw
    height = confirmation['height']
    assert {'tx_hash':transaction.txid,'height':height} in chain.query(
        'blockchain.scripthash.get_history',script_hash(transaction.outputs[0][0]))
    assert wire_hash(chain.query('blockchain.block.header',height))==confirmation['block_hash']
    return {**confirmation,'txid':transaction.txid,'wtxid':wire_hash(transaction.raw)}


def queue_guarded_funding(root, first, second, leg, policy, stage_helper, env, *, preparation=None, **fields):
    chain = first if leg=='first' else second
    request = funding_preparation_request(root,first,second,leg,policy,**fields)
    saved = run_public_fixture(stage_helper,env=env,**request)
    assert 'Frozen' in saved['result']['Ok'] and saved['signer_calls']==len(request['locators']) and not saved['funding_released'], saved
    funding, _ = index_frozen_funding(chain,saved)
    while int(time.time())<=int(saved['staged_at_utc']):
        time.sleep(.05)
    resume = {**request,'initialize':False}
    polled = run_public_fixture(stage_helper,env=env,**resume,operation='poll')
    assert polled['result']=={'Ok':'Inspected'}, polled
    queued = run_public_fixture(stage_helper,env=env,**resume,operation='queue')
    assert queued['result']=={'Ok':{'Queued':{'txid':funding.txid}}}, queued
    if preparation is not None:
        preparation.setdefault(leg,{}).update(staged=saved,queued=queued,locators=request['locators'])
    paths = {field:request[field] for field in ('journal_path','checkpoint_path')}
    return funding, paths


def publish_guarded_funding(root, first, second, leg, policy, stage_helper, env, **fields):
    funding, paths = queue_guarded_funding(root, first, second, leg, policy, stage_helper, env, **fields)
    chain = first if leg=='first' else second
    assert chain.query('blockchain.transaction.broadcast',funding.raw)==funding.txid
    confirmation = observe_confirmation(chain,funding,chain.confirm(funding.txid))
    return funding,confirmation,paths


def funding_dispatch_request(paths, first, second, funding, risk):
    public = inspect_funding({'frozen_funding':{'raw_hex':funding.raw}})['owner_pubkey']
    parent, vout = funding.inputs[0]
    return {**paths,'first_backend':first.connection,'second_backend':second.connection,
        'approved_txid':funding.txid,'approved_wtxid':wire_hash(funding.raw),
        'funding_policy':{'inputs':[{'outpoint':f'{parent}:{vout}','pubkey':public}],
            'change_pubkey':public,'risk':risk}}


class ElectrumFixture:
    def __init__(self, chain, directory, clock, marker):
        self.marker = marker
        self.clock = clock
        self.headers = [GENESIS]
        self.transactions = {}
        self.coinbases = {}
        self.replacements = {}
        self.calls = []
        self.estimate_sat_per_kvb = 2_000
        self.available = True
        self.held_broadcast = None
        self.before_answer = None
        self.chain = chain
        for _ in range(101):
            self.append_position()
        profile = {**VECTOR['profile'], 'chain': chain,
                   'identity': {**VECTOR['profile']['identity'], 'anchor_hash': wire_hash(self.headers[1])}}
        self.profile_path = Path(directory) / f'{chain}.json'
        self.profile_path.write_text(json.dumps(profile))

    def __enter__(self):
        fixture = self

        class Handler(socketserver.StreamRequestHandler):
            def handle(self):
                try:
                    for raw in self.rfile:
                        request = json.loads(raw)
                        try:
                            result = fixture.answer(request['method'], request['params'])
                            reply = {'result': result}
                        except (AssertionError, KeyError, ValueError):
                            reply = {'error': {'code': 1, 'message': 'fixture request rejected'}}
                        self.wfile.write((json.dumps({'id': request['id'], **reply}) + '\n').encode())
                except (BrokenPipeError, ConnectionResetError):
                    return

        self.server = socketserver.ThreadingTCPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    @property
    def configuration(self):
        return {'electrum_url': f'tcp://127.0.0.1:{self.server.server_address[1]}',
                'profile_path': str(self.profile_path), 'expected_tip_hash': wire_hash(self.headers[-1])}

    @property
    def connection(self):
        return {key: value for key, value in self.configuration.items() if key != 'expected_tip_hash'}

    @property
    def pending_txids(self):
        return [tx.txid for tx in self.transactions.values() if tx.height == 0]

    @property
    def quote_calls(self):
        return self.calls.count('blockchain.estimatefee')

    @property
    def broadcast_calls(self):
        return self.calls.count('blockchain.transaction.broadcast')

    @contextmanager
    def hold_broadcast(self, txid, boundary):
        assert self.held_broadcast is None and boundary in ('before_request', 'accepted_response')
        hold = HeldBroadcast(self.transactions[txid].raw, boundary)
        self.held_broadcast = hold
        try:
            yield hold
        finally:
            self.held_broadcast = None
            hold.release.set()

    def append_position(self, timestamp=None):
        height = len(self.headers)
        previous = bytes.fromhex(wire_hash(self.headers[-1]))[::-1]
        marker = bytes([self.marker]) * 32
        if timestamp is None:
            prior_time = int.from_bytes(bytes.fromhex(self.headers[-1][136:144]), 'little')
            timestamp = max(self.clock - 300 + height, prior_time + 1)
        self.headers.append((struct.pack('<i', 4) + previous + marker +
                             struct.pack('<III', timestamp, 0x207fffff, height)).hex())

    def index_coinbase(self, height, script, amount):
        assert 0 < height < len(self.headers) and height not in self.coinbases
        if height <= 16:
            prefix = bytes([0x50 + height])
        else:
            encoded = height.to_bytes((height.bit_length() + 8) // 8, 'little')
            prefix = bytes([len(encoded)]) + encoded
        script_sig = prefix + bytes([self.marker])
        raw = ('0200000001' + '00' * 32 + 'ffffffff' + bytes([len(script_sig)]).hex() +
               script_sig.hex() + 'ffffffff01' + struct.pack('<Q', amount).hex() +
               bytes([len(bytes.fromhex(script))]).hex() + script + '00000000')
        row = IndexedTransaction(wire_hash(raw), raw, ((script, amount),), height=height)
        self.transactions[row.txid] = row
        self.coinbases[height] = row.txid
        return row.txid

    def answer(self, method, params):
        self.calls.append(method)
        assert self.available
        if self.before_answer is not None:
            self.before_answer(method, params)
        if method == 'server.version':
            return ['regtest Electrum fixture', '1.4']
        if method == 'blockchain.headers.subscribe':
            return {'height': len(self.headers)-1, 'hex': self.headers[-1]}
        if method == 'blockchain.block.header':
            return self.headers[params[0]]
        if method == 'blockchain.block.headers':
            start, count = params
            assert 1 <= count <= 11
            headers = self.headers[start:start+count]
            return {'count': len(headers), 'hex': ''.join(headers)}
        if method == 'blockchain.transaction.id_from_pos':
            height, position, merkle = params
            assert position == 0 and merkle is False
            return self.coinbases[height]
        if method == 'blockchain.estimatefee':
            assert len(params) == 1 and 1 <= params[0] <= 1008
            return -1 if self.estimate_sat_per_kvb is None else self.estimate_sat_per_kvb / 100_000_000
        if method == 'blockchain.transaction.get':
            value = self.transactions[params[0]]
            assert value.height is not None
            return value.raw
        if method == 'blockchain.transaction.broadcast':
            value = next((tx for tx in self.transactions.values() if tx.raw == params[0]), None)
            assert value is not None and value.height is None
            hold = self.held_broadcast
            if hold is not None and hold.raw == value.raw:
                hold.wait_at('before_request')
            replace_id = self.replacements.get(value.txid)
            if replace_id is not None:
                predecessor = self.transactions[replace_id]
                assert predecessor.height == 0 and predecessor.inputs == value.inputs
                assert all(not self.spent(replace_id, vout) for vout in range(len(predecessor.outputs)))
            for txid, vout in value.inputs:
                prior = self.transactions[txid]
                assert prior.height is not None and vout < len(prior.outputs)
                assert not self.spent(txid, vout, replace_id=replace_id)
            if replace_id is not None:
                predecessor.height = None
            value.height = 0
            if hold is not None and hold.raw == value.raw:
                hold.wait_at('accepted_response')
            return value.txid
        if method == 'blockchain.scripthash.get_history':
            matching = {(value.txid, output) for value in self.transactions.values()
                        for output, (script, _) in enumerate(value.outputs) if script_hash(script) == params[0]}
            return [{'tx_hash': row.txid, 'height': self.history_height(row)}
                    for row in self.transactions.values() if row.height is not None and
                    (any((row.txid, index) in matching for index in range(len(row.outputs))) or
                     any(previous in matching for previous in row.inputs))]
        if method == 'blockchain.scripthash.listunspent':
            return [{'tx_hash': row.txid, 'tx_pos': vout, 'height': row.height, 'value': amount}
                    for row in self.transactions.values() if row.height is not None
                    for vout, (script, amount) in enumerate(row.outputs)
                    if script_hash(script) == params[0] and not self.spent(row.txid, vout)]
        raise ValueError('unsupported Electrum method')

    def history_height(self, tx):
        if tx.height == 0 and any(self.transactions[txid].height == 0 for txid, _ in tx.inputs):
            return -1
        return tx.height

    def spent(self, txid, vout, *, replace_id=None):
        return any(row.txid != replace_id and row.height is not None and (txid, vout) in row.inputs
                   for row in self.transactions.values())

    def query(self, method, *params):
        address = urlsplit(self.configuration['electrum_url'])
        with socket.create_connection((address.hostname, address.port), timeout=10) as connection:
            connection.sendall((json.dumps({'id': 1, 'method': method, 'params': params}) + '\n').encode())
            with connection.makefile() as response:
                reply = json.loads(response.readline())
        if reply.get('id') != 1 or 'error' in reply:
            raise RuntimeError('Electrum fixture operation rejected')
        return reply['result']

    def confirm(self, *txids, timestamp=None):
        values = [self.transactions[txid] for txid in txids]
        assert values and all(value.height == 0 and all(
            self.transactions[parent].height > 0 or parent in txids for parent, _ in value.inputs
        ) for value in values)
        self.append_position(timestamp)
        height = len(self.headers)-1
        for value in values:
            value.height = height
        return {'height': height, 'block_hash': wire_hash(self.headers[height])}


@contextmanager
def chain_access(binary, connection, *, origin='http://127.0.0.1:8080'):
    env = {'PURITY_ELECTRUM_URL': connection['electrum_url'],
           'PURITY_RUNTIME_PROFILE_PATH': connection['profile_path'],
           'PURITY_ACCESS_BIND': '127.0.0.1:0', 'PURITY_ACCESS_ORIGINS': origin}
    with subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE, text=True) as child:
        try:
            if not select.select([child.stderr], [], [], 10)[0]:
                raise RuntimeError('Electrum gateway readiness timeout')
            line = child.stderr.readline()
            match = re.fullmatch(r'chain access listening (127\.0\.0\.1:\d+)\n', line)
            if match is None:
                raise RuntimeError('Electrum gateway did not start')
            yield f'http://{match[1]}/v1/query'
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def chain_access_query(endpoint, **query):
    req = urllib.request.Request(endpoint, data=json.dumps(query).encode(),
                                 headers={'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:8080'})
    try:
        response = urllib.request.urlopen(req, timeout=10)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response)
