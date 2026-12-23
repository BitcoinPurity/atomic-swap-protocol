import type {BrowserSwapSnapshot} from './journal.js';
import {terminalAction,validateTerminalControlHistory,type TerminalVerifier} from './terminal-controls.js';
import {checkedPrivateRelayEndpoint} from './private-relay.js';
export type PeerAbortAckVerifier=TerminalVerifier & {
 validate_browser_pre_ready_peer_abort_ack?(context:string,actor:string,abort:string,inner:string,now:string):string;
 open_browser_pre_ready_peer_abort_ack?(context:string,actor:string,abort:string,outer:string,key:string,now:string):string;
 validate_browser_peer_abort_ack(context:string,actor:string,ready:string,abort:string,inner:string,now:string):string;
 open_browser_peer_abort_ack(context:string,actor:string,ready:string,abort:string,outer:string,key:string,now:string):string;
};
export type PeerAbortAckOptions={outer_json:string;private_key:string;source:{relay_url:string;subscription_id:string;cursor:string};now_utc:string;check?:()=>void};
type Obj=Record<string,unknown>;
const failure=()=>Error('browser peer ABORT_ACK rejected');
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw failure();return v as Obj;}
function fields(v:unknown,keys:string[]):Obj{const o=object(v);if(Object.keys(o).sort().join(',')!==[...keys].sort().join(','))throw failure();return o;}
function utc(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw failure();return BigInt(v);}
function hash(v:unknown):string{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw failure();return v;}
function same(a:unknown,b:unknown):boolean{return JSON.stringify(a)===JSON.stringify(b);}
function source(v:unknown):Obj{const s=fields(v,['relay_url','subscription_id','cursor']);if(typeof s.relay_url!=='string'||checkedPrivateRelayEndpoint(s.relay_url)!==s.relay_url||typeof s.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(s.subscription_id)||typeof s.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(s.cursor))throw failure();return s;}
function original(s:BrowserSwapSnapshot,wasm:PeerAbortAckVerifier,revision:string,epoch:string):{context:string;actor:string;ready:string;abort:string;record:Obj;pre:boolean}{
 validateTerminalControlHistory(s,wasm,revision,epoch);const controls=object(s.private_material.terminal_controls),record=object(controls.ABORT);
 const context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey,ready=s.runtime.local_ready_json;
 const pre=record.format==='purity-browser-pre-ready-abort-v1';
 if(typeof context!=='string'||typeof actor!=='string'||(!pre&&typeof ready!=='string')||typeof record.inner_event_json!=='string'||(pre&&(typeof wasm.validate_browser_pre_ready_peer_abort_ack!=='function'||typeof wasm.open_browser_pre_ready_peer_abort_ack!=='function')))throw failure();
 const id=hash(JSON.parse(record.inner_event_json).event_id)+':ABORT',abort=terminalAction(s,wasm,id).inner;return {context,actor,ready:pre?'':ready as string,abort,record,pre};
}
export function validatePeerAbortAckHistory(s:BrowserSwapSnapshot,wasm:PeerAbortAckVerifier,revision:string,epoch:string):void{
 const v=s.private_material.private_peer_abort_ack;
 if(v===undefined){if(s.runtime.private_abort_ack_sources!==undefined)throw failure();return;}
 const pinned=original(s,wasm,revision,epoch),r=object(v),raw=r.inner_event_json,outer=r.outer_event_json;
 if(typeof raw!=='string'||typeof outer!=='string'||new TextEncoder().encode(raw).length>32768||new TextEncoder().encode(outer).length>32768)throw failure();
 const expected=object(JSON.parse(pinned.pre?wasm.validate_browser_pre_ready_peer_abort_ack!(pinned.context,pinned.actor,pinned.abort,raw,r.received_at_utc as string):wasm.validate_browser_peer_abort_ack(pinned.context,pinned.actor,pinned.ready,pinned.abort,raw,r.received_at_utc as string)));
 fields(r,[...Object.keys(expected),'outer_event_id','outer_event_json','first_source','received_at_utc','source_revision','source_epoch']);
 if(Object.entries(expected).some(([k,v])=>!same(v,r[k]))||expected.trade_id!==s.trade_id||expected.agreement_id!==s.agreement_id||expected.local_author_pubkey!==pinned.actor||expected.local_role!==s.state.role||expected.funds_authorized!==false||expected.secret_exposure_authorized!==false||utc(r.source_revision)<=utc(pinned.record.source_revision)||utc(r.source_revision)>=utc(revision)||utc(r.source_epoch)<utc(pinned.record.source_epoch)||utc(r.source_epoch)>utc(epoch))throw failure();
 const e=object(JSON.parse(wasm.validate_event(outer,r.received_at_utc as string))),inner=object(JSON.parse(raw)),ctx=object(JSON.parse(pinned.context)),own=object(ctx[object(ctx.order).author_pubkey===pinned.actor?'order':'take']),contact=object(object(own.payload).contact),payload=object(e.payload),first=source(r.first_source);
 if(e.message_type!=='PRIVATE'||e.event_id!==r.outer_event_id||e.author_pubkey!==expected.peer_pubkey||e.network_context!==own.network_context||payload.recipient_mailbox!==contact.recipient_mailbox||payload.recipient_key_id!==contact.recipient_key_id||e.created_at!==inner.created_at||e.expires_at!==inner.expires_at)throw failure();
 const sources=object(s.runtime.private_abort_ack_sources);if(Object.keys(sources).length<1||Object.keys(sources).length>8||sources[first.relay_url as string]===undefined)throw failure();
 for(const [url,value] of Object.entries(sources)){
  const p=fields(value,['subscription_id','cursor','inner_event_id','outer_event_id','observed_at_utc']);source({relay_url:url,subscription_id:p.subscription_id,cursor:p.cursor});hash(p.outer_event_id);
  if(p.inner_event_id!==expected.inner_event_id||utc(p.observed_at_utc)<utc(r.received_at_utc))throw failure();
 }
}
export function preparePeerAbortAck(s:BrowserSwapSnapshot,wasm:PeerAbortAckVerifier,revision:string,epoch:string,options:PeerAbortAckOptions):{next:BrowserSwapSnapshot|null;inner_event_id:string;outer_event_id:string;changed:boolean}{
 options.check?.();validatePeerAbortAckHistory(s,wasm,revision,epoch);const pinned=original(s,wasm,revision,epoch),from=source(options.source);
 if(typeof options.outer_json!=='string'||new TextEncoder().encode(options.outer_json).length>32768)throw failure();utc(options.now_utc);
 const decoded=object(JSON.parse(pinned.pre?wasm.open_browser_pre_ready_peer_abort_ack!(pinned.context,pinned.actor,pinned.abort,options.outer_json,options.private_key,options.now_utc):wasm.open_browser_peer_abort_ack(pinned.context,pinned.actor,pinned.ready,pinned.abort,options.outer_json,options.private_key,options.now_utc))),inner=hash(decoded.inner_event_id),outer=hash(decoded.outer_event_id),saved=s.private_material.private_peer_abort_ack,sources=s.runtime.private_abort_ack_sources===undefined?{}:object(s.runtime.private_abort_ack_sources),url=from.relay_url as string;
 if(saved!==undefined&&(object(saved).inner_event_id!==inner||utc(options.now_utc)<utc(object(saved).received_at_utc)))throw failure();
 if(Object.keys(sources).length>=8&&sources[url]===undefined)throw failure();
 const progress={subscription_id:from.subscription_id,cursor:from.cursor,inner_event_id:inner,outer_event_id:outer,observed_at_utc:options.now_utc};
 if(sources[url]!==undefined&&utc(options.now_utc)<utc(object(sources[url]).observed_at_utc))throw failure();
 if(saved!==undefined&&sources[url]!==undefined&&Object.entries(progress).every(([key,value])=>key==='observed_at_utc'||object(sources[url])[key]===value)){options.check?.();return {next:null,inner_event_id:inner,outer_event_id:outer,changed:false};}
 const next=structuredClone(s);
 if(saved===undefined)next.private_material.private_peer_abort_ack={...decoded,outer_event_json:options.outer_json,first_source:from,received_at_utc:options.now_utc,source_revision:revision,source_epoch:epoch} as BrowserSwapSnapshot['private_material'][string];
 next.runtime.private_abort_ack_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];
 validatePeerAbortAckHistory(next,wasm,String(utc(revision)+1n),epoch);options.check?.();return {next,inner_event_id:inner,outer_event_id:outer,changed:saved===undefined};
}
