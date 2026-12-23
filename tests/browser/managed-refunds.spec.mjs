import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {managedEnvironment} from '../helpers/managed-refunds.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
let environment,recoveryMode;const servers=[],endpoints={},calls=[];
test.beforeAll(async()=>{
 for(const name of ['first','second']){const server=createServer(async(req,res)=>{
  res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}let body='';for await(const part of req)body+=part;const q=JSON.parse(body);calls.push({name,op:q.op});
  const envelope=recoveryMode?environment.chainQuery(q,name):environment.reply(q,name);
  res.setHeader('content-type','application/json');res.end(JSON.stringify(envelope));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;}
});
test.afterAll(async()=>{for(const s of servers)await new Promise(resolve=>s.close(resolve));});
async function setup(page,side='SELL',party='maker',leg='first',paused=false,ordinary=false){
 environment=await managedEnvironment(side,party,leg);const first=await environment.stage();
 if(ordinary){const {BrowserSwapWatcher}=await import('../../web/dist/watcher.js'),{recoveryWasm}=await import('../helpers/browser-recovery-approval.mjs'),v=environment.snapshot(),stop=new AbortController(),watch=new BrowserSwapWatcher(environment.writer,v.private_material.signed_context_json,v.private_material.local_author_pubkey,recoveryWasm,environment.readers,{clock:()=>environment.f.now});await watch.run(()=>stop.abort(),stop.signal);const s=environment.snapshot();delete s.private_material.emergency_refunds;s.runtime.watch.paused=false;s.private_material.queued_refund={format:'purity-browser-refund-queue-v1',writer_epoch:environment.writer.epoch,queued_at_utc:environment.f.now,record:first.body.record};s.outbox.push({action_id:'refund:'+first.txid,kind:'BROADCAST_REFUND',payload:{type:'BROADCAST_REFUND',txid:first.txid,raw_hex:first.raw_hex},acknowledged:false});environment.replace(s);}
 calls.length=0;recoveryMode=true;
 await page.goto('/');await page.exposeFunction('ownershipProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));
 await page.exposeFunction('refundSigner',request=>environment.signer(request));
 await page.exposeFunction('priorInPool',()=>{recoveryMode=false;environment.mempool();});
 await page.exposeFunction('freeInput',()=>{recoveryMode=false;environment.free();});
 const saved=await environment.writer.read();if(paused)saved.snapshot.runtime.watch.paused=true;const configs=Object.fromEntries(['first','second'].map(n=>[n,readerConfig(environment.f.legs[n],{endpoint:endpoints[n]})]));
 await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal:Journal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const key=new Uint8Array(32).fill(23),namespace='89'.repeat(32),record={format:'purity-browser-journal-v2',epoch:'1',revision:d.saved.revision,iv:'19'.repeat(12),ciphertext:''};
  const aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),plain=new TextEncoder().encode(JSON.stringify(d.saved.snapshot));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv:new Uint8Array(12).fill(25),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',namespace,record.epoch,record.revision]))},aes,plain);plain.fill(0);record.ciphertext=Array.from(new Uint8Array(encrypted),b=>b.toString(16).padStart(2,'0')).join('');
  await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('journals');r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put(record,namespace);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=reject;};r.onerror=reject;});
  const journal=await Journal.open(namespace,key,wasm),readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,(...args)=>fetch(...args),()=>r.now)]));
  window.r={...d,wasm,Journal,key,namespace,journal,readers,now:d.now,options:()=>({first_backend:readers.first,second_backend:readers.second,peer_notice_json:d.notice,clock:()=>r.now,proof_provider:q=>window.ownershipProof(q),approve:()=>true})};
 },{saved,configs,notice:JSON.stringify(environment.notice),now:environment.f.now,leg});
}
for(const [leg,ordinary] of [['first',false],['second',false],['first',true]])test(`Chrome ${leg}/${ordinary?'ordinary':'emergency'} recovery projects refunds, protects history and ordinary dispatch sends the latest replacement only`,async({page})=>{
 await setup(page,'SELL','maker',leg,false,ordinary);
 const result=await page.evaluate(async()=>{
  const result=await r.journal.withWriter(async w=>{
   const before=await w.read(),a=await w.authorizeRecovery(r.options()),active=await w.read();
   const first=active.snapshot.private_material.managed_refunds.entries[0];
   if(first.txid!==(before.snapshot.private_material.emergency_refunds?.[0]?.txid??before.snapshot.private_material.queued_refund.record.txid))throw Error('missing managed candidate');
   const denied=[];for(const mutate of [v=>v.private_material.managed_refunds.entries=[],v=>v.outbox.find(a=>a.action_id===first.action_id).payload.raw_hex='00']){const bad=structuredClone(active.snapshot);mutate(bad);try{await w.commit(active.revision,bad);denied.push(false);}catch{denied.push(true);}}
   await window.priorInPool();
   const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
   const replacement={backend:r.readers[r.leg],parameters_json:JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'}),min_fee_increment_sat:'100',fee_policy:fees,clock:()=>r.now,approve:()=>true,signer:q=>window.refundSigner(q)};
   let conflictDenied=false;try{await w.stageRefundReplacement(replacement);}catch{conflictDenied=true;}
   await window.freeInput();const candidate=await w.stageRefundReplacement(replacement),staged=await w.read();
   const {BrowserSwapWatcher}=await import('/dist/watcher.js'),stop=new AbortController();let delivered,approval;
   const watch=new BrowserSwapWatcher(w,staged.snapshot.private_material.signed_context_json,staged.snapshot.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now});
   await watch.run(async()=>{delivered=await watch.dispatchRefund(fees,q=>{approval=q;return true;});stop.abort();},stop.signal);
   const saved=await w.read();return {delivered,conflictDenied,approvedLatest:approval.action_id==='refund:'+candidate.txid,managed: saved.snapshot.private_material.managed_refunds.entries.length,outbox:saved.snapshot.outbox.filter(a=>a.kind==='BROADCAST_REFUND').length,unchanged:before.snapshot.private_material.queued_refund?JSON.stringify(saved.snapshot.private_material.queued_refund)===JSON.stringify(before.snapshot.private_material.queued_refund):JSON.stringify(saved.snapshot.private_material.emergency_refunds[0])===JSON.stringify(before.snapshot.private_material.emergency_refunds[0]),admission:saved.snapshot.private_material.emergency_refund_attempts[0].body.admission,denied,notSettled:!saved.snapshot.state.settled,noAck:saved.snapshot.outbox.every(a=>!a.acknowledged),originRetained:JSON.stringify(saved.snapshot.private_material.recovery_origin)===JSON.stringify(before.snapshot.private_material.recovery_origin),txid:candidate.txid};
  });const backup=await r.journal.exportRecovery(new Uint8Array(32).fill(29));r.journal.close();const cold=await r.Journal.open(r.namespace,r.key,r.wasm),snapshot=await cold.withWriter(w=>w.read());cold.close();const {BROWSER_JOURNAL_DB}=await import('/dist/journal.js');await new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase(BROWSER_JOURNAL_DB);request.onsuccess=resolve;request.onerror=reject;request.onblocked=reject;});const imported=await r.Journal.importRecovery(r.namespace,r.key,new Uint8Array(32).fill(29),backup,r.wasm),restored=await imported.withWriter(w=>w.read());imported.close();return {...result,importedIsolated:restored.snapshot.state.recovery_only,importedHistory:JSON.stringify(restored.snapshot.private_material)===JSON.stringify(snapshot.snapshot.private_material),importedOutbox:JSON.stringify(restored.snapshot.outbox)===JSON.stringify(snapshot.snapshot.outbox),coldIsolated:snapshot.snapshot.state.recovery_only,coldGenerations:snapshot.snapshot.private_material.managed_refunds.entries.length,hasBackup:backup.format==='purity-browser-recovery-backup-v1'};
 });expect(result).toMatchObject({delivered:{state:'unknown',txid:result.txid},conflictDenied:true,approvedLatest:true,managed:2,outbox:2,unchanged:true,admission:'unspent',denied:[true,true],notSettled:true,noAck:true,originRetained:true,coldIsolated:true,coldGenerations:2,importedIsolated:true,importedHistory:true,importedOutbox:true});expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toHaveLength(1);
});
test('Chrome an authorization cancelled during protected refund projection leaves no actions or projection',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{const result=await r.journal.withWriter(async w=>{const before=await w.read(),stop=new AbortController(),put=IDBObjectStore.prototype.put;let attempted=false,denied=false;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);attempted=true;stop.abort();return request;};try{await w.authorizeRecovery({...r.options(),signal:stop.signal});}catch{denied=true;}finally{IDBObjectStore.prototype.put=put;}return {attempted,denied,unchanged:JSON.stringify(before)===JSON.stringify(await w.read())};});r.journal.close();return result;});expect(result).toEqual({attempted:true,denied:true,unchanged:true});expect(calls.some(c=>c.op==='broadcast')).toBe(false);
});
for(const mode of ['deny','nonboolean','spender','cancel'])test(`Chrome managed ordinary refund refuses ${mode} without persisting a sending attempt`,async({page})=>{
 await setup(page);
 const result=await page.evaluate(async mode=>{const result=await r.journal.withWriter(async w=>{
  await w.authorizeRecovery(r.options());await window.freeInput();const s=await w.read(),{BrowserSwapWatcher}=await import('/dist/watcher.js'),stop=new AbortController(),fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};let denied=false,approved=0,unchanged=false;
  const watch=new BrowserSwapWatcher(w,s.snapshot.private_material.signed_context_json,s.snapshot.private_material.local_author_pubkey,r.wasm,r.readers,{clock:()=>r.now});
  await watch.run(async()=>{const before=await w.read();try{await watch.dispatchRefund(fees,async()=>{approved++;if(mode==='spender')await window.priorInPool();if(mode==='cancel')stop.abort();return mode==='deny'?false:mode==='nonboolean'?'yes':true;});}catch{denied=true;}finally{stop.abort();}unchanged=JSON.stringify(before)===JSON.stringify(await w.read());},stop.signal);
  const after=await w.read();return {denied,approved,unchanged,attemptAbsent:after.snapshot.private_material.emergency_refund_attempts===undefined,projection:after.snapshot.private_material.managed_refunds.entries.length};
 });r.journal.close();return result;},mode);expect(result).toEqual({denied:true,approved:1,unchanged:true,attemptAbsent:true,projection:1});expect(calls.some(c=>c.op==='broadcast')).toBe(false);
});
