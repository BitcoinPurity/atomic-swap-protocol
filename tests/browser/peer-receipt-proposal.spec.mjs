import {test,expect} from '@playwright/test';
import {peerReceiptFixture} from '../helpers/peer-receipt-proposal.mjs';
const at=Math.floor(Date.now()/1000)-2;
function fixtureData(d){const {model,make,seal,...value}=d;return value;}
async function receive(page,d,namespace,mode='normal'){
 await page.goto('/');return page.evaluate(async({d,namespace,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),n=new w.BrowserSwapState(d.context,d.actor),meta=JSON.parse(n.snapshot()),key=new Uint8Array(32).fill(37),j=await J.create(namespace,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:d.snapshot.private_material,runtime:{},outbox:[]},w);n.free();let result;
  try{result=await j.withWriter(async writer=>{
   const first=await writer.read();await writer.commit(first.revision,d.snapshot);const before=await writer.read(),options={outer_json:d.outer,private_key:d.private_key,source:d.source,now_utc:d.now};
   if(mode==='cold-first')return {before:before.snapshot};
   if(mode==='ordinary'){const copy=structuredClone(before.snapshot);copy.private_material.peer_receipt_proposals=[{inner_event_json:d.proposal}];copy.runtime.receipt_proposal_sources={};let denied=false;try{await writer.commit(before.revision,copy);}catch{denied=true;}return {denied,unchanged:JSON.stringify(before)===JSON.stringify(await writer.read())};}
   if(mode==='quota'||mode==='callback'){
    const encrypt=crypto.subtle.encrypt.bind(crypto.subtle),put=IDBObjectStore.prototype.put;let shouldFail=false,denied=false,calls=0;
    if(mode==='quota'){crypto.subtle.encrypt=async(...args)=>{const r=await encrypt(...args);if(new TextDecoder().decode(args[2]).includes('peer_receipt_proposals'))shouldFail=true;return r;};IDBObjectStore.prototype.put=function(...args){if(shouldFail){shouldFail=false;throw new DOMException('fixture quota','QuotaExceededError');}return put.apply(this,args);};}
    if(mode==='callback')options.check=()=>{if(++calls>1)throw Error('withdrawn receipt intake');};
    try{await writer.acceptPeerReceiptProposal(options);}catch{denied=true;}finally{crypto.subtle.encrypt=encrypt;IDBObjectStore.prototype.put=put;}
    return {denied,unchanged:JSON.stringify(before)===JSON.stringify(await writer.read())};
   }
   const firstReceipt=await writer.acceptPeerReceiptProposal(options),saved=await writer.read(),again=await writer.acceptPeerReceiptProposal({...options,now_utc:String(BigInt(d.now)+1n)}),duplicate=await writer.read(),copy=await writer.acceptPeerReceiptProposal({...options,outer_json:d.copy,source:{...d.source,relay_url:'ws://127.0.0.1:18878/ws'}}),last=await writer.read();
   const changed=structuredClone(last.snapshot);changed.private_material.peer_receipt_proposals[0].receipt_id='ab'.repeat(32);let forgedDenied=false;try{await writer.commit(last.revision,changed);}catch{forgedDenied=true;}
   return {before:before.snapshot,firstReceipt,again,copy,saved:saved.snapshot,last:last.snapshot,duplicateRevision:duplicate.revision===saved.revision,forgedDenied};
  });if(mode==='backup')result.bundle=await j.exportRecovery(new Uint8Array(32).fill(38));}finally{j.close();}
  const cold=await J.open(namespace,key,w);try{result.cold=await cold.withWriter(async writer=>{const before=await writer.read();let denied=false;try{await writer.acceptPeerReceiptProposal({outer_json:d.outer,private_key:d.private_key,source:d.source,now_utc:d.now});}catch{denied=true;}return {denied,snapshot:(await writer.read()).snapshot,unchanged:JSON.stringify(before)===JSON.stringify(await writer.read())};});}finally{cold.close();}return result;
 },{d:fixtureData(d),namespace,mode});
}
for(const [i,mode] of ['ordinary','quota','callback','cold-first'].entries())test(`Chrome protected receipt intake ${mode} preserves exact funds and source`,async({page})=>{
 const r=await receive(page,peerReceiptFixture('SELL','maker','first',at),(160+i).toString(16).repeat(32),mode);if(mode!=='cold-first'){expect(r.denied).toBe(true);expect(r.unchanged).toBe(true);}expect(r.cold.denied).toBe(true);expect(r.cold.unchanged).toBe(true);expect(r.cold.snapshot.private_material.peer_receipt_proposals).toBeUndefined();
});
let i=0;for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome protected receipt ${side}/${party}/${leg} retains first claim and relay copies without any grant`,async({page})=>{
 const d=peerReceiptFixture(side,party,leg,at),r=await receive(page,d,(170+i++).toString(16).repeat(32));expect(r.firstReceipt.changed).toBe(true);expect(r.again.changed).toBe(false);expect(r.copy.changed).toBe(false);expect(r.duplicateRevision).toBe(true);expect(r.forgedDenied).toBe(true);expect(r.saved.state).toEqual(r.before.state);expect(r.saved.outbox).toEqual(r.before.outbox);expect(r.saved.runtime.watch).toEqual(r.before.runtime.watch);expect(r.saved.private_material.peer_receipt_proposals).toHaveLength(1);expect(JSON.parse(r.saved.private_material.peer_receipt_proposals[0].inner_event_json)).toEqual(JSON.parse(d.proposal));expect(r.last.private_material.peer_receipt_proposals).toEqual(r.saved.private_material.peer_receipt_proposals);expect(Object.keys(r.last.runtime.receipt_proposal_sources)).toHaveLength(2);expect(r.cold.snapshot.private_material.peer_receipt_proposals).toEqual(r.saved.private_material.peer_receipt_proposals);expect(r.cold.denied).toBe(true);expect(r.cold.unchanged).toBe(true);expect(r.cold.snapshot.state.recovery_only).toBe(true);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','settlement_verified'])expect(r.saved.private_material.peer_receipt_proposals[0][k]).toBe(false);
});
test('Chrome encrypted receipt backup imports original authenticated claims into a fresh isolated context',async({page,browser})=>{
 const d=peerReceiptFixture('SELL','maker','first',at),namespace='c8'.repeat(32),r=await receive(page,d,namespace,'backup');expect(r.bundle).not.toContain('peer_receipt_proposals');const ctx=await browser.newContext(),p=await ctx.newPage();try{await p.goto('/');const imported=await p.evaluate(async({d,bundle,namespace})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),j=await J.importRecovery(namespace,new Uint8Array(32).fill(39),new Uint8Array(32).fill(38),bundle,w);
  try{return await j.withWriter(async writer=>{const x=await writer.read();let denied=false;try{await writer.acceptPeerReceiptProposal({outer_json:d.outer,private_key:d.private_key,source:d.source,now_utc:d.now});}catch{denied=true;}return {denied,snapshot:(await writer.read()).snapshot};});}finally{j.close();}
 },{d:fixtureData(d),bundle:r.bundle,namespace});expect(imported.denied).toBe(true);expect(imported.snapshot.state.recovery_only).toBe(true);expect(imported.snapshot.private_material.peer_receipt_proposals).toEqual(r.saved.private_material.peer_receipt_proposals);expect(imported.snapshot.outbox).toEqual(r.before.outbox);
 }finally{await ctx.close();}
});
