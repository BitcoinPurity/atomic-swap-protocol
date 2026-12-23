import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import {registerPrivateRelayTrace} from '../helpers/private-relay-protocol-trace.mjs';
registerPrivateRelayTrace(test);
const hash = b => createHash('sha256').update(b).digest();
const tagged = (tag, bytes) => { const h = hash(Buffer.from(tag)); return hash(Buffer.concat([h, h, bytes])).toString('hex'); };
const digest = (tag, value) => tagged(tag, Buffer.from(canonicalize(value)));
function isolated(side, role, index) {
  const c = riskFixture(side, role, { anchor: Math.floor(Date.now() / 1000) - 1 }).context;
  // Independent signed contacts keep these native relay tests out of active READY mailboxes.
  const contact = (body, n) => { const p = body.payload.contact; p.mailbox_salt = n.toString(16).padStart(64, '0'); p.recipient_mailbox = tagged('Purity/Mailbox/v1', Buffer.from(p.owner_pubkey + p.encryption_pubkey + p.mailbox_salt, 'hex')); };
  c.order = signRiskEvent(c.order, e => contact(e, index), 1);
  c.take = signRiskEvent(c.take, e => { contact(e, index + 1); e.payload.order_id = c.order.event_id; }, 2);
  c.accept = signRiskEvent(c.accept, e => {
    const p = e.payload, terms = p.settlement;
    p.order_id = terms.order_id = c.order.event_id; p.take_id = terms.take_id = c.take.event_id;
    p.trade_id = terms.trade_id = tagged('Purity/Trade/v1', Buffer.from(c.order.event_id + c.take.event_id + e.nonce, 'hex'));
    p.agreement_id = digest('Purity/Settlement/v1', terms);
  }, 1);
  return c;
}
let index = 300;
for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
  const c = isolated(side, role, index); index += 2;
  test(`Chrome ${side}/${role} native private negotiation through two Rust relays preserves explicit maker acceptance`, async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async c => {
      const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
      const { BrowserPrivateReceiver } = await import('/dist/private-relay.js'), { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_DB, BROWSER_ORDER_JOURNAL_STORE, browserOrderStorageKey } = await import('/dist/order-journal.js');
      const { BrowserSwapJournal } = await import('/dist/journal.js'), { NostrRelaySocket } = await import('/dist/nostr-relay.js');
      const key = n => n.toString(16).padStart(64, '0'), entropy = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
      const random = () => JSON.stringify({ nonce: entropy(), entropy: entropy(), aux: entropy() });
      const context = (party, withTake = party === 'taker') => JSON.stringify({ order_json: JSON.stringify(c.order), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c[party === 'maker' ? 'order' : 'take'].author_pubkey, ...(withTake ? { take_json: JSON.stringify(c.take) } : {}) });
      const urls = ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws'];
      const publish = (url, outer) => new Promise((resolve, reject) => {
        const socket = new NostrRelaySocket(url, wasm), timer = setTimeout(() => { socket.close(); reject(Error('fixture negotiation publication timeout')); }, 1000);
        const finish = (error, value) => { clearTimeout(timer); socket.close(); if (error) reject(error); else resolve(value); };
        socket.onerror = () => finish(Error('fixture relay connection failed'));
        socket.onopen = () => socket.send(JSON.stringify({ type: 'HELLO', request_id: 'hello', versions: ['1'] }));
        socket.onmessage = e => { const f = JSON.parse(e.data); if (f.type === 'ERROR') finish(Error('fixture relay error')); if (f.type === 'WELCOME') socket.send(JSON.stringify({ type: 'PUBLISH', request_id: 'fixture', event: JSON.parse(outer) })); if (f.type === 'ACK') finish(undefined, f); };
      });
      const book = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, new Uint8Array(32).fill(61), wasm, { clock: () => c.now_utc });
      const receiver = new BrowserPrivateReceiver(wasm, () => c.now_utc), deliveries = [], candidates = [], replies = [];
      let before, after, swap;
      try {
        before = await book.read();
        for (const url of urls) {
          const outer = wasm.seal_browser_order_message(context('taker'), JSON.stringify(c.take), key(2), random(), c.now_utc);
          const ack = await publish(url, outer); if (!ack.accepted) throw Error('fixture TAKE rejected');
          deliveries.push(await receiver.receiveOrder(context('maker'), key(21), url, async (candidate, raw, source, check) => {
            check(); if (candidate.message_type !== 'TAKE' || candidate.funds_authorized !== false || candidate.inventory_authorized !== false) throw Error('unexpected negotiation authority');
            candidates.push({ candidate, raw, source });
            // The test application explicitly selects a pre-signed proposal; receiveOrder never accepts it.
            const accepted = await book.accept(candidate.inner_event_json, JSON.stringify(c.accept)); check(); return { changed: !accepted.duplicate };
          }, { timeout_ms: 400, check() {} }));
        }
        after = await book.read();
        for (const url of urls) {
          const outer = wasm.seal_browser_order_message(context('maker', true), JSON.stringify(c.accept), key(1), random(), c.now_utc);
          const ack = await publish(url, outer); if (!ack.accepted) throw Error('fixture ACCEPT rejected');
          await receiver.receiveOrder(context('taker'), key(22), url, async (candidate, raw, source, check) => {
            check(); replies.push({ candidate, raw, source }); return { changed: replies.length === 1 };
          }, { timeout_ms: 400, check() {} });
        }
        const accepted = replies[0].candidate, control = new wasm.BrowserSwapState(accepted.signed_context_json, c.take.author_pubkey);
        try { swap = JSON.parse(control.snapshot()); } finally { control.free(); }
        const journal = await BrowserSwapJournal.create(c.accept.payload.trade_id, new Uint8Array(32).fill(51), { trade_id: swap.trade_id, agreement_id: swap.agreement_id, state: swap.state,
          private_material: { signed_context_json: accepted.signed_context_json, local_author_pubkey: c.take.author_pubkey }, runtime: {}, outbox: [] });
        try { swap = await journal.withWriter(async writer => (await writer.read()).snapshot); } finally { journal.close(); }
      } finally { book.close(); }
      const cold = await BrowserMakerOrderJournal.open(c.order.event_id, new Uint8Array(32).fill(61), wasm, { clock: () => c.now_utc });
      let recovery, denied = false; try { recovery = await cold.read(); try { await cold.accept(JSON.stringify(c.take), JSON.stringify(c.accept)); } catch { denied = true; } } finally { cold.close(); }
      const disk = await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_ORDER_JOURNAL_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, tx = db.transaction(BROWSER_ORDER_JOURNAL_STORE), q = tx.objectStore(BROWSER_ORDER_JOURNAL_STORE).get(browserOrderStorageKey(c.order.event_id)); tx.oncomplete = () => { db.close(); resolve(q.result); }; }; });
      return { before, after, deliveries, candidates, replies, swap, recovery, denied, encrypted: !JSON.stringify(disk).includes(c.accept.signature) };
    }, c);
    expect(JSON.parse(result.before.ledger_json).reserved_amount).toBe('0'); expect(JSON.parse(result.after.ledger_json).reserved_amount).toBe('100000000'); expect(result.after.outbox).toHaveLength(1);
    expect(result.deliveries.map(d => d.changed)).toEqual([1, 0]); expect(result.candidates).toHaveLength(2); expect(result.replies).toHaveLength(2);
    expect(result.candidates[0].candidate.inner_event_id).toBe(result.candidates[1].candidate.inner_event_id); expect(result.candidates[0].raw).not.toBe(result.candidates[1].raw);
    expect(result.swap.trade_id).toBe(c.accept.payload.trade_id); expect(result.swap.state.funding_released).toBe(false); expect(result.swap.state.secret_exposure_possible).toBe(false); expect(result.swap.state.ready_sent).toBe(false); expect(result.swap.outbox).toEqual([]);
    expect(result.encrypted).toBe(true); expect(result.denied).toBe(true); expect(result.recovery.recovery_only).toBe(true); expect(result.recovery.ledger_json).toBe(result.after.ledger_json);
  });
}
