import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {BrowserWalletRecoveryWorkspace as W,BrowserWalletRecoveryLineage as L} from '../../web/dist/local-wallet.js';
test('owned backup sources expose a separate public taker session directory',()=>{for(const C of [W,L])assert.equal(typeof C.prototype.listTakerSessions,'function');});
test('static recovery UI exposes explicit taker selection and each independent recovery action',()=>{const html=readFileSync('web/trading.html','utf8');for(const id of ['taker','taker-review','taker-migrate','taker-retry','taker-reconcile','taker-cold'])assert.ok(html.includes('id="backup-restore-'+id+'"'),id);});
