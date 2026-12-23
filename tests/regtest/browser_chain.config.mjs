import base from '../../playwright.config.mjs';
import matrix from '../../playwright.matrix.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const engine = process.env.PURITY_LIVE_READER_ENGINE ?? 'chromium';
const selected = matrix.projects.find(project => project.name === engine);
if (!selected) throw new Error('Unsupported reader engine');
export default defineConfig({
  ...base,
  use: matrix.use,
  testDir: fileURLToPath(new URL('../browser/', import.meta.url)),
  webServer: base.webServer.map(server => ({...server, cwd})),
  projects: [
    {name: 'live-regtest', use: selected.use, testMatch: 'real-chain-access.spec.mjs'},
    {name: 'remaining', use: selected.use, testIgnore: 'real-chain-access.spec.mjs', dependencies: ['live-regtest']},
  ],
});
