import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewFreshRecoveryCarriers} from '../helpers/fresh-recovery-history-browser.mjs';

function browserFixture({readError, closeError} = {}) {
  const calls = [], state = {closed: 0, disposed: 0};
  let staged;
  const receive = value => {
    calls.push(Buffer.byteLength(JSON.stringify(value)));
    if (calls.at(-1) > 3 * 1024 * 1024) throw Error('DevTools fixture frame too large');
    return structuredClone(value);
  };
  const handle = {
    async evaluate(fn, arg) { return fn(staged, receive(arg ?? null)); },
    async dispose() { state.disposed++; staged = undefined; },
  };
  const page = {
    context: () => ({browser: () => null}),
    goto: async () => {}, route: async () => {},
    async evaluateHandle(fn, arg) { staged = fn(receive(arg)); return handle; },
    async evaluate(_fn, arg) {
      if (readError) throw readError;
      return arg === handle ? staged : receive(arg);
    },
  };
  const browser = {newContext: async () => ({newPage: async () => page, close: async () => {
    state.closed++;
    if (closeError) throw closeError;
  }})};
  return {browser, calls, state};
}

test('fresh v3 successor passes the original packet and both ancestors in bounded frames', async () => {
  const prefix = 'a'.repeat(1024 * 1024 - 1), packet = prefix + '😀' + 'x'.repeat(1024 * 1024);
  const carrier = {kind: 'v3-from-v2', version: '3', id: 'new', packet, ancestors: {
    v1: {id: 'old', packet: packet + 'old'}, v2: {id: 'second', packet: packet + 'second'},
  }};
  const fixture = {walletId: 'wallet', sessionId: 'session'};
  const {browser, calls, state} = browserFixture();
  assert.deepEqual(await reviewFreshRecoveryCarriers(browser, 'http://127.0.0.1:18080', [carrier], fixture),
    [{...fixture, carrier}]);
  assert.ok(calls.length > 3);
  assert.deepEqual(state, {closed: 1, disposed: 1});
});

test('fresh carrier retains its first failure when browser context cleanup also fails', async () => {
  const readError = Error('read failed'), closeError = Error('context already closed');
  const carrier = {kind: 'v3-from-v2', packet: 'current', ancestors: {
    v1: {id: 'first', packet: 'old'}, v2: {id: 'second', packet: 'middle'},
  }};
  const {browser, state} = browserFixture({readError, closeError});
  await assert.rejects(reviewFreshRecoveryCarriers(browser, 'http://127.0.0.1:18080', [carrier], {}), error => error === readError);
  assert.deepEqual(state, {closed: 1, disposed: 1});
});

test('fresh ordinary carrier uses the existing single call and surfaces context close failure', async () => {
  const carrier = {kind: 'archive', packet: 'one'};
  const {browser, calls, state} = browserFixture();
  assert.deepEqual(await reviewFreshRecoveryCarriers(browser, 'http://127.0.0.1:18080', [carrier], {}), [{carrier}]);
  assert.equal(calls.length, 1);
  assert.deepEqual(state, {closed: 1, disposed: 0});
  const closeError = Error('close failed');
  await assert.rejects(reviewFreshRecoveryCarriers(browserFixture({closeError}).browser, 'http://127.0.0.1:18080', [carrier], {}),
    error => error === closeError);
});
