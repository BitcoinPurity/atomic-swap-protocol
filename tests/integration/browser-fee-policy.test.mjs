import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config, fakeFetch, fixture, hashes, indexedEnvelope} from '../helpers/browser-chain.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

async function setup(transform = value => value) {
  let now = fixture.now;
  const service = fakeFetch(transform, query => {
    if (query.op !== 'electrum_fee') return indexedEnvelope(query);
    const envelope = indexedEnvelope({op: 'electrum_positions', heights: [], expected_tip_hash: hashes[4]});
    envelope.result = {
      format: 'regtest-electrum-fee-v1',
      requested_blocks: query.blocks,
      tip: envelope.result.tip,
      estimate: {blocks: '4', sat_per_kvb: '1234'},
    };
    return envelope;
  });
  const reader = new BrowserChainBackend(config(), wasm, service.fetcher, () => now);
  const snapshot = await reader.getVerifiedSnapshot();
  service.calls.length = 0;
  return {reader, snapshot, calls: service.calls, clock: value => { now = value; }};
}

test('Electrum fee estimates bind to an owned fresh tip and carry no transaction material', async () => {
  const {reader, snapshot, calls} = await setup();
  const estimate = await reader.getFundingSigningFeeHint(snapshot, '6');
  assert.deepEqual(estimate.estimate, {blocks: '4', sat_per_kvb: '1234'});
  assert.equal(estimate.tip_hash, snapshot.tip.tip_hash);
  assert.equal(estimate.secret_exposure_authorized, false);
  assert.equal(estimate.funds_authorized, false);
  assert(Object.isFrozen(estimate) && Object.isFrozen(estimate.estimate));
  assert.deepEqual(calls.map(({request}) => request), [
    {op: 'electrum_fee', blocks: '6', expected_tip_hash: hashes[4]},
    {op: 'tip'},
  ]);
});

test('Electrum fee estimates refuse foreign snapshots and invalid targets before transport', async () => {
  const {reader, snapshot, calls} = await setup();
  for (const target of ['0', '06', '1009', 6, '18446744073709551616'])
    await assert.rejects(() => reader.getFundingSigningFeeHint(snapshot, target));
  await assert.rejects(() => reader.getFundingSigningFeeHint(structuredClone(snapshot), '6'));
  assert.equal(calls.length, 0);
});

test('Electrum fee estimates reject mismatched tips and malformed rates', async () => {
  for (const change of [
    row => { row.tip.hash = hashes[3]; },
    row => { row.tip.mtp = '0'; },
    row => { row.tip.chainwork = '11'.repeat(32); },
    row => { row.requested_blocks = '5'; },
    row => { row.estimate.blocks = '7'; },
    row => { row.estimate.sat_per_kvb = '0'; },
    row => { row.estimate.sat_per_kvb = '2100000000000001'; },
    row => { row.estimate.extra = true; },
  ]) {
    const {reader, snapshot} = await setup((value, query) => {
      if (query.op === 'electrum_fee') change(value.result);
      return value;
    });
    await assert.rejects(() => reader.getFundingSigningFeeHint(snapshot, '6'));
  }
});

test('Electrum preserves an absent estimate and discards results after cancellation or time reversal', async () => {
  const controller = new AbortController();
  let onRead;
  const {reader, snapshot, clock} = await setup((value, query) => {
    if (query.op === 'electrum_fee') {
      value.result.estimate = null;
      onRead?.();
    }
    return value;
  });
  assert.equal((await reader.getFundingSigningFeeHint(snapshot, '6')).estimate, null);
  onRead = () => clock(String(BigInt(fixture.now) - 1n));
  await assert.rejects(() => reader.getFundingSigningFeeHint(snapshot, '6'), /changed scope/);
  clock(fixture.now);
  onRead = () => controller.abort();
  await assert.rejects(() => reader.getFundingSigningFeeHint(snapshot, '6', controller.signal));
});
