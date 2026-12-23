import test from 'node:test';import assert from 'node:assert/strict';
import {BrowserWalletRecoveryLineage as L,BrowserLocalWallet as W,BrowserRecoveredWallet as R} from '../../web/dist/local-wallet.js';
test('installed recovery exposes bounded refund actions on the authenticated lineage only',()=>{
 for(const name of ['stageInstalledRefund','sendInstalledRefund','readInstalledRefundHistory']){assert.equal(typeof L.prototype[name],'function',name);assert.equal(typeof W.prototype[name],'undefined');assert.equal(typeof R.prototype[name],'undefined');}
});
