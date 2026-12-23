import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {firstRevealRestoreSource} from '../helpers/first-reveal-restore.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {projectLegacyFundingEvidence} from '../helpers/browser-funding-runtime.mjs';
import {projectLegacyRevealEvidence} from '../helpers/historical-exposure-source.mjs';

const vectors = JSON.parse(readFileSync('test-vectors/first-reveal-restore-catalogue.json'));

for (const side of ['BUY', 'SELL']) for (const party of ['maker', 'taker']) {
  test(`creator restore ${side}/${party} retains exact history and revalidates independent jobs`, async ({page}) => {
    const x = await firstRevealRestoreSource(side, party);
    x.e.replace(projectLegacyRevealEvidence(projectLegacyFundingEvidence(x.e.saved())));
    const initial = await x.e.writer.read();
    const expected = vectors.cases.find(c => c.side === side && c.party === party && c.mode === 'accepted');
    const configs = Object.fromEntries(['first', 'second'].map(name => [name, readerConfig(x.e.f.legs[name])]));
    await page.goto('/');
    const result = await page.evaluate(async ({initial, expected, configs, now}) => {
      const native = await import('/wasm/purity_wasm.js');
      await native.default();
      let validations = 0, queries = 0, writes = 0;
      const w = {...native, validate_browser_first_redeem(...args) {
        validations++;
        return native.validate_browser_first_redeem(...args);
      }};
      const {BrowserSwapWatcher: W} = await import('/dist/watcher.js');
      const {BrowserChainBackend: B} = await import('/dist/chain-backend.js');
      const {canonicalJson} = await import('/dist/canonical.js');
      const readers = Object.fromEntries(Object.entries(configs).map(([name, config]) => [name,
        new B(config, w, async () => {queries++; throw Error('restore must not query chains');}, () => now)]));
      const writer = {epoch: '1', check() {}, read: async () => structuredClone(initial),
        commit: async () => {writes++; throw Error('restore must not write');}};
      const snapshot = initial.snapshot;
      const watcher = target => new W(target, snapshot.private_material.signed_context_json,
        snapshot.private_material.local_author_pubkey, w, readers, {clock: () => now});
      const first = await watcher(writer).getRecoveryCandidateCatalogue(), first_validations = validations;
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(first)));
      const canonical_sha256 = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
      const next = await watcher(writer).getRecoveryCandidateCatalogue(), fresh_validations = validations;
      const changed = structuredClone(initial);
      changed.snapshot.private_material.first_reveal_exposure.record.signature_record.signature_hex = '00';
      let denied = false;
      try {await watcher({...writer, read: async () => structuredClone(changed)}).getRecoveryCandidateCatalogue();}
      catch {denied = true;}
      return {canonical_sha256, expected_sha256: expected.canonical_sha256, first_validations, fresh_validations,
        denied, queries, writes, same: canonicalJson(first) === canonicalJson(next),
        unchanged: canonicalJson(await writer.read()) === canonicalJson(initial),
        exposure_retained: snapshot.state.secret_exposure_possible === true,
        frozen: Object.isFrozen(first) && Object.isFrozen(first.second.candidates),
        no_authority: ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated']
          .every(k => first[k] === false)};
    }, {initial, expected, configs, now: x.e.f.now});
    expect(result.canonical_sha256).toBe(result.expected_sha256);
    expect(result).toMatchObject({first_validations: 1, fresh_validations: 2, denied: true, queries: 0, writes: 0,
      same: true, unchanged: true, exposure_retained: true, frozen: true, no_authority: true});
  });
}
