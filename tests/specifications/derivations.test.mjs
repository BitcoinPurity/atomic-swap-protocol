import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { schnorr } from '@noble/curves/secp256k1.js';
import test from 'node:test';

const read = p => JSON.parse(readFileSync(new URL(`../../test-vectors/${p}.json`, import.meta.url)));
const bytes = s => Buffer.from(s, 'hex');
const sha = b => createHash('sha256').update(b).digest();
const tagged = (tag, b) => { const h = sha(Buffer.from(tag)); return sha(Buffer.concat([h,h,b])).toString('hex'); };
const digest = (tag, obj) => tagged(tag, Buffer.from(canonicalize(obj)));

test('profile/context and trade/terms/receipt identifiers agree with signed commitments', () => {
  const c = read('context'), d = read('derivations'), events = read('events').map(v => v.event);
  for (const p of Object.values(c.profiles)) assert.equal(digest('Purity/ChainProfile/v1', p.profile), p.id);
  for (const a of Object.values(c.assets)) assert.equal(digest('Purity/AssetProfile/v1', a.asset), a.id);
  assert.equal(digest('Purity/NetworkContext/v1', c.context), c.network_context);
  assert.equal(tagged('Purity/Trade/v1', Buffer.concat([bytes(d.order_id), bytes(d.take_id), bytes(d.accept_nonce)])), d.trade_id);
  assert.equal(digest('Purity/Settlement/v1', d.settlement), d.agreement_id);
  assert.equal(digest('Purity/Receipt/v1', d.receipt_body), d.receipt_id);
  const accept = events.find(e => e.message_type === 'ACCEPT');
  assert.deepEqual(accept.payload.settlement, d.settlement);
  assert.equal(accept.nonce, d.accept_nonce);
  assert.equal(digest('Purity/NetworkContext/v1', d.settlement.context), accept.network_context);
  const receipts = events.filter(e => e.message_type === 'TRADE_RECEIPT');
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[0].payload, receipts[1].payload);
  assert.notEqual(receipts[0].author_pubkey, receipts[1].author_pubkey);
  assert.equal(events.find(e => e.message_type === 'ORDER_UPDATE').payload.previous_update_id, d.order_id);
});

test('PRIVATE is signed and exactly bound to inner identity and recipient contact', () => {
  const v = read('private'), { event_id, signature, ...body } = v.outer;
  assert.equal(tagged('Purity/purity-wire/1/PRIVATE', Buffer.from(canonicalize(body))), event_id);
  assert(schnorr.verify(bytes(signature), bytes(event_id), bytes(body.author_pubkey)));
  for (const key of ['author_pubkey','network_context','created_at','expires_at']) assert.equal(body[key], v.inner[key]);
  const contact = read('events').find(v => v.event.message_type === 'ORDER').event.payload.contact;
  assert.equal(contact.recipient_key_id, tagged('Purity/EncryptionKey/v1', bytes(contact.encryption_pubkey)));
  assert.equal(contact.recipient_mailbox, tagged('Purity/Mailbox/v1', Buffer.concat([bytes(contact.owner_pubkey), bytes(contact.encryption_pubkey), bytes(contact.mailbox_salt)])));
  assert.equal(body.payload.recipient_mailbox, contact.recipient_mailbox);
  assert.equal(Buffer.from(v.ciphertext,'hex').toString('base64url'), body.payload.ciphertext);
});
