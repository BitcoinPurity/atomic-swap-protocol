import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { nostrFilter, nostrId, unwrap, wrap } from '../helpers/nostr.mjs';
import { NostrRelaySocket } from '../../web/dist/nostr-relay.js';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors = JSON.parse(readFileSync(new URL('../../test-vectors/events.json', import.meta.url))).map(v => v.event);
const order = vectors.find(e => e.message_type === 'ORDER'), cancel = vectors.find(e => e.message_type === 'CANCEL');
const NOW = '1800000100';
const resign = (event, change) => {
  const { event_id, signature, ...body } = structuredClone(event);
  change(body);
  return JSON.parse(wasm.sign_event(JSON.stringify(body), '00'.repeat(31) + '01', '00'.repeat(32), body.created_at));
};

class Relay {
  static last;
  readyState = 0; sent = []; closed = false;
  constructor(url) { this.url = url; Relay.last = this; queueMicrotask(() => { this.readyState = 1; this.onopen?.({}); }); }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  close() { this.closed = true; }
  push(message) { this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) }); }
}

async function session(clock = () => NOW) {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Relay;
  try {
    const socket = new NostrRelaySocket('ws://127.0.0.1:18877/ws', wasm, clock), frames = [];
    socket.onmessage = message => frames.push(JSON.parse(message.data));
    await new Promise(resolve => { socket.onopen = resolve; });
    const settle = () => new Promise(resolve => setTimeout(resolve));
    return { socket, relay: Relay.last, frames, settle };
  } finally { globalThis.WebSocket = original; }
}

test('HELLO is answered locally with a WELCOME the relay control validator accepts', async () => {
  const { socket, relay, frames, settle } = await session();
  socket.send(JSON.stringify({ type: 'HELLO', request_id: 'hello', versions: ['1'] }));
  await settle();
  assert.deepEqual(relay.sent, []);
  assert.deepEqual(frames, [{ type: 'WELCOME', request_id: 'hello', version: '1',
    limits: { frame_bytes: '32768', subscriptions: '16', events: '10000' }, capabilities: ['snapshot', 'mailbox', 'fetch'] }]);
  wasm.validate_relay_control(JSON.stringify(frames[0]));
});

test('PUBLISH sends a freshly keyed wrap and maps OK messages to ACK codes', async () => {
  const { socket, relay, frames, settle } = await session();
  const replies = [[true, ''], [false, 'duplicate: already have it'], [false, 'rate-limited: slow down'], [false, 'blocked: no']];
  for (const [i, reply] of replies.entries()) socket.send(JSON.stringify({ type: 'PUBLISH', request_id: `p${i}`, event: order }));
  assert.equal(relay.sent.length, replies.length);
  for (const message of relay.sent) {
    assert.equal(message[0], 'EVENT');
    assert.deepEqual(unwrap(message[1]), order);
  }
  assert.equal(new Set(relay.sent.map(m => m[1].pubkey)).size, replies.length);
  relay.push(['OK', 'f'.repeat(64), true, '']);
  for (const [i, [ok, reason]] of [...replies.entries()].reverse()) relay.push(['OK', relay.sent[i][1].id, ok, reason]);
  await settle();
  assert.deepEqual(frames.map(f => [f.request_id, f.accepted, f.code]),
    [['p3', false, 'Rejected'], ['p2', false, 'RateLimited'], ['p1', true, 'Accepted'], ['p0', true, 'Accepted']]);
  for (const frame of frames) {
    assert.equal(frame.event_id, order.event_id);
    wasm.validate_relay_control(JSON.stringify(frame));
  }
});

test('SUBSCRIBE buffers stored events until EOSE, drops invalid ones and numbers the snapshot and live events', async () => {
  const { socket, relay, frames, settle } = await session();
  const filter = { message_types: ['ORDER', 'CANCEL'] };
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'r', subscription_id: 's', filter }));
  assert.deepEqual(relay.sent, [['REQ', 's', nostrFilter(filter)]]);
  assert.equal(Object.keys(relay.sent[0][2])[0], 'kinds');
  const earlier = resign(order, body => { body.created_at = '1799999990'; body.nonce = 'ab'.repeat(32); });
  const later = resign(order, body => { body.created_at = '1800000050'; body.nonce = 'cd'.repeat(32); });
  const expired = resign(order, body => { body.created_at = '1799999000'; body.expires_at = NOW; body.nonce = 'ef'.repeat(32); });
  const tombstone = resign(cancel, body => { body.created_at = '1799999000'; body.expires_at = NOW; });
  const take = vectors.find(e => e.message_type === 'TAKE');
  const forged = { ...wrap(order), tags: [...wrap(order).tags.slice(0, 2), ['u', '00'.repeat(32)], ...wrap(order).tags.slice(3)] };
  for (const event of [wrap(later), wrap(order), wrap(take), { ...forged, id: nostrId(forged) }, wrap(expired), wrap(earlier), wrap(order), wrap(tombstone)])
    relay.push(['EVENT', 's', event]);
  relay.push(['EVENT', 'other', wrap(order)]);
  relay.push(['NOTICE', 'hello']);
  relay.push('x'.repeat(65537));
  await settle();
  assert.deepEqual(frames, []);
  relay.push(['EOSE', 's']);
  relay.push(['EVENT', 's', wrap(order)]);
  const live = resign(order, body => { body.nonce = '12'.repeat(32); });
  relay.push(['EVENT', 's', wrap(live)]);
  await settle();
  const epoch = frames[0].boundary_cursor.split(':')[0];
  assert.match(epoch, /^(0|[1-9][0-9]*)$/);
  const base = { request_id: 'r', subscription_id: 's' };
  assert.deepEqual(frames, [
    { type: 'SNAPSHOT_BEGIN', ...base, boundary_cursor: `${epoch}:4` },
    ...[tombstone, earlier, order, later].map((event, i) => ({ type: 'SNAPSHOT_EVENT', ...base, cursor: `${epoch}:${i + 1}`, event })),
    { type: 'SNAPSHOT_END', ...base, boundary_cursor: `${epoch}:4` },
    { type: 'EVENT', request_id: 'live', subscription_id: 's', cursor: `${epoch}:5`, event: live },
  ]);
  socket.send(JSON.stringify({ type: 'CLOSE', request_id: 'c', subscription_id: 's' }));
  assert.deepEqual(relay.sent.at(-1), ['CLOSE', 's']);
  relay.push(['EVENT', 's', wrap(resign(order, body => { body.nonce = '34'.repeat(32); }))]);
  await settle();
  assert.equal(frames.length, 7);
});

test('PRIVATE mailbox events are delivered only to a mailbox subscription', async () => {
  const { socket, relay, frames, settle } = await session();
  const outer = JSON.parse(readFileSync(new URL('../../test-vectors/private.json', import.meta.url))).outer;
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'r', subscription_id: 's',
    filter: { message_types: ['PRIVATE'], mailboxes: [outer.payload.recipient_mailbox] } }));
  assert.deepEqual(relay.sent[0][2], { '#b': [outer.payload.recipient_mailbox], limit: 1024 });
  relay.push(['EVENT', 's', wrap(order)]);
  relay.push(['EVENT', 's', wrap(outer)]);
  relay.push(['EOSE', 's']);
  await settle();
  assert.deepEqual(frames.map(f => f.type), ['SNAPSHOT_BEGIN', 'SNAPSHOT_EVENT', 'SNAPSHOT_END']);
  assert.deepEqual(frames[1].event, outer);
  for (const frame of frames) wasm.validate_private_mailbox_frame(JSON.stringify(frame), NOW);
});

test('PRIVATE mailbox lookup retrieves later messages when combined kind and mailbox filters truncate the snapshot', async () => {
  const { socket, relay, frames, settle } = await session();
  const outer = JSON.parse(readFileSync(new URL('../../test-vectors/private.json', import.meta.url))).outer;
  const mailbox = outer.payload.recipient_mailbox;
  const wrongAuthor = resign(outer, body => {
    body.author_pubkey = order.author_pubkey;
    body.nonce = '23'.repeat(32);
  });
  assert.notEqual(wrongAuthor.author_pubkey, outer.author_pubkey);
  assert.deepEqual(JSON.parse(wasm.nostr_receive(JSON.stringify(wrap(wrongAuthor)),
    JSON.stringify({ message_types: ['PRIVATE'], mailboxes: [mailbox] }), NOW)), wrongAuthor);
  const filter = { message_types: ['PRIVATE'], mailboxes: [mailbox], authors: [outer.author_pubkey] };
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'r', subscription_id: 's', filter }));
  const query = relay.sent[0][2];
  const limit = query.kinds ? 1 : query.limit ?? 1;
  for (const event of [wrongAuthor, outer].slice(0, limit)) {
    relay.push(['EVENT', 's', wrap(event)]);
  }
  relay.push(['EOSE', 's']);
  await settle();
  assert.deepEqual(query, { '#b': [mailbox], limit: 1024 });
  assert.deepEqual(frames.map(f => f.type), ['SNAPSHOT_BEGIN', 'SNAPSHOT_EVENT', 'SNAPSHOT_END']);
  assert.deepEqual(frames[1].event, outer);
  relay.push(['EVENT', 's', wrap(wrongAuthor)]);
  await settle();
  assert.equal(frames.length, 3);
});

test('cursors, unsupported filters and a closed subscription produce ERROR frames', async () => {
  const { socket, relay, frames, settle } = await session();
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'a', subscription_id: 'a', filter: {}, after_cursor: '7:1' }));
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'b', subscription_id: 'b', filter: { markets: ['x'] } }));
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'c', subscription_id: 'c', filter: {} }));
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'd', subscription_id: 'd', filter: {} }));
  assert.deepEqual(relay.sent.map(m => m[1]), ['c', 'd']);
  relay.push(['CLOSED', 'c', 'rate-limited: too many']);
  relay.push(['CLOSED', 'd', 'auth-required: no']);
  relay.push(['EOSE', 'c']);
  await settle();
  assert.deepEqual(frames, [
    { type: 'ERROR', request_id: 'a', code: 'CursorExpired' },
    { type: 'ERROR', request_id: 'b', code: 'UnsupportedFilter' },
    { type: 'ERROR', request_id: 'c', code: 'RateLimited' },
    { type: 'ERROR', request_id: 'd', code: 'UnsupportedFilter' },
  ]);
});

test('expiry is judged on the client clock when each event arrives', async () => {
  let now = '1800000000';
  const { socket, relay, frames, settle } = await session(() => now);
  socket.send(JSON.stringify({ type: 'SUBSCRIBE', request_id: 'r', subscription_id: 's', filter: {} }));
  relay.push(['EOSE', 's']);
  now = order.expires_at;
  relay.push(['EVENT', 's', wrap(order)]);
  now = '1799999000';
  relay.push(['EVENT', 's', wrap(order)]);
  await settle();
  assert.deepEqual(frames.map(f => f.type), ['SNAPSHOT_BEGIN', 'SNAPSHOT_END']);
  socket.close();
  assert.equal(relay.closed, true);
});
