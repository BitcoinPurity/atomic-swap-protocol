import {test,expect} from '@playwright/test';
import {setup} from '../helpers/browser-funding-fees.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
async function browser(page,kind='CPFP',leg='first'){
 const f=await setup(kind,'SELL','maker',leg);await page.goto('/');
 await page.exposeFunction('feeQuery',(q,name)=>f.query(q,name));
 await page.exposeFunction('recordFeeFixtureDelivery',()=>{f.calls.push({op:'fixture_delivery'});});
 await page.exposeFunction('feeSign',r=>f.options.signer(Object.freeze(r)));
 const configs=Object.fromEntries(['first','second'].map(n=>[n,readerConfig(f.e.f.legs[n])]));
 await page.evaluate(async({source,configs,now,kind,leg,options})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
  const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
  const initial=structuredClone(source);initial.state={role:source.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.private_material={signed_context_json:source.private_material.signed_context_json,local_author_pubkey:source.private_material.local_author_pubkey};initial.runtime={};initial.outbox=[];
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(17),journal=await BrowserSwapJournal.create(id,key,initial,wasm);
  window.e={wasm,journal,id,key,source,kind,leg,now,readers:{},denied:async f=>{try{await f();return false;}catch{return true;}}};
  e.readers=Object.fromEntries(Object.entries(configs).map(([name,c])=>[name,new BrowserChainBackend(c,wasm,async(_,o)=>new Response(JSON.stringify(await window.feeQuery(JSON.parse(o.body),name)),{headers:{'content-type':'application/json'}}),()=>e.now)]));
  for(const reader of Object.values(e.readers)){
   reader.dispatchFundingFee=async(_snapshot,_ctx,_request,_actor,_at,record,_signatures,_policy,_expiry,beforeUpload,revalidate,check)=>{
    check();
    const candidate=JSON.parse(record);
    if(candidate.signed_tx_hex!==e.currentFee.record.signed_tx_hex)throw Error('fixture received a different candidate');
    await revalidate();
    await beforeUpload();
    const {snapshot}=await e.activeWriter.read();
    if(snapshot.private_material.funding_fee_attempts?.length!==1)throw Error('missing durable fee attempt');
    await window.recordFeeFixtureDelivery();
    if(e.failDelivery){
     e.originalTransaction=IDBDatabase.prototype.transaction;
     IDBDatabase.prototype.transaction=function(...args){
      if(args[1]==='readwrite')throw Error('delivery storage failed');
      return e.originalTransaction.apply(this,args);
     };
    }
    return {state:'unknown',txid:candidate.txid};
   };
  }
  await journal.withWriter(async w=>{const v=await w.read();await w.commit(v.revision,source);});
  e.options=()=>({...options,first_backend:e.readers.first,second_backend:e.readers.second,clock:()=>e.now,approve:()=>true,signer:r=>{if(!Object.isFrozen(r)||!Object.isFrozen(r.template))throw Error('mutable local sign request');return window.feeSign(r);}});
 },{source:f.original,configs,now:f.e.f.now,kind,leg,options:Object.fromEntries(Object.entries(f.options).filter(([k])=>!['first_backend','second_backend','clock','signer','approve'].includes(k)))});
 return f;
}
for(const kind of ['CPFP','CANCEL'])for(const leg of ['first','second'])test(`protected ${kind} ${leg} staging preserves funding and outbox across restart`,async({page})=>{
  const f=await browser(page,kind,leg);
  const r=await page.evaluate(async()=>{
   const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
   let before,after,candidate;await e.journal.withWriter(async w=>{before=await w.read();if(typeof w.stageFundingFee!=='function')throw Error('protected fee staging absent');candidate=await w.stageFundingFee(e.options());after=await w.read();});
   const genericDenied=await e.journal.withWriter(async w=>{const v=await w.read();v.snapshot.private_material.funding_fee_candidates.push(candidate);return e.denied(()=>w.commit(v.revision,v.snapshot));});
   e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const reopened=await j.withWriter(w=>w.read());j.close();
   return {count:after.snapshot.private_material.funding_fee_candidates.length,genericDenied,retained:Object.entries(after.snapshot.private_material).every(([k,v])=>JSON.stringify(sorted(reopened.snapshot.private_material[k]))===JSON.stringify(sorted(v))),fundingRetained:JSON.stringify(before.snapshot.private_material.frozen_funding)===JSON.stringify(after.snapshot.private_material.frozen_funding),outboxRetained:JSON.stringify(before.snapshot.outbox)===JSON.stringify(after.snapshot.outbox),isolated:reopened.snapshot.state.recovery_only,paused:after.snapshot.state.recovery_only,watchPaused:after.snapshot.runtime.watch.paused,termination:after.snapshot.private_material.funding_fee_termination??null};
  });expect(r).toMatchObject({count:1,genericDenied:true,retained:true,fundingRetained:true,outboxRetained:true,isolated:true,paused:kind==='CANCEL',watchPaused:kind==='CANCEL'});expect(r.termination===null).toBe(kind==='CPFP');expect(f.calls.some(q=>q.op==='fixture_delivery')).toBe(false);
});
test('generic commits cannot inject candidate or termination before dedicated staging',async({page})=>{
 await browser(page);const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  const before=await w.read();let rejected=0;for(const k of ['funding_fee_candidates','funding_fee_termination','funding_fee_attempts','funding_fee_deliveries']){const v=structuredClone(before);v.snapshot.private_material[k]=[];if(await e.denied(()=>w.commit(v.revision,v.snapshot)))rejected++;}
  return {rejected,unchanged:JSON.stringify(await w.read())===JSON.stringify(before)};
 }));expect(r).toEqual({rejected:4,unchanged:true});
});
test('failed persistence and expired writer scopes do not publish or retain a fee candidate',async({page})=>{
 const f=await browser(page,'CANCEL');const r=await page.evaluate(async()=>{
  const db=IDBDatabase.prototype.transaction;let denied,snapshot;
  await e.journal.withWriter(async w=>{const options=e.options();options.signer=async r=>{const s=await window.feeSign(r);IDBDatabase.prototype.transaction=function(...args){if(args[1]==='readwrite')throw Error('injected write failure');return db.apply(this,args);};return s;};try{denied=await e.denied(()=>w.stageFundingFee(options));}finally{IDBDatabase.prototype.transaction=db;}snapshot=(await w.read()).snapshot;});
  await e.journal.withWriter(w=>{e.pending=w.stageFundingFee(e.options());e.pending.catch(()=>{});});const revoked=await e.denied(()=>e.pending);
  return {denied,revoked,absent:snapshot.private_material.funding_fee_candidates===undefined,notTerminated:snapshot.private_material.funding_fee_termination===undefined,recoveryOnly:snapshot.state.recovery_only};
 });expect(r).toEqual({denied:true,revoked:true,absent:true,notTerminated:true,recoveryOnly:false});expect(f.calls.some(q=>q.op==='fixture_delivery')).toBe(false);
});
test('all fee candidate generations remain immutable and cancellation forbids later ordinary acceleration',async({page})=>{
 const f=await browser(page);await page.exposeFunction('dropFeeParent',f.dropParent);const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  const first=await w.stageFundingFee(e.options()),second=await w.stageFundingFee(e.options());
  if(BigInt(second.record.fee_sat)<BigInt(first.record.fee_sat)+1000n)throw Error('fee lineage increment');
  await window.dropFeeParent();
  const cancelled=await w.stageFundingFee({...e.options(),kind:'CANCEL',local_abort:true});const saved=await w.read();
  const denyCp=await e.denied(()=>w.stageFundingFee(e.options())),changed=structuredClone(saved);changed.snapshot.state.recovery_only=false;const denyReactivate=await e.denied(()=>w.commit(changed.revision,changed.snapshot));
  return {count:saved.snapshot.private_material.funding_fee_candidates.length,contexts:saved.snapshot.private_material.funding_fee_candidates.map(c=>c.context),distinct:new Set([first.context,second.context,cancelled.context]).size,denyCp,denyReactivate,unchanged:JSON.stringify(await w.read())===JSON.stringify(saved)};
 }));expect(r).toMatchObject({count:3,distinct:3,denyCp:true,denyReactivate:true,unchanged:true});expect(f.calls.some(q=>q.op==='fixture_delivery')).toBe(false);
});
test('cancelled funding remains watched after reopening while ordinary funding stays blocked',async({page})=>{
 await browser(page,'CANCEL');const r=await page.evaluate(async()=>{
  await e.journal.withWriter(w=>w.stageFundingFee(e.options()));
  const before=await e.journal.withWriter(w=>w.read()),{BrowserSwapWatcher}=await import('/dist/watcher.js');
  let rounds=0,denied=false;await e.journal.withWriter(async writer=>{
   const w=new BrowserSwapWatcher(writer,e.source.private_material.signed_context_json,e.source.private_material.local_author_pubkey,e.wasm,e.readers,{interval_ms:1,clock:()=>e.now}),stop=new AbortController();
   await w.run(async()=>{rounds++;denied=await e.denied(()=>w.queueFunding(e.options().input_locators,e.options().fee_policy,()=>true));if(rounds===2)stop.abort();},stop.signal);
  });const after=await e.journal.withWriter(w=>w.read());
  return {rounds,denied,paused:after.snapshot.runtime.watch.paused,isolated:after.snapshot.state.recovery_only,frozen:JSON.stringify(before.snapshot.private_material.frozen_funding)===JSON.stringify(after.snapshot.private_material.frozen_funding),retained:JSON.stringify(before.snapshot.private_material.funding_fee_candidates)===JSON.stringify(after.snapshot.private_material.funding_fee_candidates),outbox:JSON.stringify(before.snapshot.outbox)===JSON.stringify(after.snapshot.outbox),advanced:BigInt(after.snapshot.runtime.watch.round)>BigInt(before.snapshot.runtime.watch.round)};
 });expect(r).toEqual({rounds:2,denied:true,paused:true,isolated:true,frozen:true,retained:true,outbox:true,advanced:true});
});

for(const kind of ['CPFP','CANCEL'])for(const leg of ['first','second'])test(`encrypted ${kind} ${leg} attempts precede fixture delivery and survive cold open`,async({page})=>{
 const f=await browser(page,kind,leg);const r=await page.evaluate(async()=>{
  let outcome,before,after;await e.journal.withWriter(async w=>{e.activeWriter=w;e.currentFee=await w.stageFundingFee(e.options());before=await w.read();const o=e.options();outcome=await w.dispatchFundingFee({first_backend:o.first_backend,second_backend:o.second_backend,candidate_context:e.currentFee.context,fee_policy:o.fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',clock:o.clock,approve:r=>{if(r.operation!=='BROADCAST_FUNDING_FEE'||!Object.isFrozen(r.review))throw Error('missing independent grant');return true;}});after=await w.read();});
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const cold=await j.withWriter(w=>w.read());j.close();
  return {outcome:outcome.state,attempts:cold.snapshot.private_material.funding_fee_attempts.length,deliveries:cold.snapshot.private_material.funding_fee_deliveries.length,retained:JSON.stringify(cold.snapshot.private_material.funding_fee_candidates)===JSON.stringify(after.snapshot.private_material.funding_fee_candidates),isolated:cold.snapshot.state.recovery_only,outbox:JSON.stringify(before.snapshot.outbox)===JSON.stringify(cold.snapshot.outbox),settled:cold.snapshot.state.settled};
 });expect(r).toEqual({outcome:'unknown',attempts:1,deliveries:1,retained:true,isolated:true,outbox:true,settled:false});expect(f.calls.filter(q=>q.op==='fixture_delivery').map(q=>q.op)).toEqual(['fixture_delivery']);
});
test('failed attempt encryption or persistence prevents fixture delivery',async({page})=>{
 const f=await browser(page);const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  e.activeWriter=w;e.currentFee=await w.stageFundingFee(e.options());const before=await w.read(),original=IDBDatabase.prototype.transaction,o=e.options();let denied;
  try{denied=await e.denied(()=>w.dispatchFundingFee({first_backend:o.first_backend,second_backend:o.second_backend,candidate_context:e.currentFee.context,fee_policy:o.fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',clock:o.clock,approve:()=>{IDBDatabase.prototype.transaction=function(...a){if(a[1]==='readwrite')throw Error('storage failure before attempt');return original.apply(this,a);};return true;}}));}finally{IDBDatabase.prototype.transaction=original;}
  return {denied,unchanged:JSON.stringify(await w.read())===JSON.stringify(before)};
 }));expect(r).toEqual({denied:true,unchanged:true});expect(f.calls.some(q=>q.op==='fixture_delivery')).toBe(false);
});
test('failed delivery persistence retains the pre-upload attempt and original funding through cold recovery',async({page})=>{
 const f=await browser(page,'CANCEL');const r=await page.evaluate(async()=>{
  let denied,after;await e.journal.withWriter(async w=>{
   e.activeWriter=w;e.currentFee=await w.stageFundingFee(e.options());e.failDelivery=true;const o=e.options();
   try{denied=await e.denied(()=>w.dispatchFundingFee({first_backend:o.first_backend,second_backend:o.second_backend,candidate_context:e.currentFee.context,fee_policy:o.fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',clock:o.clock,approve:()=>true}));}finally{IDBDatabase.prototype.transaction=e.originalTransaction;}
   after=(await w.read()).snapshot;
  });e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);let cold;
  try{cold=await j.withWriter(async w=>(await w.read()).snapshot);}finally{j.close();}
  return {denied,attempts:cold.private_material.funding_fee_attempts.length,noDelivery:cold.private_material.funding_fee_deliveries===undefined,isolated:cold.state.recovery_only,outbox:JSON.stringify(cold.outbox)===JSON.stringify(after.outbox),funding:JSON.stringify(cold.private_material.frozen_funding)===JSON.stringify(after.private_material.frozen_funding)};
 });expect(r).toEqual({denied:true,attempts:1,noDelivery:true,isolated:true,outbox:true,funding:true});expect(f.calls.filter(q=>q.op==='fixture_delivery').map(q=>q.op)).toEqual(['fixture_delivery']);
});
for(const kind of ['CPFP','CANCEL'])for(const leg of ['first','second'])test(`authenticated ${kind} ${leg} catalogue survives cold recovery without any publication or mutation`,async({page})=>{
 const f=await browser(page,kind,leg);await page.exposeFunction('catalogueQueryCount',()=>f.calls.length);const result=await page.evaluate(async()=>{
  const {BrowserSwapWatcher}=await import('/dist/watcher.js');let before,after,catalogue,queryCount;
  await e.journal.withWriter(async w=>{await w.stageFundingFee(e.options());before=await w.read();queryCount=await window.catalogueQueryCount();catalogue=await new BrowserSwapWatcher(w,e.source.private_material.signed_context_json,e.source.private_material.local_author_pubkey,e.wasm,e.readers,{clock:()=>e.now}).getRecoveryCandidateCatalogue();after=await w.read();});
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);let cold;
  try{cold=await j.withWriter(async w=>new BrowserSwapWatcher(w,e.source.private_material.signed_context_json,e.source.private_material.local_author_pubkey,e.wasm,e.readers,{clock:()=>e.now}).getRecoveryCandidateCatalogue());}finally{j.close();}
  return {unchanged:JSON.stringify(before)===JSON.stringify(after),noQueries:queryCount===await window.catalogueQueryCount(),kinds:catalogue[e.leg].candidates.map(c=>c.kind),cold:JSON.stringify(catalogue[e.leg].candidates)===JSON.stringify(cold[e.leg].candidates),other:catalogue[e.leg==='first'?'second':'first'].candidates.length,permission:cold.recovery_reactivated,immutable:Object.isFrozen(catalogue[e.leg].candidates)};
 });expect(result).toEqual({unchanged:true,noQueries:true,kinds:['BROADCAST_FUNDING',kind==='CPFP'?'BROADCAST_CPFP':'BROADCAST_CANCEL'],cold:true,other:0,permission:false,immutable:true});expect(f.calls.filter(q=>q.op==='fixture_delivery')).toEqual([]);
});

test('funding fee writer must refresh the retained wallet guard after signing and before candidate commit',async({page})=>{await browser(page,'CPFP');const result=await page.evaluate(async()=>{let signed=false,refreshes=0;const denied=await e.denied(()=>e.journal.withWriter(w=>{const options=e.options(),signer=options.signer;return w.stageFundingFee({...options,signer:async request=>{const result=await signer(request);signed=true;return result;}},{check:()=>{},refresh:async()=>{refreshes++;if(signed)throw Error('controlled wallet source change');}});}));const saved=await e.journal.withWriter(w=>w.read());return {denied,signed,refreshes,candidates:saved.snapshot.private_material.funding_fee_candidates?.length??0};});expect(result.denied).toBe(true);expect(result.signed).toBe(true);expect(result.refreshes).toBeGreaterThan(0);expect(result.candidates).toBe(0);});

test('fee dispatch source guard after an attempt commit prevents fixture delivery',async({page})=>{const f=await browser(page,'CPFP');const r=await page.evaluate(async()=>{let denied=false;await e.journal.withWriter(async w=>{e.activeWriter=w;e.currentFee=await w.stageFundingFee(e.options());const o=e.options();try{await w.dispatchFundingFee({first_backend:o.first_backend,second_backend:o.second_backend,candidate_context:e.currentFee.context,fee_policy:o.fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',approve:()=>true,clock:()=>e.now},{check:()=>{},refresh:async()=>{const s=await w.read();if(s.snapshot.private_material.funding_fee_attempts?.length)throw Error('controlled source change after attempt');}});}catch{denied=true;}});const s=await e.journal.withWriter(w=>w.read());return {denied,attempts:s.snapshot.private_material.funding_fee_attempts?.length??0,deliveries:s.snapshot.private_material.funding_fee_deliveries?.length??0};});expect(r).toEqual({denied:true,attempts:1,deliveries:0});expect(f.calls.filter(q=>q.op==='fixture_delivery')).toHaveLength(0);});
