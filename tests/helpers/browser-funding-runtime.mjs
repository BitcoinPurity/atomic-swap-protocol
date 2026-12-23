import {electrumEvidence} from './browser-chain.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {fundingReviewFixture,appendFundingModel} from './funding-review.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {branchEnvelope,readerConfig} from './isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};

export function projectLegacyFundingEvidence(snapshot){
  const records=snapshot.private_material;
  for(const input of records.frozen_funding.review.inputs)input.source='browser_header_proof';
  const checks=[records.queued_funding,...Object.entries(records).filter(([key])=>key.startsWith('funding_attempt_')).map(([,value])=>value)];
  for(const {assessment} of checks){
    for(const input of assessment.review.inputs)input.source='browser_header_proof';
    assessment.node_hint.source='core_policy_hint';
    assessment.node_hint.mempool_acceptance='allowed';
  }
  for(const leg of Object.values(snapshot.runtime.watch.legs)){
    if(leg.last)leg.last=JSON.parse(canonicalize({...leg.last,source:'browser_header_proof'}));
  }
  if(snapshot.runtime.funding_observation)snapshot.runtime.funding_observation.source='browser_header_proof';
  for(const [key,value] of Object.entries(records)){
    if(key.startsWith('funding_confirmation_'))value.observation.source='browser_header_proof';
    if(/^funding_spend_[1-9]/.test(key))value.funding_observation.source='browser_header_proof';
  }
  return snapshot;
}

export function environment(side='SELL',initiator='maker',leg='first',nowUtc,fixture){
  const f=fixture??fundingReviewFixture(side,initiator,1,nowUtc);if(leg==='second')appendFundingModel(f);const actor=f.actor(leg),context=JSON.stringify(f.context),control=new wasm.BrowserSwapState(context,actor),meta=JSON.parse(control.snapshot());control.free();
  let saved={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:context,local_author_pubkey:actor},runtime:{},outbox:[]},revision=0,readHook=()=>{},queryHook=()=>undefined,fail=()=>false,legacySource=false;
  const calls=[],broadcasts=[],writer={epoch:'1',check:()=>{},read:async()=>({revision:String(revision),snapshot:structuredClone(saved)}),commit:async(expected,next)=>{assert.equal(expected,String(revision));if(fail(next))throw Error('storage revoked');saved=structuredClone(next);return String(++revision);}};
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(f.legs[name]),wasm,async(_url,options)=>{
    const q=JSON.parse(options.body);calls.push({name,q});await readHook(q,name);let envelope=await queryHook(q,name);
    if(envelope===undefined){
      if(q.op==='electrum_funding_broadcast'){
        broadcasts.push(q);
        envelope={version:'experimental-1',profile:f.context.accept.payload.settlement[name].chain_profile,network:'regtest',
          result:{state:'unknown',txid:f.candidates[leg].final.txid}};
      }else if(!legacySource&&(q.op==='tip'||q.op.startsWith('electrum_'))){
        envelope=recoveryIndex(wasm,f.legs[name],f.now,[],q);
      }else if(q.op==='funding_preflight'){
        const tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(f.legs[name].profile),JSON.stringify(electrumEvidence(f.legs[name].headers,f.now,[])),f.now,'30')),v=f.candidates[leg].final;
        envelope={version:'experimental-1',profile:tip.profile,network:'regtest',result:{source:'core_policy_hint',txid:v.txid,wtxid:v.wtxid,vsize:String(v.vsize),fee_sat:'1000',tip_hash:tip.tip_hash,tip_height:tip.height,tip_chainwork:tip.chainwork,requested_blocks:'6',estimate:null,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false}};
      }else if(q.op==='broadcast'){
        broadcasts.push(q);
        envelope={version:'experimental-1',profile:f.context.accept.payload.settlement[name].chain_profile,network:'regtest',result:{state:'unknown',txid:f.candidates[leg].final.txid}};
      }else envelope=branchEnvelope(f.legs[name])(q);
    }return new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}});
  },()=>f.now)]));
  const {built,final,...request}=f.candidates[leg],raw=JSON.stringify(request),locators=[{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]}],height=leg==='second'?'102':undefined;
  return {f,leg,writer,readers,calls,broadcasts,saved:()=>structuredClone(saved),replace:s=>saved=structuredClone(s),fail:h=>fail=h,onRead:h=>readHook=h,onQuery:h=>queryHook=h,queryOverride:(q,name)=>queryHook(q,name),useLegacySource:()=>{legacySource=true;},watcher:()=>new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1,clock:()=>f.now}),async stage(w,includeReady=true){if(includeReady){const pair=[request.funding.initiator_ready,request.funding.participant_ready];await w.queueLocalReady(JSON.stringify(pair.find(p=>p.author_pubkey===actor)));await w.recordPeerReady(JSON.stringify(pair.find(p=>p.author_pubkey!==actor)));}await w.freezeFunding(raw,locators,height);await w.queueFunding(locators,policy,()=>true,height);await w.dispatchFunding(locators,policy,()=>true,height);}};
}
