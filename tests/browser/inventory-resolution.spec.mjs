import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {settlementFixture,settlementHistoryInputs,settlementLegProof} from '../helpers/settlement-review.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
test(`Chrome ${side}/${party}/${branch} prepares native inventory history and cold reads only protocol outbox`,async({page})=>{
 const c=settlementFixture(native,side,party,[branch,branch]),history=settlementHistoryInputs(c);
 const terms=c.f.context.accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'};
 const policy={policy:{first:chain,second:chain,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0',utc_lower:c.f.now,utc_upper:c.f.now};
 const data={context:c.f.context,actor:c.actor,now:c.f.now,bindings:c.bindings,proofs:Object.fromEntries(['first','second'].map(name=>[name,settlementLegProof(native,c,name)])),history,policy};
 await page.goto('/');
 const request=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js');let now=d.context.now_utc;
  const key=new Uint8Array(32).fill(61),journal=await BrowserMakerOrderJournal.create(JSON.stringify(d.context.order),JSON.stringify(d.context.asset_limits),d.actor,key,w,{clock:()=>now});
  try{
   await journal.accept(JSON.stringify(d.context.take),JSON.stringify(d.context.accept));now=d.now;
   const before=await journal.read();
   const makeReview=checked=>{
    const legs=[];
    try{
     for(const name of ['first','second']){
      const proof=structuredClone(d.proofs[name]);proof.evidence.observed_at_utc=checked;
      legs.push(w.create_browser_electrum_settlement_leg(JSON.stringify(d.context),d.actor,JSON.stringify(d.bindings[name]),JSON.stringify(proof),checked));
     }
     const review=new w.BrowserSettlementReview(JSON.stringify(d.context),d.actor,JSON.stringify({...d.policy,utc_lower:checked,utc_upper:checked}),...legs);
     try{
      const proofs=structuredClone(d.history.proofs);
      for(const part of [...proofs.first,...proofs.second])part.observed_at_utc=checked;
      review.verify_recorded_history(JSON.stringify(d.history.history),JSON.stringify(proofs),checked);return review;
     }catch(e){review.free();throw e;}
    }finally{legs.forEach(l=>l.free());}
   };
   const review=makeReview(d.now);
   try{
    const binding={order_revision:before.revision,swap_revision:'12',writer_epoch:'1',state_digest:'bc'.repeat(32),source_digest:'cd'.repeat(32),nonce:'de'.repeat(32)};
    const request=JSON.parse(review.inventory_resolution_request(before.ledger_json,JSON.stringify(binding),d.now));
    window.inventoryFixture={review,fresh:makeReview,before,context:d.context,key,w,clock:()=>now,advance:()=>{now=String(BigInt(now)+1n);}};
    return request;
   }catch(e){review.free();throw e;}
  }finally{journal.close();}
 },data);
 const record={...request.record,key_proof:recoveryProof(request.body.keys,request.context)};
 const result=await page.evaluate(async record=>{
  const f=window.inventoryFixture,{BrowserMakerOrderJournal,BROWSER_ORDER_JOURNAL_DB,BROWSER_ORDER_JOURNAL_STORE,browserOrderStorageKey}=await import('/dist/order-journal.js');
  try{
   f.advance();const fresh=f.fresh(f.clock());let prepared;
   try{prepared=JSON.parse(fresh.prepare_inventory_resolution(f.before.ledger_json,JSON.stringify(record),f.clock()));}finally{fresh.free();}
   // This fixture installs an encrypted historical document; it is not the protected settlement writer.
   const storage=JSON.stringify({format:'purity-browser-negotiation-storage-v1',document_json:prepared.ledger_json,attempts:[]});
   const revision='2',iv=crypto.getRandomValues(new Uint8Array(12)),key=await crypto.subtle.importKey('raw',f.key,'AES-GCM',false,['encrypt']);
   const hex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
   const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserOrderJournal/v1',f.context.order.event_id,revision]))},key,new TextEncoder().encode(storage));
   const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_ORDER_JOURNAL_DB);r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
   try{await new Promise((resolve,reject)=>{const t=db.transaction(BROWSER_ORDER_JOURNAL_STORE,'readwrite');t.objectStore(BROWSER_ORDER_JOURNAL_STORE).put({format:'purity-browser-order-journal-v1',id:f.context.order.event_id,revision,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))},browserOrderStorageKey(f.context.order.event_id));t.oncomplete=resolve;t.onabort=reject;});}finally{db.close();}
   const cold=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.key,f.w,{clock:()=>String(BigInt(f.clock())+3600n)});
   try{return {prepared,cold:await cold.read()};}finally{cold.close();}
  }finally{f.review.free();delete window.inventoryFixture;}
 },record);
 expect(result.cold.recovery_only).toBe(true);expect(result.cold.funds_authorized).toBe(false);expect(result.prepared.inventory_release_authorized).toBe(false);
 expect(result.cold.outbox.map(x=>x.kind)).toEqual(['ACCEPT']);expect(result.cold.outbox[0].event_json).toBe(JSON.stringify(c.f.context.accept));
 const ledger=JSON.parse(result.cold.ledger_json);expect(ledger.entries.at(-1).kind).toBe('Resolution');expect(ledger.reserved_amount).toBe('0');expect(ledger.remaining_amount).toBe(branch==='redeem'?'0':'100000000');
 expect(native.validate_browser_order_ledger(result.cold.ledger_json,String(BigInt(c.f.now)+3601n))).toBe(result.cold.ledger_json);
 expect(JSON.stringify(record)).not.toContain('secret_hex');expect(JSON.stringify(record)).not.toContain(c.spends.first.raw);
});
}
