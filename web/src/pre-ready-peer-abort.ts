import type {BrowserSwapSnapshot} from './journal.js';
import type {TerminalVerifier} from './terminal-controls.js';
import {checkedPrivateRelayEndpoint} from './private-relay.js';
export type PreReadyPeerAbortVerifier=TerminalVerifier & {
 validate_browser_pre_ready_peer_abort(context:string,actor:string,inner:string,now:string):string;
 open_browser_pre_ready_peer_abort(context:string,actor:string,outer:string,key:string,now:string):string;
};
export type PreReadyPeerAbortOptions={outer_json:string;private_key:string;source:{relay_url:string;subscription_id:string;cursor:string};now_utc:string;check?:()=>void};
type Obj=Record<string,unknown>;
const failure=()=>Error('browser pre-READY peer ABORT rejected');
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw failure();return v as Obj;}
function fields(v:unknown,names:string[]):Obj{const o=object(v);if(Object.keys(o).sort().join(',')!==[...names].sort().join(','))throw failure();return o;}
function utc(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw failure();return BigInt(v);}
function hash(v:unknown):string{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw failure();return v;}
function same(a:unknown,b:unknown):boolean{return JSON.stringify(a)===JSON.stringify(b);}
function source(v:unknown):Obj{const s=fields(v,['relay_url','subscription_id','cursor']);if(typeof s.relay_url!=='string'||checkedPrivateRelayEndpoint(s.relay_url)!==s.relay_url||typeof s.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(s.subscription_id)||typeof s.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(s.cursor))throw failure();return s;}
function original(s:BrowserSwapSnapshot):{context:string;actor:string}{
 const context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey;
 if(typeof context!=='string'||typeof actor!=='string'||['ready_sent','peer_ready','watch_installed','funding_released','secret_exposure_possible','settled'].some(k=>object(s.state)[k]!==false)||Object.keys(s.runtime).some(k=>!['control','pre_ready_abort_sources','private_abort_ack_sources'].includes(k))||s.outbox.some(a=>a.kind!=='ABORT'&&a.kind!=='ABORT_ACK'))throw failure();
 return {context,actor};
}
export function validatePreReadyPeerAbortHistory(s:BrowserSwapSnapshot,wasm:PreReadyPeerAbortVerifier,revision:string,epoch:string):void{
 const saved=s.private_material.pre_ready_peer_abort;
 if(saved===undefined){if(s.runtime.pre_ready_abort_sources!==undefined)throw failure();return;}
 const {context,actor}=original(s),r=object(saved),raw=r.inner_event_json,outer=r.outer_event_json;
 if(!s.state.recovery_only||typeof raw!=='string'||typeof outer!=='string'||new TextEncoder().encode(raw).length>32768||new TextEncoder().encode(outer).length>32768)throw failure();
 const expected=object(JSON.parse(wasm.validate_browser_pre_ready_peer_abort(context,actor,raw,r.received_at_utc as string)));
 fields(r,[...Object.keys(expected),'outer_event_id','outer_event_json','first_source','received_at_utc','source_revision','source_epoch']);
 if(Object.entries(expected).some(([k,v])=>!same(v,r[k]))||expected.trade_id!==s.trade_id||expected.agreement_id!==s.agreement_id||expected.local_author_pubkey!==actor||expected.local_role!==s.state.role||expected.funds_authorized!==false||expected.secret_exposure_authorized!==false||utc(r.source_revision)>=utc(revision)||utc(r.source_epoch)===0n||utc(r.source_epoch)>utc(epoch))throw failure();
 const control=object(s.runtime.control),state=object(control.state),native=wasm.BrowserSwapState.recover(context,actor,JSON.stringify(control));
 try{const restored=object(object(JSON.parse(native.snapshot())).state);if(Object.entries(s.state).some(([k,v])=>state[k]!==v||restored[k]!==v))throw failure();}finally{native.free();}
 const e=object(JSON.parse(wasm.validate_event(outer,r.received_at_utc as string))),inner=object(JSON.parse(raw)),ctx=object(JSON.parse(context)),own=object(ctx[object(ctx.order).author_pubkey===actor?'order':'take']),contact=object(object(own.payload).contact),payload=object(e.payload),first=source(r.first_source);
 if(e.message_type!=='PRIVATE'||e.event_id!==r.outer_event_id||e.author_pubkey!==expected.peer_pubkey||e.network_context!==own.network_context||payload.recipient_mailbox!==contact.recipient_mailbox||payload.recipient_key_id!==contact.recipient_key_id||e.created_at!==inner.created_at||e.expires_at!==inner.expires_at)throw failure();
 const sources=object(s.runtime.pre_ready_abort_sources);if(Object.keys(sources).length<1||Object.keys(sources).length>8||sources[first.relay_url as string]===undefined)throw failure();
 for(const [url,v] of Object.entries(sources)){
  const p=fields(v,['subscription_id','cursor','inner_event_id','outer_event_id','observed_at_utc']);source({relay_url:url,subscription_id:p.subscription_id,cursor:p.cursor});hash(p.outer_event_id);
  if(p.inner_event_id!==r.inner_event_id||utc(p.observed_at_utc)<utc(r.received_at_utc))throw failure();
 }
}
export function preparePreReadyPeerAbort(s:BrowserSwapSnapshot,wasm:PreReadyPeerAbortVerifier,revision:string,epoch:string,options:PreReadyPeerAbortOptions):{next:BrowserSwapSnapshot|null;inner_event_id:string;outer_event_id:string;changed:boolean}{
 options.check?.();validatePreReadyPeerAbortHistory(s,wasm,revision,epoch);const {context,actor}=original(s),from=source(options.source);utc(options.now_utc);
 if(typeof options.outer_json!=='string'||new TextEncoder().encode(options.outer_json).length>32768)throw failure();
 const decoded=object(JSON.parse(wasm.open_browser_pre_ready_peer_abort(context,actor,options.outer_json,options.private_key,options.now_utc))),inner=hash(decoded.inner_event_id),outer=hash(decoded.outer_event_id),saved=s.private_material.pre_ready_peer_abort,sources=s.runtime.pre_ready_abort_sources===undefined?{}:object(s.runtime.pre_ready_abort_sources),url=from.relay_url as string;
 if(saved!==undefined&&(object(saved).inner_event_id!==inner||utc(options.now_utc)<utc(object(saved).received_at_utc)))throw failure();
 if(Object.keys(sources).length>=8&&sources[url]===undefined)throw failure();
 const progress={subscription_id:from.subscription_id,cursor:from.cursor,inner_event_id:inner,outer_event_id:outer,observed_at_utc:options.now_utc};
 if(sources[url]!==undefined&&utc(options.now_utc)<utc(object(sources[url]).observed_at_utc))throw failure();
 const previous=sources[url];if(previous!==undefined&&object(previous).subscription_id===progress.subscription_id&&object(previous).cursor===progress.cursor&&object(previous).inner_event_id===inner&&object(previous).outer_event_id===outer){options.check?.();return {next:null,inner_event_id:inner,outer_event_id:outer,changed:false};}
 const next=structuredClone(s),control=next.runtime.control??{format:'purity-browser-control-v1',trade_id:s.trade_id,agreement_id:s.agreement_id,accept_event_id:JSON.parse(context).accept.event_id,local_author_pubkey:actor,state:structuredClone(s.state),funds_authorized:false,secret_exposure_authorized:false};
 const native=wasm.BrowserSwapState.recover(context,actor,JSON.stringify(control));
 try{const checkpoint=object(JSON.parse(native.snapshot()));next.state=checkpoint.state as BrowserSwapSnapshot['state'];next.runtime.control=checkpoint as BrowserSwapSnapshot['runtime'][string];}finally{native.free();}
 if(saved===undefined)next.private_material.pre_ready_peer_abort={...decoded,outer_event_json:options.outer_json,first_source:from,received_at_utc:options.now_utc,source_revision:revision,source_epoch:epoch} as BrowserSwapSnapshot['private_material'][string];
 next.runtime.pre_ready_abort_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];
 validatePreReadyPeerAbortHistory(next,wasm,String(utc(revision)+1n),epoch);options.check?.();return {next,inner_event_id:inner,outer_event_id:outer,changed:saved===undefined};
}
