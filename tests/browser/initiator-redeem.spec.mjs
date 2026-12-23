import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {environment,fees} from '../helpers/initiator-reader.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
async function setup(page,side='SELL',role='maker',kind='mempool'){
 const e=environment(side,role,kind),x=e.x,control=new wasm.BrowserSwapState(x.context,x.actor),checkpoint=JSON.parse(control.snapshot());control.free();checkpoint.state={...checkpoint.state,ready_sent:true,peer_ready:true,watch_installed:true,funding_released:true,secret_exposure_possible:true};
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(x.context,x.raw,x.actor,x.at)),ready=JSON.parse(x.raw).funding,source={trade_id:checkpoint.trade_id,agreement_id:checkpoint.agreement_id,state:{...checkpoint.state,recovery_only:false},private_material:{signed_context_json:x.context,local_author_pubkey:x.actor,frozen_funding:{...frozen,request_json:x.raw,frozen_at_utc:x.at},observed_mempool_preimage:x.knowledge,private_peer_funding_notice:{inner_event_json:JSON.stringify(x.notice)}},runtime:{control:checkpoint,local_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey===x.actor)),peer_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey!==x.actor)),public_mempool_preimage_observed:true},outbox:[]};
 if(kind==='confirmed'){
  delete source.private_material.observed_mempool_preimage;delete source.runtime.public_mempool_preimage_observed;
  const o=x.knowledge.funding_observation,p=o.funding.spend;source.private_material.funding_spend_1=x.knowledge;source.private_material.observed_secret={format:'purity-browser-observed-secret-v1',trade_id:o.trade_id,agreement_id:o.agreement_id,secret_hash:x.knowledge.secret_hash,secret_hex:x.knowledge.secret_hex,source_txid:x.knowledge.spending_txid,source_wtxid:x.knowledge.spending_wtxid,source_block_hash:p.block_hash,source_height:p.height,observed_at_utc:o.checked_at_utc};source.runtime.public_secret_observed=true;
 }
 await page.goto('/');await page.exposeFunction('initiatorQuery',async q=>JSON.stringify(await (await e.fetcher('',{body:JSON.stringify(q)})).json()));
 await page.exposeFunction('initiatorSign',r=>{expect(JSON.stringify(r)).not.toContain('07'.repeat(32));return x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json});});
 await page.evaluate(async({source,config,parameters,now,fees})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
  const initial=structuredClone(source);initial.state={...source.state,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false};initial.private_material={signed_context_json:source.private_material.signed_context_json,local_author_pubkey:source.private_material.local_author_pubkey};initial.runtime={};
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(23),journal=await BrowserSwapJournal.create(id,key,initial,wasm);
  window.e={wasm,journal,id,key,now,fees,parameters};e.reader=new BrowserChainBackend(config,wasm,async(_url,o)=>new Response(await window.initiatorQuery(JSON.parse(o.body)),{headers:{'content-type':'application/json'}}),()=>e.now);
  await journal.withWriter(async w=>{let v=await w.read();await w.commit(v.revision,source);v=await w.read();v.snapshot.state.recovery_only=true;await w.commit(v.revision,v.snapshot);});
  e.options=()=>({backend:e.reader,parameters_json:JSON.stringify(e.parameters),creation_height:'102',fee_policy:e.fees,clock:()=>e.now,approve:()=>true,signer:r=>window.initiatorSign(r)});
 },{source,config:readerConfig(x.f.legs.second),parameters:x.parameters,now:x.f.now,fees});return e;
}
for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed'])test(`encrypted ${side} ${role} ${kind} initiator staging and cold reopening preserve recovery, control and known secret without granting ordinary permissions`,async({page})=>{
  await setup(page,side,role,kind);
  const result=await page.evaluate(async()=>{
   const before=await e.journal.withWriter(w=>w.read()),c=await e.journal.withWriter(w=>w.stageInitiatorRedeem(e.options())),saved=await e.journal.withWriter(w=>w.read());
   let denied=false;await e.journal.withWriter(async w=>{const v=await w.read();v.snapshot.private_material.initiator_redeems.push(c);try{await w.commit(v.revision,v.snapshot);}catch{denied=true;}});
   e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js');e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const reopened=await e.journal.withWriter(w=>w.read());
   const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);q.onerror=reject;});const sealed=await new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});db.close();
   return {denied,count:reopened.snapshot.private_material.initiator_redeems.length,recovery:reopened.snapshot.state.recovery_only,stateSame:JSON.stringify(saved.snapshot.state)===JSON.stringify(before.snapshot.state),controlSame:JSON.stringify(saved.snapshot.runtime)===JSON.stringify(before.snapshot.runtime),secretSame:JSON.stringify([saved.snapshot.private_material.observed_mempool_preimage,saved.snapshot.private_material.observed_secret,saved.snapshot.private_material.funding_spend_1])===JSON.stringify([before.snapshot.private_material.observed_mempool_preimage,before.snapshot.private_material.observed_secret,before.snapshot.private_material.funding_spend_1]),outboxSame:JSON.stringify(saved.snapshot.outbox)===JSON.stringify(before.snapshot.outbox),ciphertextOnly:!JSON.stringify(sealed).includes(c.record.signed_tx_hex)};
  });expect(result).toEqual({denied:true,count:1,recovery:true,stateSame:true,controlSame:true,secretSame:true,outboxSame:true,ciphertextOnly:true});
});
for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed'])test(`encrypted ${side} ${role} ${kind} initiator dispatch saves attempt before upload and retains recovery after unknown delivery`,async({page})=>{
 const fixture=await setup(page,side,role,kind);fixture.mode('unknown');
 await page.exposeFunction('initiatorCandidate',r=>fixture.setRecord(r));
 await page.evaluate(async()=>{
  e.history=async()=>{
   const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);q.onerror=reject;});const r=await new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});db.close();
   const hex=v=>Uint8Array.from(v.match(/../g),b=>parseInt(b,16)),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['decrypt']),plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(r.iv),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,r.epoch,r.revision])),tagLength:128},key,hex(r.ciphertext));return JSON.parse(new TextDecoder().decode(plain));
  };
  const candidate=await e.journal.withWriter(w=>w.stageInitiatorRedeem(e.options()));await window.initiatorCandidate(candidate.record);
 });
 let uploads=0;
 fixture.onRead(async q=>{if(q.op==='electrum_redeem_broadcast'){const facts=await page.evaluate(async()=>{const s=await e.history();return {attempts:s.private_material.initiator_redeem_attempts?.length??0,deliveries:s.private_material.initiator_redeem_deliveries?.length??0,recovery:s.state.recovery_only,settled:s.state.settled};});expect(facts).toEqual({attempts:1,deliveries:0,recovery:true,settled:false});uploads++;}});
 fixture.x.f.legs.first.headers=[];fixture.x.f.legs.first.blocks=[];
 const result=await page.evaluate(async()=>{
  const before=await e.journal.withWriter(w=>w.read());let denied=false;
  const base={backend:e.reader,fee_policy:e.fees,max_fee_sat:'1000',clock:()=>e.now};
  await e.journal.withWriter(async w=>{try{await w.dispatchInitiatorRedeem({...base,approve:()=>false});}catch{denied=true;}});
  const outcome=await e.journal.withWriter(w=>w.dispatchInitiatorRedeem({...base,approve:r=>{if(r.operation!=='BROADCAST_INITIATOR_REDEEM'||!Object.isFrozen(r.review)||JSON.stringify(r).includes('07'.repeat(32)))throw Error('secret in public approval');return true;}}));
  const saved=await e.journal.withWriter(w=>w.read());e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js');e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const cold=await e.journal.withWriter(w=>w.read());
  return {denied,outcome:outcome.state,attempts:cold.snapshot.private_material.initiator_redeem_attempts.length,deliveries:cold.snapshot.private_material.initiator_redeem_deliveries.length,recovery:cold.snapshot.state.recovery_only,stateSame:JSON.stringify(before.snapshot.state)===JSON.stringify(saved.snapshot.state),runtimeSame:JSON.stringify(before.snapshot.runtime)===JSON.stringify(saved.snapshot.runtime),outboxSame:JSON.stringify(before.snapshot.outbox)===JSON.stringify(saved.snapshot.outbox)};
 });expect(result).toEqual({denied:true,outcome:'unknown',attempts:1,deliveries:1,recovery:true,stateSame:true,runtimeSame:true,outboxSame:true});expect(uploads).toBe(1);
});

test('authenticated initiator recovery rejects changed version, authority, public knowledge and lineage before takeover',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{
  await e.journal.withWriter(w=>w.stageInitiatorRedeem(e.options()));e.journal.close();
  const {BrowserSwapJournal}=await import('/dist/journal.js'),db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const read=()=>new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const write=r=>new Promise((resolve,reject)=>{const tx=db.transaction('journals','readwrite');tx.objectStore('journals').put(r,e.id);tx.oncomplete=resolve;tx.onabort=reject;});
  const original=await read(),hex=v=>Uint8Array.from(v.match(/../g),b=>parseInt(b,16)),toHex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join(''),enc=new TextEncoder(),aad=enc.encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,original.epoch,original.revision])),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['encrypt','decrypt']);
  const plain=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(original.iv),additionalData:aad,tagLength:128},key,hex(original.ciphertext))));
  const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;
  const mutations=[s=>{const h=s.private_material.initiator_redeems[0].review.assessment.node_hint;h.node_version=h.node_version==='310100'?'290400':'310100';},s=>s.private_material.initiator_redeems[0].review.assessment.node_hint.funds_authorized=true,s=>s.private_material.initiator_redeems[0].record.plan.extra='invalid',s=>s.private_material.initiator_redeems[0].record.signed_tx_hex='00',s=>s.private_material.observed_mempool_preimage.secret_hex='00'.repeat(32),s=>s.private_material.initiator_redeems[0].review.journal_revision=original.revision,s=>s.private_material.initiator_redeems[0].review.extra='unknown'];
  let refused=0,unchanged=0;
  for(const mutate of mutations){
   const changed=structuredClone(plain);mutate(changed);const c=changed.private_material.initiator_redeems[0],tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserInitiatorRedeemStage/v1'))),body=enc.encode(JSON.stringify(sort(c.review))),message=new Uint8Array(64+body.length);message.set(tag);message.set(tag,32);message.set(body,64);c.context=toHex(await crypto.subtle.digest('SHA-256',message));
   const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad,tagLength:128},key,enc.encode(JSON.stringify(changed))),sealed={...original,iv:toHex(iv),ciphertext:toHex(cipher)};await write(sealed);
   const j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);try{await j.withWriter(()=>{});}catch{refused++;}j.close();if(JSON.stringify(await read())===JSON.stringify(sealed))unchanged++;
  }
  await write(original);db.close();e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const valid=await e.journal.withWriter(w=>w.read());return {refused,unchanged,count:valid.snapshot.private_material.initiator_redeems.length};
 });expect(result).toEqual({refused:7,unchanged:7,count:1});
});

for(const fault of ['stage','attempt','delivery'])test(`encrypted initiator ${fault} storage failure preserves public knowledge and does not invent delivery`,async({page})=>{
 const fixture=await setup(page);fixture.mode('unknown');let uploads=0;
 fixture.onRead(q=>{if(q.op==='electrum_redeem_broadcast')uploads++;});
 await page.exposeFunction('initiatorCandidate',r=>fixture.setRecord(r));
 if(fault!=='stage')await page.evaluate(async()=>{const c=await e.journal.withWriter(w=>w.stageInitiatorRedeem(e.options()));await window.initiatorCandidate(c.record);});
 const result=await page.evaluate(async fault=>{
  const before=await e.journal.withWriter(w=>w.read());let failed=false,writes=0;
  try{await e.journal.withWriter(async w=>{
   const original=IDBObjectStore.prototype.put;
   IDBObjectStore.prototype.put=function(...args){if(this.name==='journals'&&args[1]===e.id&&++writes===(fault==='delivery'?2:1))throw Error('test journal write failure');return original.apply(this,args);};
   try{if(fault==='stage')await w.stageInitiatorRedeem(e.options());else await w.dispatchInitiatorRedeem({backend:e.reader,fee_policy:e.fees,max_fee_sat:'1000',clock:()=>e.now,approve:()=>true});}
   finally{IDBObjectStore.prototype.put=original;}
  });}catch{failed=true;}
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js');e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const cold=await e.journal.withWriter(w=>w.read());
  return {failed,writes,candidates:cold.snapshot.private_material.initiator_redeems?.length??0,attempts:cold.snapshot.private_material.initiator_redeem_attempts?.length??0,deliveries:cold.snapshot.private_material.initiator_redeem_deliveries?.length??0,recovery:cold.snapshot.state.recovery_only,settled:cold.snapshot.state.settled,knownSame:JSON.stringify(cold.snapshot.private_material.observed_mempool_preimage)===JSON.stringify(before.snapshot.private_material.observed_mempool_preimage),controlSame:JSON.stringify(cold.snapshot.runtime.control)===JSON.stringify(before.snapshot.runtime.control),outboxSame:JSON.stringify(cold.snapshot.outbox)===JSON.stringify(before.snapshot.outbox)};
 },fault);
 expect(result).toEqual({failed:true,writes:fault==='delivery'?2:1,candidates:fault==='stage'?0:1,attempts:fault==='delivery'?1:0,deliveries:0,recovery:true,settled:false,knownSame:true,controlSame:true,outboxSame:true});expect(uploads).toBe(fault==='delivery'?1:0);
});
