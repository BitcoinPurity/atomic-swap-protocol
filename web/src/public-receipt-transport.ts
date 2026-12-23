import {canonicalJson} from './canonical.js';
import {BrowserSwapWatcher} from './watcher.js';
import {validatePublicReceiptPublicationHistory,type PublicReceiptPublicationVerifier} from './public-receipt-publication.js';
import type {BrowserChainBackend,SettlementParameters,SettlementReview} from './chain-backend.js';
import type {BrowserSwapSnapshot,BrowserWriter} from './journal.js';
type Obj=Record<string,unknown>;
export type PublicReceiptTransportVerifier=PublicReceiptPublicationVerifier & {prepare_browser_public_receipt_interrupted_outcome(snapshot:string,revision:string,epoch:string,request:string,now:string):string};
export type PublicReceiptRelayResult={relay_url:string;status:'accepted'|'rejected'|'unknown';code:string;ack_json:string|null};
export type PublicReceiptDispatchOptions={action_id:string;first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;parameters:SettlementParameters;clock?:()=>string;signal?:AbortSignal;check?:()=>void;sourceGuard?:()=>Promise<void>;expected?:Obj};
export type PublicReceiptAttemptOptions=PublicReceiptDispatchOptions & {request_id:string;relay_urls:readonly string[];started_at_utc:string};
export type PublicReceiptOutcomeOptions=PublicReceiptDispatchOptions & {request_id:string;results:readonly PublicReceiptRelayResult[];completed:boolean};
const fail=()=>Error('browser public receipt send rejected');
const object=(v:unknown):Obj=>{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as Obj;};
const utc=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);};
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
export async function preparePublicReceiptSendSession(writer:BrowserWriter,w:PublicReceiptTransportVerifier,o:PublicReceiptDispatchOptions|PublicReceiptAttemptOptions|PublicReceiptOutcomeOptions,kind:'review'|'attempt'|'outcome'):Promise<{next:BrowserSwapSnapshot|null;dispatch:Obj;original:Awaited<ReturnType<BrowserWriter['read']>>;check:()=>void;revalidate:()=>Promise<void>;close:()=>void}>{
 const clock=o.clock??(()=>String(Math.floor(Date.now()/1000))),params=structuredClone(o.parameters),first=o.first_backend,second=o.second_backend,id=o.action_id,expected=o.expected===undefined?undefined:structuredClone(o.expected),check=o.check,signal=o.signal,sourceGuard=o.sourceGuard;
 const details=kind==='attempt'?{request_id:(o as PublicReceiptAttemptOptions).request_id,relay_urls:[...(o as PublicReceiptAttemptOptions).relay_urls],started_at_utc:(o as PublicReceiptAttemptOptions).started_at_utc}:kind==='outcome'?{action_id:id,request_id:(o as PublicReceiptOutcomeOptions).request_id,results:structuredClone((o as PublicReceiptOutcomeOptions).results),completed:(o as PublicReceiptOutcomeOptions).completed}:{};
 const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const at=utc(clock()),started=performance.now(),epoch=writer.epoch;let last=at;if(at>0xffffffffffffffffn-30n)throw fail();
  const live=()=>{writer.check();check?.();const now=utc(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw fail();last=now;};timer=setTimeout(abort,30000);live();const original=await writer.read();live();const s=original.snapshot,context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey;
  if(typeof context!=='string'||typeof actor!=='string'||s.state.recovery_only||!s.state.ready_sent||!s.state.peer_ready||!s.state.watch_installed||object(s.runtime.watch).paused!==false)throw fail();validatePublicReceiptPublicationHistory(s,w,original.revision,epoch);
  const unchanged=async()=>{live();await sourceGuard?.();live();const r=await writer.read();live();if(r.revision!==original.revision||!same(r.snapshot,s))throw fail();};
  const source=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).getSettlementSourceCatalogue(scope.signal);await unchanged();
  const observe=async<T>(fn:(r:SettlementReview)=>T)=>{await unchanged();const result=await new BrowserSwapWatcher(writer,context,actor,w,{first,second},{clock}).withSettlementReview(params,r=>{live();return fn(r);},scope.signal,source);await unchanged();return result;};
  const request=async()=>object(JSON.parse(await observe(r=>r.public_receipt_dispatch_request(JSON.stringify(s),id,clock()))));
  const dispatch=await request(),p=object(dispatch.proof);if(dispatch.format!=='purity-browser-public-receipt-dispatch-request-v1'||dispatch.action_id!==id||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].some(k=>dispatch[k]!==false))throw fail();
  if(expected!==undefined){const b=object(expected.proof);if(dispatch.event_json!==expected.event_json||['receipt_id','receipt_body','network_context','local_author_pubkey','first_tip','second_tip'].some(k=>!same(p[k],b[k])))throw fail();}
  const prepare=async()=>JSON.parse(await observe(r=>kind==='attempt'?r.prepare_public_receipt_send_attempt(JSON.stringify(s),JSON.stringify({...details,dispatch}),clock()):r.prepare_public_receipt_send_outcome(JSON.stringify(s),JSON.stringify({...details,dispatch}),clock()))) as BrowserSwapSnapshot;
  const next=kind==='review'?null:await prepare();if(next!==null)validatePublicReceiptPublicationHistory(next,w,String(utc(original.revision)+1n),epoch);
  const revalidate=async()=>{if(kind==='review'){const r=await request();if(!same(r,dispatch))throw fail();}else await prepare();};
  retained=true;return {next,dispatch,original,check:live,revalidate,close};
 }finally{if(!retained)close();}
}
