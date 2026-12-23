import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {electrumAccess} from '../helpers/electrum-access.mjs';
import {txid} from '../helpers/browser-chain.mjs';

test("regtest chain access rejects obsolete Core configuration before any connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "purity-chain-source-"));
  const cookie = join(root, "cookie");
  let requests = 0;
  const rpc = createServer((_request, reply) => { requests++; reply.writeHead(503).end(); });
  try {
    await writeFile(cookie, "fixture:fixture", {mode: 0o600});
    rpc.listen(0, "127.0.0.1");
    await once(rpc, "listening");
    const env = {...process.env, PURITY_NODE_URL: "http://127.0.0.1:"+rpc.address().port,
      PURITY_NODE_COOKIE: cookie, PURITY_ANCHOR_HEIGHT: "1", PURITY_ANCHOR_HASH: "11".repeat(32),
      PURITY_CHAIN_PROFILE: "22".repeat(32), PURITY_ACCESS_BIND: "127.0.0.1:0"};
    delete env.PURITY_ELECTRUM_URL;
    const child = spawn("target/debug/purity-chain-access", [], {env, stdio: ["ignore","ignore","pipe"]});
    let error = "";
    child.stderr.on("data", chunk => {error += chunk;});
    const [code] = await once(child, "close");
    assert.equal(code, 1);
    assert.equal(requests, 0);
    assert.match(error, /PURITY_ELECTRUM_URL is required/);
  } finally {
    await new Promise(resolve => rpc.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});
test('regtest chain access binds the selected Electrum chain and rejects legacy queries', async t => {
  const gateway = await electrumAccess(t);
  const denied = await gateway.send({op:'tip'}, 'https://another.example');
  assert.equal(denied.status,403);
  const options = await fetch(gateway.endpoint,{method:'OPTIONS',headers:{origin:gateway.origin}});
  assert.equal(options.status,204);
  const result = await gateway.send({op:'tip'});
  assert.equal(result.headers.get('access-control-allow-origin'),gateway.origin);
  assert.equal((await result.json()).result.bestblockhash,gateway.expectedTip);
  const before=gateway.calls.length;
  for(const invalid of [{op:'header',hash:gateway.expectedTip},{op:'block',hash:gateway.expectedTip},
    {op:'funding_preflight',raw:'00',blocks:'1',fee_sat:'1'},{op:'tip',method:'getblock'}]){
    assert.equal((await gateway.send(invalid)).status,400);
  }
  assert.equal(gateway.calls.length,before);
  gateway.setWrongAnchor();
  assert.equal((await gateway.send({op:'tip'})).status,502);
  assert(gateway.calls.every(method=>['server.version','blockchain.block.header','blockchain.headers.subscribe'].includes(method)));
});

test('regtest gateway reports spender and parent median times from the indexed position',async t=>{
  const gateway=await electrumAccess(t,{spendHeight:3});
  const reply=await gateway.send({op:'electrum_outpoint',script_pubkey:'0014'+'11'.repeat(20),txid,vout:'0',expected_tip_hash:gateway.expectedTip});
  assert.equal(reply.status,200);
  const result=(await reply.json()).result;
  assert.deepEqual(result.spender,gateway.spender);
  assert.equal(result.spend_parent_mtp,String(Buffer.from(gateway.headers[1],'hex').readUInt32LE(68)));
  assert.equal(result.spend_block_mtp,String(Buffer.from(gateway.headers[2],'hex').readUInt32LE(68)));
  assert(gateway.calls.every(method=>['server.version','blockchain.headers.subscribe','blockchain.block.header','blockchain.block.headers',
    'blockchain.scripthash.get_history','blockchain.scripthash.listunspent','blockchain.transaction.get'].includes(method)));
});
