import {createRequire} from 'node:module';
import {environment} from './browser-funding-runtime.mjs';
import {fundingReviewFixture} from './funding-review.mjs';
import {fundingNotice} from './funding-notice.mjs';
import {mineFundingObservation} from './funding-observation.mjs';
import {htlcObservedSpend} from './htlc-observation.mjs';
import {matureRefund} from './refund-review.mjs';
import {contractElectrumEnvelope} from './funding-observation.mjs';
export const settlementWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const wasm=settlementWasm,key=n=>n.toString(16).padStart(64,'0');
export async function sourceEnvironment(side='SELL',party='maker',leg='first',spend=false,nowUtc,legacyMarket=false){
 const fixture=legacyMarket?fundingReviewFixture(side,party,1,nowUtc,true):undefined;
 const e=environment(side,party,leg,nowUtc,fixture),w=e.watcher(),stop=new AbortController();let rounds=0;
 await w.run(async()=>{
  if(++rounds===1){
   await e.stage(w);const peer=leg==='first'?fundingNotice(e.f,'second'):e.f.candidates.second.first_notice,own=e.f.context[e.f.actor(leg)===e.f.context.order.author_pubkey?'order':'take'];
   const outer=wasm.seal_event(JSON.stringify(peer),JSON.stringify(own),key(peer.author_pubkey===e.f.context.order.author_pubkey?1:2),JSON.stringify({nonce:key(91),entropy:key(92),aux:key(93)}),e.f.now);
   await w.recordPrivatePeerFundingNotice(outer,key(own.author_pubkey===e.f.context.order.author_pubkey?21:22),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'1:1'});
   if(spend){mineFundingObservation(e.f,leg);mineFundingObservation(e.f,leg,{funding:false,spend:htlcObservedSpend(wasm,e.f,leg,'redeem')});}else stop.abort();
  }else stop.abort();
 },stop.signal);const saved=e.saved();saved.private_material.negotiation_keys={encryption_key_hex:key(saved.private_material.local_author_pubkey===e.f.context.order.author_pubkey?21:22)};e.replace(saved);e.calls.length=0;return e;
}
export async function settledSourceEnvironment(side='SELL',party='maker',leg='first',branch='redeem',nowUtc){
 const e=await sourceEnvironment(side,party,leg,branch==='redeem',nowUtc),other=leg==='first'?'second':'first';
 if(branch==='redeem'){
  if(!e.f.legs[other].transactions.some(txs=>txs.includes(e.f.candidates[other].final.signed_tx_hex)||txs.includes(e.f.candidates[other].built.unsigned_tx_hex)))mineFundingObservation(e.f,other);
  mineFundingObservation(e.f,other,{funding:false,spend:htlcObservedSpend(wasm,e.f,other,'redeem')});
 }else{
  let now=BigInt(e.f.now);
  for(const name of ['first','second']){
   const included=e.f.legs[name].transactions.some(txs=>txs.includes(e.f.candidates[name].final.signed_tx_hex)||txs.includes(e.f.candidates[name].built.unsigned_tx_hex));
   matureRefund(e.f,name,{include:!included});now=now>BigInt(e.f.now)?now:BigInt(e.f.now);
   mineFundingObservation(e.f,name,{funding:false,spend:htlcObservedSpend(wasm,e.f,name,'refund')});
  }
  e.f.now=String(now);
 }
 const t=e.f.context.accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'},parameters={policy:{first:{...c},second:{...c},max_clock_uncertainty:'2',max_first_amount:t.first.amount,max_second_amount:t.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
 const watch=e.saved().runtime.watch;
 const chainQuery=(q,name)=>contractElectrumEnvelope(wasm,e.f.legs[name],e.f.now,
  {script_pubkey:watch.legs[name].script_pubkey,txid:e.f.candidates[name].final.txid},q);
 e.onQuery(chainQuery);e.calls.length=0;return {...e,parameters,chainQuery};
}
