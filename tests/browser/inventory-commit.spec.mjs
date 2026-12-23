import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {settledSourceEnvironment} from '../helpers/browser-settlement-source.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {participantParameters} from '../helpers/participant-redeem.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';

async function setup(page,side='SELL',party='maker',branch='redeem'){
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),source=(await e.writer.read()).snapshot;
 await page.exposeFunction('inventoryQuery',(q,n)=>e.chainQuery(q,n));
 await page.exposeFunction('inventoryProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));
 await page.goto('/');
 await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),{BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  let now=d.context.now_utc;const orderKey=new Uint8Array(32).fill(61),swapKey=new Uint8Array(32).fill(19);
  const order=await BrowserMakerOrderJournal.create(JSON.stringify(d.context.order),JSON.stringify(d.context.asset_limits),d.context.order.author_pubkey,orderKey,w,{clock:()=>now});
  await order.accept(JSON.stringify(d.context.take),JSON.stringify(d.context.accept));now=d.now;
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),initial=structuredClone(d.source);
  initial.state={role:initial.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.runtime={};initial.outbox=[];initial.private_material={signed_context_json:initial.private_material.signed_context_json,local_author_pubkey:initial.private_material.local_author_pubkey};
  const swap=await BrowserSwapJournal.create(id,swapKey,initial,w);
  // This installs a verified synthetic predecessor, not a live funding flow.
  await swap.withWriter(async writer=>{const s=await writer.read();await writer.commit(s.revision,d.source);});
  const backends=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,w,async(_u,o)=>new Response(JSON.stringify(await window.inventoryQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),()=>now)]));
  window.inv={w,order,swap,id,orderKey,swapKey,context:d.context,beforeOrder:await order.read(),beforeSwap:await swap.withWriter(w=>w.read()),advance:n=>{now=String(BigInt(now)+BigInt(n));},clock:()=>now,
   options:{first_backend:backends.first,second_backend:backends.second,parameters:d.parameters,clock:()=>now,proof_provider:window.inventoryProof,approve:()=>true}};
 },{source,context:e.f.context,now:e.f.now,parameters:e.parameters,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n])]))});
 return e;
}
for(const closed of ['order','swap'])test(`Chrome close ${closed} after paired durability preserves both records without returning permission`,async({page})=>{
 await setup(page);
 const result=await page.evaluate(async closed=>{
  const f=window.inv,transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set;let armed=false,injected=false,denied=false;
  IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;f[closed].close();callback.call(t,event);});}});return t;};
  try{await f.order.resolveSwapInventory(f.swap,{...f.options,approve:()=>{armed=true;return true;}});}catch{denied=true;}finally{IDBDatabase.prototype.transaction=transaction;f.order.close();f.swap.close();}
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),{BrowserSwapJournal}=await import('/dist/journal.js'),order=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock}),swap=await BrowserSwapJournal.open(f.id,f.swapKey,f.w);
  try{return {injected,denied,order:await order.read(),swap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.inv;}
 },closed);
 expect(result.injected).toBe(true);expect(result.denied).toBe(true);expect(JSON.parse(result.order.ledger_json).reserved_amount).toBe('0');
 expect(result.swap.snapshot.private_material.inventory_resolution.ledger_json).toBe(result.order.ledger_json);expect(result.order.recovery_only).toBe(true);expect(result.swap.snapshot.state.recovery_only).toBe(true);
});
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
test(`Chrome atomically resolves ${side}/${party}/${branch} inventory and retains cold terminal quarantine`,async({page})=>{
 await setup(page,side,party,branch);
 const result=await page.evaluate(async()=>{
  const f=window.inv;
  if(typeof f.order.resolveSwapInventory!=='function')throw Error('missing protected inventory commit');
  const result=await f.order.resolveSwapInventory(f.swap,f.options),order=await f.order.read(),swap=await f.swap.withWriter(w=>w.read());
  const duplicate=await f.order.resolveSwapInventory(f.swap,{...f.options,approve:()=>{throw Error('duplicate must not request consent');}});
  f.order.close();f.swap.close();
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),{BrowserSwapJournal}=await import('/dist/journal.js'),coldOrder=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock}),coldSwap=await BrowserSwapJournal.open(f.id,f.swapKey,f.w);
  try{
   const cold=await coldOrder.read(),saved=await coldSwap.withWriter(w=>w.read());let activationDenied=false;
   await coldSwap.withWriter(async writer=>{
    activationDenied=true;
    for(const method of ['authorizeRecovery','authorizeWatchResume','stageFundingFee','stageParticipantRedeem','stageEmergencyRefund','stageTerminalControl']){let denied=false;try{await writer[method]({});}catch{denied=true;}activationDenied&&=denied;}
    const v=await writer.read();delete v.snapshot.private_material.inventory_resolution;let denied=false;try{await writer.commit(v.revision,v.snapshot);}catch{denied=true;}activationDenied&&=denied;
   });
   return {result,duplicate,order,swap,cold,saved,activationDenied};
  }finally{coldOrder.close();coldSwap.close();delete window.inv;}
 });
 expect(result.result.inventory_release_authorized).toBe(true);expect(result.duplicate.duplicate).toBe(true);expect(result.duplicate.inventory_release_authorized).toBe(false);
 expect(result.order.outbox.map(x=>x.kind)).toEqual(['ACCEPT']);const l=JSON.parse(result.order.ledger_json);expect(l.reserved_amount).toBe('0');expect(l.remaining_amount).toBe(branch==='redeem'?'0':'100000000');
 expect(result.swap.snapshot.state.recovery_only).toBe(true);expect(result.swap.snapshot.private_material.inventory_resolution.ledger_json).toBe(result.order.ledger_json);
 expect(result.cold.ledger_json).toBe(result.order.ledger_json);expect(result.cold.recovery_only).toBe(true);expect(result.saved.snapshot.state.recovery_only).toBe(true);expect(result.activationDenied).toBe(true);
});
}
for(const fault of ['first_put','second_put','late_expiry','close_order','close_swap','deny','nonboolean','proof_failure','foreign_order','foreign_swap','unsupported_durability']){
test(`Chrome inventory ${fault} preserves both predecessors without partial release`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await setup(page);
 const result=await page.evaluate(async fault=>{
  const f=window.inv;if(typeof f.order.resolveSwapInventory!=='function')throw Error('missing protected inventory commit');
  const put=IDBObjectStore.prototype.put,get=IDBObjectStore.prototype.get,durability=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'durability');let paired=0,denied=false,answer;
  if(fault==='unsupported_durability')Object.defineProperty(IDBTransaction.prototype,'durability',{configurable:true,get(){return window.inventoryPaired?'relaxed':durability.get.call(this);}});
  IDBObjectStore.prototype.get=function(...args){const r=get.apply(this,args);if(this.transaction.mode==='readwrite'&&window.inventoryPaired&&((fault==='foreign_swap'&&args[0]===f.id)||(fault==='foreign_order'&&String(args[0]).startsWith('order:')))){
   const getter=Object.getOwnPropertyDescriptor(IDBRequest.prototype,'result').get;Object.defineProperty(r,'result',{get(){const v=getter.call(this);return {...v,iv:v.iv==='00'.repeat(12)?'ff'.repeat(12):'00'.repeat(12)};}});
  }return r;};
  IDBObjectStore.prototype.put=function(...args){const r=put.apply(this,args);if(this.transaction.mode==='readwrite'&&this.transaction.objectStoreNames.length===1&&this.name==='journals'&&window.inventoryPaired){paired++;if(fault==='first_put'&&paired===1||fault==='second_put'&&paired===2)this.transaction.abort();if(fault==='late_expiry'&&paired===2)f.advance(31);if(fault==='close_order'&&paired===2)f.order.close();if(fault==='close_swap'&&paired===2)f.swap.close();}return r;};
  const options={...f.options,proof_provider:async r=>{if(fault==='proof_failure')return '{}';return window.inventoryProof(r);},approve:()=>{window.inventoryPaired=true;return fault==='deny'?false:fault==='nonboolean'?'yes':true;}};
  try{answer=await f.order.resolveSwapInventory(f.swap,options);}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;IDBObjectStore.prototype.get=get;Object.defineProperty(IDBTransaction.prototype,'durability',durability);f.order.close();f.swap.close();window.inventoryPaired=false;}
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),{BrowserSwapJournal}=await import('/dist/journal.js'),order=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock}),swap=await BrowserSwapJournal.open(f.id,f.swapKey,f.w);
  try{return {denied,answer,paired,order:await order.read(),swap:await swap.withWriter(w=>w.read()),beforeOrder:f.beforeOrder,beforeSwap:f.beforeSwap};}finally{order.close();swap.close();delete window.inv;}
 },fault);
 expect(result.denied).toBe(fault!=='deny');if(fault==='deny')expect(result.answer).toBeNull();
 expect(result.order.ledger_json).toBe(result.beforeOrder.ledger_json);expect(result.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
 expect(result.swap.snapshot.private_material.frozen_funding).toEqual(result.beforeSwap.snapshot.private_material.frozen_funding);expect(JSON.parse(result.order.ledger_json).reserved_amount).toBe('100000000');
 if(fault==='first_put')expect(result.paired).toBe(1);
 if(['second_put','late_expiry','close_order','close_swap'].includes(fault))expect(result.paired).toBe(2);
 expect(errors).toEqual([]);
});
}


for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund'])test(`Chrome cold inventory ${side}/${party}/${branch} freshly resolves without restoring trading`,async({page})=>{
 await setup(page,side,party,branch);
 const r=await page.evaluate(async()=>{
  const f=window.inv,{BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js');f.order.close();f.swap.close();
  const order=await Maker.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock}),swap=await Swap.open(f.id,f.swapKey,f.w);let warmDenied=false,senderDenied=false,senderCalled=false,proofs=0,approvals=0;
  try{
   const before=await order.read();try{await order.resolveSwapInventory(swap,f.options);}catch{warmDenied=true;}
   const result=await order.resolveRecoveredSwapInventory(swap,{...f.options,proof_provider:async q=>{proofs++;return window.inventoryProof(q);},approve:()=>{approvals++;return true;}});
   const after=await order.read(),saved=await swap.withWriter(w=>w.read());
   try{await order.withPrivateSender(f.context.accept.event_id+':ACCEPT',()=>{senderCalled=true;});}catch{senderDenied=true;}
   const duplicate=await order.resolveRecoveredSwapInventory(swap,{...f.options,proof_provider:()=>{throw Error('duplicate asks for new proof');},approve:()=>{throw Error('duplicate asks for new consent');}});
   return {before,after,saved,result,duplicate,warmDenied,senderDenied,senderCalled,proofs,approvals};
  }finally{order.close();swap.close();delete window.inv;}
 });
 expect(r.before.recovery_only).toBe(true);expect(r.after.recovery_only).toBe(true);expect(r.warmDenied).toBe(true);expect(r.senderDenied).toBe(true);expect(r.senderCalled).toBe(false);expect(r.proofs).toBe(1);expect(r.approvals).toBe(1);
 expect(r.result.inventory_release_authorized).toBe(true);expect(r.result.recovery_reactivated).toBe(false);expect(r.result.funds_authorized).toBe(false);expect(r.duplicate.duplicate).toBe(true);expect(r.duplicate.inventory_release_authorized).toBe(false);
 const l=JSON.parse(r.after.ledger_json);expect(l.reserved_amount).toBe('0');expect(l.remaining_amount).toBe(branch==='redeem'?'0':'100000000');expect(r.saved.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.after.ledger_json);expect(r.saved.snapshot.state.recovery_only).toBe(true);
});


for(const fault of ['warm_owner','deny','nonboolean','proof_failure','first_put','owner_close'])test(`Chrome cold inventory ${fault} retains the original reservation without activating an owner`,async({page})=>{
 await setup(page);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const r=await page.evaluate(async fault=>{
  const f=window.inv,{BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),put=IDBObjectStore.prototype.put;
  let order=f.order,swap=f.swap,denied=false,result,proofs=0,approvals=0,writes=0,armed=false;
  if(fault!=='warm_owner'){order.close();swap.close();order=await Maker.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock});swap=await Swap.open(f.id,f.swapKey,f.w);}
  const before=await order.read();
  IDBObjectStore.prototype.put=function(...args){const r=put.apply(this,args);if(armed&&this.name==='journals'){writes++;if(fault==='first_put')this.transaction.abort();}return r;};
  try{result=await order.resolveRecoveredSwapInventory(swap,{...f.options,proof_provider:q=>{proofs++;return fault==='proof_failure'?'{}':window.inventoryProof(q);},approve:()=>{approvals++;if(fault==='owner_close')order.close();armed=true;return fault==='deny'?false:fault==='nonboolean'?'yes':true;}});}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;order.close();swap.close();}
  const cold=await Maker.open(f.context.order.event_id,f.orderKey,f.w,{clock:f.clock}),saved=await Swap.open(f.id,f.swapKey,f.w);
  try{return {denied,result,proofs,approvals,writes,before,after:await cold.read(),swap:await saved.withWriter(w=>w.read())};}finally{cold.close();saved.close();delete window.inv;}
 },fault);
 expect(r.denied).toBe(fault!=='deny');if(fault==='deny')expect(r.result).toBeNull();if(fault==='warm_owner'){expect(r.proofs).toBe(0);expect(r.approvals).toBe(0);}if(fault==='proof_failure')expect(r.approvals).toBe(0);if(fault==='first_put')expect(r.writes).toBe(1);
 expect(r.after.ledger_json).toBe(r.before.ledger_json);expect(r.after.recovery_only).toBe(true);expect(JSON.parse(r.after.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();expect(r.swap.snapshot.state.recovery_only).toBe(true);expect(errors).toEqual([]);
});


async function postInventoryRedeem(page,side='SELL',branch='redeem'){
 const e=await setup(page,side,'taker',branch),native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
 await page.exposeFunction('postInventoryTargetReorg',()=>{const b=e.f.legs.first;b.headers.pop();b.blocks.pop();b.transactions.pop();b.tipHeight--;return '102';});
 await page.exposeFunction('postInventoryRedeemQuery',q=>recoveryIndex(native,e.f.legs.first,e.f.now,[],q));
 await page.exposeFunction('postInventoryRedeemSign',r=>{expect(JSON.stringify(r)).not.toContain('07'.repeat(32));const b=JSON.parse(native.build_swap_spend(r.context_json,r.spend_request_json));for(const k of ['sighash','signing_pubkey','unsigned_tx_hex','secret_hash'])expect(r[k]).toBe(b[k]);for(let n=1;n<=40;n++){const key=new Uint8Array(32);key[31]=n;if(Buffer.from(secp256k1.getPublicKey(key,true)).toString('hex')===b.signing_pubkey)return Buffer.from(secp256k1.sign(Buffer.from(b.sighash,'hex'),key,{prehash:false,format:'der'})).toString('hex')+'01';}throw Error('fixture signer key missing');});
 await page.evaluate(async d=>{const f=inv,{BrowserChainBackend:B}=await import('/dist/chain-backend.js');f.target=new B(d.config,f.w,async(_u,o)=>new Response(JSON.stringify(await window.postInventoryRedeemQuery(JSON.parse(o.body))),{headers:{'content-type':'application/json'}}),f.clock);f.redeemParameters=d.parameters;}, {config:readerConfig(e.f.legs.first),parameters:participantParameters});
}

for(const side of ['BUY','SELL'])test(`Chrome ${side} cold settled inventory permits only fresh public-secret protective first redeem`,async({page})=>{
 await postInventoryRedeem(page,side);const r=await page.evaluate(async()=>{
  const f=inv,{BrowserSwapJournal:S}=await import('/dist/journal.js');await f.order.resolveSwapInventory(f.swap,f.options);const before=(await f.swap.withWriter(w=>w.read())).snapshot,ledger=(await f.order.read()).ledger_json;f.swap.close();f.order.close();f.swap=await S.open(f.id,f.swapKey,f.w);const height=await window.postInventoryTargetReorg();let approvals=0,signatures=0;
  try{return await f.swap.withWriter(async w=>{const c=await w.stageParticipantRedeem({backend:f.target,parameters_json:JSON.stringify(f.redeemParameters),creation_height:height,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},clock:f.clock,approve:()=>{approvals++;return true;},signer:r=>{signatures++;return window.postInventoryRedeemSign(r);}}),s=(await w.read()).snapshot;let denied=false;try{await w.authorizeRecovery({});}catch{denied=true;}return {approvals,signatures,before,s,c,ledger,denied};});}finally{f.swap.close();delete window.inv;}
 });expect(r.approvals).toBe(1);expect(r.signatures).toBe(1);expect(r.s.state).toEqual(r.before.state);expect(r.s.private_material.inventory_resolution).toEqual(r.before.private_material.inventory_resolution);expect(r.s.private_material.inventory_resolution.ledger_json).toBe(r.ledger);expect(r.s.private_material.observed_secret).toEqual(r.before.private_material.observed_secret);expect(r.s.outbox).toEqual(r.before.outbox);expect(r.s.private_material.participant_redeems).toHaveLength(1);expect(r.denied).toBe(true);
});
for(const branch of ['redeem','refund'])test(`Chrome inventory ${branch} with spent target or no public secret never asks protective redeem approval`,async({page})=>{
 await postInventoryRedeem(page,'SELL',branch);const r=await page.evaluate(async()=>{const f=inv;await f.order.resolveSwapInventory(f.swap,f.options);let called=false,denied=false;try{return await f.swap.withWriter(async w=>{const before=await w.read();try{await w.stageParticipantRedeem({backend:f.target,parameters_json:JSON.stringify(f.redeemParameters),creation_height:'102',fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},clock:f.clock,approve:()=>{called=true;return true;},signer:()=>{called=true;throw Error('unavailable signer');}});}catch{denied=true;}return {before,after:await w.read(),called,denied};});}finally{f.swap.close();f.order.close();delete window.inv;}});expect(r.called).toBe(false);expect(r.denied).toBe(true);expect(r.after).toEqual(r.before);
});
