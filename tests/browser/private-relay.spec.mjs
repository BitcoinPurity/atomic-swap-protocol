import { test, expect } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { fetchPage, unwrap } from '../helpers/nostr.mjs';
import { riskFixture } from '../helpers/reveal-risk.mjs';
import { independentlyOpen } from '../helpers/private-envelope.mjs';
const fixture = riskFixture(), context = fixture.context;
const actor = context.order.author_pubkey, own = fixture.request.first_notice.payload.ready_events.find(e => e.author_pubkey === actor);
let server, url, mode = 'accept', frames = [];
test.beforeAll(async () => {
  server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => server.once('listening', resolve));
  url = `ws://127.0.0.1:${server.address().port}`;
  server.on('connection', ws => ws.on('message', raw => {
    const message = JSON.parse(raw.toString());
    if (message[0] !== 'EVENT') return;
    frames.push(unwrap(message[1]));
    if (mode === 'drop') { ws.close(); return; }
    const ok = ['OK', mode === 'wrong-id' ? '00'.repeat(32) : message[1].id, mode !== 'reject', mode === 'reject' ? 'rate-limited: fixture' : ''];
    ws.send(JSON.stringify(mode === 'malformed' ? ok.slice(0, 3) : ok));
  }));
});
test.afterAll(async () => { for (const ws of server.clients) ws.terminate(); await new Promise(resolve => server.close(resolve)); });
test.beforeEach(() => { mode = 'accept'; frames = []; });

async function exercise(page, namespace, settings = {}, input = { context, actor, own }) {
  await page.goto('/');
  return page.evaluate(async ({ context, actor, own, namespace, url, settings }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserSwapJournal, BROWSER_JOURNAL_DB } = await import('/dist/journal.js');
    const { BrowserPrivatePublisher } = await import('/dist/private-relay.js');
    const raw = JSON.stringify(context), key = new Uint8Array(32).fill(41), control = new wasm.BrowserSwapState(raw, actor);
    const initial = JSON.parse(control.snapshot());
    control.record_local_ready(JSON.stringify(own), true, context.now_utc);
    const meta = JSON.parse(control.snapshot()); control.free();
    const id = own.event_id + (settings.wrong_action_id ? ':FUNDING' : ':READY'), journal = await BrowserSwapJournal.create(namespace, key, { trade_id: meta.trade_id, agreement_id: meta.agreement_id, state: initial.state, private_material: { signed_context_json: raw, local_author_pubkey: actor }, runtime: {}, outbox: [] });
    let result;
    try { result = await journal.withWriter(async writer => {
      // Model an already prepared READY; this transport test does not run a chain watcher.
      const seed = await writer.read(); seed.snapshot.state = meta.state;
      seed.snapshot.runtime.local_ready_json = JSON.stringify(own);
      seed.snapshot.outbox.push({ action_id: id, kind: 'READY', payload: { inner_event_json: JSON.stringify(own) }, acknowledged: false });
      await writer.commit(seed.revision, seed.snapshot);
      let time = context.now_utc, committed = false;
      const cancelled = new AbortController();
      const observedWriter = { ...writer, commit: async (revision, snapshot) => {
        if (!committed && Object.keys(snapshot.private_material).some(k => k.startsWith('private_relay_attempt_'))) {
          if (settings.storage_failure) throw Error('fixture storage rejection');
          if (settings.delay_commit) await new Promise(resolve => setTimeout(resolve, 1500));
          const next = await writer.commit(revision, snapshot); committed = true;
          if (settings.expire_on_commit) time = own.expires_at;
          if (settings.abort_on_commit) cancelled.abort();
          return next;
        }
        return writer.commit(revision, snapshot);
      } };
      const publisher = new BrowserPrivatePublisher(observedWriter, wasm, { clock: () => time, timeout_ms: 1000 });
      let outcome, second, automatic;
      const scalar = actor === context.order.author_pubkey ? 1 : 2;
      const signer = (settings.wrong_key ? (scalar === 1 ? 2 : 1) : scalar).toString(16).padStart(64, '0');
      try {
        outcome = await publisher.publishReady(id, signer, url, { signal: cancelled.signal });
        if (settings.second_relay) {
          automatic = await publisher.publishReady(id, signer, settings.second_relay);
          second = await publisher.publishReady(id, signer, settings.second_relay, { republish: true });
        }
      } catch { outcome = { status: 'local_failure' }; }
      const saved = await writer.read();
      const disk = await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_JOURNAL_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, tx = db.transaction('journals'), q = tx.objectStore('journals').get(namespace); tx.oncomplete = () => { db.close(); resolve(q.result); }; }; });
      return { outcome, second, automatic, committed, saved: saved.snapshot, encrypted: !JSON.stringify(disk).includes(own.event_id) && !JSON.stringify(disk).includes(own.signature) };
    }); } finally { journal.close(); }
    const reopened = await BrowserSwapJournal.open(namespace, key);
    try { result.cold = await reopened.withWriter(async writer => (await writer.read()).snapshot); } finally { reopened.close(); }
    return result;
  }, { ...input, namespace, url: settings.relay_url ?? url, settings });
}

test('durable PRIVATE READY publication stores exact encrypted attempt before transport ACK; cold reload does not resend', async ({ page }) => {
  const result = await exercise(page, 'd1'.repeat(32));
  expect(result.outcome.status).toBe('accepted');
  expect(result.saved.outbox[0].acknowledged).toBe(true);
  expect(result.saved.state.peer_ready).toBe(false);
  expect(result.saved.state.funding_released).toBe(false);
  expect(result.encrypted).toBe(true);
  expect(result.cold.state.recovery_only).toBe(true);
  expect(frames).toHaveLength(1);
  expect(await independentlyOpen(frames[0], '16'.padStart(64, '0'))).toEqual(own);
  const attempts = Object.entries(result.saved.private_material).filter(([k]) => k.startsWith('private_relay_attempt_'));
  expect(attempts).toHaveLength(1); expect(JSON.parse(attempts[0][1].outer_json)).toEqual(frames[0]);
  expect(result.saved.outbox[0].payload.inner_event_json).toBe(JSON.stringify(own));
});

test('both parties select the authenticated peer contact for BUY/SELL and either Initiator mapping', async ({ page }) => {
  let index = 0;
  for (const side of ['BUY', 'SELL']) for (const initiator of ['maker', 'taker']) for (const local of ['maker', 'taker']) {
    const f = riskFixture(side, initiator), actor = f.context[local === 'maker' ? 'order' : 'take'].author_pubkey;
    const own = f.request.first_notice.payload.ready_events.find(e => e.author_pubkey === actor), before = frames.length;
    const result = await exercise(page, (240 + index++).toString(16).repeat(32), {}, { context: f.context, actor, own });
    expect(result.outcome.status).toBe('accepted'); expect(result.saved.state.peer_ready).toBe(false);
    expect(result.saved.state.role).toBe(local === initiator ? 'Initiator' : 'Participant');
    const sent = frames.slice(before); expect(sent).toHaveLength(1);
    const contact = f.context[local === 'maker' ? 'take' : 'order'].payload.contact;
    expect(sent[0].payload.recipient_mailbox).toBe(contact.recipient_mailbox);
    expect(await independentlyOpen(sent[0], (local === 'maker' ? 22 : 21).toString(16).padStart(64, '0'))).toEqual(own);
  }
});
for (const failure of ['reject', 'drop', 'wrong-id', 'malformed']) test(`PRIVATE ${failure} OK cannot acknowledge READY or grant peer/funds authority`, async ({ page }) => {
  mode = failure; const result = await exercise(page, ({ reject: 'd2', drop: 'd3', 'wrong-id': 'd4', malformed: 'd5' })[failure].repeat(32));
  expect(result.outcome.status).toBe(failure === 'reject' ? 'rejected' : 'unknown');
  expect(result.saved.outbox[0].acknowledged).toBe(false); expect(result.saved.state.peer_ready).toBe(false);
  expect(result.saved.state.funding_released).toBe(false); expect(result.cold.state.recovery_only).toBe(true);
  expect(frames).toHaveLength(1);
});

for (const failure of ['storage_failure', 'delay_commit', 'expire_on_commit', 'abort_on_commit', 'wrong_key', 'wrong_action_id']) test(`PRIVATE ${failure} prevents publication and never writes after releasing the writer`, async ({ page }) => {
  const result = await exercise(page, 'e1'.repeat(32), { [failure]: true });
  expect(result.saved.outbox[0].acknowledged).toBe(false);
  expect(result.saved.state.peer_ready).toBe(false);
  expect(frames).toHaveLength(0);
  expect(result.committed).toBe(!['storage_failure', 'wrong_key', 'wrong_action_id'].includes(failure));
  expect(Object.keys(result.saved.private_material).filter(k => k.startsWith('private_relay_attempt_'))).toHaveLength(result.committed ? 1 : 0);
});

test('remote plaintext and credential-bearing relay URLs fail before any connection or durable attempt', async ({ page }) => {
  for (const [i, endpoint] of ['ws://example.com/ws', 'ws://user:password@127.0.0.1/ws', 'ws://127.0.0.1/ws?token=fixture', 'http://127.0.0.1/ws'].entries()) {
    const result = await exercise(page, (224 + i).toString(16).repeat(32), { relay_url: endpoint });
    expect(result.outcome.status).toBe('local_failure'); expect(result.committed).toBe(false);
    expect(result.saved.outbox[0].acknowledged).toBe(false);
  }
  expect(frames).toHaveLength(0);
});

test('two actual relays accept fresh encrypted copies of the same durable READY only on explicit republish', async ({ page }) => {
  const previous = process.env.PURITY_REGTEST_ANCHOR_UTC;
  let fresh;
  try { process.env.PURITY_REGTEST_ANCHOR_UTC = String(Math.floor(Date.now() / 1000) - 2); fresh = riskFixture(); }
  finally { if (previous === undefined) delete process.env.PURITY_REGTEST_ANCHOR_UTC; else process.env.PURITY_REGTEST_ANCHOR_UTC = previous; }
  fresh.context.now_utc = String(Math.floor(Date.now() / 1000));
  const input = { context: fresh.context, actor: fresh.context.order.author_pubkey, own: fresh.request.first_notice.payload.ready_events.find(e => e.author_pubkey === fresh.context.order.author_pubkey) };
  const result = await exercise(page, 'e2'.repeat(32), { relay_url: 'ws://127.0.0.1:18877/ws', second_relay: 'ws://127.0.0.1:18878/ws' }, input);
  expect(result.outcome.status).toBe('accepted'); expect(result.automatic.status).toBe('already_acknowledged'); expect(result.second.status).toBe('accepted');
  expect(result.outcome.event_id).not.toBe(result.second.event_id);
  expect(result.saved.outbox).toHaveLength(1); expect(result.saved.outbox[0].payload.inner_event_json).toBe(JSON.stringify(input.own));
  const contact = fresh.context.take.payload.contact;
  for (const endpoint of ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws']) {
    const found = (await fetchPage(endpoint, { mailboxes: [contact.recipient_mailbox] }, { limit: 32 })).events.map(row => row.event);
    const exact = found.filter(e => [result.outcome.event_id, result.second.event_id].includes(e.event_id));
    expect(exact).toHaveLength(1); expect(await independentlyOpen(exact[0], '16'.padStart(64, '0'))).toEqual(input.own);
  }
  expect(result.saved.state.peer_ready).toBe(false); expect(result.saved.state.funding_released).toBe(false);
});
