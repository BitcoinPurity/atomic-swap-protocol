import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('public Signet receipt signing has its own restricted identity and live proof interface',()=>{
 assert.equal(typeof w.BrowserSignetPublicReceiptSigner,'function');
 for(const k of ['public_receipt_request','sign_public_receipt'])assert.equal(typeof w.BrowserSignetIsolatedSettlementReview.prototype[k],'function');
 assert.equal(typeof w.validate_signet_public_receipt_claim,'function');
});
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {signetInventoryFixture} from '../helpers/signet-inventory.mjs';
const vector=JSON.parse(readFileSync('test-vectors/local-wallet/signet-public-receipt-model-v1.json'));
const digest=(tag,body)=>{const t=createHash('sha256').update(tag).digest();return createHash('sha256').update(Buffer.concat([t,t,Buffer.from(canonicalize(body))])).digest('hex');};
for(const [i,c]of vector.cases.entries())test(`public receipt model ${i} matches independent JCS/BIP340 and remains an unverified historical claim`,()=>{
 const e=JSON.parse(c.result.event_json),{event_id,signature,...body}=e;assert.equal(event_id,digest('Purity/purity-order/1/TRADE_RECEIPT',body));assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(e.author_pubkey,'hex')));assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',e.payload.receipt_body));
 const claim=JSON.parse(w.validate_signet_public_receipt_claim(c.context_json,e.author_pubkey,c.result.event_json,'1792409000'));assert.equal(claim.settlement_verified,false);assert.equal(claim.publication_authorized,false);assert.equal(claim.receipt_id,e.payload.receipt_id);
 for(const raw of [' '+c.result.event_json,canonicalize({...e,signature:'00'.repeat(64)})])assert.throws(()=>w.validate_signet_public_receipt_claim(c.context_json,e.author_pubkey,raw,'1792409000'));
 assert.throws(()=>w.validate_signet_public_receipt_claim(c.context_json,'aa'.repeat(32),c.result.event_json,'1792409000'));
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`public receipt ${side}/${initiator} has distinct opaque signers for both owned parties`,()=>{
 const f=signetInventoryFixture(side,initiator),maker=JSON.parse(f.context),taker=structuredClone(maker);delete taker.maker_identity_nonce;
 for(const [c,seed,nonce]of [[maker,f.maker,f.fillNonce],[taker,f.taker,f.takeNonce]]){const raw=canonicalize(c),s=new w.BrowserSignetPublicReceiptSigner(raw,f.walletId,nonce,new Uint8Array(seed));assert(s instanceof w.BrowserSignetPublicReceiptSigner);assert.equal(s instanceof w.BrowserSignetReceiptSigner,false);assert.deepEqual(Object.getOwnPropertyNames(w.BrowserSignetPublicReceiptSigner.prototype).filter(k=>!['constructor','__destroy_into_raw','free'].includes(k)),[]);s.free();assert.throws(()=>new w.BrowserSignetPublicReceiptSigner(raw,f.walletId,nonce,new Uint8Array(32).fill(99)));}
});
