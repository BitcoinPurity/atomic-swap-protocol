import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { BrowserChainBackend } from '../../web/dist/chain-backend.js';
import { readLiveEvidence } from '../helpers/live-browser-chain.mjs';
const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture = JSON.parse(await readFile(process.argv[2], 'utf8')), results = [];
const fetcher = (url, options) => fetch(url, {...options, headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
for (const chain of ['bitcoin','purity']) for (const kind of ['root','descendant']) {
  results.push(await readLiveEvidence(fixture, chain, kind, BrowserChainBackend, wasm, fetcher));
}
await writeFile(process.argv[3], JSON.stringify(results, null, 2) + '\n');
