import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
try {
  const {config,blocks}=JSON.parse(readFileSync(0,'utf8')),requests=[];
  const fetcher=(url,options)=>{
    requests.push(JSON.parse(options.body));
    return fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:8080'}});
  };
  const reader=new BrowserChainBackend(config,wasm,fetcher),snapshot=await reader.getVerifiedSnapshot();
  requests.length=0;
  const hint=await reader.getFundingSigningFeeHint(snapshot,blocks);
  console.log(JSON.stringify({hint,tip:snapshot.tip,immutable:Object.isFrozen(hint)&&
    (hint.estimate===null||Object.isFrozen(hint.estimate)),requests}));
} catch {
  console.error('browser fee probe failed');
  process.exitCode=1;
}
