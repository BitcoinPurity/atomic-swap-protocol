import {test,expect} from '@playwright/test';
import {settledSourceEnvironment} from '../helpers/browser-settlement-source.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';

async function setup(page,side='SELL',party='maker',branch='redeem'){
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),snapshot=await e.writer.read();
 await page.exposeFunction('inventoryQuery',(q,name)=>e.chainQuery(q,name));
 await page.exposeFunction('inventoryOwnership',request=>JSON.stringify(recoveryProof(request.keys,request.context)));
 await page.goto('/');
 await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
  const {BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const api=await import('/dist/inventory-approval.js');let now=d.context.now_utc,closed=false;
  const key=new Uint8Array(32).fill(61),journal=await BrowserMakerOrderJournal.create(JSON.stringify(d.context.order),JSON.stringify(d.context.asset_limits),d.context.order.author_pubkey,key,wasm,{clock:()=>now});
  await journal.accept(JSON.stringify(d.context.take),JSON.stringify(d.context.accept));now=d.now;
  // Swap storage is a fixture reader; the maker reader and browser crypto are real.
  const writer={epoch:d.epoch,check:()=>{if(closed)throw Error('writer closed');},read:async()=>structuredClone(d.snapshot)};
  const readers=Object.fromEntries(Object.entries(d.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,async(_url,o)=>new Response(JSON.stringify(await window.inventoryQuery(JSON.parse(o.body),name)),{headers:{'content-type':'application/json'}}),()=>now)]));
  window.inventory={wasm,journal,key,writer,api,before:await journal.read(),snapshot:d.snapshot,context:d.context,options:{first_backend:readers.first,second_backend:readers.second,parameters:d.parameters,clock:()=>now},advance:n=>{now=String(BigInt(now)+BigInt(n));},clock:()=>now,close:()=>{closed=true;journal.close();}};
 },{context:e.f.context,now:e.f.now,snapshot,epoch:e.writer.epoch,configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(e.f.legs[name])])),parameters:e.parameters});
 return e;
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
test(`Chrome ${side}/${party}/${branch} independently approves exact inventory evidence without persistence`,async({page})=>{
 await setup(page,side,party,branch);
 const result=await page.evaluate(async()=>{
  const f=window.inventory;let proofRequest,approvalRequest;
  try{
   const session=await f.api.prepareBrowserInventoryApprovalSession(f.writer,f.journal,f.wasm,{...f.options,
    proof_provider:async r=>{proofRequest=r;const proof=await window.inventoryOwnership(r);f.advance(1);return proof;},
    approve:r=>{approvalRequest=r;f.advance(1);return true;}});
   try{
    const ledger=session.ledger_json;f.advance(1);const revalidated=await session.revalidate();
    return {evidence:session.evidence,stable:ledger===revalidated,before:f.before,after:await f.journal.read(),swap:await f.writer.read(),original:f.snapshot,
     frozen:Object.isFrozen(proofRequest.body.review.first.spend)&&Object.isFrozen(approvalRequest),approval:approvalRequest,proofContext:proofRequest.context};
   }finally{session.close();}
  }finally{f.close();}
 });
 expect(result.stable).toBe(true);expect(result.frozen).toBe(true);expect(result.after).toEqual(result.before);expect(result.swap).toEqual(result.original);
 expect(result.approval.operation).toBe('APPROVE_INVENTORY_RESOLUTION');expect(result.approval.keys_verified).toBe(true);expect(result.proofContext).toBe(result.evidence.record.context);
 expect(result.evidence.record.context).toBe(recoveryDigest('Purity/BrowserInventoryResolution/v1',result.evidence.record.body));
 expect(result.evidence.record.body.resolution).toBe(branch==='redeem'?'Settled':'RefundConfirmed');
 for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(result.evidence[flag]).toBe(false);
 expect(result.after.outbox.map(x=>x.kind)).toEqual(['ACCEPT']);expect(JSON.parse(result.after.ledger_json).reserved_amount).toBe('100000000');
 const cold=await page.evaluate(async()=>{
  const f=window.inventory,{BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),j=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.key,f.wasm,{clock:f.clock});
  try{return await j.read();}finally{j.close();delete window.inventory;}
 });
 expect(cold.recovery_only).toBe(true);expect(cold.ledger_json).toBe(result.before.ledger_json);
});
}
for(const mode of ['refuse','non_boolean','expire','order_closed','cancel_proof','cancel_approve']){
test(`Chrome inventory ${mode} cannot issue a usable approval or release inventory`,async({page})=>{
 await setup(page);
 const result=await page.evaluate(async mode=>{
  const f=window.inventory,stop=new AbortController();let entered,release,request,approved=0;
  const arrived=new Promise(resolve=>entered=resolve),deferred=new Promise(resolve=>release=resolve);
  const options={...f.options,signal:stop.signal,proof_provider:async r=>{
   request=r;if(mode==='cancel_proof'){entered();return deferred;}return window.inventoryOwnership(r);
  },approve:r=>{
   approved++;if(mode==='cancel_approve'){request=r;entered();return deferred;}
   if(mode==='expire')f.advance(31);if(mode==='order_closed')f.journal.close();return mode==='refuse'?false:mode==='non_boolean'?'yes':true;
  }};
  let evidence,denied=false,immediate=true;
  const pending=f.api.prepareBrowserInventoryApproval(f.writer,f.journal,f.wasm,options).then(v=>{evidence=v;},()=>{denied=true;});
  try{
   if(mode.startsWith('cancel_')){
    await arrived;stop.abort();let timer;
    try{immediate=await Promise.race([pending.then(()=>true),new Promise(resolve=>timer=setTimeout(()=>resolve(false),300))]);}
    finally{clearTimeout(timer);release(mode==='cancel_proof'?await window.inventoryOwnership(request):true);}
   }
   await pending;return {evidence,denied,immediate,approved,before:f.before};
  }finally{f.close();}
 },mode);
 expect(result.immediate).toBe(true);expect(result.denied).toBe(mode!=='refuse');if(mode==='refuse')expect(result.evidence).toBeNull();else expect(result.evidence).toBeUndefined();
 if(mode==='cancel_proof')expect(result.approved).toBe(0);
 const cold=await page.evaluate(async()=>{const f=window.inventory,{BrowserMakerOrderJournal}=await import('/dist/order-journal.js'),j=await BrowserMakerOrderJournal.open(f.context.order.event_id,f.key,f.wasm,{clock:f.clock});try{return await j.read();}finally{j.close();delete window.inventory;}});
 expect(cold.ledger_json).toBe(result.before.ledger_json);expect(JSON.parse(cold.ledger_json).reserved_amount).toBe('100000000');expect(cold.recovery_only).toBe(true);
});
}
test('Chrome retained inventory scope rejects a shorter Native deadline before any journal write',async({page})=>{
 await setup(page);
 const result=await page.evaluate(async()=>{
  const f=window.inventory;f.options.parameters.policy.first.max_age='5';f.options.parameters.policy.second.max_age='5';
  const at=f.clock(),session=await f.api.prepareBrowserInventoryApprovalSession(f.writer,f.journal,f.wasm,{...f.options,proof_provider:window.inventoryOwnership,approve:()=>true});
  try{
   f.advance(5);session.check();f.advance(1);let denied=false;try{session.check();}catch{denied=true;}
   return {at,expires:session.evidence.record.body.expires_at_utc,denied,before:f.before,after:await f.journal.read()};
  }finally{session.close();f.close();}
 });
 expect(result.expires).toBe(String(BigInt(result.at)+5n));expect(result.denied).toBe(true);expect(result.after).toEqual(result.before);
});
for(const branch of ['redeem','refund'])test(`Chrome ${branch} approval binds an actual encrypted swap writer and preserves both journals`,async({page})=>{
 await setup(page,'SELL','maker',branch);
 const result=await page.evaluate(async()=>{
  const f=window.inventory,{BrowserSwapJournal}=await import('/dist/journal.js'),initial=structuredClone(f.snapshot.snapshot);
  initial.state={role:initial.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};
  initial.private_material={signed_context_json:initial.private_material.signed_context_json,local_author_pubkey:initial.private_material.local_author_pubkey};initial.runtime={};initial.outbox=[];
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(19),swap=await BrowserSwapJournal.create(id,key,initial,f.wasm);
  try{
   // Install a verified synthetic predecessor; this does not prove a live funding flow.
   return await swap.withWriter(async writer=>{
    const start=await writer.read();await writer.commit(start.revision,f.snapshot.snapshot);const before=await writer.read();
    const session=await f.api.prepareBrowserInventoryApprovalSession(writer,f.journal,f.wasm,{...f.options,proof_provider:window.inventoryOwnership,approve:()=>true});
    try{f.advance(1);return {evidence:session.evidence,epoch:writer.epoch,before,after:await writer.read(),orderBefore:f.before,orderAfter:await f.journal.read(),stable:session.ledger_json===await session.revalidate()};}
    finally{session.close();}
   });
  }finally{swap.close();f.close();}
 });
 expect(result.before).toEqual(result.after);expect(result.orderBefore).toEqual(result.orderAfter);expect(result.stable).toBe(true);
 const b=result.evidence.record.body.binding;expect(b.writer_epoch).toBe(result.epoch);expect(b.swap_revision).toBe(result.before.revision);
 expect(b.state_digest).toBe(recoveryDigest('Purity/LocalRecoveryState/v1',result.before.snapshot));expect(result.evidence.inventory_release_authorized).toBe(false);
});
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const mode of ['missing','false_permission'])test(`Chrome Native settlement source ${side}/${party}/${mode} fails before independent inventory approval`,async({page})=>{
 await setup(page,side,party);
 const result=await page.evaluate(async mode=>{
  const f=window.inventory,p=f.wasm.BrowserSettlementReview.prototype,original=p.verify_journal_source;let proofs=0,approvals=0,rejected=false,nativeCalls=0;
  p.verify_journal_source=mode==='missing'?undefined:function(...args){nativeCalls++;const r=JSON.parse(original.apply(this,args));r.funds_authorized=true;return JSON.stringify(r);};
  try{try{await f.api.prepareBrowserInventoryApproval(f.writer,f.journal,f.wasm,{...f.options,proof_provider:r=>{proofs++;return window.inventoryOwnership(r);},approve:()=>{approvals++;return true;}});}catch{rejected=true;}
   return {rejected,proofs,approvals,nativeCalls,orderUnchanged:JSON.stringify(await f.journal.read())===JSON.stringify(f.before),swapUnchanged:JSON.stringify(await f.writer.read())===JSON.stringify(f.snapshot)};
  }finally{p.verify_journal_source=original;f.close();}
 },mode);
 expect(result).toEqual({rejected:true,proofs:0,approvals:0,nativeCalls:mode==='missing'?0:1,orderUnchanged:true,swapUnchanged:true});
});
