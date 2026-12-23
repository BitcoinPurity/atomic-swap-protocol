import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {sourceEnvironment} from '../helpers/browser-settlement-source.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {projectLegacyFundingEvidence} from '../helpers/browser-funding-runtime.mjs';

test('catalogue keeps the original public result and refuses mixed same-revision sources in an independent browser', async ({page}) => {
  const e = await sourceEnvironment('SELL', 'maker', 'first', false, 1790000000);
  e.replace(projectLegacyFundingEvidence(e.saved()));
  const initial = await e.writer.read();
  const expected = JSON.parse(readFileSync('test-vectors/settlement-source-catalogue.json')).cases
    .find(c => c.side === 'SELL' && c.party === 'maker' && c.leg === 'first' && !c.spend);
  const configs = Object.fromEntries(['first', 'second'].map(name => [name, readerConfig(e.f.legs[name])]));
  await page.goto('/');
  const result = await page.evaluate(async ({initial, configs, expected, now}) => {
    const w = await import('/wasm/purity_wasm.js');
    await w.default();
    const {BrowserSwapWatcher: W} = await import('/dist/watcher.js');
    const {BrowserChainBackend: B} = await import('/dist/chain-backend.js');
    const {canonicalJson} = await import('/dist/canonical.js');
    let queries = 0, recoveries = 0, writes = 0;
    const readers = Object.fromEntries(Object.entries(configs).map(([name, config]) => [name,
      new B(config, w, async () => {queries++; throw Error('catalogue must not query chains');}, () => now)]));
    const writer = {epoch: '1', check() {}, read: async () => structuredClone(initial),
      commit: async () => {writes++; throw Error('catalogue must not write');}};
    const snapshot = initial.snapshot;
    const watcher = target => new W(target, snapshot.private_material.signed_context_json,
      snapshot.private_material.local_author_pubkey, w, readers, {clock: () => now});
    const recover = w.BrowserSwapState.recover;
    w.BrowserSwapState.recover = function (...args) {recoveries++; return recover.apply(this, args);};
    try {
      const source = await watcher(writer).getSettlementSourceCatalogue();
      const first_recoveries = recoveries;
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(source)));
      const canonical_sha256 = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
      const independent = await watcher(writer).getRecoveryCandidateCatalogue();
      const independent_recoveries = recoveries;
      let reads = 0, denied = false;
      const other = structuredClone(snapshot);
      other.private_material.catalogue_fork_marker = 'different authenticated source';
      const changed = {...writer, read: async () => ({...structuredClone(initial),
        snapshot: structuredClone(++reads === 2 || reads === 3 ? other : snapshot)})};
      try {await watcher(changed).getSettlementSourceCatalogue();} catch {denied = true;}
      return {canonical_sha256, expected_sha256: expected.canonical_sha256, first_recoveries, independent_recoveries,
        independent_digest: independent.state_digest === source.state_digest, denied, queries, writes,
        unchanged: canonicalJson(await writer.read()) === canonicalJson(initial),
        frozen: Object.isFrozen(source) && Object.isFrozen(source.current_watch),
        no_authority: ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized',
          'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized'].every(k => source[k] === false)};
    } finally {
      w.BrowserSwapState.recover = recover;
    }
  }, {initial, configs, expected, now: e.f.now});
  expect(result.canonical_sha256).toBe(result.expected_sha256);
  expect(result).toMatchObject({first_recoveries: 1, independent_recoveries: 2, independent_digest: true,
    denied: true, queries: 0, writes: 0, unchanged: true, frozen: true, no_authority: true});
});
