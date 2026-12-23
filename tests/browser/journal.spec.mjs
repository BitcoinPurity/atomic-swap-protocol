import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const events = JSON.parse(readFileSync("test-vectors/events.json")).map((v) => v.event);
const accept = events.find((v) => v.message_type === "ACCEPT");
const namespace = "a1".repeat(32);
const snapshot = {
  trade_id: accept.payload.trade_id,
  agreement_id: accept.payload.agreement_id,
  state: {
    role: "Initiator", ready_sent: false, peer_ready: false,
    watch_installed: false, funding_released: false,
    secret_exposure_possible: false, settled: false, recovery_only: false,
  },
  private_material: {
    signed_agreement: events.filter((v) => ["ORDER", "TAKE", "ACCEPT"].includes(v.message_type)),
    fixture_only_secret: "07".repeat(32),
    fixture_only_key: "08".repeat(32),
  },
  runtime: {}, outbox: [],
};

async function setup(page) {
  await page.goto("/");
  await page.evaluate(async ({ snapshot, namespace }) => {
    const { BrowserSwapJournal, BROWSER_JOURNAL_DB } = await import("/dist/journal.js");
    const key = new Uint8Array(32).fill(9);
    const sorted = (value) => Array.isArray(value) ? value.map(sorted) : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value;
    window.j = {
      Journal: BrowserSwapJournal, dbName: BROWSER_JOURNAL_DB, key, snapshot, namespace,
      equal: (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b)),
      rejected: async (f) => { try { await f(); return false; } catch { return true; } },
      raw: async (id = namespace) => new Promise((resolve, reject) => {
        const request = indexedDB.open(BROWSER_JOURNAL_DB, 1);
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("journals", "readonly");
          const read = tx.objectStore("journals").get(id);
          tx.oncomplete = () => { db.close(); resolve(read.result); };
          tx.onabort = () => { db.close(); reject(Error("fixture read aborted")); };
        };
        request.onerror = () => reject(Error("fixture database unavailable"));
      }),
      put: async (record, id = namespace) => new Promise((resolve, reject) => {
        const request = indexedDB.open(BROWSER_JOURNAL_DB, 1);
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("journals", "readwrite", { durability: "strict" });
          tx.objectStore("journals").put(record, id);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(Error("fixture write aborted")); };
        };
        request.onerror = () => reject(Error("fixture database unavailable"));
      }),
    };
  }, { snapshot, namespace });
}

test('checkpoint cancellation rejects while another writer owns the journal without modifying it',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const journal=await j.Journal.create(j.namespace,j.key,j.snapshot),stop=new AbortController();let entered,release;const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),holder=journal.withWriter(async()=>{entered();await gate;});await ready;
  const before=JSON.stringify(await j.raw()),read=journal.getRecoveryCheckpoint({signal:stop.signal}).then(()=>false,()=>true);stop.abort();
  try{const rejected=await Promise.race([read,new Promise(resolve=>setTimeout(()=>resolve(false),100))]);return {rejected,unchanged:before===JSON.stringify(await j.raw())};}finally{release();await holder;await read;journal.close();}
 });expect(result).toEqual({rejected:true,unchanged:true});
});

test('checkpoint cancellation during digest rejects without changing the persisted record',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const journal=await j.Journal.create(j.namespace,j.key,j.snapshot),stop=new AbortController(),before=JSON.stringify(await j.raw()),original=crypto.subtle.digest;let entered,release,seen=false;const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  crypto.subtle.digest=async function(...args){if(!seen){seen=true;entered();await gate;}return original.apply(this,args);};
  try{const read=journal.getRecoveryCheckpoint({signal:stop.signal}).then(()=>false,()=>true);await ready;stop.abort();release();return {rejected:await read,unchanged:before===JSON.stringify(await j.raw())};}finally{crypto.subtle.digest=original;journal.close();}
 });expect(result).toEqual({rejected:true,unchanged:true});
});

test('source guarded writer cancellation rejects a queued owner without advancing its epoch',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const journal=await j.Journal.create(j.namespace,j.key,j.snapshot),stop=new AbortController();let ready,release,secondEntered=false;const entered=new Promise(resolve=>ready=resolve),gate=new Promise(resolve=>release=resolve),holder=journal.withWriter(async()=>{ready();await gate;});await entered;
  const before=JSON.stringify(await j.raw()),original=navigator.locks.request;let queued;const readyQueue=new Promise(resolve=>queued=resolve);navigator.locks.request=function(name,...args){const pending=original.call(this,name,...args);if(name.includes(j.namespace))queued();return pending;};
  const waiting=journal.withWriter(()=>{secondEntered=true;},{check:()=>{},refresh:async()=>{},signal:stop.signal}).then(()=>false,()=>true);await readyQueue;navigator.locks.request=original;stop.abort();
  try{const rejected=await Promise.race([waiting,new Promise(resolve=>setTimeout(()=>resolve(false),100))]);release();await holder;await waiting;return {rejected,secondEntered,unchanged:before===JSON.stringify(await j.raw())};}finally{navigator.locks.request=original;release();await holder;await waiting;journal.close();}
 });expect(result).toEqual({rejected:true,secondEntered:false,unchanged:true});
});

test('journal preserves watch observation prefixes, first tips, birthdays and reorg flags',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{
  const journal=await j.Journal.create(j.namespace,j.key,j.snapshot);
  try{return await journal.withWriter(async writer=>{
   const first=await writer.read(),tip={tip_hash:'11'.repeat(32),tip_height:'5',tip_chainwork:'0'.repeat(63)+'c',observed_at_utc:'1800000000'};
   const leg={chain_profile:'22'.repeat(32),script_pubkey:'0020'+'33'.repeat(32),birthday_height:'1',birthday_block_hash:'44'.repeat(32),last:null,known_outputs:[{txid:'55'.repeat(32),vout:'0'}],known_spends:[{outpoint_txid:'55'.repeat(32),outpoint_vout:'0',txid:'66'.repeat(32),block_hash:'77'.repeat(32),height:'4',first_tip:tip}],error:null,reorg_seen:true};
   first.snapshot.runtime.watch={format:'purity-browser-watch-v1',local_author_pubkey:'88'.repeat(32),round:'1',paused:true,checked_at_utc:'1800000000',legs:{first:structuredClone(leg),second:structuredClone(leg)}};
   await writer.commit(first.revision,first.snapshot);const current=await writer.read(),before=JSON.stringify(await j.raw());
   const results=[];
   for(const change of [x=>x.legs.first.known_spends=[],x=>x.legs.first.known_outputs=[],x=>x.legs.first.known_spends[0].first_tip.tip_hash='99'.repeat(32),x=>x.legs.first.birthday_block_hash=null,x=>x.legs.second.reorg_seen=false,x=>x.legs.first.script_pubkey='51',x=>x.local_author_pubkey='99'.repeat(32),x=>x.legs.first.birthday_height='2']){
    const next=structuredClone(current.snapshot);change(next.runtime.watch);results.push(await j.rejected(()=>writer.commit(current.revision,next)));if(JSON.stringify(await j.raw())!==before)throw Error('failed prefix check changed journal');
   }
   const append=structuredClone(current.snapshot);append.runtime.watch.legs.first.known_spends.push({...leg.known_spends[0],block_hash:'aa'.repeat(32)});append.runtime.watch.round='2';await writer.commit(current.revision,append);
   const after=await writer.read();return {results,length:after.snapshot.runtime.watch.legs.first.known_spends.length,original_tip:after.snapshot.runtime.watch.legs.first.known_spends[0].first_tip.tip_hash};
  });}finally{journal.close();}
 });
 expect(result).toEqual({results:Array(8).fill(true),length:2,original_tip:'11'.repeat(32)});
});

test("journal encrypts actual signed material, private fixture data, state and outbox atomically", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const { Journal, key, snapshot, namespace, raw, rejected } = j;
    const journal = await Journal.create(namespace, key, snapshot);
    const first = await raw();
    const saved = await journal.withWriter(async (writer) => {
      const current = await writer.read();
      current.snapshot.state.watch_installed = true;
      current.snapshot.state.ready_sent = true;
      current.snapshot.outbox.push({ action_id: "ready:fixture", kind: "READY", payload: { event: "fixture-event" }, acknowledged: false });
      await writer.commit(current.revision, current.snapshot);
      return writer.read();
    });
    const last = await raw();
    const storage = JSON.stringify(last);
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
    const fromHex = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
    const aad = new TextEncoder().encode(JSON.stringify(["Purity/BrowserJournal/v2", namespace, last.epoch, last.revision]));
    const plain = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(last.iv), additionalData: aad, tagLength: 128 }, aes, fromHex(last.ciphertext))));
    const wrongKey = await Journal.open(namespace, new Uint8Array(32).fill(10));
    const badKeyRejected = await rejected(() => wrongKey.withWriter(() => {}));
    const unchangedByWrongKey = JSON.stringify(await raw()) === storage;
    wrongKey.close(); journal.close();
    return {
      noPlaintext: ![snapshot.trade_id, snapshot.agreement_id, snapshot.private_material.fixture_only_secret, snapshot.private_material.fixture_only_key, "fixture-event", "ready:fixture"].some((s) => storage.includes(s)),
      ivChanged: first.iv !== last.iv,
      independentlyDecrypted: j.equal(plain, saved.snapshot),
      atomicPair: plain.state.ready_sent && plain.outbox.length === 1,
      revision: saved.revision, badKeyRejected, unchangedByWrongKey,
      rawFields: Object.keys(last).sort(),
    };
  });
  expect(result).toEqual({ noPlaintext: true, ivChanged: true, independentlyDecrypted: true, atomicPair: true, revision: "1", badKeyRejected: true, unchangedByWrongKey: true, rawFields: ["ciphertext", "epoch", "format", "iv", "revision"] });
});

test("journal CAS rejects stale revisions, immutable material changes and rollback of monotonic flags or outbox", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    const results = await journal.withWriter(async (writer) => {
      const initial = await writer.read();
      const next = structuredClone(initial.snapshot);
      next.state.ready_sent = true; next.state.watch_installed = true; next.state.peer_ready = true;
      next.state.funding_released = true; next.state.secret_exposure_possible = true;
      next.outbox.push({ action_id: "redeem:fixture", kind: "BROADCAST_SECOND_REDEEM", payload: { raw_hex: "fixture-only-bytes" }, acknowledged: false });
      await writer.commit(initial.revision, next);
      const before = JSON.stringify(await j.raw());
      const rejected = [];
      rejected.push(await j.rejected(() => writer.commit(initial.revision, next)));
      for (const change of [
        (s) => s.trade_id = "00".repeat(32),
        (s) => s.agreement_id = "00".repeat(32),
        (s) => s.state.role = "Participant",
        (s) => s.state.ready_sent = false,
        (s) => s.state.watch_installed = false,
        (s) => s.state.funding_released = false,
        (s) => s.state.secret_exposure_possible = false,
        (s) => delete s.private_material.fixture_only_key,
        (s) => s.private_material.fixture_only_secret = "00".repeat(32),
        (s) => s.outbox = [],
        (s) => s.outbox[0].payload.raw_hex = "different",
        (s) => s.outbox.push(structuredClone(s.outbox[0])),
      ]) {
        const bad = structuredClone(next); change(bad);
        rejected.push(await j.rejected(() => writer.commit("1", bad)));
      }
      const unchanged = before === JSON.stringify(await j.raw());
      next.outbox[0].acknowledged = true;
      await writer.commit("1", next);
      next.outbox[0].acknowledged = false;
      rejected.push(await j.rejected(() => writer.commit("2", next)));
      return { rejected, unchanged, final: (await writer.read()).revision };
    });
    journal.close(); return results;
  });
  expect(result.rejected).toEqual(Array(14).fill(true));
  expect(result.unchanged).toBe(true);
  expect(result.final).toBe("2");
});

test("journal uses a real cross-tab Web Lock and persistent epoch before any writer callback", async ({ page, context }) => {
  await setup(page);
  await page.evaluate(async () => {
    j.journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    j.owner = j.journal.withWriter(async (writer) => {
      j.writer = writer; j.held = true;
      await new Promise((resolve) => j.release = resolve);
      return (await writer.read()).revision;
    });
  });
  await page.waitForFunction(() => j.held);
  const before = await page.evaluate(async () => JSON.stringify(await j.raw()));
  const second = await context.newPage();
  await setup(second);
  await second.evaluate(async () => {
    j.journal = await j.Journal.open(j.namespace, j.key);
    j.waiting = true;
    j.owner = j.journal.withWriter(async (writer) => {
      j.entered = true; j.view = await writer.read(); j.epoch = writer.epoch;
      return j.rejected(() => writer.commit(j.view.revision, { ...j.view.snapshot, state: { ...j.view.snapshot.state, recovery_only: false } }));
    });
  });
  await second.waitForFunction(() => j.waiting);
  expect(await second.evaluate(() => Boolean(j.entered))).toBe(false);
  expect(await page.evaluate(async () => JSON.stringify(await j.raw()))).toBe(before);
  await page.evaluate(() => j.release());
  expect(await page.evaluate(() => j.owner)).toBe("0");
  expect(await second.evaluate(() => j.owner)).toBe(true);
  expect(await second.evaluate(() => ({ epoch: j.epoch, revision: j.view.revision, recovery: j.view.snapshot.state.recovery_only }))).toEqual({ epoch: "3", revision: "1", recovery: true });
  expect(await page.evaluate(() => j.rejected(() => j.writer.commit("1", j.snapshot)))).toBe(true);
  expect(await page.evaluate(async () => j.journal.withWriter(async (writer) => (await writer.read()).snapshot.state.recovery_only))).toBe(true);
  await second.close();
});

test("closing a page before commit releases its writer without saving partial state or outbox", async ({ page, context }) => {
  await setup(page);
  await page.evaluate(async () => {
    j.journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    j.owner = j.journal.withWriter(async (writer) => {
      const current = await writer.read();
      current.snapshot.state.ready_sent = true; current.snapshot.state.watch_installed = true;
      current.snapshot.state.peer_ready = true; current.snapshot.state.funding_released = true;
      current.snapshot.state.secret_exposure_possible = true;
      current.snapshot.outbox.push({ action_id: "unsaved:fixture", kind: "BROADCAST_SECOND_REDEEM", payload: { raw_hex: "uncommitted" }, acknowledged: false });
      j.paused = true; await new Promise(() => {});
      await writer.commit(current.revision, current.snapshot);
    });
  });
  await page.waitForFunction(() => j.paused);
  const second = await context.newPage(); await setup(second);
  await page.close();
  const result = await second.evaluate(async () => {
    const journal = await j.Journal.open(j.namespace, j.key);
    const saved = await journal.withWriter((writer) => writer.read());
    journal.close();
    const origin = saved.snapshot.private_material.recovery_origin;
    delete saved.snapshot.private_material.recovery_origin;
    return { revision: saved.revision, exposure: saved.snapshot.state.secret_exposure_possible, recovery: saved.snapshot.state.recovery_only, actions: saved.snapshot.outbox.length, materialPreserved: j.equal(saved.snapshot.private_material, j.snapshot.private_material), origin: { format: origin.format, source_revision: origin.source_revision, source_epoch: origin.source_epoch } };
  });
  expect(result).toEqual({ revision: "1", exposure: false, recovery: true, actions: 0, materialPreserved: true, origin: { format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: "2" } });
});

test("closing after a committed exposure preserves its secret material and exact pending bytes in recovery isolation", async ({ page, context }) => {
  await setup(page);
  await page.evaluate(async () => {
    j.journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    j.owner = j.journal.withWriter(async (writer) => {
      const current = await writer.read();
      current.snapshot.state.ready_sent = true; current.snapshot.state.watch_installed = true;
      current.snapshot.state.peer_ready = true; current.snapshot.state.funding_released = true;
      current.snapshot.state.secret_exposure_possible = true;
      current.snapshot.outbox.push({ action_id: "redeem:fixture", kind: "BROADCAST_SECOND_REDEEM", payload: { raw_hex: "same-retry-bytes" }, acknowledged: false });
      await writer.commit(current.revision, current.snapshot);
      j.committed = true; await new Promise(() => {});
    });
  });
  await page.waitForFunction(() => j.committed);
  const second = await context.newPage(); await setup(second);
  await page.close();
  const result = await second.evaluate(async () => {
    const journal = await j.Journal.open(j.namespace, j.key);
    return journal.withWriter(async (writer) => {
      const current = await writer.read();
      const ack = structuredClone(current.snapshot); ack.outbox[0].acknowledged = true;
      const more = structuredClone(current.snapshot); more.outbox.push({ action_id: "new:fixture", kind: "READY", payload: {}, acknowledged: false });
      return { revision: current.revision, recovery: current.snapshot.state.recovery_only, exposure: current.snapshot.state.secret_exposure_possible, exactPending: current.snapshot.outbox[0].payload.raw_hex === "same-retry-bytes", secretPreserved: current.snapshot.private_material.fixture_only_secret === j.snapshot.private_material.fixture_only_secret, ackRejected: await j.rejected(() => writer.commit(current.revision, ack)), newActionRejected: await j.rejected(() => writer.commit(current.revision, more)) };
    });
  });
  expect(result).toEqual({ revision: "2", recovery: true, exposure: true, exactPending: true, secretPreserved: true, ackRejected: true, newActionRejected: true });
});

test("authenticated journal binds namespace, revision and epoch and refuses tampering before takeover", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    await journal.withWriter(() => {}); journal.close();
    const original = await j.raw(), rejected = [];
    for (const change of [
      (r) => r.epoch = String(BigInt(r.epoch) + 1n),
      (r) => r.revision = "1",
      (r) => r.iv = "00".repeat(12),
      (r) => r.ciphertext = (r.ciphertext[0] === "0" ? "1" : "0") + r.ciphertext.slice(1),
      (r) => r.format = "unknown",
    ]) {
      const bad = structuredClone(original); change(bad); await j.put(bad);
      const opened = await j.Journal.open(j.namespace, j.key);
      let called = false;
      rejected.push(await j.rejected(() => opened.withWriter(() => { called = true; })) && !called && JSON.stringify(await j.raw()) === JSON.stringify(bad));
      opened.close();
    }
    const other = "b2".repeat(32); await j.put(original, other);
    const copied = await j.Journal.open(other, j.key);
    rejected.push(await j.rejected(() => copied.withWriter(() => {}))); copied.close();
    await j.put(original);
    const restored = await j.Journal.open(j.namespace, j.key);
    const final = await restored.withWriter((writer) => writer.read()); restored.close();
    return { rejected, recovery: final.snapshot.state.recovery_only };
  });
  expect(result).toEqual({ rejected: Array(6).fill(true), recovery: true });
});

test("an actual IndexedDB transaction abort cannot partially commit or return a successful revision", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    return journal.withWriter(async (writer) => {
      const current = await writer.read(), before = JSON.stringify(await j.raw());
      const next = structuredClone(current.snapshot); next.state.ready_sent = true; next.state.watch_installed = true; next.state.peer_ready = true;
      next.outbox.push({ action_id: "ready:fixture", kind: "READY", payload: {}, acknowledged: false });
      const original = IDBObjectStore.prototype.put;
      let strict = false, aborted = false;
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args);
        if (this.name === "journals") { strict = this.transaction.durability === "strict"; aborted = true; this.transaction.abort(); }
        return request;
      };
      let failed;
      try { failed = await j.rejected(() => writer.commit(current.revision, next)); }
      finally { IDBObjectStore.prototype.put = original; }
      const unchanged = before === JSON.stringify(await j.raw());
      const same = await writer.read();
      await writer.commit(same.revision, next);
      return { failed, strict, aborted, unchanged, retryRevision: (await writer.read()).revision };
    });
  });
  expect(result).toEqual({ failed: true, strict: true, aborted: true, unchanged: true, retryRevision: "1" });
});

test("persistent CAS also refuses an uncooperative database write during encryption", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    return journal.withWriter(async (writer) => {
      const current = await writer.read(), original = crypto.subtle.encrypt.bind(crypto.subtle);
      const other = await j.raw(); other.epoch = "99";
      crypto.subtle.encrypt = async (...args) => { await j.put(other); return original(...args); };
      let refused;
      try { refused = await j.rejected(() => writer.commit(current.revision, current.snapshot)); }
      finally { crypto.subtle.encrypt = original; }
      return { refused, foreignWritePreserved: JSON.stringify(await j.raw()) === JSON.stringify(other), staleReadRejected: await j.rejected(() => writer.read()) };
    });
  });
  expect(result).toEqual({ refused: true, foreignWritePreserved: true, staleReadRejected: true });
});

test("a commit awaiting encryption cannot outlive the writer callback or overwrite a later takeover", async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    j.journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    j.originalEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    j.owner = j.journal.withWriter(async (writer) => {
      const current = await writer.read();
      current.snapshot.runtime.changed = "must-not-commit";
      crypto.subtle.encrypt = async (...args) => {
        j.encryptStarted = true;
        await new Promise((resolve) => j.releaseEncryption = resolve);
        return j.originalEncrypt(...args);
      };
      j.commit = j.rejected(() => writer.commit(current.revision, current.snapshot));
      j.callbackDone = true;
    });
  });
  await page.waitForFunction(() => j.encryptStarted && j.callbackDone);
  const result = await page.evaluate(async () => {
    j.releaseEncryption();
    const refused = await j.commit; await j.owner;
    crypto.subtle.encrypt = j.originalEncrypt;
    const next = await j.journal.withWriter((writer) => writer.read());
    return { refused, revision: next.revision, unchanged: !Object.hasOwn(next.snapshot.runtime, "changed") };
  });
  expect(result).toEqual({ refused: true, revision: "0", unchanged: true });
});

test("a commit awaiting the IndexedDB CAS cannot save after its writer callback has ended", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await j.Journal.create(j.namespace, j.key, j.snapshot);
    const transaction = IDBDatabase.prototype.transaction;
    let commit, casStarted = false;
    await journal.withWriter(async (writer) => {
      const current = await writer.read(); current.snapshot.runtime.changed = "late-cas";
      await new Promise((resolve) => {
        IDBDatabase.prototype.transaction = function (...args) {
          const tx = transaction.apply(this, args);
          if (args[1] === "readwrite") { casStarted = true; resolve(); }
          return tx;
        };
        commit = j.rejected(() => writer.commit(current.revision, current.snapshot));
      });
      IDBDatabase.prototype.transaction = transaction;
    });
    const refused = await commit;
    const final = await journal.withWriter((writer) => writer.read()); journal.close();
    return { casStarted, refused, revision: final.revision, unchanged: !Object.hasOwn(final.snapshot.runtime, "changed") };
  });
  expect(result).toEqual({ casStarted: true, refused: true, revision: "0", unchanged: true });
});

test("journal fails closed without required secure browser capabilities or valid local inputs", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const { Journal, namespace, key, snapshot, rejected } = j;
    const bad = [
      () => Journal.create("not-a-namespace", key, snapshot),
      () => Journal.create(namespace, new Uint8Array(16), snapshot),
      () => Journal.create(namespace, key, { ...snapshot, unknown: true }),
      () => Journal.create(namespace, key, { ...snapshot, runtime: { counter: 9007199254740992 } }),
      () => Journal.create(namespace, key, { ...snapshot, runtime: { missing: undefined } }),
      () => Journal.create(namespace, key, { ...snapshot, runtime: { bytes: "x".repeat(1048577) } }),
      () => Journal.create(namespace, key, { ...snapshot, state: { ...snapshot.state, ready_sent: true } }),
      () => Journal.create(namespace, key, { ...snapshot, state: { ...snapshot.state, recovery_only: "false" } }),
      () => Journal.create(namespace, key, { ...snapshot, outbox: [{ action_id: "preexisting", kind: "READY", payload: {}, acknowledged: false }] }),
    ];
    const results = [];
    for (const f of bad) results.push(await rejected(f));
    const locks = navigator.locks;
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    try { results.push(await rejected(() => Journal.create(namespace, key, snapshot))); }
    finally { Object.defineProperty(navigator, "locks", { configurable: true, value: locks }); }
    const journal = await Journal.create(namespace, key, snapshot);
    results.push(await rejected(() => Journal.create(namespace, key, snapshot)));
    journal.close(); results.push(await rejected(() => journal.withWriter(() => {})));
    return results;
  });
  expect(result).toEqual(Array(12).fill(true));
});

test("create preserves an occupied namespace even when its stored record is malformed", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const temporary = await j.Journal.create("c3".repeat(32), j.key, j.snapshot); temporary.close();
    const results = [];
    for (const value of [null, undefined, {}]) {
      await j.put(value);
      const rejected = await j.rejected(() => j.Journal.create(j.namespace, j.key, j.snapshot));
      results.push({ rejected, unchanged: j.equal(await j.raw(), value) });
    }
    return results;
  });
  expect(result).toEqual(Array(3).fill({ rejected: true, unchanged: true }));
});

test("journal rejects sparse arrays rather than silently replacing missing elements with null", async ({ page }) => {
  await setup(page);
  expect(await page.evaluate(() => j.rejected(() => j.Journal.create(j.namespace, j.key, { ...j.snapshot, private_material: { ...j.snapshot.private_material, sparse: Array(1) } })))).toBe(true);
});

for(const mode of ['delete','rewrite','truncate','unknown-downgrade'])test(`pause causes survive ordinary journal ${mode}`,async({page})=>{
 await setup(page);
 const result=await page.evaluate(async mode=>{
  const {Journal,key,snapshot,namespace,rejected,equal}=j;
  const cause={reason:mode==='unknown-downgrade'?'LEGACY_UNKNOWN':'LOCAL_ABORT',leg:null,round:'0',observed_at_utc:'1',tip_hash:null};
  const journal=await Journal.create(namespace,key,snapshot);
  try{return await journal.withWriter(async writer=>{
   const initial=await writer.read();initial.snapshot.runtime={watch:{paused:true},watch_pause_causes:[cause]};await writer.commit(initial.revision,initial.snapshot);
   const before=await writer.read(),next=structuredClone(before.snapshot);
   if(mode==='delete')delete next.runtime.watch_pause_causes;
   if(mode==='truncate')next.runtime.watch_pause_causes=[];
   if(mode==='rewrite'||mode==='unknown-downgrade')next.runtime.watch_pause_causes[0].reason='CHAIN_READ_FAILED';
   const denied=await rejected(()=>writer.commit(before.revision,next));
   return {denied,unchanged:equal(before,await writer.read())};
  });}finally{journal.close();}
 },mode);
 expect(result).toEqual({denied:true,unchanged:true});
});


test('journal source guard rejects before writer takeover without epoch or callback change',async({page})=>{await setup(page);const r=await page.evaluate(async()=>{const h=await j.Journal.create(j.namespace,j.key,j.snapshot),before=JSON.stringify(await j.raw());let called=false;try{const rejected=await j.rejected(()=>h.withWriter(()=>{called=true;},{check:()=>{throw Error('owner closed');},refresh:async()=>{}}));return {rejected,called,same:before===JSON.stringify(await j.raw())};}finally{h.close();}});expect(r).toEqual({rejected:true,called:false,same:true});});
test('journal source guard refreshes after observation encryption and captures original functions',async({page})=>{await setup(page);const r=await page.evaluate(async()=>{const h=await j.Journal.create(j.namespace,j.key,j.snapshot);let armed=false,revoked=false,changed=false;const guard={check:()=>{if(changed)throw Error('source changed');},refresh:async()=>{if(revoked)changed=true;}},encrypt=crypto.subtle.encrypt;crypto.subtle.encrypt=async function(...args){const result=await encrypt.apply(this,args);if(armed)revoked=true;return result;};try{return await h.withWriter(async writer=>{const prior=await writer.read(),before=JSON.stringify(await j.raw());prior.snapshot.runtime.observation_fixture='public';guard.check=()=>{};guard.refresh=async()=>{};armed=true;const rejected=await j.rejected(()=>writer.commit(prior.revision,prior.snapshot));return {rejected,changed,same:before===JSON.stringify(await j.raw())};},guard);}finally{crypto.subtle.encrypt=encrypt;h.close();}});expect(r).toEqual({rejected:true,changed:true,same:true});});
