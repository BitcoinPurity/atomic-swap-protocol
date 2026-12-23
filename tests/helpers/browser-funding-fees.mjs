import {electrumEvidence} from './browser-chain.mjs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {environment} from './browser-funding-runtime.mjs';
import {readerConfig} from './isolation-reader.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {prepareFundingFee} from '../../web/dist/funding-fees.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const feePolicy={target_blocks:'6',min_sat_per_kvb:'10000',max_sat_per_kvb:'100000',require_estimate:false};
export async function setup(kind='CPFP',side='SELL',initiator='maker',leg='first',{fixture,frozen_at_utc}={}){
 const e=environment(side,initiator,leg,undefined,fixture),w=e.watcher(),stop=new AbortController();let readyIssued=false;
 await w.run(async()=>{
  if(frozen_at_utc!==undefined&&!readyIssued){const funding=e.f.candidates[leg].funding,pair=[funding.initiator_ready,funding.participant_ready],actor=e.f.actor(leg);await w.queueLocalReady(JSON.stringify(pair.find(p=>p.author_pubkey===actor)));await w.recordPeerReady(JSON.stringify(pair.find(p=>p.author_pubkey!==actor)));readyIssued=true;e.f.now=frozen_at_utc;return;}
  await e.stage(w,frozen_at_utc===undefined);stop.abort();
 },stop.signal);
 const original=e.saved(),parent=e.f.candidates[leg].final,inputs=e.f.candidates[leg].funding.inputs;
 let estimate=null,parentPending=true,signed=0,approved=0;const calls=[];
 const base=()=>{const b=e.f.legs[leg],tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,e.f.now,[])),e.f.now,'30'));
  return {tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:b.profile.chain==='bitcoin'?'310100':'290400',mempool_sequence:'7',rbf:'always',funds_authorized:false,broadcast_authorized:false};};
 const legacyQuery=q=>{
  let result;
  if(q.op==='fee_policy')result={source:'core_fee_policy_hint',requested_blocks:q.blocks,...Object.fromEntries(Object.entries(base()).filter(([k])=>k.startsWith('tip_'))),mempool_min_sat_per_kvb:feePolicy.min_sat_per_kvb,relay_min_sat_per_kvb:'1000',estimate:null,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
  if(q.op==='mempool_snapshot')result={source:'core_mempool_snapshot_hint',...base(),txids:[parent.txid],secret_exposure_authorized:false};
  if(q.op==='mempool_ancestors')result={source:'core_mempool_ancestors_hint',txid:parent.txid,...base(),base_fee_sat:'1000',base_vsize:parent.vsize,ancestor_fee_sat:'1000',ancestor_vsize:parent.vsize,ancestor_count:'1'};
  if(q.op==='mempool_package')result={source:'core_mempool_package_hint',txid:parent.txid,...base(),base_fee_sat:'1000',package_fee_sat:'1000',package_count:'1'};
  if(q.op==='outpoint_status'){
   const input=inputs.find(i=>i.txid===q.txid&&i.vout===q.vout);
   if(input){const output={amount_sat:input.amount,script_pubkey:input.script_pubkey,confirmations:'101',coinbase:true};result={source:'core_outpoint_hint',txid:q.txid,vout:q.vout,...base(),chain_utxo:output,mempool_utxo:null,spend:{txid:parent.txid,wtxid:parent.wtxid,raw_hex:parent.signed_tx_hex}};}
   else if(q.txid===parent.txid&&q.vout==='1')result={source:'core_outpoint_hint',txid:q.txid,vout:q.vout,...base(),chain_utxo:null,mempool_utxo:{amount_sat:parent.change_amount,script_pubkey:e.f.candidates[leg].funding.change_script,confirmations:'0',coinbase:false},spend:null};
  }
  if(result)return {version:'experimental-1',profile:e.f.context.accept.payload.settlement[leg].chain_profile,network:'regtest',result};
 };
 const query=(q,name)=>{
  calls.push(q);
  const pending=kind==='CPFP'&&parentPending&&name===leg?[{txid:parent.txid,wtxid:parent.wtxid,tx_hex:parent.signed_tx_hex}]:[];
  const result=recoveryIndex(wasm,e.f.legs[name],e.f.now,pending,q);
  if(q.op==='electrum_fee'&&estimate!==null)result.result.estimate={blocks:q.blocks,sat_per_kvb:estimate};
  return result;
 };
 const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(e.f.legs[name]),wasm,
  async(_url,options)=>Response.json(query(JSON.parse(options.body),name)),()=>e.f.now)]));
 const key=new Uint8Array(32);key[31]=e.f.legs[leg].profile.chain==='bitcoin'?10:13;
 const options={first_backend:readers.first,second_backend:readers.second,kind,fee_policy:feePolicy,fee_cap:'10000',min_fee_increment_sat:'1000',min_net_amount:'546',return_script:inputs[0].script_pubkey,local_abort:kind==='CANCEL',max_quote_age_seconds:'30',input_locators:inputs.map((i,n)=>({root_height:String(n+1),root_vout:'0',outpoint_txid:i.txid,outpoint_vout:i.vout,steps:[]})),clock:()=>e.f.now,
  approve:async r=>{approved++;assert(Object.isFrozen(r.review));assert.equal(r.operation,'STAGE_FUNDING_FEE');return true;},
  signer:async r=>{signed++;assert(Object.isFrozen(r));assert(!Object.hasOwn(r,'secret_hex'));return r.template.sign_requests.map(s=>({pubkey:s.pubkey,signature_hex:Buffer.from(secp256k1.sign(Buffer.from(s.sighash_hex,'hex'),key,{prehash:false,format:'der'})).toString('hex')+'01'}));}};
 return {e,original,options,calls,query,legacyQuery,signed:()=>signed,approved:()=>approved,rate:r=>estimate=r,dropParent:()=>parentPending=false,
  run:o=>prepareFundingFee(original,'7','1',wasm,{...options,...o},async()=>{}),
 };
}
