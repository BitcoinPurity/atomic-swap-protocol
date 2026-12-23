import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {recoveryApprovalEnvironment} from '../helpers/browser-recovery-approval.mjs';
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
async function setup(page,side='SELL',party='maker',leg='first',paused=false){
 environment=await recoveryApprovalEnvironment(side,party,leg);calls.length=0;
 await page.goto('/');await page.exposeFunction('ownershipProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));
 await page.exposeFunction('changePool',()=>environment.changePool());
 const saved=await environment.writer.read();if(paused)saved.snapshot.runtime.watch.paused=true;const configs=Object.fromEntries(['first','second'].map(n=>[n,readerConfig(environment.f.legs[n],{endpoint:endpoints[n]})]));
 await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal:Journal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const key=new Uint8Array(32).fill(23),namespace='89'.repeat(32),record={format:'purity-browser-journal-v2',epoch:'1',revision:d.saved.revision,iv:'19'.repeat(12),ciphertext:''};
  const aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),plain=new TextEncoder().encode(JSON.stringify(d.saved.snapshot));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv:new Uint8Array(12).fill(25),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',namespace,record.epoch,record.revision]))},aes,plain);plain.fill(0);record.ciphertext=Array.from(new Uint8Array(encrypted),b=>b.toString(16).padStart(2,'0')).join('');
  await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('journals');r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put(record,namespace);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=reject;};r.onerror=reject;});
  const journal=await Journal.open(namespace,key,wasm),readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,(...args)=>fetch(...args),()=>r.now)]));
  window.r={...d,wasm,Journal,key,namespace,journal,readers,now:d.now,options:()=>({first_backend:readers.first,second_backend:readers.second,peer_notice_json:d.notice,clock:()=>r.now,proof_provider:q=>window.ownershipProof(q),approve:()=>true})};
 },{saved,configs,notice:JSON.stringify(environment.notice),now:environment.f.now});
}
for(const [side,party,leg] of [['SELL','maker','first'],['BUY','maker','second'],['SELL','taker','second'],['BUY','taker','first']])test(`Chrome protected recovery ${side}/${party}/${leg} persists approval, retains origin and isolates every new owner`,async({page})=>{
 await setup(page,side,party,leg);
 const result=await page.evaluate(async()=>{
  const before=await r.journal.withWriter(async w=>{const b=await w.read();const a=await w.authorizeRecovery(r.options()),after=await w.read();
   const expected=structuredClone(b.snapshot);expected.state.recovery_only=false;expected.runtime.control.state.recovery_only=false;expected.private_material.recovery_authorizations=after.snapshot.private_material.recovery_authorizations;
   if(JSON.stringify(expected)!==JSON.stringify(after.snapshot))throw Error('authorization changed unrelated history');
   if(a.revision!==after.revision||!Object.isFrozen(a))throw Error('wrong atomic checkpoint');
   const history=after.snapshot.private_material.recovery_authorizations,control=r.wasm.BrowserSwapState.recover_authorized(after.snapshot.private_material.signed_context_json,after.snapshot.private_material.local_author_pubkey,JSON.stringify(after.snapshot.runtime.control),JSON.stringify(history.at(-1)));
   try{if(JSON.parse(control.snapshot()).state.recovery_only)throw Error('Native restore remained isolated');}finally{control.free();}
   const denied=[];for(const mutate of [v=>v.private_material.recovery_authorizations=[],v=>v.private_material.recovery_authorizations.push(history[0]),v=>v.private_material.recovery_origin.state_digest='ab'.repeat(32)]){const bad=structuredClone(after.snapshot);mutate(bad);try{await w.commit(after.revision,bad);denied.push(false);}catch{denied.push(true);}}
   return {a,origin:after.snapshot.private_material.recovery_origin,history:history.length,denied,revision:after.revision,outbox:after.snapshot.outbox};
  });
  const sameOwner=await r.journal.withWriter(w=>w.read());const backup=await r.journal.exportRecovery(new Uint8Array(32).fill(29));r.journal.close();
  const opened=await r.Journal.open(r.namespace,r.key,r.wasm),cold=await opened.withWriter(w=>w.read());opened.close();
  const {BROWSER_JOURNAL_DB}=await import('/dist/journal.js');await new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase(BROWSER_JOURNAL_DB);req.onsuccess=resolve;req.onerror=reject;req.onblocked=reject;});
  const imported=await r.Journal.importRecovery(r.namespace,r.key,new Uint8Array(32).fill(29),backup,r.wasm),restored=await imported.withWriter(w=>w.read());
  const reapproved=await imported.withWriter(async w=>{const a=await w.authorizeRecovery(r.options()),v=await w.read();return {reactivated:a.recovery_reactivated,history:v.snapshot.private_material.recovery_authorizations.length,origin:v.snapshot.private_material.recovery_origin,outbox:v.snapshot.outbox};});imported.close();
  return {a:before.a,origin:before.origin,history:before.history,denied:before.denied,sameOwnerActive:!sameOwner.snapshot.state.recovery_only,coldIsolated:cold.snapshot.state.recovery_only,coldHistory:cold.snapshot.private_material.recovery_authorizations.length,coldOrigin:JSON.stringify(cold.snapshot.private_material.recovery_origin)===JSON.stringify(before.origin),importedIsolated:restored.snapshot.state.recovery_only,importedOrigin:JSON.stringify(restored.snapshot.private_material.recovery_origin)===JSON.stringify(before.origin),reapproved:{...reapproved,origin:JSON.stringify(reapproved.origin)===JSON.stringify(before.origin),outbox:JSON.stringify(reapproved.outbox)===JSON.stringify(before.outbox)}};
 });
 expect(result.a).toMatchObject({format:'purity-browser-recovery-authorization-result-v1',recovery_reactivated:true,new_trades_allowed:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});expect(result).toMatchObject({history:1,denied:[true,true,true],sameOwnerActive:true,coldIsolated:true,coldHistory:1,coldOrigin:true,importedIsolated:true,importedOrigin:true,reapproved:{reactivated:true,history:2,origin:true,outbox:true}});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
test('Chrome encryption-boundary chain change, cancellation, UTC expiry and failed encryption preserve the isolated checkpoint',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{
  const failures=await r.journal.withWriter(async w=>{
   const before=await w.read(),failures=[],encrypt=crypto.subtle.encrypt;
   for(const mode of ['pool','abort','expiry','encryption']){const stop=new AbortController();let altered=false;const start=r.now;
    crypto.subtle.encrypt=async function(...args){if(!altered){altered=true;if(mode==='pool')await window.changePool();if(mode==='abort')stop.abort();if(mode==='expiry')r.now=String(BigInt(r.now)+31n);if(mode==='encryption')throw Error('fixture encryption failure');}return encrypt.apply(this,args);};
    try{await w.authorizeRecovery({...r.options(),signal:stop.signal});failures.push(false);}catch{const now=await w.read();failures.push(altered&&JSON.stringify(now)===JSON.stringify(before));}finally{crypto.subtle.encrypt=encrypt;r.now=start;}
   }return failures;
  });r.journal.close();return failures;
 });expect(result).toEqual([true,true,true,true]);
});
test('Chrome declined and nonboolean approvals and ordinary activation leave protected history absent',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{const b=await w.read(),checks=[];checks.push(await w.authorizeRecovery({...r.options(),approve:()=>false})===null);for(const answer of ['yes',1,null]){try{await w.authorizeRecovery({...r.options(),approve:()=>answer});checks.push(false);}catch{checks.push(true);}}const bad=structuredClone(b.snapshot);bad.state.recovery_only=false;try{await w.commit(b.revision,bad);checks.push(false);}catch{checks.push(true);}checks.push(JSON.stringify(b)===JSON.stringify(await w.read()));return checks;});r.journal.close();return result;});expect(result).toEqual(Array(6).fill(true));
});
test('Chrome cancellation in the IndexedDB put callback rolls back the authorization ciphertext atomically',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  const before=await w.read(),stop=new AbortController(),put=IDBObjectStore.prototype.put;let attempted=false,denied=false;
  IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);attempted=true;stop.abort();return request;};
  try{await w.authorizeRecovery({...r.options(),signal:stop.signal});}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;}
  return {attempted,denied,unchanged:JSON.stringify(before)===JSON.stringify(await w.read())};
 });r.journal.close();return result;});expect(result).toEqual({attempted:true,denied:true,unchanged:true});
});
test('Chrome an escaped writer cannot approve or mutate a recovery after its exclusive scope ends',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{let escaped;await r.journal.withWriter(w=>{escaped=w;});let requested=false,denied=false;try{await escaped.authorizeRecovery({...r.options(),proof_provider:()=>{requested=true;throw Error('unexpected proof');}});}catch{denied=true;}const v=await r.journal.withWriter(w=>w.read());r.journal.close();return {requested,denied,isolated:v.snapshot.state.recovery_only,historyAbsent:v.snapshot.private_material.recovery_authorizations===undefined};});expect(result).toEqual({requested:false,denied:true,isolated:true,historyAbsent:true});
});

test('Chrome recovery approval retains a historical risk pause and watcher processing returns to isolation',async({page})=>{
 await setup(page,'SELL','maker','first',true);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  const a=await w.authorizeRecovery(r.options()),active=await w.read();
  const {BrowserSwapWatcher}=await import('/dist/watcher.js'),stop=new AbortController();let status;
  await new BrowserSwapWatcher(w,active.snapshot.private_material.signed_context_json,active.snapshot.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}).run(s=>{status=s;stop.abort();},stop.signal);
  const next=await w.read();return {activated:a.recovery_reactivated,pauseRetained:active.snapshot.runtime.watch.paused,watchPaused:status.paused,watchIsolated:status.recovery_only,isolated:next.snapshot.state.recovery_only,originRetained:JSON.stringify(next.snapshot.private_material.recovery_origin)===JSON.stringify(active.snapshot.private_material.recovery_origin),historyRetained:next.snapshot.private_material.recovery_authorizations.length===1};
 });r.journal.close();return result;});expect(result).toEqual({activated:true,pauseRetained:true,watchPaused:true,watchIsolated:true,isolated:true,originRetained:true,historyRetained:true});
});

for(const [side,party,leg] of [['SELL','maker','first'],['BUY','maker','second']])test(`Chrome funded watch-risk review ${side}/${leg} retains complete candidates and paused source`,async({page})=>{
 await setup(page,side,party,leg);
 const result=await page.evaluate(async()=>{
  const {BrowserSwapWatcher}=await import('/dist/watcher.js');const result=await r.journal.withWriter(async w=>{
   const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_REORG',leg:'first',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];s.runtime.watch.legs.first.reorg_seen=true;await w.commit(initial.revision,s);
   const before=await w.read(),watcher=new BrowserSwapWatcher(w,s.private_material.signed_context_json,s.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}),v=await watcher.getWatchResumeReview({scope:'funded',peer_notice_json:r.notice});
   return {scope:v.scope,isolated:v.review.preserved_state.recovery_only,paused:v.preserved_watch.paused,reorg:v.preserved_watch.legs.first.reorg_seen,reason:v.pause_causes[0].reason,contracts:[v.review.chains.first.contract.status,v.review.chains.second.contract.status],candidates:v.review.chains.first.candidate_scan.candidates.length+v.review.chains.second.candidate_scan.candidates.length,unchanged:JSON.stringify(before)===JSON.stringify(await w.read()),permission:v.watch_reactivation_authorized||v.funds_authorized||v.broadcast_authorized||v.secret_exposure_authorized};
  });r.journal.close();return result;
 });expect(result).toEqual({scope:'funded',isolated:true,paused:true,reorg:true,reason:'CHAIN_REORG',contracts:['confirmed_no_confirmed_spend','confirmed_no_confirmed_spend'],candidates:1,unchanged:true,permission:false});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});

for(const [side,party,leg] of [['SELL','maker','first'],['BUY','maker','second']])test(`Chrome dedicated watch approval ${side}/${leg} verifies fresh keys and leaves the encrypted source paused`,async({page})=>{
 await setup(page,side,party,leg);
 const result=await page.evaluate(async()=>{
  const {prepareBrowserWatchResumeApproval}=await import('/dist/watch-resume-approval.js');const result=await r.journal.withWriter(async w=>{
   const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'first',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
   const before=await w.read(),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)};let proved=false,approved=false;
   const evidence=await prepareBrowserWatchResumeApproval(w,r.wasm,{...r.options(),scope:'funded',policy,proof_provider:async q=>{if(q.purpose!=='local-watch-resume-ownership')throw Error('wrong proof purpose');proved=true;return window.ownershipProof(q);},approve:q=>{if(!proved||q.operation!=='APPROVE_WATCH_RESUME'||!Object.isFrozen(q.body.risk.policy))throw Error('wrong independent approval');approved=true;return true;}});
   const native=JSON.parse(r.wasm.validate_browser_watch_resume_authorization(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(evidence.record),String(BigInt(before.revision)+1n),w.epoch));let ordinaryRejected=false;try{r.wasm.validate_browser_recovery_authorization(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(evidence.record),'99',w.epoch);}catch{ordinaryRejected=true;}
   return {nativeValidated:native.keys_verified&&native.scope==='funded'&&!native.watch_reactivation_authorized,ordinaryRejected,proved,approved,format:evidence.format,kind:evidence.record.body.kind,confirmed:evidence.record.body.risk.chains.first.funding_proof.confirmations,unchanged:JSON.stringify(before)===JSON.stringify(await w.read()),permission:evidence.watch_reactivation_authorized||evidence.funds_authorized||evidence.broadcast_authorized||evidence.secret_exposure_authorized};
  });r.journal.close();return result;
 });expect(result).toEqual({nativeValidated:true,ordinaryRejected:true,proved:true,approved:true,format:'purity-browser-watch-resume-approval-v1',kind:'browser-watch-resume-authorization-v1',confirmed:'1',unchanged:true,permission:false});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});

for(const [side,party,leg] of [['SELL','maker','first'],['BUY','maker','second'],['SELL','taker','second'],['BUY','taker','first']])test(`Chrome protected watch resume ${side}/${party}/${leg} preserves history, runs active and re-isolates cold`,async({page})=>{
 await setup(page,side,party,leg);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  if(typeof w.authorizeWatchResume!=='function')throw Error('dedicated protected watch resume missing');
  const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch.legs.first.reorg_seen=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_REORG',leg:'first',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];s.runtime.funding_confirmation_lost=true;s.runtime.funding_confirmation_risk_round=s.runtime.watch.round;await w.commit(initial.revision,s);
  const before=await w.read(),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)};
  const a=await w.authorizeWatchResume({...r.options(),scope:'funded',policy}),active=await w.read(),history=active.snapshot.private_material.recovery_authorizations;
  if(JSON.stringify(history.at(-1).body.watch_review.preserved_watch)!==JSON.stringify(before.snapshot.runtime.watch))throw Error('source watch was changed');
  const guard=[];for(const mutate of [x=>delete x.runtime.watch_resume_context,x=>x.runtime.watch_resume_context='ab'.repeat(32),x=>x.runtime.funding_confirmation_lost=false,x=>x.private_material.recovery_authorizations=[],x=>delete x.runtime.funding_confirmation_risk_round,x=>x.runtime.funding_confirmation_risk_round='0',x=>x.runtime.funding_confirmation_risk_round=String(BigInt(x.runtime.watch.round)+1n)]){const x=structuredClone(active.snapshot);mutate(x);try{await w.commit(active.revision,x);guard.push(false);}catch{guard.push(true);}}
  const {BrowserSwapWatcher}=await import('/dist/watcher.js'),stop=new AbortController();let status;await new BrowserSwapWatcher(w,s.private_material.signed_context_json,s.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}).run(v=>{status=v;stop.abort();},stop.signal);
  const after=await w.read();return {a,history:history.length,paused:active.snapshot.runtime.watch.paused,reorg:active.snapshot.runtime.watch.legs.first.reorg_seen,lost:active.snapshot.runtime.funding_confirmation_lost,sourceCauses:JSON.stringify(active.snapshot.runtime.watch_pause_causes)===JSON.stringify(before.snapshot.runtime.watch_pause_causes),outbox:JSON.stringify(after.snapshot.outbox)===JSON.stringify(before.snapshot.outbox),activeAfterRound:!status.paused&&!status.recovery_only,guard,origin:after.snapshot.private_material.recovery_origin};
 });r.journal.close();const coldJournal=await r.Journal.open(r.namespace,r.key,r.wasm),cold=await coldJournal.withWriter(w=>w.read());coldJournal.close();return {...result,coldIsolated:cold.snapshot.state.recovery_only,coldHistory:cold.snapshot.private_material.recovery_authorizations.length,originSame:JSON.stringify(cold.snapshot.private_material.recovery_origin)===JSON.stringify(result.origin)};});
 expect(result).toMatchObject({a:{format:'purity-browser-watch-resume-result-v1',watch_reactivated:true,new_trades_allowed:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false},history:1,paused:false,reorg:false,lost:true,sourceCauses:true,outbox:true,activeAfterRound:true,guard:Array(7).fill(true),coldIsolated:true,coldHistory:1,originSame:true});expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});
test('Chrome watch resume rejects changes after encryption, failed storage, expired consent and escaped writers without partial checkpoint',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{
  if(typeof w.authorizeWatchResume!=='function')throw Error('dedicated protected watch resume missing');const initial=await w.read(),s=structuredClone(initial.snapshot);s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'first',round:s.runtime.watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(initial.revision,s);
  const before=await w.read(),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)},checks=[],encrypt=crypto.subtle.encrypt,put=IDBObjectStore.prototype.put;
  for(const mode of ['pool','cancel','expiry','encrypt','put']){const start=r.now,stop=new AbortController();let reached=false;crypto.subtle.encrypt=async function(...args){reached=true;if(mode==='pool')await window.changePool();if(mode==='cancel')stop.abort();if(mode==='expiry')r.now=String(BigInt(r.now)+31n);if(mode==='encrypt')throw Error('fixture encryption failure');return encrypt.apply(this,args);};IDBObjectStore.prototype.put=function(...args){const q=put.apply(this,args);if(mode==='put')stop.abort();return q;};try{await w.authorizeWatchResume({...r.options(),scope:'funded',policy,signal:stop.signal});checks.push(false);}catch{checks.push(reached&&JSON.stringify(before)===JSON.stringify(await w.read()));}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;r.now=start;}}
  checks.push(await w.authorizeWatchResume({...r.options(),scope:'funded',policy,approve:()=>false})===null);return {checks,policy};
 });let escaped;await r.journal.withWriter(w=>{escaped=w;});let proofRequested=false,rejected=false;try{await escaped.authorizeWatchResume({...r.options(),scope:'funded',policy:result.policy,proof_provider:()=>{proofRequested=true;throw Error('unexpected keys');}});}catch{rejected=true;}r.journal.close();return {checks:result.checks,proofRequested,rejected};});expect(result).toEqual({checks:Array(6).fill(true),proofRequested:false,rejected:true});
});

for(const [side,party,leg] of [['SELL','maker','first'],['BUY','maker','second']])test(`Chrome archives signed first spend tips through protected watch resume and cold reopen ${side}/${leg}`,async({page})=>{
 await setup(page,side,party,leg);
 const result=await page.evaluate(async()=>{
  let original,checkpoint;
  await r.journal.withWriter(async w=>{
   const before=await w.read(),s=structuredClone(before.snapshot),terms=JSON.parse(s.private_material.signed_context_json).accept.payload.settlement,reader=r.readers.first,owned=await reader.getVerifiedSnapshot(),d=await reader.discoverConfirmedScript(owned,s.runtime.watch.legs.first.script_pubkey,'1'),out=d.matches.find(o=>o.amount_sat===terms.first.amount);
   if(!out)throw Error('funding observation fixture missing');
   const {confirmations,chain_status,spend,...known}=out,watch=s.runtime.watch,first=watch.legs.first;
   if(!first.known_outputs.some(o=>o.txid===known.txid&&o.vout===known.vout&&o.creation_block_hash===known.creation_block_hash))first.known_outputs.push(known);
   original={outpoint_txid:out.txid,outpoint_vout:out.vout,txid:'ab'.repeat(32),block_hash:'cd'.repeat(32),height:out.creation_height,first_tip:{tip_hash:d.tip_hash,tip_height:d.tip_height,tip_chainwork:d.tip_chainwork,observed_at_utc:watch.checked_at_utc}};
   first.known_spends.push(original);first.reorg_seen=true;watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_REORG',leg:'first',round:watch.round,observed_at_utc:r.now,tip_hash:null}];await w.commit(before.revision,s);
   const c={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(c),second:structuredClone(c)};
   await w.authorizeWatchResume({...r.options(),scope:'funded',policy});const current=await w.read();checkpoint=current.snapshot.private_material.recovery_authorizations.at(-1);
  });r.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(r.namespace,r.key,r.wasm);
  try{return await j.withWriter(async w=>{const cold=await w.read(),record=cold.snapshot.private_material.recovery_authorizations.at(-1);let source=null;if(cold.snapshot.state.role==='Participant'){const {BrowserSwapWatcher}=await import('/dist/watcher.js');source=await new BrowserSwapWatcher(w,cold.snapshot.private_material.signed_context_json,cold.snapshot.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now}).getSettlementSourceCatalogue();if(JSON.stringify(await w.read())!==JSON.stringify(cold))throw Error('source catalogue changed cold journal');}return {sourceArchive:source?.recovery_authorizations.at(-1)??null,sourceFrozen:source===null||Object.isFrozen(source.recovery_authorizations.at(-1).body.watch_review.preserved_watch),retained:JSON.stringify(record)===JSON.stringify(checkpoint),original,archived:checkpoint.body.watch_review.preserved_watch.legs.first.known_spends[0],restored:record.body.watch_review.preserved_watch.legs.first.known_spends[0],isolated:cold.snapshot.state.recovery_only,tip:record.body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip.tip_hash};});}finally{j.close();}
 });expect(result.retained).toBe(true);expect(result.archived).toEqual(result.original);expect(result.restored).toEqual(result.original);expect(result.sourceFrozen).toBe(true);if(leg==='second')expect(result.sourceArchive.body.watch_review.preserved_watch.legs.first.known_spends[0]).toEqual(result.original);expect(result.isolated).toBe(true);expect(result.tip).toMatch(/^[0-9a-f]{64}$/);expect(calls.some(c=>['broadcast','funding_preflight'].includes(c.op))).toBe(false);
});

test('SDK optional recovery source guard rejects a changed owner after encryption before protected CAS',async({page})=>{await setup(page);const result=await page.evaluate(async()=>r.journal.withWriter(async writer=>{const before=await writer.read(),encrypt=crypto.subtle.encrypt;let changed=false,refreshed=0,denied=false;crypto.subtle.encrypt=async function(algorithm,...rest){const value=await encrypt.call(this,algorithm,...rest);if(new TextDecoder().decode(algorithm.additionalData??new Uint8Array()).startsWith('["Purity/BrowserJournal/v2"'))changed=true;return value;};try{await writer.authorizeRecovery(r.options(),{check:()=>{if(changed)throw Error('owner source changed');},refresh:async()=>{refreshed++;if(changed)throw Error('owner source changed');}});}catch{denied=true;}finally{crypto.subtle.encrypt=encrypt;}return {changed,refreshed:refreshed>0,denied,unchanged:JSON.stringify(await writer.read())===JSON.stringify(before)};}));expect(result).toEqual({changed:true,refreshed:true,denied:true,unchanged:true});});
