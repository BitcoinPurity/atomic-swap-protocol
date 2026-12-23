import {canonicalJson} from './canonical.js';
import {BrowserSwapWatcher,type WatchVerifier} from './watcher.js';
import type {BrowserChainBackend,SettlementParameters,SettlementReview} from './chain-backend.js';
import type {BrowserSwapSnapshot,BrowserWriter} from './journal.js';
type Obj=Record<string,unknown>;
export type LocalReceiptVerifier=WatchVerifier & {validate_browser_local_receipt_history(snapshot:string,revision:string,epoch:string):string};
export type LocalReceiptOptions={first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;parameters:SettlementParameters;lifetime_seconds:string;
 approve:(request:Readonly<{operation:'APPROVE_PRIVATE_RECEIPT_PROPOSAL';proof:Obj;lifetime_seconds:string}>)=>boolean|Promise<boolean>;
 signer:(request:Readonly<{purpose:'private-receipt-proposal';context_json:string;unsigned_event:Obj;request_json:string;snapshot_json:string;review:SettlementReview}>)=>string|Promise<string>;
 clock?:()=>string;signal?:AbortSignal;check?:()=>void;sourceGuard?:()=>Promise<void>};
const fail=()=>Error('browser local receipt proposal rejected');
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as Obj;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);}
function freeze<T>(v:T):T{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
export function validateLocalReceiptHistory(s:BrowserSwapSnapshot,w:LocalReceiptVerifier,revision:string,epoch:string):void{
 const r=object(JSON.parse(w.validate_browser_local_receipt_history(JSON.stringify(s),revision,epoch))),list=s.private_material.local_receipt_proposals;
 if(r.format!=='purity-browser-native-local-receipt-history-v1'||r.trade_id!==s.trade_id||r.agreement_id!==s.agreement_id||r.local_author_pubkey!==s.private_material.local_author_pubkey||r.role!==s.state.role||r.journal_revision!==revision||r.writer_epoch!==epoch||r.proposal_count!==String(list===undefined?0:(list as unknown[]).length)||typeof r.history_digest!=='string'||!/^[0-9a-f]{64}$/.test(r.history_digest)||flags.some(k=>r[k]!==false))throw fail();
}
export async function prepareLocalReceiptProposalSession(writer:BrowserWriter,w:LocalReceiptVerifier,o:LocalReceiptOptions):Promise<{
 next:BrowserSwapSnapshot|null;record:Obj;reused:boolean;original:Awaited<ReturnType<BrowserWriter['read']>>;check:()=>void;revalidate:()=>Promise<void>;close:()=>void;
}|null>{
 const clock=o.clock??(()=>String(Math.floor(Date.now()/1000))),parameters=structuredClone(o.parameters),first=o.first_backend,second=o.second_backend,approve=o.approve,signer=o.signer,check=o.check,life=o.lifetime_seconds,signal=o.signal,sourceGuard=o.sourceGuard;
 if(uint(life)<1n||uint(life)>3600n||typeof approve!=='function'||typeof signer!=='function')throw fail();
 const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const at=uint(clock()),started=performance.now(),epoch=writer.epoch;let last=at;if(at>0xffffffffffffffffn-30n)throw fail();
  const live=()=>{writer.check();check?.();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw fail();last=now;};
  const call=async<T>(fn:()=>T|Promise<T>):Promise<T>=>{let rejectAbort=()=>{};const aborted=new Promise<never>((_,reject)=>rejectAbort=()=>reject(fail()));scope.signal.addEventListener('abort',rejectAbort,{once:true});if(scope.signal.aborted)rejectAbort();try{return await Promise.race([Promise.resolve().then(()=>{live();return fn();}),aborted]);}finally{scope.signal.removeEventListener('abort',rejectAbort);}};
  timer=setTimeout(abort,30000);live();const original=await writer.read();live();const s=original.snapshot,context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey;
  if(typeof context!=='string'||typeof actor!=='string'||s.state.recovery_only||!s.state.ready_sent||!s.state.peer_ready||!s.state.watch_installed||object(s.runtime.watch).paused!==false)throw fail();
  validateLocalReceiptHistory(s,w,original.revision,epoch);
  const unchanged=async()=>{live();await sourceGuard?.();live();const r=await writer.read();live();if(r.revision!==original.revision||!same(r.snapshot,s))throw fail();};
  const source=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).getSettlementSourceCatalogue(scope.signal);await unchanged();
  const nonce=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
  const observe=async<T>(fn:(r:SettlementReview)=>T|Promise<T>)=>{await unchanged();const result=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).withSettlementReview(parameters,r=>{live();return fn(r);},scope.signal,source);await unchanged();return result;};
  const request=async()=>object(JSON.parse(await observe(r=>r.local_receipt_proposal_request(JSON.stringify(s),nonce,life,clock()))));
  const initial=await request(),proof=object(initial.proof);
  const match=(r:Obj)=>{const p=object(r.proof);if(['receipt_id','receipt_body','network_context','local_author_pubkey','journal_revision','writer_epoch','state_digest','source_digest','first_tip','second_tip'].some(k=>!same(p[k],proof[k])))throw fail();};
  const entries=(s.private_material.local_receipt_proposals??[]) as unknown as Obj[],lastRecord=entries.at(-1);
  if(lastRecord&&object(object(JSON.parse(lastRecord.event_json as string)).payload).receipt_id===proof.receipt_id){
   const revalidate=async()=>{const req=await request();match(req);};await revalidate();retained=true;return {next:null,record:structuredClone(lastRecord),reused:true,original,check:live,revalidate,close};
  }
  if(entries.length>=32)throw fail();
  const allowed=await call(()=>approve(freeze({operation:'APPROVE_PRIVATE_RECEIPT_PROPOSAL' as const,proof:structuredClone(proof),lifetime_seconds:life})));await unchanged();
  if(allowed===false)return null;if(allowed!==true)throw fail();
  const {req,signed}=await observe(async review=>{
   const req=object(JSON.parse(review.local_receipt_proposal_request(JSON.stringify(s),nonce,life,clock())));match(req);
   const signed=await call(()=>signer(Object.freeze({purpose:'private-receipt-proposal' as const,context_json:context,unsigned_event:freeze(structuredClone(object(req.unsigned_event))),request_json:JSON.stringify(req),snapshot_json:JSON.stringify(s),review})));
   live();return {req,signed};
  });await unchanged();
  if(typeof signed!=='string'||new TextEncoder().encode(signed).length>32768)throw fail();
  const verify=async()=>{const r=object(JSON.parse(await observe(review=>review.verify_local_receipt_proposal(JSON.stringify(s),JSON.stringify(req),signed,clock()))));live();return r;};
  const record=await verify(),next=structuredClone(s),event=object(JSON.parse(record.event_json as string)),id=event.event_id+':RECEIPT_PROPOSE';
  next.private_material.local_receipt_proposals=[...entries,record] as BrowserSwapSnapshot['private_material'][string];next.outbox.push({action_id:id,kind:'RECEIPT_PROPOSE',payload:{inner_event_json:record.event_json as string},acknowledged:false});validateLocalReceiptHistory(next,w,String(uint(original.revision)+1n),epoch);
  const revalidate=async()=>{const r=await verify();if(!same(r,record))throw fail();};
  retained=true;return {next,record,reused:false,original,check:live,revalidate,close};
 }finally{if(!retained)close();}
}
