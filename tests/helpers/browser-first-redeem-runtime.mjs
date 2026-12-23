import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment} from './browser-funding-runtime.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {mineFundingObservation} from './funding-observation.mjs';
import {firstRevealInputs} from './first-reveal.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
export function setup(side='SELL',role='maker',nowUtc,fixture){
 const e=environment(side,role,'first',nowUtc,fixture),w=e.watcher();
 const policy={first_fee:fees,second_fee:fees,first_node_version:null,second_node_version:null,require_full_rbf:false};
 let granted=false,mode='accepted',uploads=0;
 e.onRead(async(q,name)=>{
  if(mode==='revision-after-attempt'&&q.op==='tip'&&e.saved().private_material.first_redeem_attempt_1&&uploads===0){
   mode='accepted';const c=await e.writer.read();await e.writer.commit(c.revision,c.snapshot);
  }
  if(mode==='second-tip-after-attempt'&&name==='second'&&q.op==='electrum_outpoint'&&e.saved().private_material.first_redeem_attempt_1){
   mode='accepted';mineFundingObservation(e.f,'second',{funding:false});
  }
  if(q.op==='electrum_redeem_broadcast'){
   if(mode==='first-tip-during-broadcast')mineFundingObservation(e.f,'first',{funding:false});
   assert.equal(granted,true,'fresh grant must precede private raw upload');
   assert(e.saved().private_material.first_redeem_attempt_1,'durable attempt must precede upload');
   uploads++;
  }
 });
 e.onQuery((q,name)=>{
  const queued=e.saved().private_material.queued_first_redeem;
  if(q.op==='electrum_redeem_broadcast'){
   assert.equal(name,'second');assert.equal(q.raw,queued.record.signed_tx_hex);
   assert.equal(q.txid,queued.record.txid);assert.equal(q.wtxid,queued.record.wtxid);
   e.broadcasts.push(q);
   if(mode==='rejected')throw Error('Electrum submission failed');
   return {version:'experimental-1',network:'regtest',profile:e.f.context.accept.payload.settlement[name].chain_profile,
    result:{state:mode==='unknown'?'unknown':'accepted',txid:queued.record.txid}};
  }
  if(q.op==='electrum_outpoint'&&mode==='unavailable'&&name==='second'){
   const response=recoveryIndex(wasm,e.f.legs[name],e.f.now,[],q);response.result.available=false;return response;
  }
  if(q.op==='electrum_fee'&&mode==='fee-spike-after-attempt'&&e.saved().private_material.first_redeem_attempt_1){
   const response=recoveryIndex(wasm,e.f.legs[name],e.f.now,[],q);
   response.result.estimate={blocks:q.blocks,sat_per_kvb:'1000000'};return response;
  }
 });
 return {e,w,policy,mode:v=>mode=v,uploads:()=>uploads,
  async stage(){await e.stage(w);mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'second');const c=await e.writer.read();c.snapshot.private_material.local_secret={secret_hash:e.f.context.accept.payload.settlement.secret_hash,secret_hex:'07'.repeat(32)};await e.writer.commit(c.revision,c.snapshot);},
  async queue(){const input=firstRevealInputs(e.f);return w.queueFirstRedeem(JSON.stringify(input.risk),JSON.stringify(input.spend),policy,p=>input.sign(p),()=>true);},
  async dispatch(approve=()=>true){return w.dispatchFirstRedeem(JSON.stringify(firstRevealInputs(e.f).risk),policy,async request=>{assert.equal(request.operation,'BROADCAST_REDEEM');assert(Object.isFrozen(request));assert.equal('raw_hex' in request,false);const answer=await approve(request);granted=answer===true;return answer;});}
 };
}
