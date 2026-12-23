import {recoveryIndexFixture} from './recovery-index.mjs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {environment} from './browser-funding-runtime.mjs';
import {mineFundingObservation} from './funding-observation.mjs';
import {firstRevealInputs} from './first-reveal.mjs';
export const recoveryWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export const sortedRecovery=v=>Array.isArray(v)?v.map(sortedRecovery):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortedRecovery(v[k])])):v;
export function recoveryDigest(tag,v){const t=createHash('sha256').update(tag).digest();return createHash('sha256').update(t).update(t).update(JSON.stringify(sortedRecovery(v))).digest('hex');}
export async function recoveryApprovalEnvironment(side='SELL',party='maker',leg='first'){
 const e=environment(side,party,leg),w=e.watcher(),stop=new AbortController();await w.run(async()=>{await e.stage(w);stop.abort();},stop.signal);
 const source=(await e.writer.read()),peer=leg==='first'?'second':'first',notice=firstRevealInputs(e.f).risk[peer+'_notice'];
 if(leg==='first')mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'second');
 const indexed=recoveryIndexFixture(recoveryWasm,e);
 const isolated=structuredClone(source.snapshot);isolated.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:source.revision,source_epoch:e.writer.epoch,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',source.snapshot)};isolated.state.recovery_only=true;await e.writer.commit(source.revision,isolated);e.calls.length=0;
 return {...e,...indexed,source:source.snapshot,notice,options:{first_backend:e.readers.first,second_backend:e.readers.second,peer_notice_json:JSON.stringify(notice),clock:()=>e.f.now}};
}
