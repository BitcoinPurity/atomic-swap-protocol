import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const vectors = JSON.parse(readFileSync('test-vectors/spend-signatures.json'));

test('spend verification retains original public bytes and independent agreement checks', async ({page}) => {
  await page.goto('/');
  const result = await page.evaluate(async cases => {
    const wasm = await import('/wasm/purity_wasm.js');
    await wasm.default();
    return cases.map(c => {
      const check = context => wasm.verify_swap_spend_signature(context, c.request_json, c.unsigned_tx_hex, c.signature_hex);
      const first = check(c.context_json), second = check(c.context_json);
      const changed = JSON.parse(c.context_json);
      changed.accept.signature = '00'.repeat(64);
      let rejected = false;
      try {check(JSON.stringify(changed));} catch {rejected = true;}
      return {id:c.id, first, second, rejected};
    });
  }, vectors.cases);
  for (let i=0; i<result.length; i++) {
    expect(result[i].first).toBe(vectors.cases[i].verified_json);
    expect(result[i].second).toBe(vectors.cases[i].verified_json);
    expect(result[i].rejected).toBe(true);
  }
});
