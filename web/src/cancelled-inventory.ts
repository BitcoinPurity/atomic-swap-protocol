import {canonicalJson} from './canonical.js';
import {BrowserSwapWatcher,type BrowserJournalCancellationReview} from './watcher.js';
import type {BrowserWriter} from './journal.js';
import type {BrowserMakerOrderJournal,MakerOrderSnapshot} from './order-journal.js';
import type {BrowserChainBackend,CancellationParameters,CancellationLocation,CancellationReview} from './chain-backend.js';
import type {InventoryApprovalVerifier,InventoryApprovalBody,InventoryOwnershipRequest,InventoryResolutionRecord,BrowserInventoryApprovalEvidence} from './inventory-approval.js';
export type CancellationInventoryApprovalOptions={first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;candidate_context:string;location:CancellationLocation;parameters:CancellationParameters;
 proof_provider:(request:InventoryOwnershipRequest)=>string|Promise<string>;
 approve:(request:Readonly<{operation:'APPROVE_INVENTORY_RESOLUTION';body:InventoryApprovalBody;context:string;keys_verified:true}>)=>boolean|Promise<boolean>;clock?:()=>string;signal?:AbortSignal;deadline_utc?:string};
export type CancelledInventoryCommitOptions=CancellationInventoryApprovalOptions&{mode:'CancelConfirmed'};
const fail=()=>Error('browser cancellation inventory approval conflict');
function object(v:unknown):Record<string,unknown>{if(v===null||typeof v!=='object'||Array.isArray(v))throw fail();return v as Record<string,unknown>;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);}
const hex=(b:Uint8Array)=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
function freeze<T>(v:T):T{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
async function digest(tagName:string,value:unknown):Promise<string>{
 const encoder=new TextEncoder(),plain=encoder.encode(canonicalJson(value));if(plain.length>1048576)throw fail();
 const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(tagName))),bytes=new Uint8Array(64+plain.length);bytes.set(tag);bytes.set(tag,32);bytes.set(plain,64);
 try{return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{plain.fill(0);bytes.fill(0);}
}
export async function prepareBrowserCancellationInventoryApprovalSession(writer:BrowserWriter,order:Pick<BrowserMakerOrderJournal,'read'>,verifier:InventoryApprovalVerifier,options:CancellationInventoryApprovalOptions):Promise<{
 evidence:BrowserInventoryApprovalEvidence;original_swap:Awaited<ReturnType<BrowserWriter['read']>>;original_order:MakerOrderSnapshot;ledger_json:string;check:()=>void;revalidate:()=>Promise<string>;close:()=>void;
}|null>{
 const {first_backend,second_backend,candidate_context,proof_provider,approve,signal,deadline_utc}=options,location=structuredClone(options.location),parameters=structuredClone(options.parameters),clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));
 const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let timer:ReturnType<typeof setTimeout>|undefined,retained=false,stop!:()=>void;
 const stopped=new Promise<never>((_,reject)=>{stop=()=>reject(fail());});scope.signal.addEventListener('abort',stop,{once:true});
 const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();scope.signal.removeEventListener('abort',stop);};
 try{
  const action=(async()=>{
  const at=uint(clock()),started=performance.now(),epoch=writer.epoch;if(at>0xffffffffffffffffn-30n||typeof proof_provider!=='function'||typeof approve!=='function')throw fail();let last=at,deadline=at+30n;if(deadline_utc!==undefined){const bound=uint(deadline_utc);if(bound<=at||bound>deadline)throw fail();deadline=bound;}
  const live=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>deadline||performance.now()-started>=30000)throw fail();last=now;};
  timer=setTimeout(abort,30000);
   live();const initial=structuredClone(await writer.read());live();const originalOrder=structuredClone(await order.read());live();if(originalOrder.recovery_only!==false||originalOrder.funds_authorized!==false)throw fail();
   const context=initial.snapshot.private_material.signed_context_json,actor=initial.snapshot.private_material.local_author_pubkey;
   if(typeof context!=='string'||typeof actor!=='string'||object(object(JSON.parse(context)).order).author_pubkey!==actor)throw fail();
   const stateDigest=await digest('Purity/LocalRecoveryState/v1',initial.snapshot);live();
   const check=async()=>{live();const swap=await writer.read();live();const current=await order.read();live();if(swap.revision!==initial.revision||!same(swap.snapshot,initial.snapshot)||!same(current,originalOrder))throw fail();};
   const source=await new BrowserSwapWatcher(writer,context,actor,verifier,{first:first_backend,second:second_backend},{clock}).getCancellationSourceCatalogue(candidate_context,scope.signal);await check();
   const observe=async<T>(consume:(review:CancellationReview,summary:BrowserJournalCancellationReview)=>T)=>{
    await check();const watcher=new BrowserSwapWatcher(writer,context,actor,verifier,{first:first_backend,second:second_backend},{clock});
    const result=await watcher.withCancellationReview(candidate_context,location,parameters,(review,summary)=>{
     live();if(summary.journal_revision!==initial.revision||summary.writer_epoch!==epoch||summary.state_digest!==stateDigest||summary.local_author_pubkey!==actor||summary.trade_id!==initial.snapshot.trade_id||summary.agreement_id!==initial.snapshot.agreement_id||summary.candidate_context!==candidate_context)throw fail();return consume(review,summary);
    },scope.signal,source);await check();return result;
   };
   const nonce=hex(crypto.getRandomValues(new Uint8Array(32))),unsigned=await observe((review,summary)=>JSON.parse(review.inventory_resolution_request(originalOrder.ledger_json,JSON.stringify({order_revision:originalOrder.revision,swap_revision:initial.revision,writer_epoch:epoch,state_digest:stateDigest,source_digest:summary.source_digest,nonce}),clock())));
   const body=structuredClone(unsigned.body) as InventoryApprovalBody;if(body.resolution!=='CancelConfirmed')throw fail();if(uint(body.expires_at_utc)>deadline)object(body).expires_at_utc=String(deadline);deadline=uint(body.expires_at_utc);live();
   const challenge=await digest('Purity/BrowserInventoryResolution/v1',body);await check();freeze(body);
   const proof=await proof_provider(freeze({purpose:'local-inventory-resolution-ownership' as const,body,context:challenge,keys:body.keys,expires_at_utc:body.expires_at_utc}));await check();if(typeof proof!=='string')throw fail();
   const verified=object(JSON.parse(verifier.verify_browser_recovery_key_proof(context,actor,challenge,proof)));
   if(verified.keys_verified!==true||verified.context!==challenge||!same(verified.keys,body.keys)||verified.trade_id!==body.trade_id||verified.agreement_id!==body.agreement_id||verified.role!==initial.snapshot.state.role)throw fail();
   const record=freeze({format:'purity-browser-inventory-resolution-v1' as const,context:challenge,body,key_proof:JSON.parse(proof)}) as InventoryResolutionRecord;let frozenLedger:string|undefined;
   const revalidate=()=>Promise.race([(async()=>{await check();const latest=await observe(review=>{const p=object(JSON.parse(review.prepare_inventory_resolution(originalOrder.ledger_json,JSON.stringify(record),clock())));if(p.inventory_release_authorized!==false||p.duplicate!==false||typeof p.ledger_json!=='string')throw fail();return p.ledger_json;});
    if(frozenLedger===undefined)return latest;const previous=object(JSON.parse(frozenLedger)),current=object(JSON.parse(latest)),oldEntry=object((previous.entries as unknown[]).at(-1)),newEntry=object((current.entries as unknown[]).at(-1));
    if(uint(newEntry.recorded_at_utc)<uint(oldEntry.recorded_at_utc))throw fail();newEntry.recorded_at_utc=oldEntry.recorded_at_utc;if(!same(previous,current)||verifier.validate_browser_order_ledger(frozenLedger,clock())!==frozenLedger)throw fail();return frozenLedger;
   })(),stopped]);
   await revalidate();const approved=await approve(freeze({operation:'APPROVE_INVENTORY_RESOLUTION' as const,body,context:challenge,keys_verified:true as const}));await check();if(typeof approved!=='boolean')throw fail();if(!approved)return null;
   const ledger=await revalidate();await check();frozenLedger=ledger;
   const evidence=freeze({format:'purity-browser-inventory-approval-v1' as const,record,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const});
   return {evidence,original_swap:initial,original_order:originalOrder,ledger_json:ledger,check:live,revalidate,close};
  })();const prepared=await Promise.race([action,stopped]);if(prepared!==null)retained=true;return prepared;
 }finally{if(!retained)close();}
}
export async function prepareBrowserCancellationInventoryApproval(writer:BrowserWriter,order:Pick<BrowserMakerOrderJournal,'read'>,verifier:InventoryApprovalVerifier,options:CancellationInventoryApprovalOptions):Promise<BrowserInventoryApprovalEvidence|null>{
 const prepared=await prepareBrowserCancellationInventoryApprovalSession(writer,order,verifier,options);if(prepared===null)return null;try{return prepared.evidence;}finally{prepared.close();}
}
