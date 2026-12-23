import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {initiatorFixture,participantFixture} from './participant-redeem.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {readerConfig} from './isolation-reader.mjs';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
function environment(side='SELL',role='maker',kind='mempool',isInitiator=true,verifier=wasm){
 const x=(isInitiator?initiatorFixture:participantFixture)(side,role,kind),calls=[];let hook=()=>{},mode='available',record;const target=isInitiator?'second':'first',b=x.f.legs[target];
 const fetcher=async(_url,o)=>{
  const q=JSON.parse(o.body);calls.push(q);await hook(q);
  if(q.op==='electrum_redeem_broadcast'){
   assert(record);
   assert.deepEqual([q.raw,q.txid,q.wtxid,q.fee_sat],[record.signed_tx_hex,record.txid,record.wtxid,record.fee_sat]);
   if(mode==='rejected')return new Response(null,{status:502});
   return Response.json({version:'experimental-1',network:'regtest',profile:readerConfig(b).expected_profile_id,
     result:{state:mode==='unknown'?'unknown':'accepted',txid:record.txid}});
  }
  const response=recoveryIndex(wasm,b,x.f.now,[],q);
  assert(response,'unexpected redemption query '+q.op);
  if(q.op==='electrum_outpoint'){
   if(mode==='missing'||mode==='unavailable')response.result.available=false;
   if(mode==='wrong-witness')response.result.funding.wtxid='ff'.repeat(32);
  }
  if(q.op==='electrum_fee')response.result.estimate={blocks:q.blocks,sat_per_kvb:mode==='fee-spike'?'1000000':'1000'};
  return Response.json(response);
 };
 const backend=new BrowserChainBackend(readerConfig(b),verifier,fetcher,()=>x.f.now);
 return {x,backend,calls,fetcher,setRecord:r=>record=r,mode:v=>mode=v,onRead:f=>hook=f,async prepare(consume,signal){const snapshot=await backend.getVerifiedSnapshot(signal);return isInitiator?backend.withCheckedInitiatorRedeem(snapshot,x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(x.parameters),'102',fees,consume,signal):backend.withCheckedParticipantRedeem(snapshot,x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.parameters),'102',fees,consume,signal);}};
}

export {environment,fees,wasm};
