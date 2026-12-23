import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import canonicalize from 'canonicalize';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { CipherSuite, HkdfSha256 } from '@hpke/core';
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';

const json = p => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url)));
const bytes = h => Buffer.from(h, 'hex');
const sha = b => createHash('sha256').update(b).digest();
const tagged = (tag, b) => { const t = sha(Buffer.from(tag)); return sha(Buffer.concat([t, t, b])); };

test('canonical market vectors use BTC1 and BTC with distinct signed context IDs', () => {
  const v = json('test-vectors/context.json');
  assert.equal(v.assets.purity.asset.ticker, 'BTC1');
  assert.equal(v.assets.bitcoin.asset.ticker, 'BTC');
  assert.equal(v.context.market, 'BTC1/BTC');
  for (const [chain, asset] of Object.entries(v.assets)) {
    assert.equal(asset.asset.chain_profile, v.profiles[chain].id);
    assert.equal(asset.id, tagged('Purity/AssetProfile/v1', Buffer.from(canonicalize(asset.asset))).toString('hex'));
  }
  assert.equal(v.context.base_asset_profile, v.assets.purity.id);
  assert.equal(v.context.quote_asset_profile, v.assets.bitcoin.id);
  assert.equal(v.network_context, tagged('Purity/NetworkContext/v1', Buffer.from(canonicalize(v.context))).toString('hex'));
  const legacyAsset = {...v.assets.purity.asset, ticker: 'PUR'};
  const legacyId = tagged('Purity/AssetProfile/v1', Buffer.from(canonicalize(legacyAsset))).toString('hex');
  const legacyContext = {...v.context, market: 'PUR/BTC', base_asset_profile: legacyId};
  assert.notEqual(v.context.base_asset_profile, legacyId);
  assert.notEqual(v.network_context, tagged('Purity/NetworkContext/v1', Buffer.from(canonicalize(legacyContext))).toString('hex'));
  for (const {event} of json('test-vectors/events.json')) assert.equal(event.network_context, v.network_context);
});

test('all signed message vectors commit exactly to canonical body and raw event id', () => {
  const vectors = json('test-vectors/events.json');
  const required = ['ORDER', 'TAKE', 'ACCEPT', 'REJECT', 'CANCEL', 'ORDER_UPDATE', 'TRADE_RECEIPT', 'READY', 'FUNDING_NOTICE', 'ABORT', 'ABORT_ACK', 'RECEIPT_PROPOSE'];
  assert.deepEqual([...new Set(vectors.map(v => v.event.message_type))].sort(), required.sort());
  for (const v of vectors) {
    const { event_id, signature, ...body } = v.event;
    const canonical = Buffer.from(canonicalize(body));
    assert.equal(canonical.toString('hex'), v.canonical_hex, v.name);
    const id = tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`, canonical);
    assert.equal(id.toString('hex'), event_id);
    assert(schnorr.verify(bytes(signature), id, bytes(body.author_pubkey)));
    assert(!schnorr.verify(bytes(signature), Buffer.from(event_id), bytes(body.author_pubkey)));
    const changed = structuredClone(body); changed.nonce = 'ff'.repeat(32);
    assert.notEqual(tagged(`Purity/${body.protocol}/1/${body.message_type}`, Buffer.from(canonicalize(changed))).toString('hex'), event_id);
  }
});

test('upstream BIP340 valid and invalid vectors', () => {
  const lines = readFileSync(new URL('../../test-vectors/upstream/bip340.csv', import.meta.url), 'utf8').trim().split('\n').slice(1);
  assert(lines.length >= 19);
  for (const line of lines) {
    const [index, , publicKey, , message, signature, result] = line.split(',');
    let valid = false;
    try { valid = schnorr.verify(bytes(signature), bytes(message), bytes(publicKey)); } catch {}
    assert.equal(valid, result === 'TRUE', `upstream vector ${index}`);
  }
});

test('JCS standard number and UTF-16 sorting examples', () => {
  for (const v of json('test-vectors/jcs.json')) {
    assert.equal(canonicalize(JSON.parse(v.input)), v.canonical, v.name);
  }
});

test('RFC8785 Appendix B IEEE754 values and nonfinite rejection', () => {
  const vectors = json('test-vectors/upstream/jcs-appendix-b.json');
  assert.equal(vectors.length, 26);
  for (const v of vectors) {
    const number = bytes(v.ieee754_hex).readDoubleBE();
    if (v.json === null) assert.throws(() => canonicalize(number));
    else assert.equal(canonicalize(number), v.json, v.ieee754_hex);
  }
});

test('HPKE exact info/AAD and wrong context rejection', async () => {
  const v = json('test-vectors/private.json');
  const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Chacha20Poly1305() });
  assert.equal(Buffer.from(canonicalize(v.info_object)).toString('hex'), v.info_hex);
  assert.equal(Buffer.from(canonicalize(v.aad_object)).toString('hex'), v.aad_hex);
  const key = await suite.kem.importKey('raw', bytes(v.test_recipient_private_key), false);
  const open = async (info, aad) => {
    const ctx = await suite.createRecipientContext({ recipientKey: key, enc: bytes(v.enc), info });
    return Buffer.from(await ctx.open(bytes(v.ciphertext), aad));
  };
  const plain = await open(bytes(v.info_hex), bytes(v.aad_hex));
  assert.equal(plain.toString('hex'), v.plaintext_hex);
  const n = plain.readUInt32BE();
  assert.equal(plain.subarray(4, 4 + n).toString(), canonicalize(v.inner));
  assert(plain.subarray(4 + n).every(x => x === 0));
  assert.equal(plain.length % 1024, 0);
  await assert.rejects(open(Buffer.from('wrong context'), bytes(v.aad_hex)));
  await assert.rejects(open(bytes(v.info_hex), Buffer.from('wrong mailbox')));
});

test('HTLC and transaction fixtures have matching hashes and ECDSA commitments', () => {
  const v = json('test-vectors/htlc.json');
  assert.equal(sha(bytes(v.secret)).toString('hex'), v.secret_hash);
  assert.equal(`0020${sha(bytes(v.witness_script)).toString('hex')}`, v.script_pubkey);
  assert(bytes(v.witness_script).length <= 256);
  for (const tx of v.transactions) {
    assert.equal(Buffer.from(sha(sha(bytes(tx.stripped_hex)))).reverse().toString('hex'), tx.txid);
    assert.equal(Buffer.from(sha(sha(bytes(tx.raw_hex)))).reverse().toString('hex'), tx.wtxid);
    assert.equal(sha(sha(bytes(tx.sighash_preimage))).toString('hex'), tx.sighash);
    assert(secp256k1.verify(bytes(tx.signature_compact), bytes(tx.sighash), bytes(tx.signing_pubkey), { prehash: false }));
  }
});

test('review MUST items have negative scenarios and mainnet stays disabled', () => {
  const cases = json('test-vectors/state-scenarios.json');
  for (let i = 1; i <= 8; i++) assert(cases.some(c => c.requirement === `V3-M${i}` && c.expected === 'reject-or-recover'));
  assert.equal(json('specs/status.json').mainnet_enabled, false);
  assert.equal(json('specs/status.json').frozen, true);
  assert.equal(json('specs/status.json').freeze_baseline_commit, 'c85fd59');
});
