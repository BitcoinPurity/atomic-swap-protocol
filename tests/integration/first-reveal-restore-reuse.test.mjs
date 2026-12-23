import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import canonicalize from 'canonicalize';
import {firstRevealRestoreSource} from '../helpers/first-reveal-restore.mjs';
import {setup} from '../helpers/browser-first-redeem-runtime.mjs';
import {projectLegacyFundingEvidence} from '../helpers/browser-funding-runtime.mjs';
import {projectLegacyRevealEvidence} from '../helpers/historical-exposure-source.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors = JSON.parse(readFileSync('test-vectors/first-reveal-restore-catalogue.json'));

test('creator exposure and queued/accepted/rejected/unknown/pending histories retain original catalogue results', async () => {
  for (const c of vectors.cases) {
    const x = await firstRevealRestoreSource(c.side, c.party, c.mode, true);
    const old = projectLegacyRevealEvidence(projectLegacyFundingEvidence(x.e.saved()));
    if(c.mode==='rejected')Object.assign(old.runtime.first_redeem_deliveries[0].result,{state:'rejected',code:-26});
    x.e.replace(old);
    const before = await x.e.writer.read();
    const uploads = x.uploads(), result = await x.e.watcher().getRecoveryCandidateCatalogue();
    assert.equal(createHash('sha256').update(canonicalize(result)).digest('hex'), c.canonical_sha256);
    assert.equal(result.state_digest, c.state_digest);
    assert.equal(Object.keys(before.snapshot.private_material).filter(k => k.startsWith('first_redeem_attempt_')).length, c.attempts);
    assert.equal(before.snapshot.runtime.first_redeem_deliveries?.length ?? 0, c.deliveries);
    assert.deepEqual(await x.e.writer.read(), before);
    assert.equal(x.uploads(), uploads);
    assert.deepEqual(x.e.calls, []);
    for (const key of ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated']) assert.equal(result[key], false);
  }
});

test('one synchronous restore validates creator redemption once while independent jobs validate afresh', async () => {
  for (const side of ['BUY', 'SELL']) for (const party of ['maker', 'taker']) {
    const x = await firstRevealRestoreSource(side, party), original = wasm.validate_browser_first_redeem;
    let validations = 0;
    const probe = mock.method(wasm, 'validate_browser_first_redeem', (...args) => {validations++; return original(...args);});
    try {
      const first = await x.e.watcher().getRecoveryCandidateCatalogue();
      assert.equal(validations, 1, 'attempt restoration must not repeat the already checked creator redemption');
      assert.deepEqual(await x.e.watcher().getRecoveryCandidateCatalogue(), first);
      assert.equal(validations, 2, 'a separate job must perform its own complete validation');
      assert.deepEqual(x.e.calls, []);
    } finally {
      probe.mock.restore();
    }
  }
});

test('restoration still rejects altered exposure, queue, attempt, fee, outpoint and delivery evidence without IO', async () => {
  const x = await firstRevealRestoreSource(), before = await x.e.writer.read(), uploads = x.uploads();
  const mutations = [
    s => s.private_material.first_reveal_exposure.record.signature_record.signature_hex = '00',
    s => s.private_material.queued_first_redeem.record.signed_tx_hex = '00',
    s => s.private_material.first_redeem_attempt_1.action_id = 'wrong',
    s => s.private_material.first_redeem_attempt_1.preparation.signature.template.unsigned_tx_hex = '00',
    s => s.private_material.first_redeem_attempt_1.outpoints.second.mempool_utxo = null,
    s => s.private_material.first_redeem_attempt_1.first_fee_hint.mempool_min_sat_per_kvb = '1000000000',
    s => s.private_material.first_redeem_attempt_1.attempted_at_utc = '0',
    s => s.runtime.first_redeem_deliveries[0].result.txid = '00'.repeat(32),
    s => s.runtime.first_redeem_deliveries[0].index = '2',
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(before.snapshot);
    mutate(changed); x.e.replace(changed);
    await assert.rejects(x.e.watcher().getRecoveryCandidateCatalogue());
    assert.deepEqual(x.e.saved(), changed);
    assert.equal(x.uploads(), uploads);
    assert.deepEqual(x.e.calls, []);
  }
});

test('standalone dispatch validates changed creator exposure before approval or any chain query', async () => {
  const x = setup('SELL', 'maker', 1790000000), stop = new AbortController();
  let rounds = 0, approvals = 0;
  await x.w.run(async () => {
    if (++rounds === 1) {await x.stage(); return;}
    await x.queue();
    const changed = x.e.saved();
    changed.private_material.first_reveal_exposure.record.signature_record.signature_hex = '00';
    x.e.replace(changed);
    const reads = x.e.calls.length, uploads = x.uploads();
    await assert.rejects(x.dispatch(() => {approvals++; return false;}));
    assert.equal(approvals, 0);
    assert.equal(x.e.calls.length, reads);
    assert.equal(x.uploads(), uploads);
    assert.deepEqual(x.e.saved(), changed);
    assert.equal(changed.state.secret_exposure_possible, true);
    stop.abort();
  }, stop.signal);
});
