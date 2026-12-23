import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { independentlyOpen } from '../helpers/private-envelope.mjs';

const events = JSON.parse(readFileSync('test-vectors/events.json')).map(v => v.event);
const order = events.find(e => e.message_type === 'ORDER');
const take = events.find(e => e.message_type === 'TAKE');
const key = n => n.toString(16).padStart(64, '0');

test('Chrome WASM seals TAKE and READY; independent HPKE and BIP340 verify both directions', async ({ page }) => {
  await page.goto('/');
  const ready = events.find(e => e.message_type === 'READY' && e.author_pubkey === order.author_pubkey);
  const result = await page.evaluate(async ({ order, take, ready }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const key = n => n.toString(16).padStart(64, '0');
    const randomness = () => {
      const hex = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
      return JSON.stringify({ nonce: hex(), entropy: hex(), aux: hex() });
    };
    // Public fixture scalars only; no production keys leave this test page.
    const send = (inner, recipient, sender) => JSON.parse(wasm.seal_event(JSON.stringify(inner), JSON.stringify(recipient), key(sender), randomness(), '1800000001'));
    const a = send(take, order, 2), b = send(take, order, 2), c = send(ready, take, 1);
    const opened = [[a, 21], [b, 21], [c, 22]].map(([e, k]) => JSON.parse(wasm.open_event(JSON.stringify(e), key(k), e.payload.recipient_mailbox, '1800000001')));
    const rejects = [];
    for (const [inner, recipient, signer] of [[take, order.payload.contact, 2], [take, order, 1], [a, order, 2]]) {
      try { send(inner, recipient, signer); rejects.push(false); } catch { rejects.push(true); }
    }
    return { envelopes: [a, b, c], opened, rejects };
  }, { order, take, ready });
  expect(result.opened).toEqual([take, take, ready]);
  expect(result.rejects).toEqual([true, true, true]);
  expect(result.envelopes[0].event_id).not.toBe(result.envelopes[1].event_id);
  expect(result.envelopes[0].payload.enc).not.toBe(result.envelopes[1].payload.enc);
  for (const [i, recipient] of [[0, 21], [1, 21], [2, 22]]) {
    expect(await independentlyOpen(result.envelopes[i], key(recipient))).toEqual(i === 2 ? ready : take);
    expect(result.envelopes[i]).not.toHaveProperty('funding_authorized');
  }
});
