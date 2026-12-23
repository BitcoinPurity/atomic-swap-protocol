import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {setup as feeSetup} from '../helpers/browser-funding-fees.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.getRecoveryCandidateCatalogue,'function'));
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
function stateDigest(value){const tag=createHash('sha256').update('Purity/LocalRecoveryState/v1').digest();return createHash('sha256').update(tag).update(tag).update(JSON.stringify(canonical(value))).digest('hex');}
async function initial(side='SELL',party='maker',leg='first'){
 const e=environment(side,party,leg),watcher=e.watcher(),stop=new AbortController();await watcher.run(async()=>{await e.stage(watcher);stop.abort();},stop.signal);e.calls.length=0;return e;
}
test('every role and asset derives the original funding from exact frozen history without changing or querying anything',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await initial(side,party,leg),before=await e.writer.read(),watcher=e.watcher(),catalogue=await watcher.getRecoveryCandidateCatalogue();
  assert.equal(catalogue.format,'purity-browser-recovery-catalogue-v1');assert.equal(catalogue.trade_id,before.snapshot.trade_id);assert.equal(catalogue.role,before.snapshot.state.role);assert.equal(catalogue.journal_revision,before.revision);assert.equal(catalogue.writer_epoch,'1');assert.equal(catalogue.state_digest,stateDigest(before.snapshot));
  assert.deepEqual(catalogue[leg].candidates,[{action_id:'funding:'+e.f.candidates[leg].final.txid,kind:'BROADCAST_FUNDING',txid:e.f.candidates[leg].final.txid,raw_hex:e.f.candidates[leg].final.signed_tx_hex}]);assert.deepEqual(catalogue[leg==='first'?'second':'first'].candidates,[]);
  assert(catalogue[leg].chain_profile===e.f.context.accept.payload.settlement[leg].chain_profile);assert.equal(catalogue[leg].start_height,'1');assert(Object.isFrozen(catalogue)&&Object.isFrozen(catalogue[leg].candidates)&&Object.isFrozen(catalogue[leg].candidates[0]));
  for(const name of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(catalogue[name],false);
  assert.deepEqual(await e.writer.read(),before);assert.deepEqual(e.calls,[]);await assert.rejects(watcher.getRecoveryCandidateCatalogue());
 }
});
test('all fee generations and original funding remain observable after cancellation, not only the latest candidate',async()=>{
 const f=await feeSetup(),s=structuredClone(f.original),first=(await f.run()).candidate;s.private_material.funding_fee_candidates=[first];f.e.replace(s);
 const second=(await (await import('../../web/dist/funding-fees.js')).prepareFundingFee(s,'8','1',wasm,f.options,async()=>{})).candidate;s.private_material.funding_fee_candidates.push(second);
 f.dropParent();
 const cancelled=(await (await import('../../web/dist/funding-fees.js')).prepareFundingFee(s,'9','1',wasm,{...f.options,kind:'CANCEL',local_abort:true},async()=>{})).candidate;s.private_material.funding_fee_candidates.push(cancelled);
 s.private_material.funding_fee_termination={format:'purity-browser-funding-fee-termination-v1',candidate_context:cancelled.context,reason:'LOCAL_ABORT',terminated_at_utc:cancelled.review.reviewed_at_utc};
 s.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'9',source_epoch:'1',state_digest:stateDigest(s)};const c=wasm.BrowserSwapState.recover(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(s.runtime.control));try{s.runtime.control=JSON.parse(c.snapshot());s.state=s.runtime.control.state;}finally{c.free();}s.runtime.watch.paused=true;f.e.replace(s);
 const writer={...f.e.writer,read:async()=>({revision:'10',snapshot:structuredClone(s)})},w=new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,f.e.readers,{clock:()=>f.e.f.now});f.calls.length=0;const result=await w.getRecoveryCandidateCatalogue();
 assert.deepEqual(result.first.candidates.map(c=>c.kind),['BROADCAST_FUNDING','BROADCAST_CPFP','BROADCAST_CPFP','BROADCAST_CANCEL']);assert.deepEqual(result.first.candidates.slice(1).map(c=>c.txid),[first,second,cancelled].map(c=>c.record.txid));assert.deepEqual(f.calls,[]);
});
test('forged signatures, unknown money histories and unbound outbox money actions fail before any reader query',async()=>{
 for(const mutate of [s=>s.private_material.frozen_funding.signed_tx_hex='00',s=>s.private_material.queued_cancel={txid:'00'.repeat(32)},s=>s.private_material.funding_cancel_requested=true,s=>s.runtime.queued_cancel={},s=>s.private_material.emergency_refund_attempts=[{}],s=>s.private_material.participant_redeem_deliveries=[{}],s=>s.private_material.funding_fee_attempts=[{}],s=>s.outbox.push({action_id:'cpfp:'+'00'.repeat(32),kind:'BROADCAST_CPFP',payload:{type:'BROADCAST_CPFP',txid:'00'.repeat(32),raw_hex:'00'},acknowledged:false}),s=>s.runtime.local_ready_json=s.runtime.peer_ready_json]){
  const e=await initial(),s=e.saved();mutate(s);e.replace(s);await assert.rejects(e.watcher().getRecoveryCandidateCatalogue());assert.deepEqual(e.calls,[]);
 }
});
test('changed revision or writer fence never returns a stale authenticated catalogue',async()=>{
 const e=await initial(),before=await e.writer.read();let reads=0;const writer={...e.writer,read:async()=>({...structuredClone(before),revision:String(BigInt(before.revision)+BigInt(reads++))})};
 const watcher=new BrowserSwapWatcher(writer,e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now});await assert.rejects(watcher.getRecoveryCandidateCatalogue());assert.deepEqual(e.calls,[]);
 const fenced={...e.writer,read:async()=>{fenced.epoch='2';return structuredClone(before);}};await assert.rejects(new BrowserSwapWatcher(fenced,e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now}).getRecoveryCandidateCatalogue());
 const stop=new AbortController();stop.abort();await assert.rejects(e.watcher().getRecoveryCandidateCatalogue(stop.signal));assert.deepEqual(e.calls,[]);
});
test('participant public-secret redemption is authenticated and assigned to the opposite first chain without publishing its witness',async()=>{
 const {environment:participantEnvironment,fees}=await import('../helpers/participant-reader.mjs'),api=await import('../../web/dist/participant-redeem.js');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const e=await initial(side,party,'second'),p=participantEnvironment(side,party),s=e.saved();
  s.private_material.observed_mempool_preimage=p.x.knowledge;s.runtime.public_mempool_preimage_observed=true;
  s.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'7',source_epoch:'1',state_digest:stateDigest(s)};
  const native=wasm.BrowserSwapState.recover(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(s.runtime.control));try{s.runtime.control=JSON.parse(native.snapshot());s.state=s.runtime.control.state;}finally{native.free();}
  const prepared=await api.prepareParticipantRedeem(s,'20','1',wasm,{backend:p.backend,parameters_json:JSON.stringify(p.x.parameters),creation_height:'102',fee_policy:fees,clock:()=>p.x.f.now,approve:()=>true,signer:r=>p.x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})},async()=>{});
  s.private_material.participant_redeems=[prepared.candidate];let revision='21';const writer={...e.writer,read:async()=>({revision,snapshot:structuredClone(s)})},watcher=new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now});const calls=e.calls.length,r=await watcher.getRecoveryCandidateCatalogue();
  assert.deepEqual(r.second.candidates.map(c=>c.kind),['BROADCAST_FUNDING']);assert.deepEqual(r.first.candidates.map(c=>c.kind),['BROADCAST_SECOND_REDEEM']);assert.equal(r.first.candidates[0].raw_hex,prepared.candidate.record.signed_tx_hex);assert.equal(e.calls.length,calls);assert.equal(r.secret_exposure_authorized,false);
  if(side==='SELL'&&party==='maker'){
   const options={backend:p.backend,parameters_json:JSON.stringify(p.x.parameters),creation_height:'102',fee_policy:fees,clock:()=>p.x.f.now,approve:()=>true,signer:r=>p.x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})};
   const repeated=await api.prepareParticipantRedeem(s,revision,'1',wasm,options,async()=>{});s.private_material.participant_redeems.push(repeated.candidate);revision='22';
   assert.equal(repeated.candidate.record.signed_tx_hex,prepared.candidate.record.signed_tx_hex);const duplicate=await new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now}).getRecoveryCandidateCatalogue();assert.equal(duplicate.first.candidates.length,1);
   const alternate=await api.prepareParticipantRedeem(s,revision,'1',wasm,{...options,signer:r=>{for(let n=1;n<=40;n++){const key=new Uint8Array(32);key[31]=n;if(Buffer.from(secp256k1.getPublicKey(key,true)).toString('hex')===r.signing_pubkey)return Buffer.from(secp256k1.sign(Buffer.from(r.sighash,'hex'),key,{prehash:false,format:'der',extraEntropy:new Uint8Array(32).fill(29)})).toString('hex')+'01';}throw Error('fixture key not found');}},async()=>{});
   assert.equal(alternate.candidate.record.txid,prepared.candidate.record.txid);assert.notEqual(alternate.candidate.record.signed_tx_hex,prepared.candidate.record.signed_tx_hex);s.private_material.participant_redeems.push(alternate.candidate);revision='23';
   await assert.rejects(new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now}).getRecoveryCandidateCatalogue(),/ambiguous catalogue candidate/);assert.equal(e.calls.length,calls);
  }
 }
});
