import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {config, fixture, hashes} from '../helpers/browser-chain.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const savedHint = () => ({
  version: 'experimental-1', network: 'regtest', profile: config().expected_profile_id,
  result: {
    source: 'core_mempool_snapshot_hint', tip_hash: hashes[4], tip_height: '4',
    tip_mtp: String(Number(fixture.now) - 8800), tip_chainwork: '0'.repeat(63) + 'a',
    node_version: '310100', mempool_sequence: '1', rbf: 'always',
    txids: ['11'.repeat(32), '22'.repeat(32)],
    funds_authorized: false, broadcast_authorized: false, secret_exposure_authorized: false,
  },
});
const decode = value => JSON.parse(wasm.validate_browser_mempool_snapshot_response(JSON.stringify(value)));

test('the recovery parser still reads historical Core observations without granting permissions', () => {
  const envelope = savedHint();
  assert.deepEqual(decode(envelope), envelope);
  envelope.result.txids = [];
  envelope.result.rbf = 'unknown';
  const {result} = decode(envelope);
  assert.deepEqual(result.txids, []);
  assert.equal(result.funds_authorized, false);
  for (const field of ['network', 'profile', 'version']) {
    const bad = structuredClone(envelope);
    bad[field] = 'unknown';
    assert.throws(() => decode(bad));
  }
});

test('historical node observations still require canonical numbers, bounded IDs and no authority', () => {
  for (const change of [
    row => { row.funds_authorized = true; },
    row => { row.secret_exposure_authorized = true; },
    row => { row.mempool_sequence = '01'; },
    row => { row.node_version = '0'; },
    row => { row.tip_mtp = '4294967296'; },
    row => { row.rbf = 'opt_in'; },
    row => { row.txids.reverse(); },
    row => { row.txids.push(row.txids[0]); },
    row => { row.txids[0] = 'AA'.repeat(32); },
    row => { row.txids = Array.from({length: 10001}, (_, i) => i.toString(16).padStart(64, '0')); },
    row => { row.extra = true; },
  ]) {
    const envelope = savedHint();
    change(envelope.result);
    assert.throws(() => decode(envelope));
  }
  const duplicate = JSON.stringify(savedHint()).replace('"mempool_sequence":"1"', '"mempool_sequence":"1","mempool_sequence":"2"');
  assert.throws(() => wasm.validate_browser_mempool_snapshot_response(duplicate));
});
