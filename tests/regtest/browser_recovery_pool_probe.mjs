import {readFile,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const config=JSON.parse(await readFile(process.argv[2],'utf8')),request=JSON.parse(readFileSync(0,'utf8')),requests=[];
const fetcher=(url,options)=>{
  requests.push(JSON.parse(options.body));
  return fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:8080'}});
};
const backend=new BrowserChainBackend(config,wasm,fetcher);
const snapshot=await backend.getVerifiedSnapshot();
const pool=await backend.getElectrumRecoveryMempoolSnapshot(snapshot,request.script);
let script_observation,candidate_observation;
if(request.observe_script){
  script_observation=await backend.getRecoveryScriptObservation(snapshot,request.script,'1');
}
if(request.candidates){
  candidate_observation=await backend.getRecoveryCandidateObservation(snapshot,request.script,'1',request.candidates);
}
const immutable=Object.isFrozen(pool)&&Object.isFrozen(pool.txids)&&
  (!script_observation||Object.isFrozen(script_observation.confirmed.matches))&&
  (!candidate_observation||candidate_observation.candidate_scan.candidates.every(c=>Object.isFrozen(c.status)));
await writeFile(process.argv[3],JSON.stringify({
  tip:snapshot.tip,pool,immutable,script_observation,candidate_observation,requests,
},null,2)+'\n');
