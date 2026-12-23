import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {negotiationFixture} from '../helpers/negotiated-snapshot.mjs';
import {createRequire} from 'node:module';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

for(const maker of [true,false])for(const mode of ['normal','wrong-count','omitted-count','invalid-binding','stale-summary'])test(`${maker?'maker':'taker'} journal ${{normal:'uses the mandatory preserved negotiation check once per read','wrong-count':'rejects a preserved summary with a missing negotiation check','omitted-count':'rejects a preserved summary without its check count','invalid-binding':'rejects invalid negotiation inside an authenticated encrypted record','stale-summary':'rejects a stale preserved summary for a different encrypted snapshot'}[mode]}`,async({page})=>{
 const f=negotiationFixture('SELL','maker',maker),snapshot=JSON.parse(native.prepare_browser_negotiated_swap(f.kind,f.source,f.action,JSON.stringify(f.material),f.c.now_utc));
 snapshot.private_material.note={'10':'ten','2':'two','💧':'pair','\uE000':'bmp'};
 await loadTradingPage(page);
 const result=await page.evaluate(async({snapshot,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),key=new Uint8Array(32).fill(9);let direct=0,preserved=0,h;
  const verifier={...w,validate_browser_negotiated_binding:(...args)=>{direct++;return w.validate_browser_negotiated_binding(...args);},validate_browser_preserved_metadata:(...args)=>{preserved++;const value=JSON.parse(w.validate_browser_preserved_metadata(mode==='stale-summary'?JSON.stringify(snapshot):args[0],...args.slice(1)));if(mode==='wrong-count')value.negotiation_binding_count='0';if(mode==='omitted-count')delete value.negotiation_binding_count;return JSON.stringify(value);}};
  try{
   h=await J.create('a1'.repeat(32),key,snapshot,verifier);const createdDirect=direct;direct=0;
   if(mode==='invalid-binding'||mode==='stale-summary'){
    const {openBrowserJournalDatabase}=await import('/dist/browser-storage.js'),db=await openBrowserJournalDatabase();
    try{const record=await new Promise((resolve,reject)=>{const tx=db.transaction('journals'),q=tx.objectStore('journals').get('a1'.repeat(32));tx.oncomplete=()=>resolve(q.result);tx.onabort=tx.onerror=reject;}),broken=structuredClone(snapshot),iv=crypto.getRandomValues(new Uint8Array(12)),encoder=new TextEncoder();broken.private_material.negotiation_binding.source_id='ff'.repeat(32);const plain=encoder.encode(JSON.stringify(broken)),cryptoKey=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(JSON.stringify(['Purity/BrowserJournal/v2','a1'.repeat(32),record.epoch,record.revision])),tagLength:128},cryptoKey,plain)),hex=v=>[...v].map(x=>x.toString(16).padStart(2,'0')).join('');plain.fill(0);await new Promise((resolve,reject)=>{const tx=db.transaction('journals','readwrite',{durability:'strict'});tx.objectStore('journals').put({...record,iv:hex(iv),ciphertext:hex(ciphertext)},'a1'.repeat(32));tx.oncomplete=resolve;tx.onabort=tx.onerror=reject;});}finally{db.close();}
   }
   if(mode!=='normal'){let rejected=false;try{await h.getRecoveryCheckpoint();}catch{rejected=true;}return {createdDirect,direct,preserved,rejected};}
   const first=await h.getRecoveryCheckpoint(),second=await h.getRecoveryCheckpoint();return {createdDirect,direct,preserved,sameDigest:first.state_digest===second.state_digest,isolated:[first,second].every(v=>v.funds_authorized===false&&v.broadcast_authorized===false&&v.secret_exposure_authorized===false&&v.recovery_reactivated===false)};
  }finally{h?.close();key.fill(0);}
 },{snapshot,mode});
 expect(result).toEqual(mode!=='normal'?{createdDirect:1,direct:0,preserved:1,rejected:true}:{createdDirect:1,direct:0,preserved:2,sameDigest:true,isolated:true});
});
