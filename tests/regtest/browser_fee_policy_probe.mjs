import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {readLiveFeePolicy} from '../helpers/live-fee-policy.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fetcher=(url,options)=>fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
writeFileSync(process.argv[3],JSON.stringify(await readLiveFeePolicy(JSON.parse(readFileSync(process.argv[2])),BrowserChainBackend,wasm,fetcher),null,2)+'\n');
