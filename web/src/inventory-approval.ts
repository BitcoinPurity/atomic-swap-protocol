import {canonicalJson} from './canonical.js';
import type {UnreleasedInventoryReview} from './unreleased-inventory.js';
import {BrowserSwapWatcher,type BrowserJournalSettlementReview} from './watcher.js';
import type {BrowserWriter} from './journal.js';
import type {BrowserMakerOrderJournal,MakerOrderSnapshot,MakerOrderVerifier} from './order-journal.js';
import type {BrowserChainBackend,SettlementParameters,SettlementReview,CancellationAssessment} from './chain-backend.js';
import type {RecoveryApprovalVerifier} from './recovery-approval.js';

type Keys=Readonly<{identity_pubkey:string;first_pubkey:string;second_pubkey:string}>;
type Proof=Readonly<{identity_signature:string;first_signature:string;second_signature:string}>;
export type InventoryApprovalBody=Readonly<{
 kind:'browser-maker-inventory-resolution-v1';context_json:string;order_id:string;trade_id:string;take_id:string;accept_event_id:string;agreement_id:string;
 ledger_digest:string;binding:Readonly<{order_revision:string;swap_revision:string;writer_epoch:string;state_digest:string;source_digest:string;nonce:string}>;
 resolution:'Settled'|'RefundConfirmed'|'UnreleasedAborted'|'CancelConfirmed';keys:Keys;review:BrowserJournalSettlementReview['assessment']|UnreleasedInventoryReview|CancellationAssessment;issued_at_utc:string;expires_at_utc:string;
}>;
export type InventoryResolutionRecord=Readonly<{format:'purity-browser-inventory-resolution-v1';context:string;body:InventoryApprovalBody;key_proof:Proof}>;
export type InventoryOwnershipRequest=Readonly<{purpose:'local-inventory-resolution-ownership';body:InventoryApprovalBody;context:string;keys:Keys;expires_at_utc:string}>;
export type BrowserInventoryApprovalEvidence=Readonly<{format:'purity-browser-inventory-approval-v1';record:InventoryResolutionRecord;
 funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;inventory_release_authorized:false;receipt_authorized:false}>;
export type InventoryApprovalOptions={first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;parameters:SettlementParameters;
 proof_provider:(request:InventoryOwnershipRequest)=>string|Promise<string>;
 approve:(request:Readonly<{operation:'APPROVE_INVENTORY_RESOLUTION';body:InventoryApprovalBody;context:string;keys_verified:true}>)=>boolean|Promise<boolean>;
 clock?:()=>string;signal?:AbortSignal;deadline_utc?:string};
export type InventoryApprovalVerifier=RecoveryApprovalVerifier&Pick<MakerOrderVerifier,'validate_browser_order_ledger'>;
type OrderReader=Pick<BrowserMakerOrderJournal,'read'>;
const conflict=()=>Error('browser inventory approval conflict');
const hex=(b:Uint8Array)=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');
function object(v:unknown):Record<string,unknown>{if(v===null||typeof v!=='object'||Array.isArray(v))throw conflict();return v as Record<string,unknown>;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw conflict();return BigInt(v);}

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
function freeze<T>(v:T):T{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
async function digest(tagName:string,value:unknown):Promise<string>{
 const encoder=new TextEncoder(),plain=encoder.encode(canonicalJson(value));if(plain.length>1048576)throw conflict();
 const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(tagName))),bytes=new Uint8Array(64+plain.length);bytes.set(tag);bytes.set(tag,32);bytes.set(plain,64);
 try{return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{plain.fill(0);bytes.fill(0);}
}

export async function prepareBrowserInventoryApprovalSession(writer:BrowserWriter,order:OrderReader,verifier:InventoryApprovalVerifier,options:InventoryApprovalOptions):Promise<{
 evidence:BrowserInventoryApprovalEvidence;original_swap:Awaited<ReturnType<BrowserWriter['read']>>;original_order:MakerOrderSnapshot;
 ledger_json:string;check:()=>void;revalidate:()=>Promise<string>;close:()=>void;
}|null>{
 const {first_backend,second_backend,proof_provider,approve,clock:suppliedClock,signal,deadline_utc}=options,parameters=structuredClone(options.parameters),clock=suppliedClock??(()=>String(Math.floor(Date.now()/1000)));
 const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const at=uint(clock()),started=performance.now(),epoch=writer.epoch;if(at>0xffffffffffffffffn-30n||typeof proof_provider!=='function'||typeof approve!=='function')throw conflict();let last=at,deadline=at+30n;if(deadline_utc!==undefined){const bound=uint(deadline_utc);if(bound<=at||bound>deadline)throw conflict();deadline=bound;}
  const live=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>deadline||performance.now()-started>=30000)throw conflict();last=now;};
  const call=async<T>(callback:()=>T|Promise<T>):Promise<T>=>{
   let rejectAbort:()=>void=()=>{};
   const aborted=new Promise<never>((_resolve,reject)=>rejectAbort=()=>reject(conflict()));
   scope.signal.addEventListener('abort',rejectAbort,{once:true});if(scope.signal.aborted)rejectAbort();
   try{return await Promise.race([Promise.resolve().then(()=>{live();return callback();}),aborted]);}
   finally{scope.signal.removeEventListener('abort',rejectAbort);}
  };
  timer=setTimeout(abort,30000);live();const initial=await writer.read();live();const originalOrder=await order.read();live();
  if(typeof originalOrder.recovery_only!=='boolean'||originalOrder.funds_authorized!==false)throw conflict();
  const context=initial.snapshot.private_material.signed_context_json,actor=initial.snapshot.private_material.local_author_pubkey;
  if(typeof context!=='string'||typeof actor!=='string')throw conflict();
  const signed=object(JSON.parse(context));if(object(signed.order).author_pubkey!==actor)throw conflict();
  const stateDigest=await digest('Purity/LocalRecoveryState/v1',initial.snapshot);live();
  const check=async()=>{live();const swap=await writer.read();live();const currentOrder=await order.read();live();
   if(swap.revision!==initial.revision||!same(swap.snapshot,initial.snapshot)||!same(currentOrder,originalOrder))throw conflict();};
  const source=await new BrowserSwapWatcher(writer,context,actor,verifier,{first:first_backend,second:second_backend},{clock}).getSettlementSourceCatalogue(scope.signal);await check();
  const nonce=hex(crypto.getRandomValues(new Uint8Array(32)));
  const observe=async<T>(consume:(review:SettlementReview,summary:BrowserJournalSettlementReview)=>T)=>{
   await check();const watcher=new BrowserSwapWatcher(writer,context,actor,verifier,{first:first_backend,second:second_backend},{clock});
   const result=await watcher.withSettlementReview(parameters,(review,summary)=>{
    live();if(summary.journal_revision!==initial.revision||summary.writer_epoch!==epoch||summary.state_digest!==stateDigest||summary.local_author_pubkey!==actor||summary.trade_id!==initial.snapshot.trade_id||summary.agreement_id!==initial.snapshot.agreement_id)throw conflict();
    return consume(review,summary);
   },scope.signal,source);await check();return result;
  };
  const unsigned=await observe((review,summary)=>JSON.parse(review.inventory_resolution_request(originalOrder.ledger_json,JSON.stringify({order_revision:originalOrder.revision,swap_revision:initial.revision,writer_epoch:epoch,state_digest:stateDigest,source_digest:summary.source_digest,nonce}),clock())));
  const body=structuredClone(unsigned.body) as InventoryApprovalBody;
  if(uint(body.expires_at_utc)>deadline)object(body).expires_at_utc=String(deadline);
  deadline=uint(body.expires_at_utc);live();
  const challenge=await digest('Purity/BrowserInventoryResolution/v1',body);await check();freeze(body);
  const request=freeze({purpose:'local-inventory-resolution-ownership' as const,body,context:challenge,keys:body.keys,expires_at_utc:body.expires_at_utc});
  const proof=await call(()=>proof_provider(request));await check();if(typeof proof!=='string')throw conflict();
  const verified=object(JSON.parse(verifier.verify_browser_recovery_key_proof(context,actor,challenge,proof)));
  if(verified.keys_verified!==true||verified.context!==challenge||!same(verified.keys,body.keys)||verified.trade_id!==body.trade_id||verified.agreement_id!==body.agreement_id||verified.role!==initial.snapshot.state.role)throw conflict();
  const record=freeze({format:'purity-browser-inventory-resolution-v1' as const,context:challenge,body,key_proof:JSON.parse(proof)}) as InventoryResolutionRecord;
  let frozenLedger:string|undefined;
  const revalidate=async()=>{await check();const latest=await observe(review=>{
    const result=object(JSON.parse(review.prepare_inventory_resolution(originalOrder.ledger_json,JSON.stringify(record),clock())));
    if(result.inventory_release_authorized!==false||typeof result.ledger_json!=='string'||result.duplicate!==false)throw conflict();return result.ledger_json;
   });
   if(frozenLedger===undefined)return latest;
   const previous=object(JSON.parse(frozenLedger)),current=object(JSON.parse(latest));
   const oldEntry=(previous.entries as Record<string,unknown>[]).at(-1)!,newEntry=(current.entries as Record<string,unknown>[]).at(-1)!;
   if(uint(newEntry.recorded_at_utc)<uint(oldEntry.recorded_at_utc))throw conflict();
   // Fresh risk checks do not rewrite the already chosen historical timestamp.
   newEntry.recorded_at_utc=oldEntry.recorded_at_utc;
   if(!same(previous,current)||verifier.validate_browser_order_ledger(frozenLedger,clock())!==frozenLedger)throw conflict();
   return frozenLedger;
  };
  await revalidate();const approved=await call(()=>approve(freeze({operation:'APPROVE_INVENTORY_RESOLUTION' as const,body,context:challenge,keys_verified:true as const})));await check();
  if(typeof approved!=='boolean')throw conflict();if(!approved)return null;
  const ledger=await revalidate();await check();frozenLedger=ledger;
  const evidence=freeze({format:'purity-browser-inventory-approval-v1' as const,record,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const});
  retained=true;return {evidence,original_swap:initial,original_order:originalOrder,ledger_json:ledger,check:live,revalidate,close};
 }finally{if(!retained)close();}
}

export async function prepareBrowserInventoryApproval(writer:BrowserWriter,order:OrderReader,verifier:InventoryApprovalVerifier,options:InventoryApprovalOptions):Promise<BrowserInventoryApprovalEvidence|null>{
 const prepared=await prepareBrowserInventoryApprovalSession(writer,order,verifier,options);if(prepared===null)return null;
 try{return prepared.evidence;}finally{prepared.close();}
}
