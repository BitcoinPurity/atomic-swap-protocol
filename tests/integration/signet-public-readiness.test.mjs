import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {signetContractFixture} from '../helpers/signet-contract-fixture.mjs';

const tool = fileURLToPath(new URL('../../tools/signet-public-readiness.mjs', import.meta.url));

test('public Signet readiness requires both locator files and rejects bad input before any chain lookup', () => {
  assert.match(execFileSync(process.execPath, [tool, '--help'], {encoding: 'utf8'}), /cache-dir bitcoin-locators\.json purity-locators\.json/);
  const dir = mkdtempSync(join(tmpdir(), 'signet-readiness-test-'));
  try {
    const invalid = join(dir, 'invalid.json');
    writeFileSync(invalid, '[]');
    const result = spawnSync(process.execPath, [tool, dir, invalid, invalid], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /invalid Signet locator count/);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /Electrum headers|transport/);
  } finally {
    rmSync(dir, {recursive: true});
  }
});

test('public Signet confirmation requires both original legs and refuses to infer settlement from one report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signet-confirm-test-'));
  try {
    const path = join(dir, 'confirmation.json');
    const leg = {chain: 'bitcoin', creation_height: '331652', funding_wtxid: '1'.repeat(64),
      notice: {}, spend: {txid: '2'.repeat(64), wtxid: '3'.repeat(64)}};
    const manifest = {outcome: 'refund', trade_id: '4'.repeat(64), context: {}, legs: {first: leg}};
    writeFileSync(path, JSON.stringify(manifest));
    const run = () => spawnSync(process.execPath, [tool, '--confirm', dir, path], {encoding: 'utf8'});
    const missing = run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /requires first and second legs/);
    assert.equal(missing.stdout, '');
    assert.doesNotMatch(missing.stderr, /syncing/);

    manifest.legs.second = {...leg};
    writeFileSync(path, JSON.stringify(manifest));
    const sameChain = run();
    assert.equal(sameChain.status, 1);
    assert.match(sameChain.stderr, /requires distinct Bitcoin Core and Bitcoin Purity legs/);
    assert.equal(sameChain.stdout, '');
    assert.doesNotMatch(sameChain.stderr, /syncing/);
  } finally {
    rmSync(dir, {recursive: true});
  }
});

test('public Signet confirmation binds the two original signed notices before attempting chain reads', () => {
  const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const {context, bindings} = signetContractFixture(wasm);
  const manifest = {
    outcome: 'funded', trade_id: context.accept.payload.trade_id, context,
    legs: Object.fromEntries(Object.entries(bindings).map(([leg, binding]) => [leg, {
      chain: binding.chain, creation_height: '327022', funding_wtxid: binding.signed.wtxid, notice: binding.notice.event,
    }])),
  };
  const dir = mkdtempSync(join(tmpdir(), 'signet-confirm-binding-test-'));
  try {
    const path = join(dir, 'confirmation.json');
    const preload = 'data:text/javascript,' + encodeURIComponent(`
      globalThis.fetch = async (url, options) => {
        if (String(url) !== "http://127.0.0.1:8080/electrum/signet/window" || options.method !== "POST")
          throw Error("unexpected readiness transport");
        throw Error("test transport blocked public lookup");
      };`);
    const run = () => {
      writeFileSync(path, JSON.stringify(manifest));
      return spawnSync(process.execPath, ['--import', preload, tool, '--confirm', dir, path], {encoding: 'utf8'});
    };
    const valid = run();
    assert.equal(valid.status, 1);
    assert.match(valid.stderr, /test transport blocked public lookup/);
    assert.equal(valid.stdout, '');

    manifest.legs.second.notice.payload.txid = 'f'.repeat(64);
    const tampered = run();
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /invalid/);
    assert.doesNotMatch(tampered.stderr, /syncing|public lookup/);
    assert.equal(tampered.stdout, '');
  } finally {
    rmSync(dir, {recursive: true});
  }
});
