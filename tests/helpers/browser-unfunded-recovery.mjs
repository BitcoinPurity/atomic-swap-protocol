import {recoveryIndexFixture} from './recovery-index.mjs';
import {environment} from './browser-funding-runtime.mjs';
import {recoveryWasm as wasm,recoveryDigest} from './browser-recovery-approval.mjs';
export async function unfundedEnvironment(side='SELL',party='maker',role='Initiator',ready=false){
 const e=environment(side,party,'first');
 if(role==='Participant'){
  const context=e.saved().private_material.signed_context_json,actor=e.f.actor('second'),c=new wasm.BrowserSwapState(context,actor),s=e.saved();
  s.state=JSON.parse(c.snapshot()).state;s.private_material.local_author_pubkey=actor;e.replace(s);c.free();
 }
 if(ready){const stop=new AbortController(),s=e.saved(),w=new (await import('../../web/dist/watcher.js')).BrowserSwapWatcher(e.writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now});
  await w.run(async()=>{const pair=e.f.candidates.first.funding,actor=s.private_material.local_author_pubkey;await w.queueLocalReady(JSON.stringify([pair.initiator_ready,pair.participant_ready].find(x=>x.author_pubkey===actor)));await w.recordPeerReady(JSON.stringify([pair.initiator_ready,pair.participant_ready].find(x=>x.author_pubkey!==actor)));stop.abort();},stop.signal);
 }
 const source=await e.writer.read(),s=structuredClone(source.snapshot);s.state.recovery_only=true;s.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:source.revision,source_epoch:e.writer.epoch,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',source.snapshot)};await e.writer.commit(source.revision,s);
 const indexed=recoveryIndexFixture(wasm,e);
 e.calls.length=0;
 return {...e,...indexed,source,options:{scope:'locally-unfunded',first_backend:e.readers.first,second_backend:e.readers.second,clock:()=>e.f.now}};
}
