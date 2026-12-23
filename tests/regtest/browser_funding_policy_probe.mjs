import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {readLiveFundingPolicy} from '../helpers/live-funding-policy.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fetcher=(url,options)=>fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
const result=await readLiveFundingPolicy(JSON.parse(readFileSync(process.argv[2])),BrowserChainBackend,wasm,fetcher);
writeFileSync(process.argv[3],JSON.stringify(result,null,2)+'\n');
