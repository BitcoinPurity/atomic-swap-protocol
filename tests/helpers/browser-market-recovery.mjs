import {settledSourceEnvironment} from './browser-settlement-source.mjs';
import {readerConfig} from './isolation-reader.mjs';
import {recoveryProof} from './recovery-keys.mjs';
export async function marketRecovery(page,side='SELL',party='maker',branch='redeem'){
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),source=(await e.writer.read()).snapshot;
 await page.exposeFunction('marketQuery',e.chainQuery);await page.exposeFunction('marketProof',q=>JSON.stringify(recoveryProof(q.keys,q.context)));
 await page.goto('/');await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend:Backend}=await import('/dist/chain-backend.js');
  let now=d.context.now_utc;const orderKey=new Uint8Array(32).fill(61),swapKey=new Uint8Array(32).fill(19),backupKey=new Uint8Array(32).fill(29),id=[...crypto.getRandomValues(new Uint8Array(32))].map(n=>n.toString(16).padStart(2,'0')).join('');
  const order=await Maker.create(JSON.stringify(d.context.order),JSON.stringify(d.context.asset_limits),d.context.order.author_pubkey,orderKey,w,{clock:()=>now});await order.accept(JSON.stringify(d.context.take),JSON.stringify(d.context.accept));now=d.now;
  const initial=structuredClone(d.source);initial.state={role:initial.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.runtime={};initial.outbox=[];initial.private_material={signed_context_json:initial.private_material.signed_context_json,local_author_pubkey:initial.private_material.local_author_pubkey};
  const swap=await Swap.create(id,swapKey,initial,w);await swap.withWriter(async wr=>{const v=await wr.read();await wr.commit(v.revision,d.source);});
  const backends=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new Backend(c,w,async(_u,o)=>new Response(JSON.stringify(await window.marketQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),()=>now)]));
  window.market={w,Maker,Swap,order,swap,id,orderId:d.context.order.event_id,context:d.context,orderKey,swapKey,backupKey,clock:()=>now,advance:n=>{now=String(BigInt(now)+BigInt(n));},options:{clock:()=>now,approve:()=>true},inventory:{first_backend:backends.first,second_backend:backends.second,parameters:d.parameters,clock:()=>now,proof_provider:window.marketProof,approve:()=>true}};
 },{source,context:e.f.context,now:e.f.now,parameters:e.parameters,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n])]))});
 return {context:e.f.context,now:e.f.now};
}
export async function clearMarketStorage(page){
 await page.evaluate(async()=>{const f=window.market;f.order.close();f.swap.close();for(const name of ['purity-swap-browser-v1','purity-order-browser-v1'])await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(name);q.onsuccess=resolve;q.onerror=reject;q.onblocked=reject;});});
}
