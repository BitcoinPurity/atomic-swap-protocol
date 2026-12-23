import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setup} from './browser-funding-fees.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),api=await import('../../web/dist/funding-fees.js');
export async function fundingFeeState(kind='CPFP',side='SELL',party='maker',leg='first'){
 const f=await setup(kind,side,party,leg),{candidate}=await f.run(),snapshot=structuredClone(f.original);snapshot.private_material.funding_fee_candidates=[candidate];
 if(kind==='CANCEL'){
  snapshot.private_material.funding_fee_termination={format:'purity-browser-funding-fee-termination-v1',candidate_context:candidate.context,reason:candidate.review.termination,terminated_at_utc:candidate.review.reviewed_at_utc};
  const control=wasm.BrowserSwapState.recover(snapshot.private_material.signed_context_json,snapshot.private_material.local_author_pubkey,JSON.stringify(snapshot.runtime.control));try{snapshot.runtime.control=JSON.parse(control.snapshot());snapshot.state=snapshot.runtime.control.state;}finally{control.free();}
  snapshot.runtime.watch.paused=true;
 }
 let revision='8',failSave=false,mode='accepted',approved=0;
 const fixtureReader=leg==='first'?f.options.first_backend:f.options.second_backend;
 // Model one historical acknowledgement to construct a valid v1 archive.
 fixtureReader.dispatchFundingFee=async(_snapshot,_ctx,_request,_actor,_at,record,_signatures,_policy,_expiry,beforeUpload,revalidate,check)=>{
  check();
  assert.equal(JSON.parse(record).signed_tx_hex,candidate.record.signed_tx_hex);
  await revalidate();
  await beforeUpload();
  assert(snapshot.private_material.funding_fee_attempts?.length>=1,'attempt must be durable before a fixture receipt');
  if(mode==='lost')throw Error('fixture receipt lost after the attempt was saved');
  return {state:mode,txid:candidate.record.txid,...(mode==='rejected'?{code:-26}:{})};
 };
 const options={first_backend:f.options.first_backend,second_backend:f.options.second_backend,candidate_context:candidate.context,fee_policy:f.options.fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',clock:()=>f.e.f.now,approve:r=>{approved++;assert.equal(r.operation,'BROADCAST_FUNDING_FEE');assert(Object.isFrozen(r.review));return true;}};
 const save=async(field,value,gate,revalidate)=>{gate();await revalidate();if(failSave)throw Error('storage failed');snapshot.private_material[field]=[...(snapshot.private_material[field]??[]),structuredClone(value)];revision=String(BigInt(revision)+1n);};
 return {f,snapshot,candidate,options,approved:()=>approved,fail:()=>failSave=true,mode:m=>mode=m,
  revision:()=>revision,epoch:'1',run:o=>api.dispatchFundingFee(snapshot,revision,'1',wasm,{...options,...o},async()=>{},save)};
}
