import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const welcome = { type: 'WELCOME', request_id: 'hello', version: '1', limits: { frame_bytes: '32768', subscriptions: '16', events: '10000' }, capabilities: ['snapshot', 'mailbox', 'fetch'] };
const ack = { type: 'ACK', request_id: 'a'.repeat(64), event_id: 'b'.repeat(64), accepted: true, code: 'Accepted' };

test('compiled native parser accepts current bounded relay WELCOME and positive/negative ACK only', () => {
  for (const value of [welcome, ack, { ...ack, accepted: false, code: 'RateLimited' }]) assert.deepEqual(JSON.parse(wasm.validate_relay_control(JSON.stringify(value))), value);
});
test('relay control rejects duplicate fields and noncanonical counters before JS parsing', () => {
  assert.equal(typeof wasm.validate_relay_control, 'function');
  for (const raw of [JSON.stringify(ack).replace('"accepted":true', '"accepted":false,"accepted":true'), JSON.stringify(welcome).replace('"32768"', '32768'), JSON.stringify(welcome).replace('"32768"', '"032768"'), JSON.stringify(welcome).replace('"32768"', '"65537"'), ' '.repeat(8193), JSON.stringify({ ...ack, extra: true })]) assert.throws(() => wasm.validate_relay_control(raw));
});
test('unknown versions, nonboolean ACK, invalid identifiers and oversized limits or capabilities fail', () => {
  assert.equal(typeof wasm.validate_relay_control, 'function');
  for (const value of [{ ...welcome, version: '2' }, { ...ack, accepted: 'true' }, { ...ack, event_id: 'B'.repeat(64) }, { ...ack, request_id: 'x'.repeat(65) }, { ...ack, code: '' }, { ...welcome, capabilities: ['mailbox', 'mailbox'] }, { ...welcome, limits: { ...welcome.limits, extra: '1' } }, { ...welcome, limits: { ...welcome.limits, subscriptions: '18446744073709551616' } }, { ...ack, type: 'EVENT' }]) assert.throws(() => wasm.validate_relay_control(JSON.stringify(value)));
});
