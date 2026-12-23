import {canonicalJson} from './canonical.js';
import {BrowserSwapWatcher,type WatchVerifier} from './watcher.js';
import type {BrowserChainBackend,SettlementParameters,SettlementReview} from './chain-backend.js';
import type {BrowserSwapSnapshot,BrowserWriter} from './journal.js';
type Obj=Record<string,unknown>;
export type PublicReceiptPublicationVerifier=WatchVerifier & {validate_browser_public_receipt_publication_history(snapshot:string,revision:string,epoch:string):string};
export type PublicReceiptPublicationOptions={first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;parameters:SettlementParameters;
 approve:(request:Readonly<{operation:'AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION';proof:Obj;event_json:string}>)=>boolean|Promise<boolean>;
 clock?:()=>string;signal?:AbortSignal;check?:()=>void;sourceGuard?:()=>Promise<void>};
const fail=()=>Error('browser public receipt publication rejected');
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as Obj;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);}
function freeze<T>(v:T):T{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
export function validatePublicReceiptPublicationHistory(s:BrowserSwapSnapshot,w:PublicReceiptPublicationVerifier,revision:string,epoch:string):void{
 const r=object(JSON.parse(w.validate_browser_public_receipt_publication_history(JSON.stringify(s),revision,epoch))),list=s.private_material.public_receipt_publications;
 if(r.format!=='purity-browser-native-public-receipt-publication-history-v1'||r.trade_id!==s.trade_id||r.agreement_id!==s.agreement_id||r.local_author_pubkey!==s.private_material.local_author_pubkey||r.role!==s.state.role||r.journal_revision!==revision||r.writer_epoch!==epoch||r.publication_count!==String(list===undefined?0:(list as unknown[]).length)||typeof r.history_digest!=='string'||!/^[0-9a-f]{64}$/.test(r.history_digest)||flags.some(k=>r[k]!==false))throw fail();
}
export async function preparePublicReceiptPublicationSession(writer:BrowserWriter,w:PublicReceiptPublicationVerifier,o:PublicReceiptPublicationOptions):Promise<{
 next:BrowserSwapSnapshot|null;record:Obj;reused:boolean;original:Awaited<ReturnType<BrowserWriter['read']>>;check:()=>void;revalidate:()=>Promise<void>;close:()=>void;
}|null>{
 const clock=o.clock??(()=>String(Math.floor(Date.now()/1000))),parameters=structuredClone(o.parameters),first=o.first_backend,second=o.second_backend,approve=o.approve,check=o.check,signal=o.signal,sourceGuard=o.sourceGuard;
 if(typeof approve!=='function')throw fail();
 const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const at=uint(clock()),started=performance.now(),epoch=writer.epoch;let last=at;if(at>0xffffffffffffffffn-30n)throw fail();
  const live=()=>{writer.check();check?.();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw fail();last=now;};
  const call=async<T>(fn:()=>T|Promise<T>):Promise<T>=>{let rejectAbort=()=>{};const aborted=new Promise<never>((_,reject)=>rejectAbort=()=>reject(fail()));scope.signal.addEventListener('abort',rejectAbort,{once:true});if(scope.signal.aborted)rejectAbort();try{return await Promise.race([Promise.resolve().then(()=>{live();return fn();}),aborted]);}finally{scope.signal.removeEventListener('abort',rejectAbort);}};
  timer=setTimeout(abort,30000);live();const original=await writer.read();live();const s=original.snapshot,context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey;
  if(typeof context!=='string'||typeof actor!=='string'||s.state.recovery_only||!s.state.ready_sent||!s.state.peer_ready||!s.state.watch_installed||object(s.runtime.watch).paused!==false)throw fail();
  validatePublicReceiptPublicationHistory(s,w,original.revision,epoch);
  const unchanged=async()=>{live();await sourceGuard?.();live();const r=await writer.read();live();if(r.revision!==original.revision||!same(r.snapshot,s))throw fail();};
  const source=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).getSettlementSourceCatalogue(scope.signal);await unchanged();
  const observe=async<T>(fn:(r:SettlementReview)=>T)=>{await unchanged();const result=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).withSettlementReview(parameters,r=>{live();return fn(r);},scope.signal,source);await unchanged();return result;};
  const request=async()=>object(JSON.parse(await observe(r=>r.public_receipt_publication_request(JSON.stringify(s),clock()))));
  const initial=await request(),proof=object(initial.proof);
  const match=(r:Obj)=>{const p=object(r.proof);if(['receipt_id','receipt_body','network_context','local_author_pubkey','journal_revision','writer_epoch','state_digest','source_digest','first_tip','second_tip'].some(k=>!same(p[k],proof[k])))throw fail();};
  const entries=(s.private_material.public_receipt_publications??[]) as unknown as Obj[];
  if(initial.reused===true){const lastRecord=object(entries.find(r=>r.event_id===object(JSON.parse(initial.event_json as string)).event_id));
   const revalidate=async()=>{const req=await request();match(req);};await revalidate();retained=true;return {next:null,record:structuredClone(lastRecord),reused:true,original,check:live,revalidate,close};
  }
  if(entries.length>=32)throw fail();
  const allowed=await call(()=>approve(freeze({operation:'AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION' as const,proof:structuredClone(proof),event_json:initial.event_json as string})));await unchanged();
  if(allowed===false)return null;if(allowed!==true)throw fail();
  const prepare=async()=>JSON.parse(await observe(review=>review.prepare_public_receipt_publication(JSON.stringify(s),JSON.stringify(initial),clock()))) as BrowserSwapSnapshot;
  const next=await prepare(),record=object((next.private_material.public_receipt_publications as unknown as Obj[]).at(-1));validatePublicReceiptPublicationHistory(next,w,String(uint(original.revision)+1n),epoch);
  const revalidate=async()=>{await prepare();};
  retained=true;return {next,record,reused:false,original,check:live,revalidate,close};
 }finally{if(!retained)close();}
}
