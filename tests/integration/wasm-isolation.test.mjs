import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { hash, profileId } from '../helpers/browser-chain.mjs';
import { intended, opposite, now, branch, indexedIsolation } from '../helpers/isolation.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(() => assert.equal(typeof wasm.verify_browser_electrum_isolated_input, 'function'));
function verify(input = indexedIsolation(), time = now, age = '30') {
  const { a, b, aEvidence, bEvidence, request } = input;
  return JSON.parse(wasm.verify_browser_electrum_isolated_input(JSON.stringify(a), JSON.stringify(aEvidence),
    JSON.stringify(b), JSON.stringify(bEvidence), time, age, JSON.stringify(request)));
}

test('two positive same-height Electrum roots bind exact outpoint, script, profiles and tips', () => {
  for (const [a, b] of [[intended, opposite], [opposite, intended]]) {
    const { ancestry, consumption, funds_authorized } = verify(indexedIsolation(a, b));
    assert.equal(ancestry.outpoint_txid, a.rootTxid);
    assert.equal(ancestry.outpoint_vout, '0');
    assert.equal(ancestry.amount_sat, '5000000000');
    assert.equal(ancestry.root_height, '1');
    assert.equal(ancestry.intended_profile, profileId(a.profile));
    assert.equal(ancestry.opposite_profile, profileId(b.profile));
    assert.equal(ancestry.intended_tip, hash(a.headers.at(-1)));
    assert.equal(ancestry.opposite_tip, hash(b.headers.at(-1)));
    assert.equal(consumption.script_pubkey, ancestry.script_pubkey);
    assert.equal(consumption.txid, ancestry.outpoint_txid);
    assert.equal(funds_authorized, false);
    assert.equal(ancestry.utxo_status, 'unknown');
  }
});
test('mature descendant requires its indexed spend edge and exact terminal output', () => {
  const a = branch('bitcoin', 11, 101, true), input = indexedIsolation(a);
  assert.equal(verify(input).ancestry.outpoint_txid, input.request.txid);
  for (const change of [
    r => r.txid = intended.rootTxid,
    r => r.proof.steps[0].next_output_vout = '1',
    r => r.proof.steps[0].previous.spender = null,
    r => r.proof.terminal.available = false,
  ]) {
    const invalid = structuredClone(input); change(invalid.request);
    assert.throws(() => verify(invalid));
  }
});
test('identical root coinbase is not made isolated by a distinct profile', () => {
  const b = { ...intended, profile: { ...intended.profile, chain: 'purity' } };
  assert.throws(() => verify(indexedIsolation(intended, b)));
});
test('both root depths and coinbase maturity are independent minimums', () => {
  assert.throws(() => verify(indexedIsolation(intended, branch('purity', 12, 1))));
  assert.throws(() => verify(indexedIsolation(branch('bitcoin', 11, 99))));
  for (const params of [{ min_root_depth: '102' }, { min_root_height: '1' }]) {
    const input = indexedIsolation(); Object.assign(input.request, params);
    assert.throws(() => verify(input));
  }
});
test('wrong root height, position, output or local profile is rejected', () => {
  for (const change of [
    d => d.request.proof.root_height = '2',
    d => d.request.proof.root_vout = '1',
    d => d.request.vout = '1',
    d => d.request.proof.intended_coinbase.transaction.location.block_hash = hash(opposite.headers[1]),
    d => d.a.identity.anchor_hash = '22'.repeat(32),
  ]) {
    const input = structuredClone(indexedIsolation()); change(input);
    assert.throws(() => verify(input));
  }
});
test('freshness, canonical integers and strict indexed request schema fail closed', () => {
  assert.equal(verify(indexedIsolation(), String(BigInt(now) + 30n)).ancestry.outpoint_txid, intended.rootTxid);
  assert.throws(() => verify(indexedIsolation(), String(BigInt(now) + 31n)), /invalid Electrum chain positions/);
  assert.throws(() => verify(indexedIsolation(), now, '0'), /age|policy/i);
  for (const change of [
    r => r.proof.root_height = '01',
    r => r.vout = '4294967296',
    r => r.isolated = true,
    r => r.proof.intended_coinbase.transaction.tx_hex = '00'.repeat(400001),
    r => r.proof.intended_root_block_hex = intended.blocks[0],
  ]) {
    const input = indexedIsolation(); change(input.request);
    assert.throws(() => verify(input));
  }
});
