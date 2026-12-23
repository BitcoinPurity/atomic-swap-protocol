import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config,fixture,hashes,txid} from '../helpers/browser-chain.mjs';
import {electrumAccess} from '../helpers/electrum-access.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('browser and native gateway read regtest positions and outpoints directly from Electrum',async t=>{
  const gateway=await electrumAccess(t);
  const reader=new BrowserChainBackend(config(gateway.endpoint),wasm,(url,options)=>fetch(url,{
    ...options,headers:{...options.headers,origin:gateway.origin},
  }),()=>fixture.now);
  const snapshot=await reader.getVerifiedSnapshot();
  assert.equal(snapshot.tip.source,'electrum');
  assert.equal(snapshot.tip.tip_hash,hashes[4]);
  assert.deepEqual(snapshot.evidence.headers,[]);
  const transaction=await reader.getConfirmedTransaction(snapshot,txid,'2');
  assert.equal(transaction.txid,txid);
  assert.equal(transaction.block_hash,hashes[2]);
  assert.equal(transaction.funds_authorized,false);
  const point=await reader.scanConfirmedOutpoint(snapshot,txid,'0','2');
  assert.equal(point.amount_sat,'1000');
  assert.equal(point.chain_status,'no_confirmed_spend');
  assert.equal(point.funds_authorized,false);
  assert(gateway.calls.includes('blockchain.scripthash.listunspent'));
  assert(gateway.calls.every(method=>['server.version','blockchain.headers.subscribe','blockchain.block.header',
    'blockchain.block.headers','blockchain.transaction.get','blockchain.transaction.get_merkle',
    'blockchain.scripthash.get_history','blockchain.scripthash.listunspent'].includes(method)));
});
