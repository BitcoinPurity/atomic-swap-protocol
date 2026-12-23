import type {BrowserSwapSnapshot} from './journal.js';
import {validateWatchPauseCauses} from './watch-pauses.js';
import {validatePreReadyPeerAbortHistory,type PreReadyPeerAbortVerifier} from './pre-ready-peer-abort.js';
import {checkedPrivateRelayEndpoint} from './private-relay.js';
export type TerminalKind='ABORT'|'ABORT_ACK';
export type TerminalStageOptions={inner_event_json:string;now_utc:string;check?:()=>void};
export type TerminalAttemptOptions={action_id:string;request_id:string;relay_url:string;outer_json:string;started_at_utc:string;now_utc:string;check?:()=>void};
export type TerminalDeliveryOptions={action_id:string;request_id:string;status:'accepted'|'rejected'|'unknown';code:string;now_utc:string;check?:()=>void};
type Control={snapshot():string;free():void};
export type TerminalVerifier={
 validate_browser_pre_ready_local_abort_ack?(context:string,actor:string,peer:string,inner:string,now:string):string;
 validate_browser_pre_ready_abort?(context:string,actor:string,inner:string,now:string):string;
 validate_browser_local_abort(context:string,actor:string,ready:string,inner:string,now:string):string;
 validate_browser_local_abort_ack(context:string,actor:string,ready:string,peer:string,inner:string,now:string):string;
 validate_event(raw:string,now:string):string;
 BrowserSwapState:{recover(context:string,actor:string,saved:string):Control};
};
type RecordValue=Record<string,unknown>;
const fail=()=>Error('browser terminal control rejected');
function object(v:unknown):RecordValue{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as RecordValue;}
function fields(v:unknown,names:string[]):RecordValue{const o=object(v);if(Object.keys(o).sort().join(',')!==[...names].sort().join(','))throw fail();return o;}
function utc(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);}
function checked(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,kind:TerminalKind,record:RecordValue,now:string):RecordValue{
 fields(record,['format','kind','inner_event_json','prepared_at_utc','source_revision','source_epoch']);
 const context=snapshot.private_material.signed_context_json,actor=snapshot.private_material.local_author_pubkey,ready=snapshot.runtime.local_ready_json,raw=record.inner_event_json;
 const pre=record.format===(kind==='ABORT'?'purity-browser-pre-ready-abort-v1':'purity-browser-pre-ready-abort-ack-v1');
 if((!pre&&record.format!=='purity-browser-terminal-control-v1')||record.kind!==kind||typeof context!=='string'||typeof actor!=='string'||typeof raw!=='string'||new TextEncoder().encode(raw).length>32768||utc(now)<utc(record.prepared_at_utc))throw fail();
 if(pre){
  const ack=snapshot.private_material.private_peer_abort_ack,received=ack!==undefined&&object(ack).format==='purity-browser-pre-ready-peer-abort-ack-v1';
  if((kind==='ABORT'?typeof wasm.validate_browser_pre_ready_abort!=='function':typeof wasm.validate_browser_pre_ready_local_abort_ack!=='function')||['ready_sent','peer_ready','watch_installed','funding_released','secret_exposure_possible','settled'].some(k=>object(snapshot.state)[k]!==false)||Object.keys(snapshot.runtime).some(k=>k!=='control'&&!(received&&k==='private_abort_ack_sources')&&!(snapshot.private_material.pre_ready_peer_abort!==undefined&&k==='pre_ready_abort_sources'))||snapshot.outbox.some(a=>a.kind!=='ABORT'&&a.kind!=='ABORT_ACK'))throw fail();
 }else if(typeof ready!=='string'||!snapshot.state.ready_sent||!snapshot.state.watch_installed)throw fail();
 const peer=kind==='ABORT_ACK'?object(pre?snapshot.private_material.pre_ready_peer_abort:snapshot.private_material.private_peer_abort).inner_event_json:undefined;
 if(pre&&kind==='ABORT_ACK')validatePreReadyPeerAbortHistory(snapshot,wasm as PreReadyPeerAbortVerifier,record.source_revision as string,record.source_epoch as string);
 if(kind==='ABORT_ACK'&&typeof peer!=='string')throw fail();
 const value=object(JSON.parse(pre?(kind==='ABORT'?wasm.validate_browser_pre_ready_abort!(context,actor,raw,now):wasm.validate_browser_pre_ready_local_abort_ack!(context,actor,peer as string,raw,now)):kind==='ABORT'?wasm.validate_browser_local_abort(context,actor,ready as string,raw,now):wasm.validate_browser_local_abort_ack(context,actor,ready as string,peer as string,raw,now)));
 if(value.trade_id!==snapshot.trade_id||value.agreement_id!==snapshot.agreement_id||value.local_author_pubkey!==actor||value.local_role!==snapshot.state.role||value.funds_authorized!==false||value.secret_exposure_authorized!==false||typeof value.inner_event_id!=='string'||!/^[0-9a-f]{64}$/.test(value.inner_event_id))throw fail();
 if(utc(JSON.parse(raw).created_at)>utc(record.prepared_at_utc))throw fail();return value;
}
export function terminalAction(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,id:string,now?:string):{kind:TerminalKind;inner:string}{
 const controls=object(snapshot.private_material.terminal_controls);
 for(const kind of ['ABORT','ABORT_ACK'] as TerminalKind[]){
  if(controls[kind]===undefined)continue;const record=object(controls[kind]);
  if(typeof record.inner_event_json!=='string'||JSON.parse(record.inner_event_json).event_id+':'+kind!==id)continue;
  const bound=checked(snapshot,wasm,kind,record,(now??record.prepared_at_utc) as string);if(bound.inner_event_id+':'+kind!==id)throw fail();
  const actions=snapshot.outbox.filter(a=>a.kind===kind);
  if(actions.length!==1||actions[0].action_id!==id||Object.keys(actions[0].payload).join()!=='inner_event_json'||actions[0].payload.inner_event_json!==record.inner_event_json)throw fail();
  return {kind,inner:record.inner_event_json as string};
 }throw fail();
}
export function validateTerminalControlHistory(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,revision:string,epoch:string):void{
 const value=snapshot.private_material.terminal_controls;
 if(value===undefined){if(snapshot.outbox.some(a=>a.kind==='ABORT'||a.kind==='ABORT_ACK')||snapshot.private_material.terminal_attempts!==undefined||snapshot.private_material.terminal_deliveries!==undefined)throw fail();return;}
 const records=object(value),kinds=Object.keys(records);
 if(kinds.length<1||kinds.length>2||kinds.some(k=>k!=='ABORT'&&k!=='ABORT_ACK'))throw fail();
 const pre=kinds.every(k=>object(records[k]).format===(k==='ABORT'?'purity-browser-pre-ready-abort-v1':'purity-browser-pre-ready-abort-ack-v1'));
 const causes=validateWatchPauseCauses(snapshot.runtime.watch_pause_causes);
 if(pre){if(!snapshot.state.recovery_only||causes.length!==0)throw fail();}else if(object(snapshot.runtime.watch).paused!==true)throw fail();
 for(const kind of kinds as TerminalKind[]){
  const record=object(records[kind]),checkedValue=checked(snapshot,wasm,kind,record,record.prepared_at_utc as string);
  if(utc(record.source_revision)>=utc(revision)||utc(record.source_epoch)===0n||utc(record.source_epoch)>utc(epoch)||(!pre&&!causes.some(c=>c.reason===(kind==='ABORT'?'LOCAL_ABORT':'PEER_ABORT'))))throw fail();
  terminalAction(snapshot,wasm,checkedValue.inner_event_id+':'+kind);
 }
 const attempts=snapshot.private_material.terminal_attempts??[],deliveries=snapshot.private_material.terminal_deliveries??[];
 if(!Array.isArray(attempts)||attempts.length>128||!Array.isArray(deliveries)||deliveries.length>attempts.length)throw fail();
 const ids=new Set<string>(),seen=new Set<string>(),accepted=new Set<string>();
 for(const raw of attempts){
  const record=object(raw);validateTerminalAttempt(snapshot,wasm,record,revision,epoch);
  if(ids.has(record.request_id as string))throw fail();ids.add(record.request_id as string);
 }
 for(const raw of deliveries){
  const record=fields(raw,['format','action_id','request_id','status','code','observed_at_utc','source_revision','source_epoch']),attempt=attempts.map(object).find(a=>a.request_id===record.request_id);
  if(record.format!=='purity-browser-terminal-delivery-v1'||!attempt||seen.has(record.request_id as string)||record.action_id!==attempt.action_id||!['accepted','rejected','unknown'].includes(record.status as string)||typeof record.code!=='string'||!/^[\x21-\x7e]{1,64}$/.test(record.code)||utc(record.observed_at_utc)<utc(attempt.prepared_at_utc)||utc(record.source_revision)<=utc(attempt.source_revision)||utc(record.source_revision)>=utc(revision)||utc(record.source_epoch)!==utc(attempt.source_epoch)||utc(record.source_epoch)>utc(epoch))throw fail();
  seen.add(record.request_id as string);
  if(record.status==='accepted'){terminalAction(snapshot,wasm,record.action_id as string,record.observed_at_utc as string);accepted.add(record.action_id as string);}
 }
 for(const action of snapshot.outbox.filter(a=>a.kind==='ABORT'||a.kind==='ABORT_ACK'))if(action.acknowledged!==accepted.has(action.action_id))throw fail();
}

function validateTerminalAttempt(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,record:RecordValue,revision:string,epoch:string):void{
 fields(record,['format','action_id','request_id','relay_url','outer_json','started_at_utc','prepared_at_utc','source_revision','source_epoch']);
 if(record.format!=='purity-browser-terminal-attempt-v1'||typeof record.action_id!=='string'||typeof record.request_id!=='string'||!/^[0-9a-f]{64}$/.test(record.request_id)||typeof record.relay_url!=='string'||checkedPrivateRelayEndpoint(record.relay_url)!==record.relay_url||typeof record.outer_json!=='string'||new TextEncoder().encode(record.outer_json).length>32768||utc(record.started_at_utc)>utc(record.prepared_at_utc)||utc(record.source_revision)>=utc(revision)||utc(record.source_epoch)===0n||utc(record.source_epoch)>utc(epoch))throw fail();
 const inner=object(JSON.parse(terminalAction(snapshot,wasm,record.action_id,record.prepared_at_utc as string).inner));
 const outer=object(JSON.parse(record.outer_json)),event=object(JSON.parse(wasm.validate_event(record.outer_json,outer.created_at as string))),payload=object(event.payload),context=object(JSON.parse(snapshot.private_material.signed_context_json as string)),actor=snapshot.private_material.local_author_pubkey,maker=object(context.order),taker=object(context.take),recipient=actor===maker.author_pubkey?taker:actor===taker.author_pubkey?maker:undefined;
 if(!recipient)throw fail();const contact=object(object(recipient.payload).contact);
 if(event.message_type!=='PRIVATE'||event.author_pubkey!==actor||event.network_context!==maker.network_context||event.nonce!==record.request_id||payload.recipient_mailbox!==contact.recipient_mailbox||payload.recipient_key_id!==contact.recipient_key_id||event.created_at!==inner.created_at||event.expires_at!==inner.expires_at||utc(event.created_at)>utc(record.prepared_at_utc)||utc(record.prepared_at_utc)>=utc(event.expires_at))throw fail();
}
export function prepareTerminalAttempt(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,revision:string,epoch:string,options:TerminalAttemptOptions):BrowserSwapSnapshot{
 validateTerminalControlHistory(snapshot,wasm,revision,epoch);terminalAction(snapshot,wasm,options.action_id,options.now_utc);
 const attempts=snapshot.private_material.terminal_attempts??[];if(!Array.isArray(attempts)||attempts.length>=128||attempts.some(a=>object(a).request_id===options.request_id))throw fail();
 const record={format:'purity-browser-terminal-attempt-v1',action_id:options.action_id,request_id:options.request_id,relay_url:options.relay_url,outer_json:options.outer_json,started_at_utc:options.started_at_utc,prepared_at_utc:options.now_utc,source_revision:revision,source_epoch:epoch};
 const next=structuredClone(snapshot);next.private_material.terminal_attempts=[...attempts,record] as BrowserSwapSnapshot['private_material'][string];return next;
}
export function prepareTerminalDelivery(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,revision:string,epoch:string,options:TerminalDeliveryOptions):BrowserSwapSnapshot|null{
 validateTerminalControlHistory(snapshot,wasm,revision,epoch);terminalAction(snapshot,wasm,options.action_id);
 const attempts=snapshot.private_material.terminal_attempts??[],deliveries=snapshot.private_material.terminal_deliveries??[];
 if(!Array.isArray(attempts)||!Array.isArray(deliveries))throw fail();const attempt=attempts.map(object).find(a=>a.request_id===options.request_id);
 if(!attempt||attempt.action_id!==options.action_id)throw fail();const old=deliveries.map(object).find(a=>a.request_id===options.request_id);
 if(old){if(old.status!==options.status||old.code!==options.code)throw fail();return null;}
 if(options.status==='accepted')terminalAction(snapshot,wasm,options.action_id,options.now_utc);
 const next=structuredClone(snapshot);next.private_material.terminal_deliveries=[...deliveries,{format:'purity-browser-terminal-delivery-v1',action_id:options.action_id,request_id:options.request_id,status:options.status,code:options.code,observed_at_utc:options.now_utc,source_revision:revision,source_epoch:epoch}] as BrowserSwapSnapshot['private_material'][string];
 if(options.status==='accepted')next.outbox.find(a=>a.action_id===options.action_id)!.acknowledged=true;return next;
}
export function prepareTerminalControl(snapshot:BrowserSwapSnapshot,wasm:TerminalVerifier,revision:string,epoch:string,options:TerminalStageOptions):{id:string;next:BrowserSwapSnapshot|null}{
 options.check?.();const event=object(JSON.parse(options.inner_event_json)),kind=event.message_type as TerminalKind;
 if(kind!=='ABORT'&&kind!=='ABORT_ACK')throw fail();
 const existing=snapshot.private_material.terminal_controls===undefined?{}:object(snapshot.private_material.terminal_controls);
 if(existing[kind]!==undefined){
  const old=object(existing[kind]);validateTerminalControlHistory(snapshot,wasm,revision,epoch);
  if(old.inner_event_json!==options.inner_event_json)throw fail();
  return {id:JSON.parse(options.inner_event_json).event_id+':'+kind,next:null};
 }
 const pre=!snapshot.state.ready_sent;
 const record={format:pre?(kind==='ABORT'?'purity-browser-pre-ready-abort-v1':'purity-browser-pre-ready-abort-ack-v1'):'purity-browser-terminal-control-v1',kind,inner_event_json:options.inner_event_json,prepared_at_utc:options.now_utc,source_revision:revision,source_epoch:epoch},value=checked(snapshot,wasm,kind,record,options.now_utc),id=value.inner_event_id+':'+kind;
 if(snapshot.outbox.some(a=>a.action_id===id||a.kind===kind))throw fail();
 const next=structuredClone(snapshot),context=next.private_material.signed_context_json as string,actor=next.private_material.local_author_pubkey as string,saved=object(next.runtime.control??(pre?{format:'purity-browser-control-v1',trade_id:next.trade_id,agreement_id:next.agreement_id,accept_event_id:JSON.parse(context).accept.event_id,local_author_pubkey:actor,state:structuredClone(next.state),funds_authorized:false,secret_exposure_authorized:false}:undefined));
 const state=object(saved.state);if(Object.entries(next.state).some(([k,v])=>k!=='recovery_only'&&state[k]!==v))throw fail();
 const native=wasm.BrowserSwapState.recover(context,actor,JSON.stringify(saved));
 try{const checkpoint=object(JSON.parse(native.snapshot()));next.state=checkpoint.state as BrowserSwapSnapshot['state'];next.runtime.control=checkpoint as BrowserSwapSnapshot['runtime'][string];}finally{native.free();}
 if(!pre){const watch=object(next.runtime.watch),causes=validateWatchPauseCauses(next.runtime.watch_pause_causes),reason=kind==='ABORT'?'LOCAL_ABORT':'PEER_ABORT';
 if(watch.paused===true&&causes.length===0)causes.push({reason:'LEGACY_UNKNOWN',leg:null,round:watch.round as string,observed_at_utc:options.now_utc,tip_hash:null});
 if(!causes.some(c=>c.reason===reason))causes.push({reason,leg:null,round:watch.round as string,observed_at_utc:options.now_utc,tip_hash:null});
 validateWatchPauseCauses(causes);watch.paused=true;next.runtime.watch_pause_causes=causes as unknown as BrowserSwapSnapshot['runtime'][string];}
 next.private_material.terminal_controls={...existing,[kind]:record} as BrowserSwapSnapshot['private_material'][string];
 next.outbox.push({action_id:id,kind,payload:{inner_event_json:options.inner_event_json},acknowledged:false});options.check?.();return {id,next};
}
