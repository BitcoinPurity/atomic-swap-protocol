import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewOwnedArchiveHistory} from '../helpers/funded-archive-history-browser.mjs';

const quarantine = 'purity-local-wallet-recovery-quarantine-v1';
const archiveId = '11'.repeat(32);

async function scenario(effect = () => {}) {
  const names = ['window', 'document', 'IDBFactory', 'IDBDatabase', 'indexedDB', 'navigator', 'fetch', 'WebSocket'];
  const descriptors = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const calls = [];
  class Database {
    constructor(name) { this.name = name; }
    transaction(stores, mode) { calls.push(['transaction', this.name, stores, mode]); return {}; }
  }
  class Factory {
    open(name) { calls.push(['open', name]); return new Database(name); }
  }
  class Socket { send() { calls.push(['send']); } }
  const native = Object.fromEntries(['sign_event', 'seal_event', 'seal_browser_order_message'].map(name =>
    [name, () => { calls.push(['sign', name]); return 'unused-signature'; }]));
  native.derive_browser_wallet_public = () => 'public-derived-result';
  native.validate_event = () => 'verified-result';
  const fixture = {w: native, settings: {}, backup: new Uint8Array(32), unlock: new Uint8Array(32),
    archive: 'opaque-encrypted-fixture', expected: {}, source_closed: true};
  const existingLiveDatabase = new Database('purity-local-wallet-sessions-v1');
  const trigger = (stage, verifier) => effect(stage, verifier, {existingLiveDatabase});
  const handle = (cold, verifier) => ({
    id: archiveId,
    async reviewArchiveHistory(active) {
      await trigger(cold ? 'cold-review' : 'warm-review', active);
      assert.equal(active.derive_browser_wallet_public(), 'public-derived-result');
      assert.equal(active.validate_event(), 'verified-result');
      return {evaluated_at_utc: cold ? '101' : '100'};
    },
    async exportEncrypted() {
      await trigger(cold ? 'cold-export' : 'warm-export', verifier);
      return fixture.archive;
    },
    close() { trigger(cold ? 'cold-close' : 'warm-close', verifier); },
  });
  class Archive {
    static async import(settings, backup, unlock, packet, verifier) {
      await trigger('import', verifier);
      await navigator.locks.request('Purity/LocalWalletRecovery/' + archiveId, {}, () => {
        indexedDB.open(quarantine).transaction('archives', 'readwrite');
      });
      return handle(false, verifier);
    }
    static async open(id, settings, backup, unlock, verifier) {
      await trigger('cold-open', verifier);
      indexedDB.open(quarantine).transaction('archives', 'readonly');
      return handle(true, verifier);
    }
  }
  const globals = {window: {completeOwnedArchiveFixture: fixture},
    document: {getElementById: () => ({textContent: 'Wallet locked'})},
    IDBFactory: Factory, IDBDatabase: Database, indexedDB: new Factory(),
    navigator: {locks: {request: async (name, options, callback) => {calls.push(['lock', name]); return callback();}}},
    fetch: async () => {calls.push(['fetch']); return {};}, WebSocket: Socket};
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name,
    {configurable: true, writable: true, value});
  const originals = [Factory.prototype.open, Database.prototype.transaction, navigator.locks.request, fetch, Socket.prototype.send];
  const page = {evaluate: async callback => {
    const source = callback.toString(), pattern = /\bimport\(['"]\/dist\/local-wallet\.js['"]\)/g;
    assert.equal([...source.matchAll(pattern)].length, 1);
    const run = Function('loadWalletModule', `return (${source.replace(pattern, 'loadWalletModule()')});`)(
      async () => ({BrowserWalletRecoveryArchive: Archive}));
    return run();
  }};
  try {
    return await reviewOwnedArchiveHistory(page);
  } finally {
    try {
      assert.deepEqual([Factory.prototype.open, Database.prototype.transaction,
        navigator.locks.request, fetch, Socket.prototype.send], originals,
      'archive helper must restore every observation hook on success and failure');
    } finally {
      for (const name of names) {
        const descriptor = descriptors.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  }
}

test('whole archive guard allows its quarantine import and readonly warm/cold review', async () => {
  const proof = await scenario();
  assert.equal(proof.archive_unchanged, true);
  for (const value of [proof.warm, proof.cold]) {
    assert.equal(value.effects, 0); assert.equal(value.signs, 0);
  }
});

test('whole archive guard observes the cold quarantine reopen', async () => {
  const proof = await scenario();
  assert.equal(proof.warm.recovery_opens, 0);
  assert.equal(proof.cold.recovery_opens, 1);
});

for (const method of ['sign_event', 'seal_event', 'seal_browser_order_message']) {
  test(`whole archive guard refuses ${method} during history review`, async () => {
    await assert.rejects(scenario((stage, verifier) => {
      if (stage === 'warm-review') verifier[method]();
    }), /attempted signing/);
  });
}

for (const stage of ['import', 'cold-open', 'warm-export', 'cold-export', 'cold-close']) {
  test(`whole archive guard refuses sealing at ${stage}`, async () => {
    await assert.rejects(scenario((current, verifier) => {
      if (current === stage) verifier.seal_event();
    }), /attempted signing/);
  });
}

test('whole archive guard refuses network effects during encrypted export', async () => {
  await assert.rejects(scenario(stage => {
    if (stage === 'cold-export') return fetch('https://unused.invalid');
  }), /attempted runtime side effect/);
});

test('whole archive guard refuses a new writer lock during cold open', async () => {
  await assert.rejects(scenario(stage => {
    if (stage === 'cold-open') return navigator.locks.request('unrelated-sdk-writer', {}, () => {});
  }), /attempted runtime side effect/);
});

test('whole archive guard refuses reopening an ordinary wallet during cold open', async () => {
  await assert.rejects(scenario(stage => {
    if (stage === 'cold-open') indexedDB.open('purity-local-wallet-v1');
  }), /attempted runtime side effect/);
});

test('whole archive guard refuses readonly access through an already-open live database', async () => {
  await assert.rejects(scenario((stage, verifier, {existingLiveDatabase}) => {
    if (stage === 'cold-review') existingLiveDatabase.transaction('sessions', 'readonly');
  }), /attempted runtime side effect/);
});

test('caught sealing at cold close remains visible to the proof oracle', async () => {
  const proof = await scenario((stage, verifier) => {
    if (stage === 'cold-close') {
      try { verifier.seal_event(); } catch {}
    }
  });
  assert.equal(proof.cold.signs, 1);
});

test('caught network attempts during import cannot disappear from later evidence', async () => {
  const proof = await scenario(async stage => {
    if (stage === 'import') {
      try { await fetch('https://unused.invalid'); } catch {}
    }
  });
  assert.equal(proof.warm.effects, 1);
  assert.equal(proof.cold.effects, 1);
});
