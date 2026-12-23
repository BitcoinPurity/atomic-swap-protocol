import {test,expect} from '@playwright/test';
import {setup as fundingFeeEnvironment} from '../helpers/browser-funding-fees.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {cancellationElectrumEnvelope} from '../helpers/cancellation-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
test.beforeEach(async({page})=>{await page.goto('/');expect(await page.evaluate(async()=>typeof (await import('/dist/order-journal.js')).BrowserMakerOrderJournal.prototype.resolveCancelledSwapInventory)).toBe('function');});
async function setup(page,side='SELL',party='maker'){
 const leg=party==='maker'?'first':'second',e=await fundingFeeEnvironment('CANCEL',side,party,leg);
 let recovered=false, cancellationSource;
 await page.exposeFunction('confirmedCancelQuery',(q,n)=>cancellationSource[n](q));
 await page.exposeFunction('cancelQuery',async(q,n)=>{if(recovered&&n===leg&&q.op==='outpoint_status'&&q.txid===e.original.private_material.frozen_funding.txid&&q.vout==='0'){const t=(await e.e.readers[leg].getVerifiedSnapshot()).tip,terms=e.e.f.context.accept.payload.settlement[leg],output={amount_sat:terms.amount,script_pubkey:e.original.runtime.watch.legs[leg].script_pubkey,confirmations:'7',coinbase:false};return {version:'experimental-1',profile:t.profile,network:'regtest',result:{source:'core_outpoint_hint',txid:q.txid,vout:'0',tip_hash:t.tip_hash,tip_height:t.height,tip_mtp:t.mtp,tip_chainwork:t.chainwork,node_version:t.chain==='bitcoin'?'310100':'290400',mempool_sequence:'1',rbf:'unknown',chain_utxo:output,mempool_utxo:output,spend:null,funds_authorized:false,broadcast_authorized:false}};}return e.query(q,n);});
 await page.exposeFunction('cancelLateFunding',()=>{const b=e.e.f.legs[leg];b.headers.pop();b.blocks.pop();b.transactions.pop();b.tipHeight--;matureRefund(e.e.f,leg);recovered=true;return e.e.f.now;});
 await page.exposeFunction('cancelRefundSign',()=>refundRequest(e.e.f,leg).request.signature_hex);
 await page.exposeFunction('cancelSign',r=>e.options.signer(Object.freeze(r)));
 await page.exposeFunction('cancelProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));
 await page.exposeFunction('confirmCancel',record=>{const m=mineFundingObservation(e.e.f,leg,{funding:false,spend:{raw:record.signed_tx_hex,txid:record.txid}});cancellationSource=Object.fromEntries(['first','second'].map(name=>[name,cancellationElectrumEnvelope(e.e.f.legs[name],e.e.f.now,record)]));return {height:m.height,block_hash:hash(e.e.f.legs[leg].headers.at(-1))};});
 const fee=Object.fromEntries(Object.entries(e.options).filter(([k])=>!['first_backend','second_backend','clock','approve','signer'].includes(k)));
 await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const orderKey=new Uint8Array(32).fill(81),swapKey=new Uint8Array(32).fill(82),actor=d.source.private_material.local_author_pubkey,order=await Maker.create(JSON.stringify(d.context.order),JSON.stringify(d.context.asset_limits),actor,orderKey,w,{clock:()=>d.now});await order.accept(JSON.stringify(d.context.take),JSON.stringify(d.context.accept));
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),native=new w.BrowserSwapState(d.source.private_material.signed_context_json,actor),meta=JSON.parse(native.snapshot());native.free();
  const initial={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:d.source.private_material.signed_context_json,local_author_pubkey:actor},runtime:{},outbox:[]},swap=await Swap.create(id,swapKey,initial,w);
  const readers=Object.fromEntries(['first','second'].map(n=>[n,new BrowserChainBackend(d.configs[n],w,async(_url,o)=>new Response(JSON.stringify(await window.cancelQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),()=>d.now)]));
  const reviewReaders=Object.fromEntries(['first','second'].map(n=>[n,new BrowserChainBackend(d.configs[n],w,async(_url,o)=>Response.json(await window.confirmedCancelQuery(JSON.parse(o.body),n)),()=>d.now)]));
  window.cancelInventory={w,order,swap,id,orderKey,swapKey,d,readers,
   stage:async (writer,install=true)=>{if(install){const s=await writer.read();await writer.commit(s.revision,d.source);}const candidate=await writer.stageFundingFee({...d.fee,first_backend:readers.first,second_backend:readers.second,clock:()=>d.now,approve:()=>true,signer:r=>{if(!Object.isFrozen(r)||!Object.isFrozen(r.template))throw Error('mutable cancellation signing request');return window.cancelSign(r);}}),location=await window.confirmCancel(candidate.record);return {candidate,options:{mode:'CancelConfirmed',first_backend:reviewReaders.first,second_backend:reviewReaders.second,candidate_context:candidate.context,location,parameters:{chain:{min_confirmations:'1',min_chainwork_delta:'2',max_recent_reorg_depth:'0',max_age:'30'},max_clock_uncertainty:'0',clock_uncertainty_seconds:'0',recent_reorg_depth:'0'},clock:()=>d.now,proof_provider:window.cancelProof,approve:()=>true}};}};
 },{source:e.original,context:e.e.f.context,now:e.e.f.now,fee,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.e.f.legs[n])]))});
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`Chrome held cancellation ${side}/${party} commits both inventory records without resuming trading`,async({page})=>{
 await setup(page,side,party);const result=await page.evaluate(async()=>{
  const f=window.cancelInventory;let options;const r=await f.swap.withWriter(async writer=>{const staged=await f.stage(writer);options=staged.options;const before=await writer.read(),order=await f.order.read(),commit=await f.order.resolveCancelledSwapInventory(writer,options),after=await writer.read(),duplicate=await f.order.resolveCancelledSwapInventory(writer,{...options,approve:()=>{throw Error('duplicate must not approve');}});return {before,order,commit,after,duplicate};});
  f.swap.close();f.order.close();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),order=await Maker.open(f.d.context.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await Swap.open(f.id,f.swapKey,f.w);
  try{const coldDuplicate=await order.resolveRecoveredSwapInventory(swap,{...options,approve:()=>{throw Error('cold duplicate must not approve');}});return {...r,coldDuplicate,coldOrder:await order.read(),coldSwap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.cancelInventory;}
 });
 expect(result.commit).toMatchObject({inventory_release_authorized:true,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,receipt_authorized:false});expect(result.duplicate.duplicate&&result.coldDuplicate.duplicate).toBe(true);expect(result.duplicate.inventory_release_authorized||result.coldDuplicate.inventory_release_authorized).toBe(false);
 const ledger=JSON.parse(result.coldOrder.ledger_json);expect(ledger.reserved_amount).toBe('0');expect(ledger.remaining_amount).toBe(JSON.parse(result.order.ledger_json).remaining_amount);expect(JSON.parse(ledger.entries.at(-1).record_json).body.resolution).toBe('CancelConfirmed');expect(result.coldSwap.snapshot.private_material.inventory_resolution.ledger_json).toBe(result.coldOrder.ledger_json);expect(result.after.snapshot.outbox).toEqual(result.before.snapshot.outbox);expect(result.after.snapshot.runtime.watch).toEqual(result.before.snapshot.runtime.watch);expect(result.before.snapshot.runtime.watch_pause_causes.some(c=>c.reason==='FUNDING_TERMINATED')).toBe(true);expect(result.coldSwap.snapshot.state.recovery_only&&result.coldOrder.recovery_only).toBe(true);
});
for(const mode of ['fake_writer','next_session','cold','busy'])test(`Chrome cancellation ${mode} cannot obtain first inventory authority`,async({page})=>{
 await setup(page);const r=await page.evaluate(async mode=>{
  const f=window.cancelInventory;let options,denied=false,called=false,timedOut=false,release=()=>{},held;
  try{
   if(mode==='next_session'||mode==='cold'){await f.swap.withWriter(async writer=>{options=(await f.stage(writer)).options;});if(mode==='cold'){f.swap.close();const {BrowserSwapJournal:Swap}=await import('/dist/journal.js');f.swap=await Swap.open(f.id,f.swapKey,f.w);}}
   if(mode==='busy'){let ready;const entered=new Promise(r=>ready=r),done=new Promise(r=>release=r);held=navigator.locks.request('purity-order-browser-v1:'+f.d.context.order.event_id,{mode:'exclusive'},async()=>{ready();await done;});await entered;}
   try{await f.swap.withWriter(async writer=>{if(!options)options=(await f.stage(writer)).options;const target=mode==='fake_writer'?{epoch:writer.epoch,check(){},commitInventoryResolution(){called=true;}}:writer,pending=f.order.resolveCancelledSwapInventory(target,{...options,proof_provider:r=>{called=true;return window.cancelProof(r);}});let timeout;try{await Promise.race([pending,new Promise((_r,reject)=>{timeout=setTimeout(()=>{timedOut=true;release();reject(Error('fixture timeout'));},5000);})]);}finally{clearTimeout(timeout);}});}catch{denied=true;}
   release();if(held)await held;return {denied,called,timedOut,order:await f.order.read(),swap:await f.swap.withWriter(w=>w.read())};
  }finally{release();if(held)await held;f.order.close();f.swap.close();delete window.cancelInventory;}
 },mode);expect(r.denied).toBe(true);expect(r.called||r.timedOut).toBe(false);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});
for(const mode of ['first_put','second_put','quota','expiry','close_order','close_swap','scope_abort','deny','nonboolean','proof','after_order_close','after_swap_close'])test(`Chrome cancellation ${mode} retains the exact paired persistence boundary`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await setup(page);const r=await page.evaluate(async mode=>{
  const f=window.cancelInventory,put=IDBObjectStore.prototype.put,encrypt=crypto.subtle.encrypt.bind(crypto.subtle),transaction=IDBDatabase.prototype.transaction,setter=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete').set,stop=new AbortController();let armed=false,count=0,injected=false,denied=false,answer,before;
  try{await f.swap.withWriter(async writer=>{const options=(await f.stage(writer)).options;before=await writer.read();
   crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('inventory_resolution'))armed=true;return result;};
   IDBObjectStore.prototype.put=function(...args){if(armed&&this.name==='journals'&&this.transaction.mode==='readwrite'){count++;if(mode==='quota'&&count===2){injected=true;throw new DOMException('fixture quota','QuotaExceededError');}const request=put.apply(this,args);if(mode==='first_put'&&count===1||mode==='second_put'&&count===2){injected=true;this.transaction.abort();}if(count===2){if(mode==='expiry'){injected=true;f.d.now=String(BigInt(f.d.now)+31n);}if(mode==='close_order'){injected=true;f.order.close();}if(mode==='close_swap'){injected=true;f.swap.close();}if(mode==='scope_abort'){injected=true;stop.abort();}}return request;}return put.apply(this,args);};
   IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(armed&&mode.startsWith('after_')&&args[0]==='journals'&&args[1]==='readwrite')Object.defineProperty(t,'oncomplete',{set(callback){setter.call(t,event=>{injected=true;f[mode==='after_order_close'?'order':'swap'].close();callback.call(t,event);});}});return t;};
   try{answer=await f.order.resolveCancelledSwapInventory(writer,{...options,signal:stop.signal,proof_provider:r=>mode==='proof'?'{}':window.cancelProof(r),approve:()=>mode==='nonboolean'?'yes':mode!=='deny'});}catch{denied=true;}
  });}finally{IDBObjectStore.prototype.put=put;crypto.subtle.encrypt=encrypt;IDBDatabase.prototype.transaction=transaction;f.order.close();f.swap.close();}
  const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),order=await Maker.open(f.d.context.order.event_id,f.orderKey,f.w,{clock:()=>f.d.now}),swap=await Swap.open(f.id,f.swapKey,f.w);
  try{return {denied,answer,injected,count,before,order:await order.read(),swap:await swap.withWriter(w=>w.read())};}finally{order.close();swap.close();delete window.cancelInventory;}
 },mode);expect(r.denied).toBe(mode!=='deny');if(mode==='deny')expect(r.answer).toBeNull();if(!['deny','nonboolean','proof'].includes(mode))expect(r.injected).toBe(true);expect(errors).toEqual([]);expect(r.swap.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.swap.snapshot.runtime.watch).toEqual(r.before.snapshot.runtime.watch);expect(r.swap.snapshot.state.recovery_only).toBe(true);const ledger=JSON.parse(r.order.ledger_json);expect(ledger.remaining_amount).toBe('100000000');if(mode.startsWith('after_')){expect(ledger.reserved_amount).toBe('0');expect(r.swap.snapshot.private_material.inventory_resolution.ledger_json).toBe(r.order.ledger_json);}else{expect(ledger.reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();}
});
for(const mode of ['legacy_pause','recorded_fault'])test(`Chrome cancellation staging preserves ${mode} risk history`,async({page})=>{
 await setup(page);const r=await page.evaluate(async mode=>{
  const f=window.cancelInventory;try{return await f.swap.withWriter(async writer=>{
   const watch=f.d.source.runtime.watch;watch.paused=true;
   const cause={reason:'CHAIN_READ_FAILED',leg:'first',round:watch.round,observed_at_utc:f.d.now,tip_hash:null};if(mode==='recorded_fault')f.d.source.runtime.watch_pause_causes=[cause];
   const {options} =await f.stage(writer),snapshot=(await writer.read()).snapshot;let denied=false,proofCalled=false;
   try{await f.order.resolveCancelledSwapInventory(writer,{...options,proof_provider:r=>{proofCalled=true;return window.cancelProof(r);}});}catch{denied=true;}
   return {causes:snapshot.runtime.watch_pause_causes,denied,proofCalled,cause,order:await f.order.read(),swap:await writer.read()};
  });}finally{f.order.close();f.swap.close();delete window.cancelInventory;}
 },mode);expect(r.causes.map(c=>c.reason)).toEqual([mode==='legacy_pause'?'LEGACY_UNKNOWN':'CHAIN_READ_FAILED','FUNDING_TERMINATED']);if(mode==='recorded_fault')expect(r.causes[0]).toEqual(r.cause);expect(r.denied).toBe(true);expect(r.proofCalled).toBe(false);expect(JSON.parse(r.order.ledger_json).reserved_amount).toBe('100000000');expect(r.swap.snapshot.private_material.inventory_resolution).toBeUndefined();
});
test('Chrome live watcher retains the protected cancellation pause timestamp across a later observation',async({page})=>{
 await setup(page);const r=await page.evaluate(async()=>{
  const f=window.cancelInventory,{BrowserSwapWatcher:Watch}=await import('/dist/watcher.js'),stop=new AbortController();let original,seen=0;
  try{return await f.swap.withWriter(async writer=>{
   const first=await writer.read();await writer.commit(first.revision,f.d.source);const watcher=new Watch(writer,f.d.source.private_material.signed_context_json,f.d.source.private_material.local_author_pubkey,f.w,f.readers,{clock:()=>f.d.now,interval_ms:1});
   await watcher.run(async()=>{if(++seen===1){await f.stage(writer,false);original=(await writer.read()).snapshot.runtime.watch_pause_causes;f.d.now=String(BigInt(f.d.now)+1n);}else stop.abort();},stop.signal);
   return {seen,original,snapshot:(await writer.read()).snapshot};
  });}finally{stop.abort();f.order.close();f.swap.close();delete window.cancelInventory;}
 });expect(r.seen).toBe(2);expect(r.snapshot.runtime.watch_pause_causes).toEqual(r.original);expect(r.snapshot.state.recovery_only&&r.snapshot.runtime.watch.paused).toBe(true);expect(r.snapshot.private_material.inventory_resolution).toBeUndefined();
});

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`Chrome ${side}/${party} cold inventory checkpoint permits only fresh original HTLC refund staging`,async({page})=>{
 await setup(page,side,party);const r=await page.evaluate(async()=>{
  const f=cancelInventory,{BrowserSwapJournal:J}=await import('/dist/journal.js');let original,ledger;
  await f.swap.withWriter(async writer=>{const s=await f.stage(writer);await f.order.resolveCancelledSwapInventory(writer,s.options);original=(await writer.read()).snapshot;ledger=(await f.order.read()).ledger_json;});f.swap.close();f.order.close();
  const cold=await J.open(f.id,f.swapKey,f.w);f.d.now=await window.cancelLateFunding();let approvals=0,signatures=0;
  try{return await cold.withWriter(async writer=>{const candidate=await writer.stageEmergencyRefund({backend:f.readers[original.state.role==='Initiator'?'first':'second'],parameters_json:JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'}),clock:()=>f.d.now,approve:()=>{approvals++;return true;},signer:r=>{signatures++;if(!Object.isFrozen(r)||'secret_hex' in r)throw Error('unsafe old refund signer');return window.cancelRefundSign(r);}}),saved=(await writer.read()).snapshot;
   let fundingDenied=false,recoveryDenied=false;try{await writer.stageFundingFee({});}catch{fundingDenied=true;}try{await writer.authorizeRecovery({});}catch{recoveryDenied=true;}
   return {approvals,signatures,candidate,saved,original,ledger,fundingDenied,recoveryDenied};});}finally{cold.close();delete window.cancelInventory;}
 });expect(r.approvals).toBe(1);expect(r.signatures).toBe(1);expect(r.candidate.body.review.kind).toBe('purity-browser-emergency-refund-v1');expect(r.saved.private_material.inventory_resolution).toEqual(r.original.private_material.inventory_resolution);expect(r.saved.private_material.inventory_resolution.ledger_json).toBe(r.ledger);expect(r.saved.outbox).toEqual(r.original.outbox);expect(r.saved.state).toEqual(r.original.state);expect(r.saved.private_material.emergency_refunds).toHaveLength(1);expect(r.fundingDenied&&r.recoveryDenied).toBe(true);
});
test('Chrome cold inventory checkpoint without current original funding never requests refund approval or signature',async({page})=>{
 await setup(page);const r=await page.evaluate(async()=>{
  const f=cancelInventory,{BrowserSwapJournal:J}=await import('/dist/journal.js');await f.swap.withWriter(async writer=>{const s=await f.stage(writer);await f.order.resolveCancelledSwapInventory(writer,s.options);});f.swap.close();f.order.close();const cold=await J.open(f.id,f.swapKey,f.w);let called=false;
  try{return await cold.withWriter(async writer=>{const before=await writer.read();let denied=false;try{await writer.stageEmergencyRefund({backend:f.readers.first,parameters_json:JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'}),clock:()=>f.d.now,approve:()=>{called=true;return true;},signer:()=>{called=true;throw Error('unfunded signer');}});}catch{denied=true;}return {before,after:await writer.read(),denied,called};});}finally{cold.close();delete window.cancelInventory;}
 });expect(r.denied).toBe(true);expect(r.called).toBe(false);expect(r.after).toEqual(r.before);
});
