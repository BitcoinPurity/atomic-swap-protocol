import { test, expect } from '@playwright/test';
import { intended, opposite, now, branch, indexedIsolation } from '../helpers/isolation.mjs';
import { hash, profileId } from '../helpers/browser-chain.mjs';

test('WASM checks Electrum isolation for mature roots and descendants', async ({ page }) => {
  const descendant = branch('bitcoin', 11, 101, true), immature = branch('bitcoin', 11, 99);
  const identical = { ...intended, profile: { ...intended.profile, chain: 'purity' } };
  const wrongOutput = indexedIsolation();
  wrongOutput.request.vout = '1';
  await page.goto('/');
  const result = await page.evaluate(async ({ now, inputs }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const verify = ({ a, b, aEvidence, bEvidence, request }) => JSON.parse(wasm.verify_browser_electrum_isolated_input(
      JSON.stringify(a), JSON.stringify(aEvidence), JSON.stringify(b), JSON.stringify(bEvidence),
      now, '30', JSON.stringify(request))).ancestry;
    const [root, reversed, descendant, ...unsafe] = inputs;
    const refused = unsafe.map(input => {
      try { verify(input); return false; } catch { return true; }
    });
    return { root: verify(root), reversed: verify(reversed), descendant: verify(descendant), refused };
  }, { now, inputs: [indexedIsolation(), indexedIsolation(opposite, intended), indexedIsolation(descendant),
    indexedIsolation(intended, identical), indexedIsolation(immature), wrongOutput] });
  expect(result.root.outpoint_txid).toBe(intended.rootTxid);
  expect(result.root.intended_profile).toBe(profileId(intended.profile));
  expect(result.root.opposite_profile).toBe(profileId(opposite.profile));
  expect(result.root.intended_tip).toBe(hash(intended.headers.at(-1)));
  expect(result.root.opposite_tip).toBe(hash(opposite.headers.at(-1)));
  expect(result.descendant.outpoint_txid).toBe(hash(descendant.transactions.at(-1).at(-1)));
  expect(result.reversed.outpoint_txid).toBe(opposite.rootTxid);
  expect(result.reversed.intended_profile).toBe(profileId(opposite.profile));
  expect(result.reversed.opposite_profile).toBe(profileId(intended.profile));
  for (const value of [result.root, result.reversed, result.descendant]) {
    expect(value.funds_authorized).toBe(false);
    expect(value.utxo_status).toBe('unknown');
  }
  expect(result.refused).toEqual([true, true, true]);
});
