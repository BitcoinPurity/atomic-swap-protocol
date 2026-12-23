import assert from 'node:assert/strict';
import test from 'node:test';
import {parseSignetDemo, signetDemoStage} from '../../web/dist/signet-demo-state.js';

test('demo invite identifies only an exact public Signet order', () => {
  const order = 'a'.repeat(64);
  assert.deepEqual(parseSignetDemo(new URL(`https://example.test/trading.html?demo=taker#order=${order}`)), {role: 'taker', order});
  assert.deepEqual(parseSignetDemo(new URL('https://example.test/trading.html?demo=maker')), {role: 'maker', order: null});
  assert.equal(parseSignetDemo(new URL(`https://example.test/trading.html?demo=taker#order=${order}&extra=1`)).order, null);
  assert.equal(parseSignetDemo(new URL('https://example.test/trading.html')), null);
});

test('the demo advances on confirmed facts and requires native settlement', () => {
  const state = {watch: true, readyPair: true, funding: [1, 0], confirmations: [2, 2], redeemed: [false, false],
    settlement: false, expired: false, funded: true, fault: false};
  assert.equal(signetDemoStage(state), 'fund-purity');
  state.funding[0] = 2;
  assert.equal(signetDemoStage(state), 'fund-bitcoin');
  state.funding[1] = 2;
  assert.equal(signetDemoStage(state), 'redeem-bitcoin');
  state.redeemed[1] = true;
  assert.equal(signetDemoStage(state), 'redeem-purity');
  state.redeemed[0] = true;
  assert.equal(signetDemoStage(state), 'verify');
  state.settlement = true;
  assert.equal(signetDemoStage(state), 'complete');
  state.fault = true;
  assert.equal(signetDemoStage(state), 'recovery');
});

test('expired funded swaps retain access to recovery even after READY expires', () => {
  assert.equal(signetDemoStage({watch: true, readyPair: false, funding: [0, 0], confirmations: [2, 2],
    redeemed: [false, false], settlement: false, expired: true, funded: true, fault: false}), 'recovery');
});
