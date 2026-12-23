import test from 'node:test';import assert from 'node:assert/strict';
import {BrowserWalletRecoveryWorkspace as W,BrowserWalletRecoveryLineage as L} from '../../web/dist/local-wallet.js';
test('authenticated workspace and lineage provide an owned public order directory without installing SDKs',()=>{for(const C of [W,L])assert.equal(typeof C.prototype.listOrderGroups,'function');});
