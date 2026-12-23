import assert from 'node:assert/strict';
import test from 'node:test';
import {signetWalletDatabase, useSignetDemoWallets} from '../../web/dist/signet-demo-state.js';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';

const config = {chain: 'purity', max_tip_age_seconds: '7200', demo_trust_electrum: true};
const verifier = {BrowserSignetHeaderPath: {prototype: {}}};

test('demo trust needs the separate demo wallet namespace, chosen before any wallet opens', () => {
  assert.throws(() => new BrowserSignetReader(config, verifier), /demo wallet namespace/);
  useSignetDemoWallets();
  assert.equal(signetWalletDatabase(), 'purity-signet-demo-wallet-v1');
  assert.doesNotThrow(() => new BrowserSignetReader(config, verifier));
});
