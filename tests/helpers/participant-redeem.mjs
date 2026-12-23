import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {fundingReviewFixture} from './funding-review.mjs';
import {fundingOutpointArguments,mineFundingObservation,observeIndexedFunding} from './funding-observation.mjs';
import {htlcObservedSpend} from './htlc-observation.mjs';
import {electrumEvidence,hash} from './browser-chain.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export const participantParameters={policy:{min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false},clock_uncertainty:'2',allow_refund_race:false,fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
export function participantFixture(side='SELL',role='maker',kind='mempool',spendOptions={}){
 return publicRedeemFixture(side,role,kind,spendOptions,false);
}
export function initiatorFixture(side='SELL',role='maker',kind='mempool',spendOptions={}){
 return publicRedeemFixture(side,role,kind,spendOptions,true);
}
function publicRedeemFixture(side,role,kind,spendOptions,isInitiator){
 const own=isInitiator?'first':'second',target=isInitiator?'second':'first';
 const f=fundingReviewFixture(side,role);mineFundingObservation(f,'first');mineFundingObservation(f,'second');
 const {built,final,...request}=f.candidates[own],context=JSON.stringify(f.context),raw=JSON.stringify(request),actor=f.actor(own),at=f.context.now_utc;
 const spend=htlcObservedSpend(wasm,f,own,'redeem',{sequence:0xfffffffc,...spendOptions}),tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(f.legs[own].profile),JSON.stringify(electrumEvidence(f.legs[own].headers,f.now,[])),f.now,'30'));
 let knowledge;
 if(kind==='mempool'){
  const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),at));
  const hint={source:'core_outpoint_hint',txid:final.txid,vout:'0',tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:f.legs[own].profile.chain==='bitcoin'?'310100':'290400',mempool_sequence:'1',rbf:'always',chain_utxo:{amount_sat:f.context.accept.payload.settlement[own].amount,script_pubkey:agreement[own].script_pubkey,confirmations:'1',coinbase:false},mempool_utxo:null,spend:{txid:spend.txid,wtxid:hash(spend.raw),raw_hex:spend.raw},funds_authorized:false,broadcast_authorized:false};
  knowledge=JSON.parse(wasm.observe_browser_mempool_preimage(context,raw,actor,at,JSON.stringify(hint),f.now));
 }else{
  mineFundingObservation(f,own,{funding:false,spend});
  knowledge=observeIndexedFunding(wasm,f,own,undefined,{context,request:raw,actor,frozenAt:at}).spend;
 }
 const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),at));
 const notice=isInitiator?signRiskEvent(f.candidates.second.first_notice,b=>{b.author_pubkey=f.actor('second');b.nonce='09'.repeat(32);b.payload.leg='second';b.payload.txid=f.candidates.second.final.txid;b.payload.amount=f.context.accept.payload.settlement.second.amount;b.payload.script_hash=agreement.second.script_pubkey.slice(4);},role==='maker'?2:1):f.candidates.second.first_notice;
 return {f,context,raw,actor,at,knowledge,notice,parameters:structuredClone(participantParameters),scan:({complete=true,leg=target}={})=>{
  const args=fundingOutpointArguments(wasm,f,leg);
  if(!complete){const request=JSON.parse(args[4]);delete request.outpoint.funding;args[4]=JSON.stringify(request);}
  return wasm.BrowserOutpointScan.from_electrum_unspent(...args);
 },sign:plan=>{
  for(let n=1;n<=40;n++){const k=Buffer.alloc(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===plan.template.signing_pubkey)return JSON.parse(wasm.sign_swap_spend(context,plan.spend_request_json,plan.template.unsigned_tx_hex,k.toString('hex'))).signature_hex;}
  throw Error('public fixture signing key unavailable');
 }};
}
