import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const key = n => n.toString(16).padStart(64, '0');
const source = { relay_url: 'ws://127.0.0.1:18877/ws', subscription_id: 'intent', cursor: '42:1' };
function data(side = 'SELL', role = 'maker', isolate = false) {
  const c = riskFixture(side, role, isolate ? { anchor: Math.floor(Date.now() / 1000) - 1 } : {}).context;
  if (isolate) {
    const hash = b => createHash('sha256').update(b).digest(), tagged = (tag, bytes) => { const h = hash(Buffer.from(tag)); return hash(Buffer.concat([h, h, bytes])).toString('hex'); };
    c.take = signRiskEvent(c.take, e => { const contact = e.payload.contact; contact.mailbox_salt = key(401); contact.recipient_mailbox = tagged('Purity/Mailbox/v1', Buffer.from(contact.owner_pubkey + contact.encryption_pubkey + contact.mailbox_salt, 'hex')); }, 2);
    c.accept = signRiskEvent(c.accept, e => { const p = e.payload, terms = p.settlement; p.take_id = terms.take_id = c.take.event_id; p.trade_id = terms.trade_id = tagged('Purity/Trade/v1', Buffer.from(c.order.event_id + c.take.event_id + e.nonce, 'hex')); p.agreement_id = tagged('Purity/Settlement/v1', Buffer.from(canonicalize(terms))); }, 1);
  }
  const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.take.author_pubkey });
  const reject = signRiskEvent(c.order, e => { e.message_type = 'REJECT'; e.nonce = key(87); e.payload = { order_id: c.order.event_id, take_id: c.take.event_id, reason_code: 'declined' }; }, 1);
  const seal = (inner, nonce) => wasm.seal_event(JSON.stringify(inner), JSON.stringify(c.take), key(1), JSON.stringify({ nonce: key(nonce), entropy: key(nonce + 1), aux: key(nonce + 2) }), c.now_utc);
  return { c, context, material: JSON.stringify(role === 'taker' ? { secret_hex: '07'.repeat(32) } : {}), outer: seal(c.accept, 81), copy: seal(c.accept, 84), reject: seal(reject, 87), source, hpkeKey: key(22) };
}
async function exercise(page, input, mode = 'normal') {
  await page.goto('/');
  return page.evaluate(async ({ input, mode }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserTakerIntentJournal, BROWSER_TAKER_INTENT_DB } = await import('/dist/taker-intent.js');
    let now = input.c.now_utc; const options = { clock: () => now }, localKey = new Uint8Array(32).fill(71);
    const store = await BrowserTakerIntentJournal.create(input.context, input.material, localKey, wasm, options);
    let pending, first, duplicate, conflict, fresh, denied = false;
    try {
      pending = await store.pendingTake();
      first = await store.recordReply(input.outer, input.hpkeKey, input.source);
      duplicate = await store.recordReply(input.copy, input.hpkeKey, { ...input.source, relay_url: 'ws://127.0.0.1:18878/ws' });
      fresh = await store.currentReply();
      if (mode === 'conflict') { conflict = await store.recordReply(input.reject, input.hpkeKey, input.source); try { await store.currentReply(); } catch { denied = true; } }
      try { await store.pendingTake(); } catch { denied = true; }
    } finally { store.close(); }
    const cold = await BrowserTakerIntentJournal.open(input.c.take.event_id, localKey, wasm, options);
    let saved, coldDenied = false;
    try { saved = await cold.read(); try { await cold.currentReply(); } catch { coldDenied = true; } } finally { cold.close(); }
    const intent = JSON.parse(saved.intent_json), disk = await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_TAKER_INTENT_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, tx = db.transaction('intents'), q = tx.objectStore('intents').get(input.c.take.event_id); tx.oncomplete = () => { db.close(); resolve(q.result); }; }; });
    return { pending, firstDuplicate: first.duplicate, duplicate: duplicate.duplicate, originalPreserved: duplicate.intent_json === first.intent_json, replies: intent.replies.length, conflicted: intent.conflicted,
      firstOuterPreserved: intent.replies[0].outer_event_json === input.outer, contextPreserved: intent.context_json === input.context, materialPreserved: intent.private_material_json === input.material,
      encrypted: !JSON.stringify(disk).includes(input.c.take.signature) && !JSON.stringify(disk).includes('07'.repeat(32)) && !JSON.stringify(disk).includes('secret_hex'), coldDenied, recoveryOnly: saved.recovery_only, denied,
      freshTrade: fresh.candidate.trade_id, fundsAuthorized: fresh.funds_authorized, secretAuthorized: fresh.secret_exposure_authorized };
  }, { input, mode });
}
for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) test(`Chrome ${side}/${role} taker durably freezes intent and private material before TAKE preparation`, async ({ page }) => {
  const input = data(side, role), r = await exercise(page, input);
  expect(r.pending.action_id).toBe(input.c.take.event_id + ':TAKE'); expect(r.pending.transport_authorized).toBe(false); expect(r.pending.private_material_json).toBeUndefined();
  expect(r.firstDuplicate).toBe(false); expect(r.duplicate).toBe(true); expect(r.originalPreserved).toBe(true); expect(r.firstOuterPreserved).toBe(true); expect(r.replies).toBe(1); expect(r.conflicted).toBe(false);
  expect(r.contextPreserved).toBe(true); expect(r.materialPreserved).toBe(true); expect(r.encrypted).toBe(true); expect(r.recoveryOnly).toBe(true); expect(r.coldDenied).toBe(true); expect(r.denied).toBe(true);
  expect(r.freshTrade).toBe(input.c.accept.payload.trade_id); expect(r.fundsAuthorized).toBe(false); expect(r.secretAuthorized).toBe(false);
});
test('Chrome conflicting maker replies are durable and prevent choosing a current ACCEPT', async ({ page }) => {
  const r = await exercise(page, data(), 'conflict'); expect(r.conflicted).toBe(true); expect(r.replies).toBe(2); expect(r.denied).toBe(true); expect(r.originalPreserved).toBe(true); expect(r.coldDenied).toBe(true);
});
for (const mode of ['tick', 'expire', 'rewind', 'abort_write', 'close_encrypt', 'cancel_encrypt', 'complete_close']) test(`Chrome taker ${mode} preserves the exact commit boundary and cold history`, async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async ({ input, mode }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
    let now = input.c.now_utc; const key = new Uint8Array(32).fill(71), opts = { clock: () => now }, store = await BrowserTakerIntentJournal.create(input.context, input.material, key, wasm, opts);
    const encrypt = crypto.subtle.encrypt, put = IDBObjectStore.prototype.put, transaction = IDBDatabase.prototype.transaction; const stop = new AbortController(); let denied = false;
    crypto.subtle.encrypt = async function (...args) { const r = await encrypt.apply(this, args); if (mode === 'tick') now = String(BigInt(now) + 1n); if (mode === 'expire') now = input.c.accept.payload.reservation_deadline; if (mode === 'rewind') now = String(BigInt(now) - 1n); if (mode === 'close_encrypt') store.close(); if (mode === 'cancel_encrypt') stop.abort(); return r; };
    if (mode === 'abort_write') IDBObjectStore.prototype.put = function (...args) { const r = put.apply(this, args); if (this.name === 'intents') this.transaction.abort(); return r; };
    if (mode === 'complete_close') IDBDatabase.prototype.transaction = function (...args) { const t = transaction.apply(this, args); if (args[1] === 'readwrite') t.addEventListener('complete', () => store.close()); return t; };
    try { await store.recordReply(input.outer, input.hpkeKey, input.source, { signal: stop.signal }); } catch { denied = true; }
    finally { crypto.subtle.encrypt = encrypt; IDBObjectStore.prototype.put = put; IDBDatabase.prototype.transaction = transaction; store.close(); }
    now = input.c.now_utc; const cold = await BrowserTakerIntentJournal.open(input.c.take.event_id, key, wasm, opts);
    try { const saved = await cold.read(), intent = JSON.parse(saved.intent_json); return { denied, replies: intent.replies.length, receivedAt: intent.replies[0]?.received_at_utc, recoveryOnly: saved.recovery_only }; } finally { cold.close(); }
  }, { input: data(), mode });
  expect(r.denied).toBe(mode !== 'tick'); expect(r.replies).toBe(['tick', 'complete_close'].includes(mode) ? 1 : 0); expect(r.recoveryOnly).toBe(true); if (mode === 'tick') expect(r.receivedAt).toBe(data().c.now_utc);
});

test('Chrome competing tab creation cannot overwrite an existing exact taker intent', async ({ page, context }) => {
  const other = await context.newPage(); await page.goto('/'); await other.goto('/'); const input = data();
  const create = async input => { const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js'); try { const s = await BrowserTakerIntentJournal.create(input.context, input.material, new Uint8Array(32).fill(71), wasm, { clock: () => input.c.now_utc }); s.close(); return true; } catch { return false; } };
  expect((await Promise.all([page.evaluate(create, input), other.evaluate(create, input)])).filter(Boolean)).toHaveLength(1); await other.close();
});

test('Chrome current pending view rejects a crossed durable reply instead of returning stale TAKE preparation', async ({ page }) => {
  await page.goto('/');
  const denied = await page.evaluate(async input => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js');
    const store = await BrowserTakerIntentJournal.create(input.context, input.material, new Uint8Array(32).fill(71), wasm, { clock: () => input.c.now_utc });
    const read = store.read.bind(store); let crossed = false;
    store.read = async () => { const view = await read(); if (!crossed) { crossed = true; await store.recordReply(input.outer, input.hpkeKey, input.source); } return view; };
    try { await store.pendingTake(); return false; } catch { return crossed; } finally { store.close(); }
  }, data()); expect(denied).toBe(true);
});

for (const mode of ['wrong_key', 'id', 'revision', 'iv', 'ciphertext', 'rollback']) test(`Chrome taker ${mode} cannot grant current negotiation authority`, async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async ({ input, mode }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal, BROWSER_TAKER_INTENT_DB } = await import('/dist/taker-intent.js');
    const key = new Uint8Array(32).fill(71), options = { clock: () => input.c.now_utc }, store = await BrowserTakerIntentJournal.create(input.context, input.material, key, wasm, options);
    const modify = mutate => new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_TAKER_INTENT_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, t = db.transaction('intents', 'readwrite'), s = t.objectStore('intents'), q = s.get(input.c.take.event_id); q.onsuccess = () => { const next = mutate(q.result); if (next !== undefined) s.put(next, input.c.take.event_id); }; t.oncomplete = () => { db.close(); resolve(q.result); }; t.onabort = reject; }; });
    let original, rejected = false, readDenied = false, restoredReadOnly = false;
    original = await modify(value => { original = structuredClone(value); return undefined; });
    if (mode === 'rollback') await store.recordReply(input.outer, input.hpkeKey, input.source);
    if (mode !== 'wrong_key') await modify(value => {
      if (mode === 'rollback') return original;
      if (mode === 'id') value.id = '00'.repeat(32);
      if (mode === 'revision') value.revision = '1';
      if (mode === 'iv') value.iv = '00'.repeat(12);
      if (mode === 'ciphertext') value.ciphertext = (value.ciphertext.startsWith('00') ? '01' : '00') + value.ciphertext.slice(2);
      return value;
    });
    if (mode === 'wrong_key') { store.close(); const cold = await BrowserTakerIntentJournal.open(input.c.take.event_id, new Uint8Array(32).fill(72), wasm, options); try { await cold.read(); } catch { readDenied = true; } finally { cold.close(); } }
    else { try { await store.pendingTake(); } catch { rejected = true; } try { restoredReadOnly = (await store.read()).recovery_only; } catch { readDenied = true; } finally { store.close(); } }
    return { rejected, readDenied, restoredReadOnly };
  }, { input: data(), mode });
  if (mode === 'wrong_key') expect(r.readDenied).toBe(true);
  else if (mode === 'rollback') { expect(r.rejected).toBe(true); expect(r.readDenied).toBe(false); expect(r.restoredReadOnly).toBe(true); }
  else { expect(r.rejected).toBe(true); expect(r.readDenied).toBe(true); }
});

test('Chrome existing undefined key is not overwritten by fresh taker intent creation', async ({ page }) => {
  await page.goto('/'); const rejected = await page.evaluate(async input => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal, BROWSER_TAKER_INTENT_DB } = await import('/dist/taker-intent.js');
    await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_TAKER_INTENT_DB, 1); r.onerror = reject; r.onupgradeneeded = () => r.result.createObjectStore('intents'); r.onsuccess = () => { const db = r.result, t = db.transaction('intents', 'readwrite'); t.objectStore('intents').put(undefined, input.c.take.event_id); t.oncomplete = () => { db.close(); resolve(); }; t.onabort = reject; }; });
    try { const s = await BrowserTakerIntentJournal.create(input.context, input.material, new Uint8Array(32).fill(71), wasm, { clock: () => input.c.now_utc }); s.close(); return false; } catch { return true; }
  }, data()); expect(rejected).toBe(true);
});

test('Chrome receiver persists one authenticated ACCEPT through two replaceable Rust relays', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async input => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default(); const { BrowserTakerIntentJournal } = await import('/dist/taker-intent.js'), { BrowserPrivateReceiver } = await import('/dist/private-relay.js'), { NostrRelaySocket } = await import('/dist/nostr-relay.js');
    const store = await BrowserTakerIntentJournal.create(input.context, input.material, new Uint8Array(32).fill(71), wasm, { clock: () => input.c.now_utc });
    const receiver = new BrowserPrivateReceiver(wasm, () => input.c.now_utc), results = [];
    try {
      for (const [i, url] of ['ws://127.0.0.1:18877/ws', 'ws://127.0.0.1:18878/ws'].entries()) {
        const outer = i ? input.copy : input.outer;
        const ack = await new Promise((resolve, reject) => { const socket = new NostrRelaySocket(url, wasm), timer = setTimeout(() => { socket.close(); reject(Error('fixture ACCEPT publish timeout')); }, 1000);
          socket.onerror = () => { clearTimeout(timer); reject(Error('fixture relay connection failed')); }; socket.onopen = () => socket.send(JSON.stringify({ type: 'HELLO', request_id: 'h', versions: ['1'] }));
          socket.onmessage = e => { const f = JSON.parse(e.data); if (f.type === 'ERROR') { clearTimeout(timer); socket.close(); reject(Error('fixture relay publication rejected')); } if (f.type === 'WELCOME') socket.send(JSON.stringify({ type: 'PUBLISH', request_id: 'p', event: JSON.parse(outer) })); if (f.type === 'ACK') { clearTimeout(timer); socket.close(); resolve(f); } };
        }); if (!ack.accepted) throw Error('fixture signed publication rejected');
        results.push(await receiver.receiveOrder(input.context, input.hpkeKey, url, async (candidate, raw, source, check) => { check(); const saved = await store.recordReply(raw, input.hpkeKey, source, { check }); if (saved.candidate.inner_event_id !== candidate.inner_event_id) throw Error('candidate changed during persistence'); return { changed: !saved.duplicate }; }, { timeout_ms: 400, check() {} }));
      }
      const saved = await store.read(), intent = JSON.parse(saved.intent_json), current = await store.currentReply();
      return { results, revision: saved.revision, replies: intent.replies.length, originalPreserved: intent.replies[0].outer_event_json === input.outer, tradeId: current.candidate.trade_id, fundsAuthorized: current.funds_authorized };
    } finally { store.close(); }
  }, data('SELL', 'maker', true));
  expect(result.results.map(r => r.changed)).toEqual([1, 0]); expect(result.replies).toBe(1); expect(result.revision).toBe('1'); expect(result.originalPreserved).toBe(true); expect(result.fundsAuthorized).toBe(false);
});
