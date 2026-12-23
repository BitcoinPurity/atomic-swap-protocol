import { test, expect } from '@playwright/test';
import { riskFixture, signRiskEvent } from '../helpers/reveal-risk.mjs';
import { half } from '../helpers/order-ledger.mjs';
const f = riskFixture(), c = f.context, a = half(c), b = half(c, '93', 3), third = half(c, '94');
async function exercise(page, settings = {}, context = c) {
  await page.goto('/');
  return page.evaluate(async ({ c, a, b, third, settings }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_DB, BROWSER_ORDER_JOURNAL_STORE, browserOrderStorageKey } = await import('/dist/order-journal.js');
    if (typeof BrowserMakerOrderJournal !== 'function') throw Error('missing maker order journal');
    let now = c.now_utc;
    const key = new Uint8Array(32).fill(61), options = { clock: () => now };
    const journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options);
    let before, outcomes, denied = false;
    try {
      if (settings.close_first) journal.close();
      if (settings.expired) now = c.accept.payload.reservation_deadline;
      try { outcomes = await Promise.all([journal.accept(JSON.stringify(a.take), JSON.stringify(a.accept)), journal.accept(JSON.stringify(b.take), JSON.stringify(b.accept))]); }
      catch { denied = true; }
      if (!settings.close_first && !settings.expired) {
        const duplicate = await journal.accept(JSON.stringify(a.take), JSON.stringify(third.accept));
        if (!duplicate.duplicate || duplicate.accept_json !== JSON.stringify(a.accept)) throw Error('original ACCEPT changed');
        try { await journal.accept(JSON.stringify(third.take), JSON.stringify(third.accept)); } catch { denied = true; }
        before = await journal.read();
      }
    } finally { journal.close(); }
    const reopened = await BrowserMakerOrderJournal.open(c.order.event_id, key, wasm, options);
    let cold, coldDenied = false;
    try { cold = await reopened.read(); try { await reopened.accept(JSON.stringify(a.take), JSON.stringify(a.accept)); } catch { coldDenied = true; } } finally { reopened.close(); }
    const disk = await new Promise((resolve, reject) => { const r = indexedDB.open(BROWSER_ORDER_JOURNAL_DB); r.onerror = reject; r.onsuccess = () => { const db = r.result, t = db.transaction(BROWSER_ORDER_JOURNAL_STORE), q = t.objectStore(BROWSER_ORDER_JOURNAL_STORE).get(browserOrderStorageKey(c.order.event_id)); t.oncomplete = () => { db.close(); resolve(q.result); }; }; });
    return { before, outcomes, denied, cold, coldDenied, encrypted: !JSON.stringify(disk).includes(a.accept.event_id) && !JSON.stringify(disk).includes(a.accept.signature) };
  }, { c: context, a: half(context), b: half(context, '93', 3), third: half(context, '94'), settings });
}
for (const side of ['BUY', 'SELL']) for (const role of ['maker', 'taker']) {
const context = riskFixture(side, role).context;
test(`Chrome ${side}/${role} maker atomically reserves independent takers and preserves ACCEPT/outbox on cold reopen`, async ({ page }) => {
  const r = await exercise(page, {}, context); expect(r.denied).toBe(true); expect(r.encrypted).toBe(true); expect(r.coldDenied).toBe(true);
  const state = JSON.parse(r.before.ledger_json); expect(state.available_amount).toBe('0'); expect(state.entries).toHaveLength(2); expect(r.before.outbox).toHaveLength(2);
  expect(r.before.outbox.map(a => a.event_json)).toEqual([JSON.stringify(half(context).accept), JSON.stringify(half(context, '93', 3).accept)]);
  expect(new Set(state.entries.map(e => JSON.parse(e.take_json).author_pubkey)).size).toBe(2);
  expect(r.cold.ledger_json).toBe(r.before.ledger_json); expect(r.cold.recovery_only).toBe(true); expect(r.cold.funds_authorized).toBe(false);
});
}
for (const fault of ['expired', 'close_first']) test(`Chrome maker ${fault} never creates an ACCEPT reservation or outbox`, async ({ page }) => {
  const r = await exercise(page, { [fault]: true }); expect(r.denied).toBe(true); expect(r.coldDenied).toBe(true); expect(r.cold.outbox).toEqual([]); expect(JSON.parse(r.cold.ledger_json).reserved_amount).toBe('0');
});

for (const fault of ['tick', 'expire_during_encrypt', 'rewind', 'close_during_encrypt', 'abort_write']) test(`Chrome maker ${fault} revalidates before durable acceptance`, async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ c, a, fault }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js');
    let now = c.now_utc;
    const key = new Uint8Array(32).fill(61), options = { clock: () => now };
    const journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options);
    const encrypt = crypto.subtle.encrypt, put = IDBObjectStore.prototype.put;
    let invoked = false, denied = false, accepted;
    crypto.subtle.encrypt = async function (...args) {
      const result = await encrypt.apply(this, args); invoked = true;
      if (fault === 'tick') now = String(BigInt(now) + 1n);
      if (fault === 'expire_during_encrypt') now = a.accept.payload.reservation_deadline;
      if (fault === 'rewind') now = String(BigInt(now) - 1n);
      if (fault === 'close_during_encrypt') journal.close();
      return result;
    };
    if (fault === 'abort_write') IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args); if (this.name === 'journals') this.transaction.abort(); return result;
    };
    try { accepted = await journal.accept(JSON.stringify(a.take), JSON.stringify(a.accept)); } catch { denied = true; }
    finally { crypto.subtle.encrypt = encrypt; IDBObjectStore.prototype.put = put; journal.close(); }
    now = c.now_utc;
    const cold = await BrowserMakerOrderJournal.open(c.order.event_id, key, wasm, options);
    let state; try { state = await cold.read(); } finally { cold.close(); }
    return { invoked, denied, accepted, state };
  }, { c, a, fault });
  expect(result.invoked).toBe(true);
  expect(result.denied).toBe(fault !== 'tick');
  expect(result.state.outbox).toHaveLength(fault === 'tick' ? 1 : 0);
  const state = JSON.parse(result.state.ledger_json);
  expect(state.reserved_amount).toBe(fault === 'tick' ? '50000000' : '0');
  if (fault === 'tick') expect(state.entries[0].recorded_at_utc).toBe(c.now_utc);
});

for (const fault of ['wrong_key', 'revision', 'id', 'iv', 'ciphertext', 'rollback']) test(`Chrome maker ${fault} cannot grant acceptance through persisted history`, async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ c, a, b, fault }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_DB, BROWSER_ORDER_JOURNAL_STORE, browserOrderStorageKey } = await import('/dist/order-journal.js');
    const key = new Uint8Array(32).fill(61), options = { clock: () => c.now_utc };
    const journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options);
    const request = indexedDB.open(BROWSER_ORDER_JOURNAL_DB);
    const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = reject; });
    const empty = await new Promise(resolve => { const t = db.transaction(BROWSER_ORDER_JOURNAL_STORE), r = t.objectStore(BROWSER_ORDER_JOURNAL_STORE).get(browserOrderStorageKey(c.order.event_id)); t.oncomplete = () => resolve(r.result); });
    await journal.accept(JSON.stringify(a.take), JSON.stringify(a.accept));
    const original = await journal.read();
    let record = await new Promise(resolve => { const t = db.transaction(BROWSER_ORDER_JOURNAL_STORE), r = t.objectStore(BROWSER_ORDER_JOURNAL_STORE).get(browserOrderStorageKey(c.order.event_id)); t.oncomplete = () => resolve(r.result); });
    if (fault === 'rollback') record = empty;
    if (fault === 'revision') record.revision = '2';
    if (fault === 'id') record.id = '00'.repeat(32);
    if (fault === 'iv') record.iv = (record.iv[0] === '0' ? '1' : '0') + record.iv.slice(1);
    if (fault === 'ciphertext') record.ciphertext = (record.ciphertext[0] === '0' ? '1' : '0') + record.ciphertext.slice(1);
    await new Promise((resolve, reject) => { const t = db.transaction(BROWSER_ORDER_JOURNAL_STORE, 'readwrite'); t.objectStore(BROWSER_ORDER_JOURNAL_STORE).put(record, browserOrderStorageKey(c.order.event_id)); t.oncomplete = resolve; t.onabort = reject; });
    let ownerDenied = false, coldDenied = false, cold;
    if (fault !== 'wrong_key') try { await journal.accept(JSON.stringify(b.take), JSON.stringify(b.accept)); } catch { ownerDenied = true; }
    journal.close(); db.close();
    const coldKey = fault === 'wrong_key' ? new Uint8Array(32).fill(62) : key;
    const reopened = await BrowserMakerOrderJournal.open(c.order.event_id, coldKey, wasm, options);
    try { cold = await reopened.read(); } catch { coldDenied = true; } finally { reopened.close(); }
    return { ownerDenied, coldDenied, cold, original };
  }, { c, a, b, fault });
  expect(result.coldDenied).toBe(fault !== 'rollback');
  if (fault !== 'wrong_key') expect(result.ownerDenied).toBe(true);
  if (fault === 'rollback') {
    expect(result.cold.recovery_only).toBe(true); expect(result.cold.outbox).toEqual([]);
    expect(result.original.outbox).toHaveLength(1);
  }
});

test('Chrome two tabs cannot independently recreate or accept against one maker order', async ({ page, context }) => {
  const second = await context.newPage();
  await Promise.all([page.goto('/'), second.goto('/')]);
  const create = tab => tab.evaluate(async c => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js');
    try {
      window.maker = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, new Uint8Array(32).fill(61), wasm, { clock: () => c.now_utc });
      return true;
    } catch { return false; }
  }, c);
  const results = await Promise.all([create(page), create(second)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const winner = results[0] ? page : second, loser = results[0] ? second : page;
  await winner.evaluate(async a => window.maker.accept(JSON.stringify(a.take), JSON.stringify(a.accept)), a);
  const read = await loser.evaluate(async ({ c, b }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js');
    const cold = await BrowserMakerOrderJournal.open(c.order.event_id, new Uint8Array(32).fill(61), wasm, { clock: () => c.now_utc });
    let denied = false;
    try { const state = await cold.read(); try { await cold.accept(JSON.stringify(b.take), JSON.stringify(b.accept)); } catch { denied = true; } return { state, denied }; }
    finally { cold.close(); }
  }, { c, b });
  expect(read.denied).toBe(true); expect(read.state.recovery_only).toBe(true); expect(read.state.outbox).toHaveLength(1);
  await winner.evaluate(() => window.maker.close());
});

test('Chrome maker persists signed revision and cancellation without releasing existing reservation', async ({ page }) => {
  const update = signRiskEvent(c.order, e => {
    e.message_type = 'ORDER_UPDATE'; e.nonce = '96'.repeat(32);
    e.payload = { order_id: c.order.event_id, revision: '1', previous_update_id: c.order.event_id, remaining_amount: '100000000', reserved_amount: '50000000', status: 'OPEN' };
  }, 1);
  const cancel = signRiskEvent(update, e => {
    e.message_type = 'CANCEL'; e.nonce = '97'.repeat(32);
    e.payload = { order_id: c.order.event_id, revision: '2', previous_update_id: update.event_id, reason_code: 'maker-cancel' };
  }, 1);
  await page.goto('/');
  const result = await page.evaluate(async ({ c, a, b, update, cancel }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal } = await import('/dist/order-journal.js');
    let now = c.now_utc;
    const key = new Uint8Array(32).fill(61), options = { clock: () => now };
    const journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options);
    await journal.accept(JSON.stringify(a.take), JSON.stringify(a.accept));
    await journal.control(JSON.stringify(update)); await journal.control(JSON.stringify(cancel));
    let denied = false;
    try { await journal.accept(JSON.stringify(b.take), JSON.stringify(b.accept)); } catch { denied = true; }
    journal.close(); now = c.order.expires_at;
    const cold = await BrowserMakerOrderJournal.open(c.order.event_id, key, wasm, options);
    try { return { state: await cold.read(), denied }; } finally { cold.close(); }
  }, { c, a, b, update, cancel });
  expect(result.denied).toBe(true); expect(result.state.outbox.map(e => e.kind)).toEqual(['ACCEPT', 'ORDER_UPDATE', 'CANCEL']);
  const ledger = JSON.parse(result.state.ledger_json); expect(ledger.closed).toBe(true); expect(ledger.reserved_amount).toBe('50000000');
  expect(result.state.outbox[0].event_json).toBe(JSON.stringify(a.accept));
});

for (const fault of ['create_tick', 'create_rewind', 'create_expire', 'existing_undefined']) test(`Chrome maker ${fault} validates creation without overwriting an existing key`, async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ c, fault }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_DB, BROWSER_ORDER_JOURNAL_STORE, browserOrderStorageKey } = await import('/dist/order-journal.js');
    if (fault === 'existing_undefined') await new Promise((resolve, reject) => {
      const r = indexedDB.open(BROWSER_ORDER_JOURNAL_DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(BROWSER_ORDER_JOURNAL_STORE);
      r.onerror = reject; r.onsuccess = () => {
        const db = r.result, t = db.transaction(BROWSER_ORDER_JOURNAL_STORE, 'readwrite'); t.objectStore(BROWSER_ORDER_JOURNAL_STORE).put(undefined, browserOrderStorageKey(c.order.event_id));
        t.oncomplete = () => { db.close(); resolve(); }; t.onabort = reject;
      };
    });
    let now = c.now_utc, denied = false, journal;
    const encrypt = crypto.subtle.encrypt;
    crypto.subtle.encrypt = async function (...args) {
      const result = await encrypt.apply(this, args);
      if (fault === 'create_tick') now = String(BigInt(now) + 1n);
      if (fault === 'create_rewind') now = String(BigInt(now) - 1n);
      if (fault === 'create_expire') now = c.order.expires_at;
      return result;
    };
    try { journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, new Uint8Array(32).fill(61), wasm, { clock: () => now }); }
    catch { denied = true; } finally { crypto.subtle.encrypt = encrypt; journal?.close(); }
    const disk = await new Promise((resolve, reject) => {
      const r = indexedDB.open(BROWSER_ORDER_JOURNAL_DB); r.onerror = reject; r.onsuccess = () => {
        const db = r.result, t = db.transaction(BROWSER_ORDER_JOURNAL_STORE), keys = t.objectStore(BROWSER_ORDER_JOURNAL_STORE).getKey(browserOrderStorageKey(c.order.event_id)), value = t.objectStore(BROWSER_ORDER_JOURNAL_STORE).get(browserOrderStorageKey(c.order.event_id));
        t.oncomplete = () => { db.close(); resolve({ exists: keys.result !== undefined, hasValue: value.result !== undefined }); };
      };
    });
    return { denied, disk };
  }, { c, fault });
  expect(result.denied).toBe(fault !== 'create_tick');
  expect(result.disk.exists).toBe(['create_tick', 'existing_undefined'].includes(fault));
  expect(result.disk.hasValue).toBe(fault === 'create_tick');
});

test('Chrome close after durable completion retains exact ACCEPT without returning fresh authority', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ c, a }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_STORE } = await import('/dist/order-journal.js');
    const key = new Uint8Array(32).fill(61), options = { clock: () => c.now_utc };
    const journal = await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options);
    const transaction = IDBDatabase.prototype.transaction;
    const setter = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete').set;
    let injected = false, denied = false;
    IDBDatabase.prototype.transaction = function (...args) {
      const t = transaction.apply(this, args);
      if (args[0] === BROWSER_ORDER_JOURNAL_STORE && args[1] === 'readwrite') Object.defineProperty(t, 'oncomplete', { set(callback) {
        setter.call(t, event => { injected = true; journal.close(); callback.call(t, event); });
      } });
      return t;
    };
    try { await journal.accept(JSON.stringify(a.take), JSON.stringify(a.accept)); } catch { denied = true; }
    finally { IDBDatabase.prototype.transaction = transaction; journal.close(); }
    const cold = await BrowserMakerOrderJournal.open(c.order.event_id, key, wasm, options);
    let state, coldDenied = false;
    try { state = await cold.read(); try { await cold.accept(JSON.stringify(a.take), JSON.stringify(a.accept)); } catch { coldDenied = true; } } finally { cold.close(); }
    let recreateDenied = false;
    try { await BrowserMakerOrderJournal.create(JSON.stringify(c.order), JSON.stringify(c.asset_limits), c.order.author_pubkey, key, wasm, options); } catch { recreateDenied = true; }
    return { injected, denied, state, coldDenied, recreateDenied };
  }, { c, a });
  expect(result.injected).toBe(true); expect(result.denied).toBe(true); expect(result.coldDenied).toBe(true); expect(result.recreateDenied).toBe(true);
  expect(result.state.recovery_only).toBe(true); expect(result.state.outbox.map(e => e.event_json)).toEqual([JSON.stringify(a.accept)]);
  expect(JSON.parse(result.state.ledger_json).reserved_amount).toBe('50000000');
});
