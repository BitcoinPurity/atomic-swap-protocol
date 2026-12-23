import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const [source,output]=process.argv.slice(2),input=JSON.parse(readFileSync(source));
const fetcher=(url,options)=>fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
const reader=new BrowserChainBackend(input.config,wasm,fetcher),snapshot=await reader.getVerifiedSnapshot(),hints=[];
for(const txid of input.txids){
 const hint=await reader.getMempoolAncestorHint(snapshot,txid);
 assert(Object.isFrozen(hint));assert(!hint.funds_authorized&&!hint.broadcast_authorized);
 hints.push(hint);
}
writeFileSync(output,JSON.stringify(hints,null,2)+'\n');
