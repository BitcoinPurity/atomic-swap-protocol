import test from 'node:test';import assert from 'node:assert/strict';
import {legacyOrderIntentBlocks} from '../../web/dist/wallet-recovery-generation.js';
const p='ab'.repeat(32),o='cd'.repeat(32),w='ef'.repeat(32);
test('legacy isolation uses exact original parent/order across workspaces, including unknown or malformed workspace metadata',()=>{for(const workspace of [w,'future',''])assert.equal(legacyOrderIntentBlocks('order-migration/'+workspace+'/'+p+'/'+o,p,o),true);});
test('unrelated orders, parent sessions and key families do not revoke this legacy source',()=>{for(const key of ['order-migration/'+w+'/'+o+'/'+p,'order-migration/'+w+'/'+p+'/'+w,'other/'+w+'/'+p+'/'+o,'prefix/order-migration/'+w+'/'+p+'/'+o,'order-migration/'+w+'/'+p+'/'+o+'/extra'])assert.equal(legacyOrderIntentBlocks(key,p,o),false);});
test('invalid source routes or key types fail closed instead of meaning unfenced',()=>{for(const args of [[null,p,o],['order-migration/x/'+p+'/'+o,'bad',o],['order-migration/x/'+p+'/'+o,p,o.toUpperCase()]])assert.throws(()=>legacyOrderIntentBlocks(...args));});
