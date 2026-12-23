import assert from 'node:assert/strict';
import {test} from 'node:test';
import {hchacha20, decryptXChaCha} from '../regtest/checkpoint_crypto.mjs';

// draft-irtf-cfrg-xchacha-03, sections 2.2.1 and A.3.1 (public test vectors).
const bytes = hex => Buffer.from(hex, 'hex');
test('HChaCha20 matches the published subkey vector', () => {
 const key = Buffer.from(Array.from({length:32}, (_, i) => i));
 assert.equal(hchacha20(key, bytes('000000090000004a0000000031415927')).toString('hex'),
  '82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc');
});
test('XChaCha20-Poly1305 authenticates the published vector and rejects changes', () => {
 const key = bytes('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
 const aad = bytes('50515253c0c1c2c3c4c5c6c7');
 const sealed = bytes('404142434445464748494a4b4c4d4e4f5051525354555657' +
  'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb' +
  '731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452' +
  '2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9' +
  '21f9664c97637da9768812f615c68b13b52ec0875924c1c7987947deafd8780acf49');
 const expected = bytes('4c616469657320616e642047656e746c656d656e206f662074686520636c6173' +
  '73206f66202739393a204966204920636f756c64206f6666657220796f75206f' +
  '6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73' +
  '637265656e20776f756c642062652069742e');
 assert.deepEqual(decryptXChaCha(key, aad, sealed), expected);
 for (const index of [0, 24, sealed.length - 1]) {
  const changed = Buffer.from(sealed);changed[index] ^= 1;
  assert.throws(() => decryptXChaCha(key, aad, changed));
 }
 assert.throws(() => decryptXChaCha(key, Buffer.from('wrong context'), sealed));
});
