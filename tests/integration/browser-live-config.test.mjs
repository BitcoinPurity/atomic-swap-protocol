import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {webkit} from '@playwright/test';
import base from '../../playwright.config.mjs';

const configUrl = new URL('../regtest/browser_chain.config.mjs', import.meta.url).href;
const root = fileURLToPath(new URL('../../', import.meta.url));
const chromiumExecutable = '/reader-owned/chromium';
const firefoxExecutable = '/reader-owned/firefox';
const {launchOptions, ...sharedUse} = base.use;
const firefoxLaunch = process.platform === 'darwin' ? {
  executablePath: fileURLToPath(new URL('../../tools/firefox-home-launcher.sh', import.meta.url)),
  args: ['--purity-firefox-executable=' + firefoxExecutable],
} : {executablePath: firefoxExecutable};

function loadConfig(engine, downloadsPath) {
  const env = {...process.env, PURITY_CHROMIUM_EXECUTABLE: chromiumExecutable,
    PURITY_FIREFOX_EXECUTABLE: firefoxExecutable};
  delete env.PURITY_FIREFOX_DOWNLOADS_PATH;
  if (downloadsPath !== undefined) env.PURITY_FIREFOX_DOWNLOADS_PATH = downloadsPath;
  if (engine === undefined) delete env.PURITY_LIVE_READER_ENGINE;
  else env.PURITY_LIVE_READER_ENGINE = engine;
  const script = `const {default: config} = await import(${JSON.stringify(configUrl)}); process.stdout.write(JSON.stringify(config));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script],
    {env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}));
}

test('live Core browser gate runs fresh fixtures first with repository-root servers', () => {
  const config = loadConfig();
  assert.equal(config.testDir, fileURLToPath(new URL('../browser/', import.meta.url)));
  const use = {browserName: 'chromium', launchOptions: {executablePath: chromiumExecutable}};
  assert.deepEqual(config.projects, [
    {name: 'live-regtest', use, testMatch: 'real-chain-access.spec.mjs'},
    {name: 'remaining', use, testIgnore: 'real-chain-access.spec.mjs', dependencies: ['live-regtest']},
  ]);
  assert.equal(config.timeout, base.timeout);
  assert.deepEqual(config.use, sharedUse);
  assert.deepEqual(config.webServer, base.webServer.map(server => ({...server, cwd: root})));
});

const expected = [
  ['chromium', {browserName: 'chromium', launchOptions: {executablePath: chromiumExecutable}}],
  ['firefox', {browserName: 'firefox', channel: 'moz-firefox', launchOptions: firefoxLaunch}],
  ['webkit', {browserName: 'webkit', ...(process.platform === 'darwin' ? {launchOptions: {
    executablePath: fileURLToPath(new URL('../../tools/webkit-process-launcher.sh', import.meta.url)),
    args: ['--purity-webkit-executable=' + webkit.executablePath()],
  }} : {})}],
];
for (const [engine, use] of expected) {
  test(`live Core reader preserves ${engine} launch options for both fixture-gated projects`, () => {
    const config = loadConfig(engine);
    assert.deepEqual(config.projects, [
      {name: 'live-regtest', use, testMatch: 'real-chain-access.spec.mjs'},
      {name: 'remaining', use, testIgnore: 'real-chain-access.spec.mjs', dependencies: ['live-regtest']},
    ]);
    assert.deepEqual(config.use, sharedUse);
    assert.equal(config.timeout, base.timeout);
    assert.deepEqual(config.webServer, base.webServer.map(server => ({...server, cwd: root})));
  });
}

test('live Core reader rejects unsupported engines', () => {
  assert.throws(() => loadConfig('unsupported'), error =>
    error.status === 1 && String(error.stderr).includes('Unsupported reader engine'));
});


test('live Core reader preserves explicit private Firefox downloads for both fixture-gated projects', () => {
  const downloadsPath = '/reader-owned/downloads';
  const config = loadConfig('firefox', downloadsPath);
  const use = {browserName: 'firefox', channel: 'moz-firefox', launchOptions: {
    ...firefoxLaunch, downloadsPath, firefoxUserPrefs: {
      'browser.download.folderList': 2,
      'browser.download.dir': downloadsPath,
      'browser.download.useDownloadDir': true,
      'browser.helperApps.neverAsk.saveToDisk': 'application/json,application/octet-stream',
      'browser.download.alwaysOpenPanel': false,
    },
  }};
  assert.deepEqual(config.projects, [
    {name: 'live-regtest', use, testMatch: 'real-chain-access.spec.mjs'},
    {name: 'remaining', use, testIgnore: 'real-chain-access.spec.mjs', dependencies: ['live-regtest']},
  ]);
  assert.deepEqual(config.use, sharedUse);
});
