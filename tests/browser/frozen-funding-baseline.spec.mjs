import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const vectors = JSON.parse(readFileSync('test-vectors/frozen-funding.json'));

test('Native funding retains fixed finalizer bytes and historical UTC size boundaries', async ({page, browser}, info) => {
  if (process.env.PURITY_BASELINE_WASM_PATH) {
    const body = readFileSync(process.env.PURITY_BASELINE_WASM_PATH);
    await page.route('**/wasm/purity_wasm_bg.wasm', route => route.fulfill({body, contentType: 'application/wasm'}));
  }
  await loadTradingPage(page);
  const result = await page.evaluate(async vectors => {
    const w = await import('/wasm/purity_wasm.js');
    await w.default();
    const timings = [];
    let identical = true;
    for (let round = 0; round < 5; round++) {
      for (const c of vectors.cases) {
        identical &&= w.finalize_swap_funding(c.context_json, c.funding_json, c.unsigned_tx_hex, c.signatures_json, c.change_pubkey) === c.finalized_json;
        const start = performance.now();
        const frozen = w.validate_frozen_browser_funding(c.context_json, c.request_json, c.author, c.frozen_at_utc);
        timings.push(performance.now() - start);
        identical &&= frozen === c.frozen_json;
      }
    }
    const boundaries = vectors.boundary_cases.map(c => {
      try {
        const actual = w.validate_frozen_browser_funding(c.context_json, c.request_json, c.author, c.frozen_at_utc);
        return c.accepted && actual === c.expected_json;
      } catch {
        return !c.accepted;
      }
    });
    return {identical, boundaries, calls: timings.length, mean_ms: timings.reduce((a, b) => a + b, 0) / timings.length};
  }, vectors);
  expect(result.identical).toBe(true);
  expect(result.boundaries).toEqual([true, true]);
  expect(result.calls).toBe(80);
  await info.attach('public-funding-timings', {
    body: JSON.stringify({engine: info.project.name, version: browser.version(), baseline: Boolean(process.env.PURITY_BASELINE_WASM_PATH), ...result}),
    contentType: 'application/json',
  });
});
