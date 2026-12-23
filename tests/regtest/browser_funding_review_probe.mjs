import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {readLiveFundingReview} from '../helpers/live-funding-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture=JSON.parse(await readFile(process.argv[2],'utf8'));
const fetcher=(url,options)=>fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
const result=await readLiveFundingReview(fixture,BrowserChainBackend,wasm,fetcher);
await writeFile(process.argv[3],JSON.stringify(result,null,2)+'\n');
