import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {riskFixture, signRiskEvent} from '../helpers/reveal-risk.mjs';
import {receivePrivateMailbox} from '../../web/dist/private-relay.js';
import {wrap} from '../helpers/nostr.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture = riskFixture(), c = fixture.context, key = n => n.toString(16).padStart(64, '0');
const seal = nonce => JSON.parse(wasm.seal_event(JSON.stringify(signRiskEvent(c.take, body => { body.nonce = key(nonce); }, 2)),
  JSON.stringify(c.order), key(2), JSON.stringify({nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2)}), c.now_utc));

test('a mailbox flooded past one relay page still completes its snapshot', async () => {
  const envelopes = Array.from({length: 80}, (_, i) => seal(3 * i + 10));
  const mailbox = envelopes[0].payload.recipient_mailbox, original = globalThis.WebSocket;
  class Socket {
    constructor() { queueMicrotask(() => this.onopen?.()); }
    close() {}
    send(raw) {
      const [type, id] = JSON.parse(raw);
      if (type !== 'REQ') return;
      queueMicrotask(() => {
        for (const event of envelopes) this.onmessage?.({data: JSON.stringify(['EVENT', id, wrap(event)])});
        this.onmessage?.({data: JSON.stringify(['EOSE', id])});
      });
    }
  }
  globalThis.WebSocket = Socket;
  try {
    let sunk = 0;
    const result = await receivePrivateMailbox(wasm.validate_private_mailbox_frame.bind(wasm), wasm, () => c.now_utc,
      () => ({recipient_mailbox: mailbox}), 'ws://127.0.0.1:18877/ws', async () => { sunk++; return {changed: false}; },
      {timeout_ms: 10000, check: () => {}});
    assert.deepEqual(result, {snapshot_complete: true, received: 80, changed: 0});
    assert.equal(sunk, 80);
  } finally { globalThis.WebSocket = original; }
});
