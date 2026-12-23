import {test,expect} from '@playwright/test';
import {settledSourceEnvironment} from '../helpers/browser-settlement-source.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {receiptEvent} from '../helpers/receipt-proof.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome current receipt proof ${side}/${party}/${leg} matches both signatures and leaves the journal untouched`,async({page})=>{
 const e=await settledSourceEnvironment(side,party,leg),saved=await e.writer.read();
 await page.exposeFunction('receiptQuery',(q,n)=>e.chainQuery(q,n));
 await page.exposeFunction('fixtureReceipt',(body,key,expiry)=>receiptEvent(e,body,key,expiry));
 await page.goto('/');const result=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const writer={epoch:d.epoch,check:()=>{},read:async()=>structuredClone(d.saved)},s=d.saved.snapshot,readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,w,async(_url,o)=>new Response(JSON.stringify(await window.receiptQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),()=>d.now)]));
  const watch=new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,w,readers,{clock:()=>d.now}),before=JSON.stringify(await writer.read());
  const result=await watch.withSettlementReview(d.parameters,async r=>{
   const proof=JSON.parse(r.prepare_receipt_body(d.now)),maker=await window.fixtureReceipt(proof.receipt_body,1),taker=await window.fixtureReceipt(proof.receipt_body,2),pair=JSON.parse(r.verify_receipt_pair(JSON.stringify(taker),JSON.stringify(maker),d.now));
   let rejected=false;try{r.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(maker),d.now);}catch{rejected=true;}
   return {proof,pair,rejected};
  });return {...result,unchanged:JSON.stringify(await writer.read())===before};
 },{saved,epoch:e.writer.epoch,now:e.f.now,parameters:e.parameters,configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n])]))});
 expect(result.proof.format).toBe('purity-browser-current-receipt-proof-v1');expect(result.pair.format).toBe('purity-browser-current-receipt-pair-v1');expect(result.proof.receipt_id).toBe(recoveryDigest('Purity/Receipt/v1',result.proof.receipt_body));expect(result.pair.receipt_body).toEqual(result.proof.receipt_body);expect(result.rejected).toBe(true);expect(result.unchanged).toBe(true);expect(result.pair.maker_event_id).not.toBe(result.pair.taker_event_id);
 for(const value of [result.proof,result.pair])for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(value[k]).toBe(false);
});
