import {canonicalJson} from './canonical.js';
import type {BrowserWriter} from './journal.js';
import type {BrowserMakerOrderJournal,MakerOrderSnapshot} from './order-journal.js';
import type {InventoryApprovalBody,InventoryOwnershipRequest,InventoryResolutionRecord,BrowserInventoryApprovalEvidence,InventoryApprovalVerifier} from './inventory-approval.js';
export type UnreleasedInventoryReview=Readonly<{format:'purity-browser-unreleased-inventory-review-v1'|'purity-browser-post-ready-unreleased-inventory-review-v1';ready_json?:string;trade_id:string;agreement_id:string;accept_event_id:string;local_author_pubkey:string;local_role:string;abort_event_id:string;abort_json:string;abort_source_revision:string;abort_source_epoch:string;state_digest:string;source_digest:string;origin:Readonly<{format:string;source_revision:string;source_epoch:string;state_digest:string}>;checked_at_utc:string;expires_at_utc:string}>;
export type UnreleasedInventoryVerifier=InventoryApprovalVerifier&{
 browser_unreleased_inventory_resolution_request(source:string,ledger:string,binding:string,now:string):string;
 prepare_browser_unreleased_inventory_resolution(source:string,ledger:string,record:string,now:string):string;
};
export type UnreleasedInventoryApprovalOptions={mode:'UnreleasedAborted';proof_provider:(request:InventoryOwnershipRequest)=>string|Promise<string>;
 approve:(request:Readonly<{operation:'APPROVE_INVENTORY_RESOLUTION';body:InventoryApprovalBody;context:string;keys_verified:true}>)=>boolean|Promise<boolean>;clock?:()=>string;signal?:AbortSignal;deadline_utc?:string};
const fail=()=>Error('browser unreleased inventory approval conflict');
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
export async function browserUnreleasedInventoryRequest(source:import('./journal.js').BrowserSwapSnapshot,ledger:string,orderRevision:string,swapRevision:string,epoch:string,verifier:UnreleasedInventoryVerifier,now:string){return JSON.parse(verifier.browser_unreleased_inventory_resolution_request(JSON.stringify(source),ledger,JSON.stringify({order_revision:orderRevision,swap_revision:swapRevision,writer_epoch:epoch,state_digest:await digest('Purity/LocalRecoveryState/v1',source),source_digest:await digest('Purity/BrowserUnreleasedInventorySource/v1',source),nonce:hex(crypto.getRandomValues(new Uint8Array(32)))}),now));}
export async function prepareBrowserUnreleasedInventoryApprovalSession(writer:BrowserWriter,order:Pick<BrowserMakerOrderJournal,'read'>,verifier:UnreleasedInventoryVerifier,options:UnreleasedInventoryApprovalOptions):Promise<{
 evidence:BrowserInventoryApprovalEvidence;original_swap:Awaited<ReturnType<BrowserWriter['read']>>;original_order:MakerOrderSnapshot;ledger_json:string;check:()=>void;revalidate:()=>Promise<string>;close:()=>void;
}|null>{
 const {mode,proof_provider,approve,signal,deadline_utc}=options,clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const at=uint(clock()),started=performance.now(),epoch=writer.epoch;if(mode!=='UnreleasedAborted'||at>0xffffffffffffffffn-30n||typeof proof_provider!=='function'||typeof approve!=='function')throw fail();let last=at,deadline=at+30n;if(deadline_utc!==undefined){const bound=uint(deadline_utc);if(bound<=at||bound>deadline)throw fail();deadline=bound;}
  const live=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>deadline||performance.now()-started>=30000)throw fail();last=now;};
  const call=async<T>(callback:()=>T|Promise<T>):Promise<T>=>{let rejectAbort:()=>void=()=>{};const stopped=new Promise<never>((_r,reject)=>rejectAbort=()=>reject(fail()));scope.signal.addEventListener('abort',rejectAbort,{once:true});if(scope.signal.aborted)rejectAbort();try{return await Promise.race([Promise.resolve().then(()=>{live();return callback();}),stopped]);}finally{scope.signal.removeEventListener('abort',rejectAbort);}};
  timer=setTimeout(abort,30000);live();const initial=await writer.read();live();const originalOrder=await order.read();live();if(originalOrder.recovery_only!==false||originalOrder.funds_authorized!==false)throw fail();
  const source=JSON.stringify(initial.snapshot),context=initial.snapshot.private_material.signed_context_json,actor=initial.snapshot.private_material.local_author_pubkey;if(typeof context!=='string'||typeof actor!=='string')throw fail();
  const check=async()=>{live();const swap=await writer.read();live();const current=await order.read();live();if(swap.revision!==initial.revision||!same(swap.snapshot,initial.snapshot)||!same(current,originalOrder))throw fail();};
  const unsigned=await browserUnreleasedInventoryRequest(initial.snapshot,originalOrder.ledger_json,originalOrder.revision,initial.revision,epoch,verifier,clock());await check();
  const body=structuredClone(unsigned.body) as InventoryApprovalBody;if(uint(body.expires_at_utc)>deadline)object(body).expires_at_utc=String(deadline);deadline=uint(body.expires_at_utc);live();
  const challenge=await digest('Purity/BrowserInventoryResolution/v1',body);await check();freeze(body);
  const proof=await call(()=>proof_provider(freeze({purpose:'local-inventory-resolution-ownership' as const,body,context:challenge,keys:body.keys,expires_at_utc:body.expires_at_utc})));await check();if(typeof proof!=='string')throw fail();
  const verified=object(JSON.parse(verifier.verify_browser_recovery_key_proof(context,actor,challenge,proof)));if(verified.keys_verified!==true||verified.context!==challenge||!same(verified.keys,body.keys)||verified.trade_id!==body.trade_id||verified.agreement_id!==body.agreement_id||verified.role!==initial.snapshot.state.role)throw fail();
  const record=freeze({format:'purity-browser-inventory-resolution-v1' as const,context:challenge,body,key_proof:JSON.parse(proof)}) as InventoryResolutionRecord;let frozenLedger:string|undefined;
  const revalidate=async()=>{await check();const result=object(JSON.parse(verifier.prepare_browser_unreleased_inventory_resolution(source,originalOrder.ledger_json,JSON.stringify(record),clock())));await check();if(result.inventory_release_authorized!==false||result.duplicate!==false||typeof result.ledger_json!=='string')throw fail();
   if(frozenLedger===undefined)return result.ledger_json;const previous=object(JSON.parse(frozenLedger)),current=object(JSON.parse(result.ledger_json)),old=(previous.entries as Record<string,unknown>[]).at(-1)!,latest=(current.entries as Record<string,unknown>[]).at(-1)!;
   if(uint(latest.recorded_at_utc)<uint(old.recorded_at_utc))throw fail();latest.recorded_at_utc=old.recorded_at_utc;if(!same(previous,current)||verifier.validate_browser_order_ledger(frozenLedger,clock())!==frozenLedger)throw fail();return frozenLedger;
  };
  await revalidate();const answer=await call(()=>approve(freeze({operation:'APPROVE_INVENTORY_RESOLUTION' as const,body,context:challenge,keys_verified:true as const})));await check();if(typeof answer!=='boolean')throw fail();if(!answer)return null;
  const ledger=await revalidate();await check();frozenLedger=ledger;const evidence=freeze({format:'purity-browser-inventory-approval-v1' as const,record,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const});retained=true;return {evidence,original_swap:initial,original_order:originalOrder,ledger_json:ledger,check:live,revalidate,close};
 }finally{if(!retained)close();}
}
