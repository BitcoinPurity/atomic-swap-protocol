import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors = JSON.parse(readFileSync('test-vectors/spend-signatures.json'));
const check = (c, context=c.context_json, request=c.request_json, raw=c.unsigned_tx_hex, sig=c.signature_hex) => wasm.verify_swap_spend_signature(context, request, raw, sig);

test('spend signature verification preserves all 32 original public results with independent repeated calls', () => {
  assert.equal(vectors.cases.length, 32);
  for (const c of vectors.cases) {
    assert.equal(check(c), c.verified_json, c.id);
    assert.equal(check(c), c.verified_json, c.id);
    const verified = JSON.parse(c.verified_json);
    for (const key of ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized']) assert.equal(verified[key], false);
    for (const key of ['secret_hex', 'signed_tx_hex', 'wtxid']) assert.equal(Object.hasOwn(verified, key), false);
  }
});

test('independent spend signature calls revalidate the signed agreement and original strict input limits', () => {
  for (const c of vectors.cases.slice(0, 8)) {
    assert.equal(check(c), c.verified_json);
    const context = JSON.parse(c.context_json);
    context.accept.signature = '00'.repeat(64);
    assert.throws(() => check(c, JSON.stringify(context)));
    const earlier = JSON.parse(c.context_json);
    earlier.now_utc = '0';
    assert.throws(() => check(c, JSON.stringify(earlier)));
    assert.throws(() => check(c, c.context_json, c.request_json.slice(0, -1)+',"secret_hex":"forbidden"}'));
    assert.throws(() => check(c, c.context_json, c.request_json, '01'+c.unsigned_tx_hex.slice(2)));
    assert.throws(() => check(c, c.context_json, c.request_json, c.unsigned_tx_hex, c.signature_hex.slice(0, -2)+'02'));
    assert.equal(check(c), c.verified_json);
  }
});

test('strict 32 KiB context and spend request quotas survive the shared template result path', () => {
  const c = vectors.cases[0];
  const context = ' '.repeat(32768-Buffer.byteLength(c.context_json))+c.context_json;
  const request = ' '.repeat(32768-Buffer.byteLength(c.request_json))+c.request_json;
  assert.equal(check(c, context, request), c.verified_json);
  assert.throws(() => check(c, ' '+context, request));
  assert.throws(() => check(c, context, ' '+request));
});
