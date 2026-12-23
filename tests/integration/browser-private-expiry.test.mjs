import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {riskFixture, signRiskEvent} from '../helpers/reveal-risk.mjs';
import {BrowserPrivateReceiver} from '../../web/dist/private-relay.js';
import {wrap} from '../helpers/nostr.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture = riskFixture(), c = fixture.context, key = n => n.toString(16).padStart(64, '0');
const cutoff = String(BigInt(c.now_utc) + 2n);
const ready = fixture.request.first_notice.payload.ready_events.find(e => e.author_pubkey === c.take.author_pubkey);
assert(BigInt(cutoff) < BigInt(ready.expires_at));
const seal = (inner, nonce, now = c.now_utc) => JSON.parse(wasm.seal_event(JSON.stringify(inner), JSON.stringify(c.order), key(2),
  JSON.stringify({nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2)}), now));
const stale = seal(signRiskEvent(c.take, body => { body.expires_at = cutoff; }, 2), 101);
const freshReady = seal(ready, 111);
const freshTake = seal(signRiskEvent(c.take, body => {
  body.created_at = String(BigInt(cutoff) - 1n);
  body.expires_at = String(BigInt(cutoff) + 10n);
  body.nonce = key(121);
}, 2), 131, cutoff);

async function receive(mode = 'queued', kind = 'swap') {
  const original = globalThis.WebSocket, calls = [], validations = [], sources = [];
  const seen = new Set();
  let time = mode === 'between-sources' || mode === 'during-verification' ? String(BigInt(cutoff) - 1n) : c.now_utc;
  let round = 0;
  class Socket {
    extensions = 'permessage-deflate; client_no_context_takeover';
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
    send(raw) {
      const [type, id] = JSON.parse(raw);
      if (type !== 'REQ') return;
      round++;
      const old = structuredClone(stale);
      if (mode === 'forged') old.signature = '00'.repeat(64);
      if (mode === 'extra-field') old.unknown = true;
      queueMicrotask(() => {
        for (const event of [old, kind === 'swap' ? freshReady : freshTake]) this.onmessage?.({data: JSON.stringify(['EVENT', id, wrap(event)])});
        // The stored events were current when they arrived; the snapshot is delivered after the old one expires.
        if (mode !== 'between-sources' && mode !== 'during-verification') time = cutoff;
        this.onmessage?.({data: JSON.stringify(['EOSE', id])});
      });
    }
  }
  const verifier = {...wasm, validate_private_mailbox_frame(raw, now) {
    const frame = JSON.parse(raw);
    if (frame.event?.event_id === stale.event_id) validations.push(now);
    const result = wasm.validate_private_mailbox_frame(raw, now);
    if (mode === 'during-verification' && frame.event?.event_id === stale.event_id) time = cutoff;
    return result;
  }};
  globalThis.WebSocket = Socket;
  try {
    const receiver = new BrowserPrivateReceiver(verifier, () => time);
    const sink = async (outer, source, check) => {
      check();
      const event = JSON.parse(outer), changed = !seen.has(event.event_id);
      assert.notEqual(event.event_id, stale.event_id);
      seen.add(event.event_id); calls.push(event.event_id); sources.push(source.relay_url);
      return {changed};
    };
    const invoke = url => kind === 'swap'
      ? receiver.receiveReady(JSON.stringify(c), c.order.author_pubkey, key(21), url, sink, {timeout_ms: 5000, check() {}})
      : receiver.receiveOrder(JSON.stringify({order_json: JSON.stringify(c.order), asset_limits_json: JSON.stringify(c.asset_limits),
        local_author_pubkey: c.order.author_pubkey}), key(21), url,
      async (_candidate, outer, source, check) => sink(outer, source, check), {timeout_ms: 5000, check() {}});
    const first = await invoke('ws://127.0.0.1:18877/ws');
    let second;
    if (mode === 'between-sources') {
      time = cutoff;
      second = await invoke('ws://127.0.0.1:18878/ws');
    }
    return {first, second, calls, sources, validations, round};
  } finally { globalThis.WebSocket = original; }
}

test('expired authenticated PRIVATE in a queued snapshot cannot close the source before current peer data', async () => {
  const result = await receive();
  assert.deepEqual(result.first, {snapshot_complete: true, received: 1, changed: 1});
  assert.deepEqual(result.calls, [freshReady.event_id]);
  assert.deepEqual(result.validations, [cutoff, stale.created_at]);
});

test('two sources remain complete when the same old PRIVATE expires between their polls', async () => {
  const result = await receive('between-sources');
  assert.deepEqual(result.first, {snapshot_complete: true, received: 2, changed: 1});
  assert.deepEqual(result.second, {snapshot_complete: true, received: 1, changed: 0});
  assert.deepEqual(result.calls, [freshReady.event_id, freshReady.event_id]);
  assert.deepEqual(result.sources, ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws']);
});

test('an outer expiring during native frame verification never reaches peer disposition or sink', async () => {
  const result = await receive('during-verification');
  assert.deepEqual(result.first, {snapshot_complete: true, received: 1, changed: 1});
  assert.deepEqual(result.calls, [freshReady.event_id]);
});

test('maker negotiation also drops only authenticated expired history before a current TAKE', async () => {
  const result = await receive('queued', 'order');
  assert.deepEqual(result.first, {snapshot_complete: true, received: 1, changed: 1});
  assert.deepEqual(result.calls, [freshTake.event_id]);
});

for (const mode of ['forged', 'extra-field']) {
  test(`expired PRIVATE ${mode} is dropped before authentication rather than bypassing it`, async () => {
    const result = await receive(mode);
    assert.deepEqual(result.first, {snapshot_complete: true, received: 1, changed: 1});
    assert.deepEqual(result.validations, []);
  });
}

test('native current validation and application disposition still reject expired envelopes', () => {
  const frame = JSON.stringify({type: 'SNAPSHOT_EVENT', request_id: 's', subscription_id: 's', cursor: '42:1', event: stale});
  assert.throws(() => wasm.validate_private_mailbox_frame(frame, cutoff));
  assert.throws(() => wasm.validate_event(JSON.stringify(stale), cutoff));
  assert.throws(() => wasm.browser_swap_private_disposition(JSON.stringify(c), c.order.author_pubkey, JSON.stringify(stale), key(21), cutoff));
});
