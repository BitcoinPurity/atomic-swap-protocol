import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {signerCase} from '../helpers/wallet-signer.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const seed = new Uint8Array(32).fill(17), session = 'e8'.repeat(32), now = '1800000000';
const entropy = {nonce: '37'.repeat(32), aux: '38'.repeat(32)};
const draft = {side: 'SELL', price: {N: '100000', D: '1'}, amount: '100000000',
  min_fill: '10000000', expires_at: '1800000600'};
const sha = bytes => createHash('sha256').update(bytes).digest();
const tagged = (tag, bytes) => { const t = sha(tag); return sha(Buffer.concat([t, t, bytes])).toString('hex'); };
const sign = (role, proposal = draft, key = seed, nonce = session, random = entropy, at = now) =>
  wasm.sign_signet_maker_order(key, nonce, role, JSON.stringify(proposal), JSON.stringify(random), at);
const verify = (raw, role, proposal = draft, key = seed, nonce = session, at = now) =>
  wasm.verify_signet_maker_order(key, nonce, role, JSON.stringify(proposal), raw, at);

for (const role of ['Initiator', 'Participant']) for (const side of ['BUY', 'SELL'])
test(`owned Signet ORDER ${side}/${role} matches independent JCS/BIP340 and pinned market`, () => {
  assert.equal(typeof wasm.sign_signet_maker_order, 'function');
  const proposal = {...draft, side}, raw = sign(role, proposal), event = JSON.parse(raw);
  const publicKeys = JSON.parse(wasm.derive_signet_swap_public(seed, session));
  const contact = JSON.parse(wasm.derive_signet_swap_contact(seed, session));
  const market = JSON.parse(wasm.public_signet_market_profile());
  const body = {...event}; delete body.event_id; delete body.signature;
  assert.equal(raw, canonicalize(event));
  assert.equal(event.event_id, tagged('Purity/purity-order/1/ORDER', Buffer.from(canonicalize(body))));
  assert(schnorr.verify(Buffer.from(event.signature, 'hex'), Buffer.from(event.event_id, 'hex'),
    Buffer.from(publicKeys.identity_pubkey, 'hex')));
  assert.equal(event.author_pubkey, publicKeys.identity_pubkey);
  assert.deepEqual(event.payload.contact, contact);
  assert.deepEqual(event.payload.context, market.context);
  assert.equal(event.network_context, market.network_context);
  assert.equal(event.payload.initiator_party, role === 'Initiator' ? 'maker' : 'taker');
  assert.equal(event.payload.side, side);
  assert(!raw.includes('secret_hash'));
  assert(!raw.includes('redeem_pubkey'));
  assert(!raw.includes(Buffer.from(seed).toString('hex')));
  const prepared = JSON.parse(wasm.prepare_signet_maker_order(JSON.stringify({
    identity_pubkey: publicKeys.identity_pubkey, role, contact,
  }), JSON.stringify(proposal), entropy.nonce, now));
  assert.deepEqual(prepared, {body, quote_amount: '100000', fill_step: '1000', funds_authorized: false});
  assert.equal(verify(raw, role, proposal), event.event_id);
  assert.equal(JSON.parse(wasm.create_browser_order_ledger(raw, JSON.stringify(market.asset_limits),
    event.author_pubkey, now)).remaining_amount, draft.amount);
  assert.deepEqual(seed, new Uint8Array(32).fill(17));
});

test('Signet ORDER rejects invalid proposal values, identities, nonce and entropy before signing', () => {
  assert.equal(typeof wasm.sign_signet_maker_order, 'function');
  for (const proposal of [
    {...draft, amount: '1'}, {...draft, amount: '0100000000'}, {...draft, min_fill: '0'},
    {...draft, price: {N: '0', D: '1'}}, {...draft, expires_at: now},
    {...draft, expires_at: String(BigInt(now) + 86401n)}, {...draft, secret_hex: '11'.repeat(32)},
    {...draft, amount: '18446744073709551616'}, {...draft, side: 'MARKET'},
  ]) assert.throws(() => sign('Initiator', proposal));
  assert.throws(() => sign('buyer'));
  assert.throws(() => sign('Initiator', draft, new Uint8Array(31)));
  assert.throws(() => sign('Initiator', draft, seed, '00'.repeat(32)));
  assert.throws(() => sign('Initiator', draft, seed, session.toUpperCase()));
  assert.throws(() => sign('Initiator', draft, seed, session, {...entropy, nonce: '37'}));
  assert.throws(() => sign('Initiator', draft, seed, session, {...entropy, aux: '38'}));
});

test('historical Signet ORDER verification binds original role, draft, session and seed without renewal', () => {
  assert.equal(typeof wasm.verify_signet_maker_order, 'function');
  const raw = sign('Initiator'), event = JSON.parse(raw);
  assert.equal(verify(raw, 'Initiator', draft, seed, session, '1800000700'), event.event_id);
  for (const invoke of [
    () => verify(raw, 'Participant'), () => verify(raw, 'Initiator', {...draft, amount: '200000000'}),
    () => verify(raw, 'Initiator', draft, new Uint8Array(32).fill(18)),
    () => verify(raw, 'Initiator', draft, seed, 'e9'.repeat(32)),
    () => verify(raw, 'Initiator', draft, seed, session, '1799999999'),
    () => verify(JSON.stringify(event, null, 2), 'Initiator'),
    () => verify(raw.replace('"SELL"', '"BUY"'), 'Initiator'),
  ]) assert.throws(invoke);
  const f = signerCase(), maker = f.cases.maker;
  const foreign = wasm.sign_wallet_maker_order(maker.seed, maker.nonce, JSON.stringify(maker.material),
    JSON.stringify({encryption_key_hex: '35'.repeat(32), mailbox_salt: '36'.repeat(32)}),
    JSON.stringify(f.profiles), JSON.stringify(f.context.asset_limits), JSON.stringify({...draft,
      expires_at: String(BigInt(f.context.now_utc) + 600n)}), JSON.stringify(entropy), f.context.now_utc);
  assert.throws(() => verify(foreign, 'Initiator', draft, seed, session, f.context.now_utc));
});
