import {recoveryApprovalEnvironment,recoveryWasm as wasm} from './browser-recovery-approval.mjs';
import {prepareEmergencyRefund,dispatchEmergencyRefund} from '../../web/dist/emergency-refund.js';
import {matureRefund,refundRequest,refundReview} from './refund-review.mjs';
import {recoveryProof} from './recovery-keys.mjs';
import {prepareBrowserRecoveryApproval} from '../../web/dist/recovery-approval.js';
import {recoveryIndex} from './recovery-index.mjs';
export const managedFees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
export async function managedEnvironment(side='SELL',party='maker',leg='first'){
 const e=await recoveryApprovalEnvironment(side,party,leg);matureRefund(e.f,leg,{include:false});
 const saved=await e.writer.read();let revision=BigInt(saved.revision),current=structuredClone(saved.snapshot),prior=null,latest=null,mode='free';
 const wire=[];const writer={epoch:'1',check:()=>{},read:async()=>({revision:String(revision),snapshot:structuredClone(current)}),commit:async(expected,s)=>{if(expected!==String(revision))throw Error('fixture revision');current=structuredClone(s);return String(++revision);}};
 const reply=(q,name)=>{
  if(q.op==='electrum_refund_broadcast'){
   if(q.txid!==latest.txid||q.raw!==latest.signed_tx_hex)throw Error('wrong refund candidate');
   wire.push({q,snapshot:structuredClone(current)});
   return {version:'experimental-1',profile:e.f.context.accept.payload.settlement[name].chain_profile,network:'regtest',result:{state:'unknown',txid:latest.txid}};
  }
  return recoveryIndex(wasm,e.f.legs[name],e.f.now,mode==='conflict'&&name===leg?[{txid:prior.txid,wtxid:prior.wtxid,tx_hex:prior.signed_tx_hex}]:[],q);
 };
 e.onQuery(reply);
 const signer=request=>{const p=JSON.parse(request.spend_request_json),built=JSON.parse(wasm.build_swap_spend(request.context_json,request.spend_request_json)),signed=refundRequest(e.f,leg,{fee_sat:p.fee_sat});for(const field of ['unsigned_tx_hex','signing_pubkey','sighash','secret_hash'])if(request[field]!==built[field])throw Error('fixture signer mismatch');const r=refundReview(e.f,leg,signed.request);try{latest=JSON.parse(r.finish(e.f.now));}finally{r.free();}return signed.request.signature_hex;};
 const stageOptions=(fee='500')=>({backend:e.readers[leg],parameters_json:JSON.stringify({fee_sat:fee,local_fee_cap:'1000',local_min_net_amount:'90000'}),clock:()=>e.f.now,approve:()=>true,signer});
 const stage=async(replacing=false)=>{
  const options=replacing?{...stageOptions('1000'),min_fee_increment_sat:'100',fee_policy:managedFees}:stageOptions(),s=await writer.read(),p=await prepareEmergencyRefund(s.snapshot,s.revision,writer.epoch,wasm,options,async()=>{},replacing);
  const next=s.snapshot;next.private_material.emergency_refunds=[...(next.private_material.emergency_refunds??[]),p.candidate];await writer.commit(s.revision,next);latest=p.candidate.body.record;return p.candidate;
 };
 const mempool=()=>{prior=latest;mode='conflict';};
 const free=()=>{mode='free';};
 const approveRecovery=async()=>{
  e.onQuery(e.chainQuery);
  try{return await prepareBrowserRecoveryApproval(writer,wasm,{...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true});}
  finally{e.onQuery(reply);}
 };
 return {...e,writer,reply,wire,signer,stageOptions,stage,mempool,free,approveRecovery,snapshot:()=>structuredClone(current),replace:s=>current=structuredClone(s),latest:()=>latest,setLatest:r=>latest=r,dispatch:async(options={})=>{const s=await writer.read();return dispatchEmergencyRefund(s.snapshot,s.revision,writer.epoch,wasm,{backend:e.readers[leg],fee_policy:managedFees,max_fee_sat:'1000',clock:()=>e.f.now,approve:()=>true,...options},async()=>{},async(field,value,gate,revalidate)=>{gate();await revalidate();const now=await writer.read();now.snapshot.private_material[field]=[...(now.snapshot.private_material[field]??[]),value];await writer.commit(now.revision,now.snapshot);});}};
}
