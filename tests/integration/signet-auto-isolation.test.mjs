import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {findIsolationLocator, selectIsolationInputs, extendIsolationLocator} from '../../web/dist/signet-auto-isolation.js';

import {readElectrumFeeRate, readElectrumTransactionPosition, readElectrumWalletOutputs} from '../../web/dist/signet-electrum.js';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

const point = (n, amount, locator = null) => ({
  txid: n.toString(16).padStart(64, '0'), vout: '0', height: '331500', amount_sat: String(amount), locator,
});
const locator = {root_height: '331300', root_vout: '0', outpoint_txid: point(1).txid, outpoint_vout: '0', ancestry: []};

test('prefers enough already isolated funds and only adds ordinary coins when needed', () => {
  const anchor = point(1, 750, locator), ordinary = point(2, 60_000), usable = point(3, 20_000, locator);
  assert.deepEqual(selectIsolationInputs([ordinary, anchor, usable], 10_000n, 2n, 1000n), {kind: 'funding', locators: [locator]});
  const split = selectIsolationInputs([ordinary, anchor], 10_000n, 2n, 1000n);
  assert.equal(split.kind, 'split');
  assert.deepEqual(split.inputs, [anchor, ordinary]);
  assert.equal(split.fee, 360n);
});

test('stops without an anchor, enough balance or enough fee budget', () => {
  assert.equal(selectIsolationInputs([point(2, 60_000)], 10_000n, 2n, 1000n).kind, 'no-anchor');
  assert.equal(selectIsolationInputs([point(1, 750, locator), point(2, 1000)], 10_000n, 2n, 1000n).kind, 'insufficient');
  assert.equal(selectIsolationInputs([point(1, 750, locator), point(2, 60_000)], 10_000n, 10n, 500n).kind, 'insufficient');
});

test('searches a mixed-input ancestry and extends the verified path to the self-transfer', async () => {
  const target = point(4, 2000), parent = point(3, 1000), root = point(1, 750);
  const records = new Map([
    [target.txid, {height: target.height, block_hash: 'b', coinbase: false, inputs: [parent, root]}],
    [parent.txid, {height: '327000', block_hash: 'a', coinbase: false, inputs: []}],
    [root.txid, {height: '331300', block_hash: 'r', coinbase: true, inputs: []}],
  ]);
  const found = await findIsolationLocator(target, '331590', '331590', '2', '2',
    async ({txid}) => records.get(txid), async p => p.root_height === '331300');
  assert.deepEqual(found, {...locator, outpoint_txid: target.txid, ancestry: [{height: target.height, txid: target.txid, next_vout: '0'}]});
  const next = extendIsolationLocator(found, point(5).txid, '331501');
  assert.equal(next.ancestry.length, 2);
  assert.equal(next.outpoint_txid, point(5).txid);
});

test('native signer creates only a wallet return output and binds every prevout', () => {
  const seed = new Uint8Array(32).fill(12);
  const identity = JSON.parse(wasm.derive_browser_signet_wallet_public(seed));
  const request = {
    inputs: [{txid: point(1).txid, vout: '0', amount: '750'}, {txid: point(2).txid, vout: '1', amount: '18000'}],
    fee_sat: '180', minimum_output_sat: '15000', max_fee_sat: '1000',
  };
  const json = JSON.stringify(request);
  for (const chain of ['bitcoin', 'purity']) {
    const signed = JSON.parse(wasm.sign_signet_isolation_transfer(seed, chain, json));
    const owner = identity[chain];
    assert.equal(signed.amount_sat, '18570');
    assert.notEqual(signed.txid, signed.wtxid);
    assert.equal(signed.wtxid, wasm.signet_funding_mempool_wtxid(signed.raw, signed.txid));
    assert.deepEqual(JSON.parse(wasm.verify_signet_isolation_transfer(owner.pubkey, json, signed.raw)), signed);
    const tx = Buffer.from(signed.raw, 'hex');
    const output = 7 + 2 * 41;
    assert.equal(tx[output], 1);
    assert.equal(tx.readBigUInt64LE(output + 1), 18570n);
    assert.equal(tx[output + 9], 22);
    assert.equal(tx.subarray(output + 10, output + 32).toString('hex'), owner.script_pubkey);
    tx[output + 31] ^= 1;
    assert.throws(() => wasm.verify_signet_isolation_transfer(owner.pubkey, json, tx.toString('hex')));
    assert.throws(() => wasm.verify_signet_isolation_transfer(owner.pubkey,
      JSON.stringify({...request, inputs: [{...request.inputs[0], amount: '751'}, {...request.inputs[1], amount: '17999'}]}), signed.raw));
    assert.equal(tx.readUInt32LE(7 + 37), 0xfffffffd);
    assert.throws(() => wasm.sign_signet_isolation_transfer(seed, chain, JSON.stringify({...request, max_fee_sat: '179'})));
    const {max_fee_sat: _cap, ...uncapped} = request;
    assert.throws(() => wasm.sign_signet_isolation_transfer(seed, chain, JSON.stringify(uncapped)));
    assert.throws(() => wasm.sign_signet_isolation_transfer(seed, chain, JSON.stringify({...request, minimum_output_sat: '19000'})));
    assert.throws(() => wasm.sign_signet_isolation_transfer(seed, chain, JSON.stringify({...request, inputs: [request.inputs[0], request.inputs[0]]})));
  }
});

test('automatic discovery binds UTXOs, ancestry position and fees to each Electrum tip', async () => {
  const identity = JSON.parse(wasm.derive_browser_signet_wallet_public(new Uint8Array(32).fill(14)));
  const txid = point(3).txid, block_hash = 'ac'.repeat(32), height = 331500;
  const signal = new AbortController().signal;
  for (const chain of ['bitcoin', 'purity']) {
    const {script_pubkey, activation_block_hash} = identity[chain];
    const tip = {activation_block_hash, tip_hash: '4e'.repeat(32), height: String(height)};
    const shared = {chain, activation_block_hash, tip_hash: tip.tip_hash, tip_height: height};
    const requests = [];
    const outputs = [{txid, vout: 0, height, amount_sat: 18000}];
    const fetch = async (url, options) => {
      const request = JSON.parse(options.body);
      assert.equal(request.chain, chain);
      requests.push(url);
      if (url.endsWith('/outputs'))
        return Response.json({...shared, scripthash: request.scripthash, height, outputs});
      if (url.endsWith('/fee')) return Response.json({...shared, sat_per_vbyte: 3});
      assert.equal(url, '/electrum/signet/position');
      return Response.json({...shared, txid, scripthash: request.scripthash, height, block_hash, mempool: false});
    };
    assert.deepEqual((await readElectrumWalletOutputs(chain, script_pubkey, activation_block_hash, signal, fetch)).outputs, outputs);
    assert.deepEqual(await readElectrumTransactionPosition(chain, script_pubkey, txid, tip, signal, fetch),
      {height: String(height), block_hash, mempool: false, available: false});
    assert.equal(await readElectrumFeeRate(chain, tip, signal, fetch), 3n);
    assert.deepEqual(requests, ['outputs', 'position', 'fee'].map(route => '/electrum/signet/' + route));
    outputs.push(outputs[0]);
    await assert.rejects(readElectrumWalletOutputs(chain, script_pubkey, activation_block_hash, signal, fetch), /duplicate/);
  }
});
