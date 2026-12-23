import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWalletRecoveryLineage as L,BrowserLocalWallet as W,BrowserRecoveredWallet as R} from '../../web/dist/local-wallet.js';
test('installed public-secret protection exposes only bounded lineage actions and never ordinary wallet authority',()=>{
 for(const name of ['observeInstalledFunding','stageInstalledPublicRedeem','sendInstalledPublicRedeem','readInstalledPublicRedeemHistory']){
  assert.equal(typeof L.prototype[name],'function',name);
  assert.equal(typeof W.prototype[name],'undefined',name);
  assert.equal(typeof R.prototype[name],'undefined',name);
 }
});
