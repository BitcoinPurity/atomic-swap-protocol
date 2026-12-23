import {test,expect} from '@playwright/test';

const id='b1'.repeat(32),initial={trade_id:'a1'.repeat(32),agreement_id:'a2'.repeat(32),state:{role:'Initiator',ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false},private_material:{fixture_secret:'07'.repeat(32),fixture_key:'08'.repeat(32)},runtime:{},outbox:[]};
async function setup(page){await page.goto('/');await page.evaluate(async({id,initial})=>{const {BrowserSwapJournal}=await import('/dist/journal.js');window.b={Journal:BrowserSwapJournal,id,initial,key:new Uint8Array(32).fill(9),backupKey:new Uint8Array(32).fill(10),destinationKey:new Uint8Array(32).fill(11),rejected:async f=>{try{await f();return false;}catch{return true;}}};}, {id,initial});}
async function backup(page){await setup(page);return page.evaluate(async()=>{const j=await b.Journal.create(b.id,b.key,b.initial);await j.withWriter(async w=>{const v=await w.read();Object.assign(v.snapshot.state,{watch_installed:true,ready_sent:true,peer_ready:true,funding_released:true,secret_exposure_possible:true});v.snapshot.runtime.paused=true;v.snapshot.outbox.push({action_id:'fixture:redeem',kind:'BROADCAST_SECOND_REDEEM',payload:{raw_hex:'fixture-only'},acknowledged:false});await w.commit(v.revision,v.snapshot);});const text=await j.exportRecovery(b.backupKey);j.close();return text;});}

test('independent source checkpoint is read-only and rejects authentic older recovery before a destination write',async({page,browser})=>{
 await setup(page);const data=await page.evaluate(async()=>{const j=await b.Journal.create(b.id,b.key,b.initial);try{
  const old=await j.exportRecovery(b.backupKey),first=await j.getRecoveryCheckpoint();
  await j.withWriter(async w=>{const s=await w.read();Object.assign(s.snapshot.state,{watch_installed:true,ready_sent:true,peer_ready:true,funding_released:true,secret_exposure_possible:true});await w.commit(s.revision,s.snapshot);});
  const checkpoint=await j.getRecoveryCheckpoint(),latest=await j.exportRecovery(b.backupKey),again=await j.getRecoveryCheckpoint();
  if(JSON.stringify(checkpoint)!==JSON.stringify(again)||checkpoint.state_digest===first.state_digest)throw Error('checkpoint mutated or failed to commit whole state');
  return {old,latest,checkpoint};
 }finally{j.close();}});
 const context=await browser.newContext(),p=await context.newPage();try{await setup(p);const result=await p.evaluate(async d=>{
  const denied=await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,d.old,undefined,{expected_checkpoint:d.checkpoint}));
  const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,d.latest,undefined,{expected_checkpoint:d.checkpoint});try{return {denied,isolated:await j.withWriter(async w=>(await w.read()).snapshot.state.recovery_only),exposed:await j.withWriter(async w=>(await w.read()).snapshot.state.secret_exposure_possible)};}finally{j.close();}
 },data);expect(result).toEqual({denied:true,isolated:true,exposed:true});}finally{await context.close();}
 expect(data.checkpoint).toMatchObject({format:'purity-browser-recovery-checkpoint-v1',namespace:id,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
 expect(data.checkpoint.state_digest).toMatch(/^[0-9a-f]{64}$/);
});

test('checkpoint rejects malformed or forged references and cannot turn a matching restore into authority',async({page,browser})=>{
 await setup(page);const data=await page.evaluate(async()=>{const j=await b.Journal.create(b.id,b.key,b.initial);try{return {bundle:await j.exportRecovery(b.backupKey),checkpoint:await j.getRecoveryCheckpoint()};}finally{j.close();}});
 const context=await browser.newContext(),p=await context.newPage();try{await setup(p);const result=await p.evaluate(async d=>{
  const refs=[null,{...d.checkpoint,namespace:'b2'.repeat(32)},{...d.checkpoint,source_epoch:'0'},{...d.checkpoint,state_digest:'11'.repeat(32)},{...d.checkpoint,funds_authorized:true},{...d.checkpoint,extra:true}],denied=[];
  for(const expected_checkpoint of refs)denied.push(await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,d.bundle,undefined,{expected_checkpoint})));
  const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,d.bundle,undefined,{expected_checkpoint:d.checkpoint});try{return await j.withWriter(async w=>{const s=await w.read(),v=structuredClone(s.snapshot);v.state.recovery_only=false;return {denied,activation:await b.rejected(()=>w.commit(s.revision,v))};});}finally{j.close();}
 },data);expect(result).toEqual({denied:Array(6).fill(true),activation:true});}finally{await context.close();}
});

test('backup independently encrypts complete material and imports under a new key into an empty browser context',async({page,browser})=>{
 const text=await backup(page),text2=await page.evaluate(async()=>{const j=await b.Journal.open(b.id,b.key);try{return await j.exportRecovery(b.backupKey);}finally{j.close();}});
 expect(text).not.toBe(text2);expect(Object.keys(JSON.parse(text)).sort()).toEqual(['ciphertext','format','iv']);expect(text).not.toContain(initial.private_material.fixture_secret);expect(text).not.toContain('fixture:redeem');
 const ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);const result=await p.evaluate(async text=>{
 const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);try{return await j.withWriter(async w=>{const v=await w.read(),s=v.snapshot,origin=s.private_material.recovery_origin;const clear=structuredClone(s.private_material);delete clear.recovery_origin;const next=structuredClone(s);next.state.recovery_only=false;return {revision:v.revision,material:clear,origin,state:s.state,outbox:s.outbox,paused:s.runtime.paused,activationRejected:await b.rejected(()=>w.commit(v.revision,next))};});}finally{j.close();}
 },text);expect(result.revision).toBe('2');expect(result.material).toEqual(initial.private_material);expect(result.origin.source_revision).toBe('1');expect(result.origin.source_epoch).toBe('2');expect(result.origin.state_digest).toMatch(/^[0-9a-f]{64}$/);expect(result.state.recovery_only&&result.state.secret_exposure_possible&&result.state.funding_released).toBe(true);expect(result.activationRejected&&result.paused).toBe(true);expect(result.outbox[0].acknowledged).toBe(false);
 const wrong=await p.evaluate(async()=>{const j=await b.Journal.open(b.id,b.key);try{return b.rejected(()=>j.withWriter(()=>{}));}finally{j.close();}});expect(wrong).toBe(true);
 }finally{await ctx.close();}
});

test('backup rejects wrong keys, namespace/domain tampering, noncanonical or unbounded envelopes before creating a destination',async({page,browser})=>{
 const text=await backup(page),ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);const results=await p.evaluate(async text=>{
 const e=JSON.parse(text),bad=[JSON.stringify({...e,format:'purity-browser-journal-v2'}),JSON.stringify({...e,iv:'00'}),JSON.stringify({...e,unknown:true}),' '+text,text.replace('"format":','"format":"x","format":'),JSON.stringify({...e,ciphertext:(e.ciphertext[0]==='0'?'1':'0')+e.ciphertext.slice(1)}),'x'.repeat(2200000)];
 const deny=[];for(const input of bad)deny.push(await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,input)));
 deny.push(await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.key,text)),await b.rejected(()=>b.Journal.importRecovery('b2'.repeat(32),b.destinationKey,b.backupKey,text)));
 const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);j.close();return deny;
 },text);expect(results).toEqual(Array(9).fill(true));}finally{await ctx.close();}
});

test('backup import refuses existing namespaces and concurrent imports have exactly one durable winner',async({page,browser})=>{
 const text=await backup(page);expect(await page.evaluate(async text=>b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text)),text)).toBe(true);
 const ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);const result=await p.evaluate(async text=>{
 const results=await Promise.allSettled([b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text),b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text)]);for(const r of results)if(r.status==='fulfilled')r.value.close();const j=await b.Journal.open(b.id,b.destinationKey);try{return {winners:results.filter(r=>r.status==='fulfilled').length,isolation:await j.withWriter(async w=>(await w.read()).snapshot.state.recovery_only)};}finally{j.close();}
 },text);expect(result).toEqual({winners:1,isolation:true});}finally{await ctx.close();}
});

test('cancelled import writes nothing and repeated isolated backups preserve original provenance',async({page,browser})=>{
 const text=await backup(page),ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);const result=await p.evaluate(async text=>{
 let cancelled=false;const deny=await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text,undefined,{check:()=>{if(cancelled)throw Error('cancelled');},before_commit:async()=>{cancelled=true;}}));
 const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);const original=await j.withWriter(async w=>(await w.read()).snapshot.private_material.recovery_origin);const second=await j.exportRecovery(b.backupKey);j.close();return {deny,original,second};
 },text);expect(result.deny).toBe(true);const ctx2=await browser.newContext(),p2=await ctx2.newPage();try{await setup(p2);const restored=await p2.evaluate(async text=>{const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);try{return await j.withWriter(async w=>(await w.read()).snapshot.private_material.recovery_origin);}finally{j.close();}},result.second);expect(restored).toEqual(result.original);}finally{await ctx2.close();}}finally{await ctx.close();}
});

test('backup plaintext is independently decryptable with the backup key and export never changes the source record',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const j=await b.Journal.create(b.id,b.key,b.initial),raw=()=>new Promise((resolve,reject)=>{const r=indexedDB.open('purity-swap-browser-v1',1);r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readonly'),v=tx.objectStore('journals').get(b.id);tx.oncomplete=()=>{db.close();resolve(JSON.stringify(v.result));};tx.onabort=()=>reject(Error('read aborted'));};});
  const before=await raw(),text=await j.exportRecovery(b.backupKey),e=JSON.parse(text),key=await crypto.subtle.importKey('raw',b.backupKey,'AES-GCM',false,['decrypt']),unhex=h=>Uint8Array.from(h.match(/../g),v=>parseInt(v,16));
  const plain=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(e.iv),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserRecovery/v1',b.id])),tagLength:128},key,unhex(e.ciphertext))));
  const unchanged=before===await raw();j.close();const closedDenied=await b.rejected(()=>j.exportRecovery(b.backupKey));return {plain,unchanged,closedDenied};
 });expect(result).toEqual({plain:{namespace:id,source_epoch:'1',source_revision:'0',snapshot:initial},unchanged:true,closedDenied:true});
});

test('strict storage failure aborts import and authentic malformed backup payloads cannot manufacture provenance',async({page,browser})=>{
 const text=await backup(page),ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);const result=await p.evaluate(async text=>{
  const sorted=v=>Array.isArray(v)?v.map(sorted):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
  const e=JSON.parse(text),enc=new TextEncoder(),unhex=h=>Uint8Array.from(h.match(/../g),v=>parseInt(v,16)),hex=v=>Array.from(v,b=>b.toString(16).padStart(2,'0')).join(''),aad=enc.encode(JSON.stringify(['Purity/BrowserRecovery/v1',b.id])),key=await crypto.subtle.importKey('raw',b.backupKey,'AES-GCM',false,['encrypt','decrypt']);
  const payload=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(e.iv),additionalData:aad,tagLength:128},key,unhex(e.ciphertext))));
  const deny=[];for(const mutate of [v=>v.source_epoch='0',v=>v.source_revision='1048575',v=>v.namespace='b2'.repeat(32),v=>v.snapshot.private_material.recovery_origin={},v=>v.snapshot.runtime.extra='x'.repeat(1048576)]){
   const v=structuredClone(payload);mutate(v);const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad,tagLength:128},key,enc.encode(JSON.stringify(sorted(v))))));deny.push(await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,JSON.stringify(sorted({format:e.format,iv:hex(iv),ciphertext})))));
  }
  const put=IDBObjectStore.prototype.put;let storageDenied;try{IDBObjectStore.prototype.put=function(){throw Error('owned fixture write failure');};storageDenied=await b.rejected(()=>b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text));}finally{IDBObjectStore.prototype.put=put;}
  const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);j.close();return {deny,storageDenied};
 },text);expect(result).toEqual({deny:Array(5).fill(true),storageDenied:true});}finally{await ctx.close();}
});

test('legacy isolated journal must migrate before export so every returned package is importable',async({page,browser})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const j=await b.Journal.create(b.id,b.key,b.initial);j.close();const snapshot=structuredClone(b.initial);snapshot.state.recovery_only=true;
  const key=await crypto.subtle.importKey('raw',b.key,'AES-GCM',false,['encrypt']),iv=crypto.getRandomValues(new Uint8Array(12)),hex=v=>Array.from(v,b=>b.toString(16).padStart(2,'0')).join(''),ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v1',b.id,'1','0'])),tagLength:128},key,new TextEncoder().encode(JSON.stringify(snapshot)))));
  await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-swap-browser-v1',1);r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put({format:'purity-browser-journal-v1',epoch:'1',revision:'0',iv:hex(iv),ciphertext},b.id);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(Error('fixture storage failure'));};});
  const reopened=await b.Journal.open(b.id,b.key);try{const denied=await b.rejected(()=>reopened.exportRecovery(b.backupKey));await reopened.withWriter(async w=>{const s=(await w.read()).snapshot;if(!s.state.recovery_only||!s.private_material.recovery_origin)throw Error('migration missing');});return {denied,bundle:await reopened.exportRecovery(b.backupKey)};}finally{reopened.close();}
 });expect(result.denied).toBe(true);
 const ctx=await browser.newContext(),p=await ctx.newPage();try{await setup(p);expect(await p.evaluate(async text=>{const j=await b.Journal.importRecovery(b.id,b.destinationKey,b.backupKey,text);try{return await j.withWriter(async w=>(await w.read()).snapshot.state.recovery_only);}finally{j.close();}},result.bundle)).toBe(true);}finally{await ctx.close();}
});

test('export refuses exhausted restore counters and snapshots with no room for mandatory isolation metadata',async({page})=>{
 await setup(page);const denied=await page.evaluate(async()=>{
  const results=[],key=await crypto.subtle.importKey('raw',b.key,'AES-GCM',false,['encrypt']),hex=v=>Array.from(v,b=>b.toString(16).padStart(2,'0')).join('');
  const j=await b.Journal.create(b.id,b.key,b.initial);j.close();
  for(const [epoch,revision] of [['1048575','0'],['1','1048575']]){
   const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',b.id,epoch,revision])),tagLength:128},key,new TextEncoder().encode(JSON.stringify(b.initial)))));
   await new Promise(resolve=>{const r=indexedDB.open('purity-swap-browser-v1',1);r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put({format:'purity-browser-journal-v2',epoch,revision,iv:hex(iv),ciphertext},b.id);tx.oncomplete=()=>{db.close();resolve();};};});
   const source=await b.Journal.open(b.id,b.key);try{results.push(await b.rejected(()=>source.exportRecovery(b.backupKey)));}finally{source.close();}
  }
  const large=structuredClone(b.initial);large.private_material.extra='';large.private_material.extra='x'.repeat(1048576-new TextEncoder().encode(JSON.stringify(large)).length);const source=await b.Journal.create('b3'.repeat(32),b.key,large);try{results.push(await b.rejected(()=>source.exportRecovery(b.backupKey)));}finally{source.close();}return results;
 });expect(denied).toEqual([true,true,true]);
});
