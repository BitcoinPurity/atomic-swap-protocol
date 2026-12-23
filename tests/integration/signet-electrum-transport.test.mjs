import assert from 'node:assert/strict';
import test from 'node:test';
import * as electrum from '../../web/dist/signet-electrum.js';
import * as retired from '../../web/dist/signet-public-mempool.js';

const chain = 'purity';
const height = 331500;
const tip = {activation_block_hash: 'aa'.repeat(32), tip_hash: 'bb'.repeat(32), height: String(height)};
const service = {chain, activation_block_hash: tip.activation_block_hash, tip_hash: tip.tip_hash, tip_height: height};
const txid = 'cc'.repeat(32);
const script = '0014' + 'ee'.repeat(20);
const raw = '11'.repeat(10);
const signal = new AbortController().signal;

test('the deployed transport only retains historical Mempool identifiers', () => {
  assert.deepEqual(Object.keys(retired), ['PUBLIC_SIGNET_MEMPOOL']);
  assert.equal(electrum.PUBLIC_SIGNET_ELECTRUM[chain], 'ssl://electrum.bitcoinpurity.org:60002');
  assert.equal(electrum.PUBLIC_SIGNET_ELECTRUM.bitcoin, 'ssl://node202.fra.mempool.space:60602');
});

test('Electrum returns only the indexed coinbase at the expected block position', async () => {
  const point = {height: String(height - 2), block_hash: 'dd'.repeat(32)};
  const row = {...service, height: height - 2, block_hash: point.block_hash, txid, position: 0, tx_hex: raw};
  const get = value => electrum.readElectrumIndexedTransaction(chain, point, tip, signal, async (url, options) => {
    assert.equal(url, '/electrum/signet/coinbase');
    assert.deepEqual(JSON.parse(options.body), {chain, height: height - 2});
    return Response.json(value);
  });
  const expected = {txid, tx_hex: raw, position: '0', block_hash: point.block_hash};
  assert.deepEqual(await get(row), expected);
  assert.deepEqual(await electrum.readElectrumIndexedTransaction(chain, {height: point.height}, tip, signal, async () => Response.json(row)), expected);
  for (const patch of [{position: 1}, {block_hash: tip.tip_hash}, {tip_height: height + 1}])
    await assert.rejects(get({...row, ...patch}), /invalid Electrum transaction observation/);
});

test('nearby ancestor lookup rejects an out-of-range or different Electrum transaction', async () => {
  const row = {...service, chain:'bitcoin', height:height-31, txid, position:1, tx_hex:raw, block_hash:'dd'.repeat(32)};
  const lookup = reply => electrum.readElectrumNearbyAncestor(txid, String(height), tip, signal, async (url, options) => {
    assert.equal(url, '/electrum/signet/transaction');
    assert.deepEqual(JSON.parse(options.body), {chain:'bitcoin', txid, height, ancestor_lookback:true});
    return Response.json(reply);
  });
  assert.equal((await lookup(row)).height, String(height-31));
  await assert.rejects(lookup({...row, height:height-33}), /invalid Electrum ancestor height/);
  await assert.rejects(lookup({...row, txid:'aa'.repeat(32)}), /invalid Electrum transaction observation/);
});

test('Electrum separates a moved tip from malformed indexed observations', async () => {
  const point = {height: String(height - 2), txid};
  const row = {...service, chain:'bitcoin', height:Number(point.height), block_hash:'dd'.repeat(32),
    txid, position:1, tx_hex:raw};
  const get = patch => electrum.readElectrumIndexedTransaction('bitcoin', point, tip, signal,
    async () => Response.json({...row, ...patch}));
  const moved = {tip_hash:'ff'.repeat(32), tip_height:height + 1};
  await assert.rejects(get(moved), {name:'SignetTipMovedError'});
  await assert.rejects(get({tip_hash:moved.tip_hash}), {name:'SignetTipMovedError'});
  for (const patch of [{tip_height:height + 1}, {...moved, txid:'11'.repeat(32)}, {...moved, position:-1},
    {...moved, chain:'purity'}, {...moved, height:Number(point.height) - 1}])
    await assert.rejects(get(patch), {message:'invalid Electrum transaction observation'});
});

test('Electrum rejects an output status that combines confirmation with mempool membership', async () => {
  const get = mempool => electrum.readElectrumTransactionPosition(chain, script, txid, tip, signal, async (url, options) => {
    assert.equal(url, '/electrum/signet/status');
    const request = JSON.parse(options.body);
    assert.equal(request.vout, 2);
    assert.equal(request.txid, txid);
    return Response.json({...service, txid, scripthash: request.scripthash, vout: 2,
      height, block_hash: tip.tip_hash, available: true, mempool});
  }, '2');
  assert.deepEqual(await get(false), {height: String(height), block_hash: tip.tip_hash, available: true, mempool: false});
  await assert.rejects(get(true), /invalid Electrum transaction position/);
});

test('Electrum binds available mempool outputs to an exact outpoint and the expected tip', async () => {
  const get = patch => electrum.readElectrumTransactionPosition(chain, script, txid, tip, signal, async (url, options) => {
    assert.equal(url, '/electrum/signet/status');
    const request = JSON.parse(options.body);
    assert.equal(request.txid, txid);
    assert.equal(request.vout, 2);
    return Response.json({...service, txid, scripthash: request.scripthash, vout: 2,
      height: null, block_hash: null, available: true, mempool: true, ...patch});
  }, '2');
  assert.deepEqual(await get({}), {height: null, block_hash: null, available: true, mempool: true});
  await assert.rejects(get({vout: 3}), /invalid Electrum transaction position/);
  await assert.rejects(get({mempool: false}), /invalid Electrum transaction position/);
  await assert.rejects(get({tip_hash: 'ff'.repeat(32), tip_height: height + 1}), {name: 'SignetTipMovedError'});
});

test('Electrum sends no fallback read when the selected service is throttled', async () => {
  let calls = 0;
  await assert.rejects(electrum.readElectrumRawTransaction(chain, txid, tip, signal, async (url, options) => {
    calls++;
    assert.equal(url, '/electrum/signet/raw');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {chain, txid});
    return new Response(null, {status: 429});
  }), /Electrum raw unavailable/);
  assert.equal(calls, 1);
});

test('Electrum discards a late response after cancellation', async () => {
  const controller = new AbortController();
  const result = electrum.readElectrumRawTransaction(chain, txid, tip, controller.signal, async () => {
    controller.abort();
    return Response.json({...service, txid, tx_hex: raw});
  });
  await assert.rejects(result, {name: 'AbortError'});
});

test('Electrum never retries a denied or unrecognized broadcast receipt', async () => {
  for (const response of [
    new Response(null, {status: 503}),
    Response.json({...service, txid: 'af'.repeat(32), state: 'accepted'}),
    Response.json({...service, txid, state: 'rejected'}),
  ]) {
    let calls = 0;
    const state = await electrum.broadcastElectrumTransaction(chain, tip, txid, raw, signal, async (url, options) => {
      calls++;
      assert.equal(url, '/electrum/signet/broadcast');
      assert.deepEqual(JSON.parse(options.body), {chain, txid, raw, height, tip_hash: tip.tip_hash});
      return response;
    });
    assert.equal(state, 'unknown');
    assert.equal(calls, 1);
  }
});
