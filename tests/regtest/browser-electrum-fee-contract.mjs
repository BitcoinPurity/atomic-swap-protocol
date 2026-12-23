import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config,fixture,hashes} from '../helpers/browser-chain.mjs';
import {electrumAccess} from '../helpers/electrum-access.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('the browser reads its signing fee from the selected Electrum service at the pinned tip',async t=>{
  const gateway=await electrumAccess(t);
  const requests=[];
  const reader=new BrowserChainBackend(config(gateway.endpoint),wasm,(url,options)=>{
    requests.push(JSON.parse(options.body));
    return fetch(url,{...options,headers:{...options.headers,origin:gateway.origin}});
  },()=>fixture.now);
  const snapshot=await reader.getVerifiedSnapshot();
  const hint=await reader.getFundingSigningFeeHint(snapshot,'6');
  assert.equal(hint.source,'electrum_fee_quote');
  assert.equal(hint.tip_hash,hashes[4]);
  assert.deepEqual(hint.estimate,{blocks:'6',sat_per_kvb:'1000'});
  for(const key of ['funds_authorized','broadcast_authorized','secret_exposure_authorized'])assert.equal(hint[key],false);
  assert(Object.isFrozen(hint)&&Object.isFrozen(hint.estimate));
  assert.deepEqual(requests.slice(-2),[{op:'electrum_fee',blocks:'6',expected_tip_hash:hashes[4]},{op:'tip'}]);
  assert.equal(gateway.calls.filter(method=>method==='blockchain.estimatefee').length,1);
  assert(gateway.calls.every(method=>['server.version','blockchain.headers.subscribe','blockchain.block.header',
    'blockchain.block.headers','blockchain.estimatefee'].includes(method)));
});
