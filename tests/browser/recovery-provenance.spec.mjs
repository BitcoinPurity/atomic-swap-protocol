import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

const initial = { trade_id: "41".repeat(32), agreement_id: "42".repeat(32),
  state: { role: "Initiator", ready_sent: false, peer_ready: false, watch_installed: false, funding_released: false,
    secret_exposure_possible: false, settled: false, recovery_only: false },
  private_material: { fixture_only_secret: "public-fixture-material" }, runtime: {}, outbox: [] };
const digest = value => {
  const tag = createHash("sha256").update("Purity/LocalRecoveryState/v1").digest();
  return createHash("sha256").update(Buffer.concat([tag, tag, Buffer.from(canonicalize(value))])).digest("hex");
};

async function setup(page) {
  await page.goto("/");
  await page.evaluate(async initial => {
    const { BrowserSwapJournal: Journal, BROWSER_JOURNAL_DB } = await import("/dist/journal.js");
    const key = new Uint8Array(32).fill(19), namespace = "71".repeat(32);
    const reject = async run => { try { await run(); return false; } catch { return true; } };
    const access = (id, put) => new Promise((resolve, reject) => {
      const request = indexedDB.open(BROWSER_JOURNAL_DB, 1);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("journals", put ? "readwrite" : "readonly", { durability: "strict" });
        const op = put ? tx.objectStore("journals").put(put, id) : tx.objectStore("journals").get(id);
        tx.oncomplete = () => { db.close(); resolve(op.result); };
        tx.onabort = () => { db.close(); reject(Error("fixture storage failure")); };
      };
      request.onerror = () => reject(Error("fixture database failure"));
    });
    const legacy = async (value, version = "v1") => {
      const record = { format: `purity-browser-journal-${version}`, epoch: "5", revision: "7", iv: "21".repeat(12), ciphertext: "" };
      const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
      const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12).fill(33),
        additionalData: new TextEncoder().encode(JSON.stringify([`Purity/BrowserJournal/${version}`, namespace, record.epoch, record.revision])) },
        aes, new TextEncoder().encode(JSON.stringify(value)));
      record.ciphertext = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join(""); return record;
    };
    window.r = { Journal, initial, key, namespace, reject, raw: id => access(id ?? namespace), put: value => access(namespace, value), legacy };
  }, initial);
}

test("new journal uses a distinct authenticated persistence version", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await r.Journal.create(r.namespace, r.key, r.initial), raw = await r.raw(); journal.close();
    const tampered = { ...raw, format: "purity-browser-journal-v1" }; await r.put(tampered);
    const opened = await r.Journal.open(r.namespace, r.key); let called = false;
    const rejected = await r.reject(() => opened.withWriter(() => { called = true; })); opened.close();
    return { format: raw.format, rejected, called, unchanged: JSON.stringify(await r.raw()) === JSON.stringify(tampered) };
  });
  expect(result).toEqual({ format: "purity-browser-journal-v2", rejected: true, called: false, unchanged: true });
});

test("authenticated v2 malformed origins fail before takeover, and missing legacy origin is derived only locally", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await r.Journal.create(r.namespace, r.key, r.initial); journal.close();
    const mutations = [
      value => { delete value.private_material.recovery_origin; },
      value => { value.private_material.recovery_origin.source_revision = "8"; },
      value => { value.private_material.recovery_origin.source_revision = "01"; },
      value => { value.private_material.recovery_origin.source_epoch = "6"; },
      value => { value.private_material.recovery_origin.source_epoch = "0"; },
      value => { value.private_material.recovery_origin.state_digest = "AA".repeat(32); },
      value => { value.private_material.recovery_origin.extra = "unapproved"; },
      value => { value.private_material.recovery_origin.format = "unapproved"; },
      value => { value.state.recovery_only = false; },
      value => { value.private_material.emergency_refunds = []; },
    ], rejected = [];
    for (const mutate of mutations) {
      const value = structuredClone(r.initial); value.state.recovery_only = true;
      value.private_material.recovery_origin = { format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: "1", state_digest: "00".repeat(32) };
      mutate(value); const raw = await r.legacy(value, "v2"); await r.put(raw);
      const handle = await r.Journal.open(r.namespace, r.key); let called = false;
      const failed = await r.reject(() => handle.withWriter(() => { called = true; })); handle.close();
      rejected.push(failed && !called && JSON.stringify(raw) === JSON.stringify(await r.raw()));
    }
    const isolated = structuredClone(r.initial); isolated.state.recovery_only = true;
    await r.put(await r.legacy(isolated));
    const handle = await r.Journal.open(r.namespace, r.key), migrated = await handle.withWriter(writer => writer.read()); handle.close();
    return { rejected, revision: migrated.revision, origin: migrated.snapshot.private_material.recovery_origin, isolated };
  });
  expect(result.rejected).toEqual(Array(10).fill(true));
  expect(result.revision).toBe("8");
  expect(result.origin).toEqual({ format: "purity-browser-recovery-origin-v1", source_revision: "7", source_epoch: "5", state_digest: digest(result.isolated) });
});

test("isolation digest matches independent JCS for Unicode keys and control characters", async ({ page }) => {
  await setup(page);
  const value = structuredClone(initial);
  value.private_material.unicode = { "\ue000": "\u0000\n\"\\", "😀": "\u4e2d\u6587", "a": [null, true, 9007199254740991] };
  const origin = await page.evaluate(async value => {
    const journal = await r.Journal.create(r.namespace, r.key, value);
    const origin = await journal.withWriter(async writer => {
      const current = await writer.read(); current.snapshot.state.recovery_only = true;
      await writer.commit(current.revision, current.snapshot); return (await writer.read()).snapshot.private_material.recovery_origin;
    }); journal.close(); return origin;
  }, value);
  expect(origin).toEqual({ format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: "2", state_digest: digest(value) });
});

test("ordinary creation and commits cannot invent protected recovery or emergency history", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await r.Journal.create(r.namespace, r.key, r.initial);
    const created = [], empty = [];
    for (const [i, field] of ["recovery_origin", "emergency_refunds"].entries()) {
      const id = (0x80 + i).toString(16).repeat(32), value = structuredClone(r.initial);
      value.private_material[field] = field === "emergency_refunds" ? [] : { format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: "1", state_digest: "00".repeat(32) };
      created.push(await r.reject(async () => { const journal = await r.Journal.create(id, r.key, value); journal.close(); }));
      empty.push((await r.raw(id)) === undefined);
    }
    const committed = await journal.withWriter(async writer => {
      const before = JSON.stringify(await r.raw()), results = [];
      for (const field of ["recovery_origin", "emergency_refunds"]) {
        const current = await writer.read(); current.snapshot.private_material[field] = field === "emergency_refunds" ? [] : { format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: writer.epoch, state_digest: "00".repeat(32) };
        results.push(await r.reject(() => writer.commit(current.revision, current.snapshot)));
      }
      return { results, unchanged: JSON.stringify(await r.raw()) === before };
    }); journal.close(); return { created, empty, committed };
  });
  expect(result).toEqual({ created: [true, true], empty: [true, true], committed: { results: [true, true], unchanged: true } });
});

test("first isolation commits authentic pretransition provenance and preserves it across observations and reopen", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const journal = await r.Journal.create(r.namespace, r.key, r.initial);
    const staged = await journal.withWriter(async writer => {
      const current = await writer.read(); current.snapshot.state.recovery_only = true;
      await writer.commit(current.revision, current.snapshot);
      const isolated = await writer.read(), origin = isolated.snapshot.private_material.recovery_origin;
      const before = JSON.stringify(await r.raw()), rejected = [];
      for (const change of [value => { delete value.private_material.recovery_origin; },
        value => { value.private_material.recovery_origin.source_revision = "1"; },
        value => { value.private_material.emergency_refunds = []; }]) {
        const bad = structuredClone(isolated.snapshot); change(bad); rejected.push(await r.reject(() => writer.commit(isolated.revision, bad)));
      }
      const unchanged = before === JSON.stringify(await r.raw());
      isolated.snapshot.runtime.note = "observation-only"; await writer.commit(isolated.revision, isolated.snapshot);
      return { origin, rejected, unchanged };
    }); journal.close();
    const reopened = await r.Journal.open(r.namespace, r.key), recovered = await reopened.withWriter(writer => writer.read()); reopened.close();
    return { ...staged, retained: JSON.stringify(staged.origin) === JSON.stringify(recovered.snapshot.private_material.recovery_origin),
      recovery: recovered.snapshot.state.recovery_only, noOutbox: recovered.snapshot.outbox.length === 0 };
  });
  expect(result).toEqual({ origin: { format: "purity-browser-recovery-origin-v1", source_revision: "0", source_epoch: "2", state_digest: digest(initial) },
    rejected: [true, true, true], unchanged: true, retained: true, recovery: true, noOutbox: true });
});

test("authenticated legacy migration preserves exposure and exact history while isolating under v2", async ({ page }) => {
  await setup(page);
  const value = structuredClone(initial);
  Object.assign(value.state, { ready_sent: true, peer_ready: true, watch_installed: true, funding_released: true, secret_exposure_possible: true });
  value.outbox.push({ action_id: "refund:public-fixture", kind: "BROADCAST_REFUND", payload: { raw_hex: "public-fixture-bytes" }, acknowledged: false });
  const result = await page.evaluate(async value => {
    const empty = await r.Journal.create(r.namespace, r.key, r.initial); empty.close();
    await r.put(await r.legacy(value));
    const journal = await r.Journal.open(r.namespace, r.key), current = await journal.withWriter(writer => writer.read()), raw = await r.raw(); journal.close();
    const origin = current.snapshot.private_material.recovery_origin; delete current.snapshot.private_material.recovery_origin;
    return { format: raw.format, revision: current.revision, origin, recovery: current.snapshot.state.recovery_only,
      exposure: current.snapshot.state.secret_exposure_possible, history: current.snapshot.outbox,
      material: JSON.stringify(current.snapshot.private_material) === JSON.stringify(value.private_material),
      encrypted: !JSON.stringify(raw).includes(value.private_material.fixture_only_secret) };
  }, value);
  expect(result).toEqual({ format: "purity-browser-journal-v2", revision: "8",
    origin: { format: "purity-browser-recovery-origin-v1", source_revision: "7", source_epoch: "5", state_digest: digest(value) },
    recovery: true, exposure: true, history: value.outbox, material: true, encrypted: true });
});

test("legacy plaintext recovery claims are refused even with authentic encryption", async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const empty = await r.Journal.create(r.namespace, r.key, r.initial); empty.close(); const results = [];
    for (const field of ["recovery_origin", "emergency_refunds"]) {
      const value = structuredClone(r.initial); value.state.recovery_only = true;
      value.private_material[field] = field === "emergency_refunds" ? [] : { format: "purity-browser-recovery-origin-v1", source_revision: "1", source_epoch: "1", state_digest: "00".repeat(32) };
      const raw = await r.legacy(value); await r.put(raw);
      const journal = await r.Journal.open(r.namespace, r.key); let called = false;
      const denied = await r.reject(() => journal.withWriter(() => { called = true; })); journal.close();
      results.push(denied && !called && JSON.stringify(await r.raw()) === JSON.stringify(raw));
    }
    return results;
  });
  expect(result).toEqual([true, true]);
});
