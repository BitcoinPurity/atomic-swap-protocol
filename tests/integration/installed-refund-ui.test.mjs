import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertInstalledRefundIdentity} from '../../web/dist/wallet-installed-refund-ui.js';
const expected={source_id:'11'.repeat(32),installation_id:'22'.repeat(32),wallet_id:'33'.repeat(32),session_id:'44'.repeat(32)};
test('installed refund UI binds every approval and history to the selected installation and session',()=>{
 assert.doesNotThrow(()=>assertInstalledRefundIdentity({...expected,operation:'SIGN_RECOVERY_REFUND'},expected));
 for(const key of Object.keys(expected))for(const value of [undefined,'55'.repeat(32)])assert.throws(()=>assertInstalledRefundIdentity({...expected,[key]:value},expected));
});
test('installed refund UI refuses an incomplete identity instead of accepting equal missing fields',()=>{
 for(const key of Object.keys(expected))assert.throws(()=>assertInstalledRefundIdentity({...expected,[key]:undefined},{...expected,[key]:undefined}));
});
