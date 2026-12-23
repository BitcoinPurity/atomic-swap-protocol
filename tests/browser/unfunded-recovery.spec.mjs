import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {unfundedEnvironment} from '../helpers/browser-unfunded-recovery.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
let environment;const servers=[],endpoints={},calls=[];
test.beforeAll(async()=>{
 for(const name of ['first','second']){const server=createServer(async(req,res)=>{
  res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}let body='';for await(const part of req)body+=part;const q=JSON.parse(body);calls.push({name,op:q.op});
  const envelope=environment.chainQuery(q,name);
  if(envelope===undefined){res.writeHead(400);res.end('{}');return;}
  res.setHeader('content-type','application/json');res.end(JSON.stringify(envelope));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;}
});
test.afterAll(async()=>{for(const s of servers)await new Promise(resolve=>s.close(resolve));});
async function setup(page,side='SELL',party='maker',role='Initiator',ready=false){
 environment=await unfundedEnvironment(side,party,role,ready);calls.length=0;
 await page.goto('/');await page.exposeFunction('ownershipProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));
 await page.exposeFunction('changePool',()=>environment.changePool());
 await page.exposeFunction('clearPool',()=>{environment.pools.first.length=0;});
 const saved=await environment.writer.read();const configs=Object.fromEntries(['first','second'].map(n=>[n,readerConfig(environment.f.legs[n],{endpoint:endpoints[n]})]));
 await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal:Journal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const key=new Uint8Array(32).fill(23),namespace='89'.repeat(32),record={format:'purity-browser-journal-v2',epoch:'1',revision:d.saved.revision,iv:'19'.repeat(12),ciphertext:''};
  const aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),plain=new TextEncoder().encode(JSON.stringify(d.saved.snapshot));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv:new Uint8Array(12).fill(25),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',namespace,record.epoch,record.revision]))},aes,plain);plain.fill(0);record.ciphertext=Array.from(new Uint8Array(encrypted),b=>b.toString(16).padStart(2,'0')).join('');
  await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('journals');r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put(record,namespace);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=reject;};r.onerror=reject;});
  const journal=await Journal.open(namespace,key,wasm),readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,(...args)=>fetch(...args),()=>r.now)]));
  window.r={...d,wasm,Journal,key,namespace,journal,readers,now:d.now,options:()=>({first_backend:readers.first,second_backend:readers.second,scope:'locally-unfunded',clock:()=>r.now,proof_provider:q=>window.ownershipProof(q),approve:()=>true})};
 },{saved,configs,notice:JSON.stringify(environment.notice),now:environment.f.now});
}

for(const side of ['BUY','SELL'])for(const role of ['Initiator','Participant'])for(const ready of [false,true])test(`Chrome unfunded ${side}/${role}/${ready?'READY':'draft'} recovery retains history and re-isolates cold import`,async({page})=>{
 await setup(page,side,'maker',role,ready);
 const result=await page.evaluate(async()=>{
  const authorized=await r.journal.withWriter(async w=>{
   const before=await w.read(),a=await w.authorizeRecovery(r.options()),after=await w.read(),expected=structuredClone(before.snapshot);
   expected.state.recovery_only=false;expected.runtime.control=after.snapshot.runtime.control;expected.private_material.recovery_authorizations=after.snapshot.private_material.recovery_authorizations;
   if(JSON.stringify(expected)!==JSON.stringify(after.snapshot))throw Error('unfunded authorization changed history');
   const c=r.wasm.BrowserSwapState.recover_authorized(after.snapshot.private_material.signed_context_json,after.snapshot.private_material.local_author_pubkey,JSON.stringify(after.snapshot.runtime.control),JSON.stringify(after.snapshot.private_material.recovery_authorizations.at(-1)));
   try{if(JSON.parse(c.snapshot()).state.funding_released)throw Error('unfunded approval authorized funds');}finally{c.free();}
   return {a,origin:after.snapshot.private_material.recovery_origin,sourceZero:after.snapshot.private_material.recovery_origin.source_revision==='0',outbox:after.snapshot.outbox,ready:after.snapshot.state.ready_sent};
  });
  const backup=await r.journal.exportRecovery(new Uint8Array(32).fill(29));r.journal.close();
  const opened=await r.Journal.open(r.namespace,r.key,r.wasm),cold=await opened.withWriter(w=>w.read());opened.close();
  const {BROWSER_JOURNAL_DB}=await import('/dist/journal.js');await new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase(BROWSER_JOURNAL_DB);req.onsuccess=resolve;req.onerror=reject;req.onblocked=reject;});
  const imported=await r.Journal.importRecovery(r.namespace,r.key,new Uint8Array(32).fill(29),backup,r.wasm),isolated=await imported.withWriter(w=>w.read());
  const approved=await imported.withWriter(async w=>{const a=await w.authorizeRecovery(r.options()),v=await w.read();return {a,history:v.snapshot.private_material.recovery_authorizations.length,origin:v.snapshot.private_material.recovery_origin,outbox:v.snapshot.outbox};});imported.close();
  return {active:authorized.a.recovery_reactivated,funds:authorized.a.funds_authorized,sourceZero:authorized.sourceZero,ready:authorized.ready,coldIsolated:cold.snapshot.state.recovery_only,coldHistory:cold.snapshot.private_material.recovery_authorizations.length,importIsolated:isolated.snapshot.state.recovery_only,reapproved:approved.a.recovery_reactivated,history:approved.history,originSame:JSON.stringify(approved.origin)===JSON.stringify(authorized.origin),outboxSame:JSON.stringify(approved.outbox)===JSON.stringify(authorized.outbox)};
 });
 expect(result).toEqual({active:true,funds:false,sourceZero:!ready,ready,coldIsolated:true,coldHistory:1,importIsolated:true,reapproved:true,history:2,originSame:true,outboxSame:true});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
test('Chrome unfunded final encryption and put cancellation cannot persist a partial authorization',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  const before=await w.read(),checks=[],encrypt=crypto.subtle.encrypt,put=IDBObjectStore.prototype.put;
  for(const mode of ['pool','cancel','put','encrypt']){const stop=new AbortController();let reached=false;
   crypto.subtle.encrypt=async function(...args){reached=true;if(mode==='pool')await window.changePool();if(mode==='cancel')stop.abort();if(mode==='encrypt')throw Error('fixture encryption unavailable');return encrypt.apply(this,args);};
   IDBObjectStore.prototype.put=function(...args){const req=put.apply(this,args);if(mode==='put')stop.abort();return req;};
   try{await w.authorizeRecovery({...r.options(),signal:stop.signal});checks.push(false);}catch{checks.push(reached&&JSON.stringify(before)===JSON.stringify(await w.read()));}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;if(mode==='pool')await window.clearPool();}
  }return checks;
 });r.journal.close();return result;});expect(result).toEqual([true,true,true,true]);
});

for(const mode of ['clear','remove','replace'])test(`ordinary journal cannot clear a preserved watch pause after unfunded control recovery: ${mode}`,async({page})=>{
 await setup(page,'SELL','maker','Initiator',true);
 const result=await page.evaluate(async mode=>{const result=await r.journal.withWriter(async w=>{
  const initial=await w.read(),paused=structuredClone(initial.snapshot);paused.runtime.watch.paused=true;await w.commit(initial.revision,paused);
  await w.authorizeRecovery(r.options());const before=await w.read();if(!before.snapshot.runtime.watch.paused||before.snapshot.state.recovery_only)throw Error('recovery did not preserve independent watch pause');
  const next=structuredClone(before.snapshot);if(mode==='clear')next.runtime.watch.paused=false;if(mode==='remove')delete next.runtime.watch;if(mode==='replace')next.runtime.watch={};let denied=false;try{await w.commit(before.revision,next);}catch{denied=true;}
  return {denied,unchanged:JSON.stringify(before)===JSON.stringify(await w.read())};
 });r.journal.close();return result;},mode);expect(result).toEqual({denied:true,unchanged:true});
});

test('Chrome dedicated watch-resume review preserves encrypted paused state and grants no actions',async({page})=>{
 await setup(page,'SELL','maker','Participant',true);
 const result=await page.evaluate(async()=>{
  const {BrowserSwapWatcher}=await import('/dist/watcher.js');
  const result=await r.journal.withWriter(async w=>{
   const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'second',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
   const before=await w.read(),watcher=new BrowserSwapWatcher(w,s.private_material.signed_context_json,s.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}),review=await watcher.getWatchResumeReview({scope:'locally-unfunded'}),after=await w.read();
   return {format:review.format,isolated:review.review.preserved_state.recovery_only,scope:review.scope,paused:review.preserved_watch.paused,reason:review.pause_causes[0].reason,immutable:Object.isFrozen(review.pause_causes[0])&&Object.isFrozen(review.preserved_watch.legs.first),unchanged:JSON.stringify(before)===JSON.stringify(after),permission:review.watch_reactivation_authorized||review.funds_authorized||review.broadcast_authorized||review.secret_exposure_authorized||review.new_trades_allowed};
  });r.journal.close();return result;
 });
 expect(result).toEqual({format:'purity-browser-watch-resume-review-v1',isolated:true,scope:'locally-unfunded',paused:true,reason:'CHAIN_READ_FAILED',immutable:true,unchanged:true,permission:false});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
test('Chrome dedicated watch review rejects local ABORT before chain queries and preserves the checkpoint',async({page})=>{
 await setup(page,'BUY','maker','Initiator',true);calls.length=0;
 const result=await page.evaluate(async()=>{
  const {BrowserSwapWatcher}=await import('/dist/watcher.js');const result=await r.journal.withWriter(async w=>{
   const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'LOCAL_ABORT',leg:null,round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
   const before=await w.read(),watcher=new BrowserSwapWatcher(w,s.private_material.signed_context_json,s.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now});let rejected=false;try{await watcher.getWatchResumeReview({scope:'locally-unfunded'});}catch(e){rejected=e.message==='nonresumable watch pause';}return {rejected,unchanged:JSON.stringify(before)===JSON.stringify(await w.read())};
  });r.journal.close();return result;
 });expect(result).toEqual({rejected:true,unchanged:true});expect(calls).toEqual([]);
});

for(const mode of ['approve','changed-pool'])test(`Chrome unfunded dedicated watch approval ${mode} preserves the exact paused journal`,async({page})=>{
 await setup(page,'SELL','maker','Participant',true);
 const result=await page.evaluate(async mode=>{
  const {prepareBrowserWatchResumeApproval}=await import('/dist/watch-resume-approval.js');const result=await r.journal.withWriter(async w=>{
   const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'second',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
   const before=await w.read(),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)};let passed=false,rejected=false;
   try{const v=await prepareBrowserWatchResumeApproval(w,r.wasm,{...r.options(),policy,approve:async()=>{if(mode==='changed-pool')await window.changePool();return true;}});const native=JSON.parse(r.wasm.validate_browser_watch_resume_authorization(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(v.record),String(BigInt(before.revision)+1n),w.epoch));passed=native.keys_verified&&native.scope==='locally-unfunded'&&native.watch_reactivation_authorized===false&&v.record.body.watch_review.scope==='locally-unfunded'&&v.record.body.risk.chains.first.funding_proof===null&&v.watch_reactivation_authorized===false;}catch{rejected=true;}
   return {passed,rejected,unchanged:JSON.stringify(before)===JSON.stringify(await w.read())};
  });r.journal.close();return result;
 },mode);expect(result).toEqual({passed:mode==='approve',rejected:mode==='changed-pool',unchanged:true});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
for(const side of ['BUY','SELL'])for(const role of ['Initiator','Participant'])test(`Chrome protected unfunded watch resume ${side}/${role} activates current view and preserves backup provenance`,async({page})=>{
 await setup(page,side,'maker',role,true);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  if(typeof w.authorizeWatchResume!=='function')throw Error('dedicated protected watch resume missing');const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'second',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
  const before=await w.read(),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)},a=await w.authorizeWatchResume({...r.options(),policy}),after=await w.read();
  const {BrowserSwapWatcher}=await import('/dist/watcher.js'),stop=new AbortController();let status;await new BrowserSwapWatcher(w,s.private_material.signed_context_json,s.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}).run(v=>{status=v;stop.abort();},stop.signal);
  return {a,policy,active:!after.snapshot.state.recovery_only&&!after.snapshot.runtime.watch.paused,roundActive:!status.paused&&!status.recovery_only,outboxSame:JSON.stringify(before.snapshot.outbox)===JSON.stringify(after.snapshot.outbox),origin:after.snapshot.private_material.recovery_origin};
 });const backup=await r.journal.exportRecovery(new Uint8Array(32).fill(29));r.journal.close();const {BROWSER_JOURNAL_DB}=await import('/dist/journal.js');await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(BROWSER_JOURNAL_DB);q.onsuccess=resolve;q.onerror=reject;q.onblocked=reject;});const j=await r.Journal.importRecovery(r.namespace,r.key,new Uint8Array(32).fill(29),backup,r.wasm),cold=await j.withWriter(w=>w.read());j.close();return {a:result.a,active:result.active,roundActive:result.roundActive,outboxSame:result.outboxSame,coldIsolated:cold.snapshot.state.recovery_only,history:cold.snapshot.private_material.recovery_authorizations.length,originSame:JSON.stringify(cold.snapshot.private_material.recovery_origin)===JSON.stringify(result.origin)};});
 expect(result).toMatchObject({a:{watch_reactivated:true,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,new_trades_allowed:false},active:true,roundActive:true,outboxSame:true,coldIsolated:true,history:1,originSame:true});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
