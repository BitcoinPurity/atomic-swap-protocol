import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('Native owned receipt signer belongs to verified settlement review instead of an arbitrary digest API',()=>{assert.equal(typeof w.BrowserSettlementReview.prototype.prepare_wallet_receipt_event,'function');assert.equal(typeof w.BrowserSettlementReview.prototype.sign_wallet_receipt_event,'function');});
