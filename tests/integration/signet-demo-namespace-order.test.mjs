import assert from 'node:assert/strict';
import test from 'node:test';
import {signetWalletDatabase, useSignetDemoWallets} from '../../web/dist/signet-demo-state.js';

test('an ordinary wallet namespace in use cannot switch to demo trust', () => {
  assert.equal(signetWalletDatabase(), 'purity-signet-wallet-v1');
  assert.throws(() => useSignetDemoWallets(), /before any wallet is opened/);
  assert.equal(signetWalletDatabase(), 'purity-signet-wallet-v1');
});
