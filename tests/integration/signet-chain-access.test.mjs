import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture,hash} from '../helpers/browser-chain.mjs';

test('Signet requires the Electrum gateway before opening a Core connection',async()=>{
  const root=await mkdtemp(join(tmpdir(),'purity-signet-source-'));
  const cookie=join(root,'cookie');
  let requests=0;
  const node=createServer((_request,reply)=>{requests++;reply.writeHead(503).end();});
  try{
    await writeFile(cookie,'fixture:fixture',{mode:0o600});
    node.listen(0,'127.0.0.1');await once(node,'listening');
    const env={...process.env,PURITY_ACCESS_SIGNET_CHAIN:'bitcoin',PURITY_NODE_COOKIE:cookie,
      PURITY_NODE_URL:'http://127.0.0.1:'+node.address().port,PURITY_ACCESS_BIND:'127.0.0.1:0'};
    delete env.PURITY_ELECTRUM_URL;
    const child=spawn('target/debug/purity-chain-access',[],{env,stdio:['ignore','ignore','pipe']});
    let error='';child.stderr.setEncoding('utf8');child.stderr.on('data',value=>{error+=value;});
    const [code]=await once(child,'close');
    assert.equal(code,1);
    assert.equal(requests,0);
    assert.match(error,/Signet uses the Electrum gateway/);
  }finally{
    await new Promise(resolve=>node.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

const provider = `
import json
import os
from contextlib import contextmanager
from pathlib import Path
from tools import browser_static_server as gateway

profiles = Path('specs/chain-profiles')
activation = json.loads((profiles/'signet-activation-coinbases.json').read_text())
successors = json.loads((profiles/'signet-header-successors.json').read_text())
fork = gateway.SIGNET_FORK_HEIGHT
raw = os.environ['FIXTURE_ELECTRUM_TX']
txid = gateway.sha256(gateway.sha256(bytes.fromhex(raw)).digest()).digest()[::-1].hex()
script = '23'*32
pending = '44'*32

@contextmanager
def fixture_call(chain, network='signet', *, position_history=False):
    rows = [activation[chain], *successors[chain]['successors']]
    moved = False
    def call(method, params, batch=False):
        nonlocal moved
        if batch:
            return [call(method, arguments) for arguments in params]
        if method == 'blockchain.headers.subscribe':
            assert params == []
            n = 1 if moved else 2
            return {'height':fork+n, 'hex':rows[n]['header_hex']}
        if method == 'blockchain.block.header':
            return rows[params[0]-fork]['header_hex']
        if method == 'blockchain.block.headers':
            start,count = params
            assert count == 12
            selected = [rows[at-fork]['header_hex'] if at >= fork else '00'*80 for at in range(start,start+count)]
            return {'count':count,'hex':''.join(selected)}
        if method == 'blockchain.scripthash.get_history':
            assert params in ([script],['ff'*32])
            moved = params != [script]
            return [{'tx_hash':txid,'height':fork+1},{'tx_hash':pending,'height':0}]
        if method == 'blockchain.scripthash.listunspent':
            assert params == [script]
            return [{'tx_hash':txid,'tx_pos':0,'height':fork+1,'value':1000},{'tx_hash':pending,'tx_pos':0,'height':0,'value':1000}]
        if method == 'blockchain.transaction.get_merkle':
            assert params == [txid,fork+1]
            return {'block_height':fork+1,'pos':1,'merkle':[]}
        if method == 'blockchain.transaction.get':
            assert params == [txid]
            return raw
        if method == 'blockchain.transaction.id_from_pos':
            assert params == [fork+1,0,False]
            return txid
        if method == 'blockchain.estimatefee':
            assert params == [6]
            return 0.00002
        if method == 'blockchain.relayfee':
            assert params == []
            return 0.00001
        if method == 'blockchain.transaction.broadcast':
            assert params in ([raw],[raw+'00'])
            return txid if params == [raw] else pending
        raise AssertionError('unexpected fixture method '+method)
    yield call

gateway.signet_electrum_call = fixture_call
with gateway.create_server(Path('web'),0,True) as server:
    print(server.server_port,flush=True)
    server.serve_forever()
`;

test('Signet gateway reads indexed history and submits only through Electrum using the selected chain',async()=>{
  const raw=fixture.transaction, txid=hash(raw), script='23'.repeat(32);
  const child=spawn('python3',['-u','-c',provider],{
    env:{...process.env,FIXTURE_ELECTRUM_TX:raw},stdio:['ignore','pipe','inherit'],
  });
  const closed=once(child,'close');
  try{
    const port=await Promise.race([once(child.stdout,'data').then(([bytes])=>Number(String(bytes).trim())),
      closed.then(()=>{throw Error('Signet Electrum gateway exited before listening');})]);
    assert(Number.isSafeInteger(port)&&port>0);
    const origin='http://127.0.0.1:'+port;
    const get=name=>fetch(origin+'/electrum/signet/'+name,{headers:{origin}});
    const post=(name,body,headerOrigin=origin)=>fetch(origin+'/electrum/signet/'+name,{
      method:'POST',headers:{origin:headerOrigin,'content-type':'application/json'},body:JSON.stringify(body),
    });
    const ok=async(response)=>{const value=await response;assert.equal(value.status,200);return value.json();};
    assert.deepEqual(await ok(get('tips')),{bitcoin:327024,purity:327024});
    for(const chain of ['bitcoin','purity']){
      const headers=await ok(post('window',{chain}));
      assert.equal(headers.headers_hex.length,12*160);
      assert.equal(headers.tip_height,327024);
      const warm=await ok(post('headers',{chain,known_tip:headers.tip_hash,known_height:327024,tip_only:true}));
      assert.equal(warm.headers_hex,null);
      const read=await ok(post('transaction',{chain,txid,height:327023}));
      assert.equal(read.tx_hex,raw);assert.equal(read.tip_hash,headers.tip_hash);assert.equal(read.position,1);
      const timing=await ok(post('spend-time',{chain,height:327024,tip_hash:headers.tip_hash,spend_height:327023,spend_hash:read.block_hash}));
      assert.equal(timing.block_hash,read.block_hash);
      assert.equal((await ok(post('coinbase',{chain,height:327023}))).position,0);
      assert.equal((await ok(post('raw',{chain,txid}))).tx_hex,raw);
      assert.equal((await ok(post('status',{chain,txid,scripthash:script,vout:0}))).available,true);
      assert.equal((await ok(post('position',{chain,txid:'44'.repeat(32),scripthash:script}))).mempool,true);
      assert.equal((await ok(post('status',{chain,txid:'44'.repeat(32),scripthash:script,vout:0}))).available,true);
      assert.equal((await ok(post('status',{chain,txid:'44'.repeat(32),scripthash:script,vout:1}))).available,false);
      assert.equal((await ok(post('outputs',{chain,scripthash:script}))).outputs[0].txid,txid);
      const history=await ok(post('history',{chain,scripthash:script,height:327022}));
      assert.equal(history.transactions.length,1);
      assert.equal(history.transactions[0].block_hash,read.block_hash);
      assert.equal((await ok(post('fee',{chain}))).sat_per_vbyte,2);
      assert.equal((await post('history',{chain,scripthash:'ff'.repeat(32),height:327022})).status,502);
      const submit={chain,txid,raw,height:327024,tip_hash:headers.tip_hash};
      assert.equal((await post('broadcast',submit,'https://other.example')).status,403);
      assert.equal((await post('broadcast',{...submit,tip_hash:'aa'.repeat(32)})).status,502);
      assert.equal((await ok(post('broadcast',submit))).state,'accepted');
      assert.equal((await ok(post('broadcast',{...submit,raw:raw+'00'}))).state,'unknown');
      assert.equal((await post('block',{chain,height:327023})).status,404);
      assert.equal((await post('preflight',submit)).status,404);
    }
  }finally{
    child.kill();
    await closed;
  }
});
