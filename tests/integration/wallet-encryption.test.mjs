import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {x25519} from '@noble/curves/ed25519.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('wallet encryption public key and HPKE key id agree with independent X25519 and tagged hash',()=>{
 assert.equal(typeof w.derive_wallet_encryption_public,'function');
 for(const raw of ['31'.repeat(32),'42'.repeat(32)]){const pub=Buffer.from(x25519.getPublicKey(Buffer.from(raw,'hex'))),tag=createHash('sha256').update('Purity/EncryptionKey/v1').digest(),id=createHash('sha256').update(Buffer.concat([tag,tag,pub])).digest('hex');assert.deepEqual(JSON.parse(w.derive_wallet_encryption_public(raw)),{public_key:pub.toString('hex'),key_id:id});}
});
test('wallet encryption metadata rejects wrong length and noncanonical key encodings',()=>{
 assert.equal(typeof w.derive_wallet_encryption_public,'function');for(const raw of ['','31'.repeat(31),'AB'.repeat(32),'gg'.repeat(32)])assert.throws(()=>w.derive_wallet_encryption_public(raw));
});
