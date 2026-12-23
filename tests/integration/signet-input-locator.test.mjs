import assert from 'node:assert/strict';
import {test} from 'node:test';
import {findIsolationLocator} from '../../web/dist/signet-auto-isolation.js';

const txid = digit => digit.repeat(64);
const point = {txid: txid('1'), vout: '1'};
const row = (height, inputs = []) => ({height: String(height), block_hash: txid('a'), coinbase: inputs.length === 0, inputs});
const prev = (digit, vout = 0) => ({txid: txid(digit), vout: String(vout)});
const verifyLocator = async () => true;

test('Signet locator skips a root above the opposite chain and returns a continuous mature ancestry', async () => {
  const rows = new Map([
    [txid('1'), row(331652, [prev('2'), prev('3', 1)])],
    [txid('2'), row(331500)],
    [txid('3'), row(331600, [prev('4')])],
    [txid('4'), row(331432)],
  ]);
  const seen = [];
  const result = await findIsolationLocator(point, '331674', '331449', '100', '3', async ({txid: id}) => {
    seen.push(id);
    return rows.get(id);
  }, verifyLocator);
  assert.deepEqual(result, {root_height: '331432', root_vout: '0', outpoint_txid: point.txid, outpoint_vout: point.vout,
    ancestry: [{height: '331600', txid: txid('3'), next_vout: '1'}, {height: '331652', txid: point.txid, next_vout: '1'}]});
  assert.deepEqual(seen, ['1', '2', '3', '4'].map(txid));
});

test('Signet locator stops after the lookup budget and rejects an immature root', async () => {
  const rows = new Map([
    [txid('1'), row(331652, [prev('2')])],
    [txid('2'), row(331640)],
  ]);
  assert.equal(await findIsolationLocator(point, '331674', '331449', '100', '3',
    async ({txid: id}) => rows.get(id), verifyLocator), null);
  let visited = 0;
  const exhausted = await findIsolationLocator({txid: '0'.repeat(64), vout: '0'}, '331674', '331449', '100', '3',
    async ({txid: id}) => {
      visited++;
      const next = BigInt('0x'+id) + 1n;
      return row(331600 - Number(next), [{txid: next.toString(16).padStart(64, '0'), vout: '0'}]);
    }, verifyLocator);
  assert.equal(exhausted, null);
  assert.equal(visited, 96);
});

test('Signet locator checks competing branches before one deep branch consumes the lookup budget', async () => {
  const rows = new Map([
    [txid('1'), row(331652, [prev('2'), prev('5')])],
    [txid('2'), row(331651, [prev('3')])],
    [txid('3'), row(331650, [prev('4')])],
    [txid('4'), row(331545)],
    [txid('5'), row(331430)],
  ]);
  const seen = [];
  const result = await findIsolationLocator(point, '331674', '331449', '100', '3', async ({txid: id}) => {
    seen.push(id);
    assert(seen.length <= 3);
    return rows.get(id);
  }, verifyLocator);
  assert.equal(result.root_height, '331430');
  assert.deepEqual(seen, ['1', '2', '5'].map(txid));
});
