import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {mineFundingObservation,fundingElectrumSource} from './funding-observation.mjs';
import {htlcObservedSpend} from './htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function matureRefund(f,leg,{mature=true,include=true}={}){
  if(include)mineFundingObservation(f,leg);
  const lock=Number(f.context.accept.payload.settlement[leg].refund_locktime);
  for(let i=0;i<6;i++)mineFundingObservation(f,leg,{funding:false,timestamp:lock+(mature?1:0)});
  f.now=String(lock+2);
}
export function refundRequest(f,leg,{fee_sat='1000'}={}){
  const request={leg,branch:'refund',funding_txid:f.candidates[leg].final.txid,funding_vout:'0',fee_sat,local_fee_cap:'1000',local_min_net_amount:'90000'};
  const built=JSON.parse(wasm.build_swap_spend(JSON.stringify(f.context),JSON.stringify(request)));
  const scalar=n=>{const b=Buffer.alloc(32);b[31]=n;return b;};
  const n=Array.from({length:40},(_,i)=>i+1).find(n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex')===built.signing_pubkey);
  const signature=Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
  return {request:{fee_sat,local_fee_cap:'1000',local_min_net_amount:'90000',signature_hex:signature},expected:htlcObservedSpend(wasm,f,leg,'refund',{fee_sat})};
}
export function refundReview(f,leg,request,options={}){
  const {built,final,...frozen}=f.candidates[leg],source=fundingElectrumSource(wasm,f,leg,options);
  return wasm.BrowserRefundReview.from_electrum(JSON.stringify(f.context),JSON.stringify(frozen),f.actor(leg),
    f.context.now_utc,JSON.stringify(request),JSON.stringify(source),f.now);
}
