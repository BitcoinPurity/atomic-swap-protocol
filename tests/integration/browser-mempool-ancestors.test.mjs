import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config, fakeFetch, fixture, indexedEnvelope, txid} from '../helpers/browser-chain.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('a regtest reader does not request node-wide ancestors data from Electrum', async () => {
  const service = fakeFetch(undefined, indexedEnvelope);
  const reader = new BrowserChainBackend(config(), wasm, service.fetcher, () => fixture.now);
  const snapshot = await reader.getVerifiedSnapshot();
  const requestCount = service.calls.length;
  await assert.rejects(() => reader.getMempoolAncestorHint(snapshot, txid), /unavailable through Electrum/);
  assert.equal(service.calls.length, requestCount);
});
