import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Ajv from 'ajv';

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url)));
test('all concrete messages conform; role injection, unknown fields and numeric quantities fail', () => {
  const validate = new Ajv({ allErrors: true }).compile(read('specs/common/messages.schema.json'));
  const events = read('test-vectors/events.json').map(v => v.event);
  events.push(read('test-vectors/private.json').outer);
  for (const e of events) assert(validate(e), JSON.stringify(validate.errors));
  const take = structuredClone(events.find(e => e.message_type === 'TAKE'));
  take.payload.initiator_party = 'taker';
  assert.equal(validate(take), false);
  const order = structuredClone(events[0]); order.payload.amount = 100;
  assert.equal(validate(order), false);
  order.payload.amount = '01'; assert.equal(validate(order), false);
  const nonce = structuredClone(events[0]); nonce.nonce = '123';
  assert.equal(validate(nonce), false);
  const unknown = structuredClone(events[0]); unknown.protocol_version = '2';
  assert.equal(validate(unknown), false);
  const secret = structuredClone(events.find(e => e.message_type === 'READY'));
  secret.payload.secret = '07'.repeat(32);
  assert.equal(validate(secret), false);
});
