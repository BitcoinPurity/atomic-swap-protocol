import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import matrix from '../../playwright.matrix.config.mjs';

let revision = 0;
async function readConfig(engine) {
  const original = process.env.PURITY_LIVE_READER_ENGINE;
  const chromium = process.env.PURITY_CHROMIUM_EXECUTABLE;
  try {
    if (engine === undefined) delete process.env.PURITY_LIVE_READER_ENGINE;
    else process.env.PURITY_LIVE_READER_ENGINE = engine;
    process.env.PURITY_CHROMIUM_EXECUTABLE = '/unused-reader-unit/chromium';
    return (await import(`../regtest/browser_chain.config.mjs?reader-unit=${++revision}`)).default;
  } finally {
    if (original === undefined) delete process.env.PURITY_LIVE_READER_ENGINE;
    else process.env.PURITY_LIVE_READER_ENGINE = original;
    if (chromium === undefined) delete process.env.PURITY_CHROMIUM_EXECUTABLE;
    else process.env.PURITY_CHROMIUM_EXECUTABLE = chromium;
  }
}

for (const engine of ['chromium', 'firefox', 'webkit']) {
  test(`owned reader selects only ${engine} without inheriting Chromium launch options`, async () => {
    const config = await readConfig(engine);
    const project = config.projects.find(p => p.name === 'live-regtest');
    const actual = {...config.use, ...project.use};
    const expected = matrix.projects.find(p => p.name === engine);
    assert.equal(actual.browserName, engine);
    assert.deepEqual(actual.launchOptions, expected.use.launchOptions);
    assert.equal(project.testMatch, 'real-chain-access.spec.mjs');
    assert.deepEqual(config.projects.find(p => p.name === 'remaining').dependencies, ['live-regtest']);
    assert.equal(config.workers, 1);
    assert.equal(config.retries ?? 0, 0);
    assert.equal(config.timeout, 30000);
    assert.equal(config.testDir, fileURLToPath(new URL('../browser/', import.meta.url)));
  });
}

test('owned reader defaults explicitly to Chromium', async () => {
  const config = await readConfig(undefined);
  const project = config.projects.find(p => p.name === 'live-regtest');
  assert.equal({...config.use, ...project.use}.browserName, 'chromium');
});

test('owned reader rejects unknown and empty engine selectors', async () => {
  for (const engine of ['', 'safari', 'firefox/../../chromium']) {
    await assert.rejects(readConfig(engine), /unsupported reader engine/i);
  }
});
