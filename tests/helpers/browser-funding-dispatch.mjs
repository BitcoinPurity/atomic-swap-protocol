import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {fundingReviewFixture,appendFundingModel} from './funding-review.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {readerConfig} from './isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
export function fundingDispatchEnvironment(side='SELL',initiator='maker',leg='first',inputCount=1) {
  const f=fundingReviewFixture(side,initiator,inputCount);if(leg==='second')appendFundingModel(f);
  const actor=f.actor(leg),context=JSON.stringify(f.context),state=new wasm.BrowserSwapState(context,actor),meta=JSON.parse(state.snapshot());state.free();
  let saved={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:context,local_author_pubkey:actor},runtime:{},outbox:[]},revision=0;
  const commits=[],calls=[],broadcasts=[],now={value:f.now};let revoked=false,onRead=()=>{},onCommit=()=>{},failed=()=>false,outcome={state:'accepted',txid:f.candidates[leg].final.txid},rate='1000';
  const writer={epoch:'2',check:()=>{if(revoked)throw Error('writer revoked');},read:async()=>({revision:String(revision),snapshot:structuredClone(saved)}),commit:async(expected,next)=>{assert.equal(expected,String(revision));if(failed(next))throw Error('storage revoked');saved=structuredClone(next);commits.push(structuredClone(saved));await onCommit(next);return String(++revision);}};
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(f.legs[name]),wasm,async(_url,options)=>{
    const q=JSON.parse(options.body);calls.push({name,q});await onRead(q,name);
    let envelope;
    if(q.op==='electrum_funding_broadcast'){broadcasts.push({name,q,snapshot:structuredClone(saved)});if(outcome instanceof Error)throw outcome;envelope={version:'experimental-1',profile:f.context.accept.payload.settlement[name].chain_profile,network:'regtest',result:outcome};}
    else {
      envelope=recoveryIndex(wasm,f.legs[name],f.now,[],q);
      if(q.op==='electrum_fee')envelope.result.estimate={blocks:'6',sat_per_kvb:rate};
    }
    return new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}});
  },()=>now.value)]));
  const {built,final,...request}=f.candidates[leg],raw=JSON.stringify(request),pair=[request.funding.initiator_ready,request.funding.participant_ready],locators=request.funding.inputs.map((input,index)=>({root_height:String(index+1),root_vout:'0',outpoint_txid:input.txid,outpoint_vout:input.vout,steps:[]})),height=leg==='second'?'102':undefined;
  return {f,leg,writer,commits,calls,broadcasts,now,raw,locators,height,revoke:()=>{revoked=true;},saved:()=>structuredClone(saved),replace:v=>saved=structuredClone(v),onRead:h=>onRead=h,onCommit:h=>onCommit=h,fail:h=>failed=h,reply:v=>outcome=v,rate:v=>rate=v,
    watcher:()=>new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1,clock:()=>now.value}),
    setup:async w=>{await w.queueLocalReady(JSON.stringify(pair.find(p=>p.author_pubkey===actor)));await w.recordPeerReady(JSON.stringify(pair.find(p=>p.author_pubkey!==actor)));await w.freezeFunding(raw,locators,height);},
    queue:(w,approve=()=>true)=>w.queueFunding(locators,policy,approve,height),dispatch:(w,approve=()=>true)=>w.dispatchFunding(locators,policy,approve,height)};
}

export async function fundingDispatchHistory(side='SELL',party='maker',leg='first',mode='full',inputCount=1){
 const e=fundingDispatchEnvironment(side,party,leg,inputCount),w=e.watcher(),stop=new AbortController();
 await w.run(async()=>{await e.setup(w);if(mode!=='frozen')await e.queue(w);if(mode==='full')await e.dispatch(w);else if(mode==='pending'){e.onRead(q=>{if(q.op==='electrum_funding_broadcast')e.fail(()=>true);});await assert.rejects(()=>e.dispatch(w));}stop.abort();},stop.signal);
 const current=await e.writer.read();return {e,snapshot:current.snapshot,revision:current.revision,epoch:e.writer.epoch};
}
