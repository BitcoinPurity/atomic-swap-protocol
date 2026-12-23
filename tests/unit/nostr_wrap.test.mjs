import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import canonicalize from "canonicalize";
import { schnorr } from "@noble/curves/secp256k1.js";
import { KIND_PRIVATE, KIND_PUBLIC, matches, nostrFilter, nostrId, purityId, unwrap, wrap } from "../helpers/nostr.mjs";

const read = name => JSON.parse(readFileSync(new URL(`../../test-vectors/${name}`, import.meta.url)));
const vectors = read("events.json").map(vector => vector.event);
const vector = type => vectors.find(event => event.message_type === type);
const privateOuter = read("private.json").outer;
const key = Buffer.alloc(32, 7);
const options = { key, aux: Buffer.alloc(32) };
const resign = event => {
  const id = nostrId(event);
  return { ...event, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, "hex"), key, Buffer.alloc(32))).toString("hex") };
};

test("purityId reproduces every signed vector", () => {
  for (const event of [...vectors, privateOuter]) assert.equal(purityId(event), event.event_id);
});

test("nostrId hashes the NIP-01 serialization", () => {
  const event = { pubkey: "ab".repeat(32), created_at: 1700000000, kind: 8787, tags: [["c", "x"]], content: '{"a":"b\\n"}\n√' };
  const serialized = `[0,"${"ab".repeat(32)}",1700000000,8787,[["c","x"]],"{\\"a\\":\\"b\\\\n\\"}\\n√"]`;
  assert.equal(nostrId(event), createHash("sha256").update(serialized).digest("hex"));
});

test("an ORDER is wrapped with tags derived from its signed fields", () => {
  const order = vector("ORDER"), wrapped = wrap(order, options);
  assert.equal(wrapped.kind, KIND_PUBLIC);
  assert.equal(wrapped.created_at, 1800000000);
  assert.equal(wrapped.content, canonicalize(order));
  assert.deepEqual(wrapped.tags, [["c", order.network_context], ["y", "ORDER"], ["u", order.author_pubkey], ["o", order.event_id], ["expiration", order.expires_at]]);
  assert.equal(wrapped.id, nostrId(wrapped));
  assert.ok(schnorr.verify(Buffer.from(wrapped.sig, "hex"), Buffer.from(wrapped.id, "hex"), Buffer.from(wrapped.pubkey, "hex")));
  assert.deepEqual(unwrap(wrapped), order);
});

test("order controls carry the order ID and a cancellation carries no expiration", () => {
  const update = vector("ORDER_UPDATE"), cancel = vector("CANCEL");
  assert.deepEqual(wrap(update, options).tags.slice(3), [["o", update.payload.order_id], ["expiration", update.expires_at]]);
  assert.deepEqual(wrap(cancel, options).tags.slice(3), [["o", cancel.payload.order_id]]);
  assert.deepEqual(wrap({ ...update, payload: { ...update.payload, status: "CANCELLED" } }, options).tags.slice(3), [["o", update.payload.order_id]]);
});

test("a PRIVATE event uses its own kind and is tagged with its recipient mailbox", () => {
  const wrapped = wrap(privateOuter, options);
  assert.equal(wrapped.kind, KIND_PRIVATE);
  assert.deepEqual(wrapped.tags, [["c", privateOuter.network_context], ["y", "PRIVATE"], ["u", privateOuter.author_pubkey], ["b", privateOuter.payload.recipient_mailbox], ["expiration", privateOuter.expires_at]]);
  assert.deepEqual(unwrap(wrapped), privateOuter);
});

test("unwrap rejects envelopes that disagree with the signed event", () => {
  const order = vector("ORDER"), wrapped = wrap(order, options);
  assert.throws(() => unwrap(resign({ ...wrapped, tags: wrapped.tags.map(tag => tag[0] === "o" ? ["o", "00".repeat(32)] : tag) })), /tags/);
  assert.throws(() => unwrap(resign({ ...wrapped, content: canonicalize({ ...order, expires_at: "1800000301" }) })), /Purity/);
  assert.throws(() => unwrap(resign({ ...wrapped, content: wrapped.content + " " })), /canonical/);
  assert.throws(() => unwrap({ ...wrapped, created_at: 1800000001 }), /Nostr/);
  assert.throws(() => unwrap({ ...wrapped, sig: "00".repeat(64) }), /Nostr/);
  assert.throws(() => unwrap(resign({ ...wrapped, kind: KIND_PRIVATE })), /kind/);
  assert.throws(() => unwrap(resign({ ...wrapped, created_at: 1800000001 })), /time/);
  assert.throws(() => unwrap({ ...wrapped, extra: true }), /fields/);
});

test("session filters map to tag filters and match locally", () => {
  assert.deepEqual(nostrFilter({}), { kinds: [KIND_PUBLIC] });
  assert.deepEqual(nostrFilter({ message_types: ["PRIVATE"], mailboxes: ["m"], authors: ["a"] }), { "#b": ["m"], limit: 1024 });
  assert.throws(() => nostrFilter({ markets: ["x"] }), /unsupported/);
  const order = vector("ORDER"), cancel = vector("CANCEL");
  assert.ok(matches({ order_ids: [order.event_id] }, cancel));
  assert.ok(!matches({}, privateOuter));
  assert.ok(matches({ mailboxes: [privateOuter.payload.recipient_mailbox] }, privateOuter));
  assert.ok(!matches({ mailboxes: [privateOuter.payload.recipient_mailbox] }, order));
});
