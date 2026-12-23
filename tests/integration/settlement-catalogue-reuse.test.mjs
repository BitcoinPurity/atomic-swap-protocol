import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import canonicalize from 'canonicalize';
import {sourceEnvironment, settlementWasm as wasm} from '../helpers/browser-settlement-source.mjs';
import {projectLegacyFundingEvidence} from '../helpers/browser-funding-runtime.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';

const vectors = JSON.parse(readFileSync('test-vectors/settlement-source-catalogue.json'));

test('settlement catalogue preserves fixed whole-result bytes for all original public source mappings', async () => {
  for (const c of vectors.cases) {
    const e = await sourceEnvironment(c.side, c.party, c.leg, c.spend, Number(c.now_utc), true);
    const old = projectLegacyFundingEvidence(e.saved());
    if(c.spend)old.runtime.mempool_preimage_observation_error='CHAIN_READ_FAILED';
    e.replace(old);
    const before = await e.writer.read();
    const result = await e.watcher().getSettlementSourceCatalogue();
    assert.equal(createHash('sha256').update(canonicalize(result)).digest('hex'), c.canonical_sha256);
    assert.equal(result.source_digest, c.source_digest);
    assert.equal(result.state_digest, c.state_digest);
    assert.deepEqual(await e.writer.read(), before);
    assert.deepEqual(e.calls, []);
  }
});

test('a settlement catalogue cannot combine two different snapshots with the same revision', async () => {
  const e = await sourceEnvironment('SELL', 'maker', 'first', false, 1790000000);
  const before = await e.writer.read(), other = structuredClone(before.snapshot);
  other.private_material.catalogue_fork_marker = 'different authenticated source';
  let reads = 0;
  const writer = {...e.writer, read: async () => {
    reads++;
    return {...structuredClone(before), snapshot: structuredClone(reads === 2 || reads === 3 ? other : before.snapshot)};
  }};
  const watcher = new BrowserSwapWatcher(writer, before.snapshot.private_material.signed_context_json,
    before.snapshot.private_material.local_author_pubkey, wasm, e.readers, {clock: () => e.f.now});
  await assert.rejects(watcher.getSettlementSourceCatalogue());
  assert.deepEqual(await e.writer.read(), before);
  assert.deepEqual(e.calls, []);
});

test('one protected catalogue restores once and independent requests still restore afresh', async () => {
  const e = await sourceEnvironment('SELL', 'maker', 'first', false, 1790000000);
  const before = await e.writer.read(), recover = wasm.BrowserSwapState.recover;
  let recoveries = 0;
  const probe = mock.method(wasm.BrowserSwapState, 'recover', function (...args) {
    recoveries++;
    return recover.apply(this, args);
  });
  try {
    const first = await e.watcher().getSettlementSourceCatalogue();
    assert.equal(recoveries, 1, 'the same source must not repeat Native restoration inside one operation');
    assert.deepEqual(await e.watcher().getSettlementSourceCatalogue(), first);
    assert.equal(recoveries, 2, 'a second protected operation must restore independently');
    const catalogue = await e.watcher().getRecoveryCandidateCatalogue();
    assert.equal(recoveries, 3, 'the standalone recovery API must retain full restoration');
    assert.equal(catalogue.state_digest, first.state_digest);
    assert.deepEqual(await e.writer.read(), before);
    assert.deepEqual(e.calls, []);
  } finally {
    probe.mock.restore();
  }
});

test('catalogue source checks retain every read boundary and both clock budgets across awaits', async () => {
  const e = await sourceEnvironment('SELL', 'maker', 'first', false, 1790000000);
  const before = await e.writer.read();
  for (const point of [2, 3, 4]) {
    for (const mode of ['snapshot', 'revision', 'epoch', 'cancel', 'rewind', 'utc-expiry', 'monotonic-expiry']) {
      let reads = 0, now = e.f.now, elapsed = 0;
      const stop = new AbortController();
      const timer = mock.method(performance, 'now', () => elapsed);
      const writer = {...e.writer, read: async () => {
        const result = structuredClone(before);
        if (++reads >= point) {
          if (mode === 'snapshot') result.snapshot.private_material.catalogue_fork_marker = 'changed';
          if (mode === 'revision') result.revision = String(BigInt(result.revision) + 1n);
          if (mode === 'epoch') writer.epoch = '2';
          if (mode === 'cancel') stop.abort();
          if (mode === 'rewind') now = String(BigInt(e.f.now) - 1n);
          if (mode === 'utc-expiry') now = String(BigInt(e.f.now) + 31n);
          if (mode === 'monotonic-expiry') elapsed = 30000;
        }
        return result;
      }};
      try {
        const watcher = new BrowserSwapWatcher(writer, before.snapshot.private_material.signed_context_json,
          before.snapshot.private_material.local_author_pubkey, wasm, e.readers, {clock: () => now});
        await assert.rejects(watcher.getSettlementSourceCatalogue(stop.signal), undefined, `${mode} at read ${point}`);
        assert.deepEqual(await e.writer.read(), before);
        assert.deepEqual(e.calls, []);
      } finally {
        timer.mock.restore();
      }
    }
  }
});
