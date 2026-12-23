import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import canonicalize from 'canonicalize';
import { nostrFilter, nostrId, wrap } from '../helpers/nostr.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const read = name => JSON.parse(readFileSync(new URL(`../../test-vectors/${name}`, import.meta.url)));
const vectors = read('events.json').map(vector => vector.event);
const outer = read('private.json').outer;
const key = '07'.repeat(32), aux = '00'.repeat(32);
const NOW = '1800000100';

test('native wrapping matches the independent JavaScript wrapping byte for byte', () => {
  for (const event of [...vectors, outer]) {
    const native = JSON.parse(wasm.nostr_wrap(JSON.stringify(event), key, aux));
    assert.deepEqual(native, wrap(event, { key: Buffer.from(key, 'hex'), aux: Buffer.from(aux, 'hex') }), event.message_type);
  }
});

test('receiving returns the canonical signed event only when it matches the session filter', () => {
  const order = vectors.find(e => e.message_type === 'ORDER');
  const wrapped = wrap(order);
  assert.equal(wasm.nostr_receive(JSON.stringify(wrapped), JSON.stringify({ message_types: ['ORDER'] }), NOW), canonicalize(order));
  assert.throws(() => wasm.nostr_receive(JSON.stringify(wrapped), JSON.stringify({ message_types: ['CANCEL'] }), NOW));
  assert.throws(() => wasm.nostr_receive(JSON.stringify(wrapped), JSON.stringify({ markets: ['x'] }), NOW));
  assert.throws(() => wasm.nostr_receive(JSON.stringify(wrapped), '{}', '1800000300'));
  const tags = wrapped.tags.map(tag => tag[0] === 'u' ? ['u', '00'.repeat(32)] : tag), forged = { ...wrapped, tags };
  assert.throws(() => wasm.nostr_receive(JSON.stringify({ ...forged, id: nostrId(forged) }), '{}', NOW));
  const mailbox = outer.payload.recipient_mailbox;
  assert.equal(wasm.nostr_receive(JSON.stringify(wrap(outer)), JSON.stringify({ message_types: ['PRIVATE'], mailboxes: [mailbox] }), NOW), canonicalize(outer));
});

test('native filter mapping matches the independent mapping', () => {
  for (const filter of [{}, { message_types: ['ORDER', 'ORDER_UPDATE', 'CANCEL'] }, { message_types: ['PRIVATE'], mailboxes: ['m'], authors: ['a'] }, { message_types: ['TRADE_RECEIPT'], authors: ['a'] }])
    assert.deepEqual(JSON.parse(wasm.nostr_filter(JSON.stringify(filter))), nostrFilter(filter));
  for (const filter of [{ sides: ['BUY'] }, { authors: 'a' }, []]) assert.throws(() => wasm.nostr_filter(JSON.stringify(filter)));
});

test('wrapping rejects an event that does not verify and an invalid key', () => {
  const order = vectors.find(e => e.message_type === 'ORDER');
  assert.throws(() => wasm.nostr_wrap(JSON.stringify({ ...order, expires_at: '1800000301' }), key, aux));
  assert.throws(() => wasm.nostr_wrap(JSON.stringify(order), '00'.repeat(32), aux));
  assert.throws(() => wasm.nostr_wrap(JSON.stringify(order), '07'.repeat(31), aux));
});
