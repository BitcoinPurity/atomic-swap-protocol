import {canonicalJson} from './canonical.js';
import {verifyRecoveryAuthorizationRecord} from './recovery-authorization.js';
import type {BrowserSwapSnapshot,BrowserAction} from './journal.js';
import type {EmergencyRefundVerifier} from './emergency-refund.js';
import type {RefundRecord} from './chain-backend.js';
export type ManagedRefundReference={source:'ordinary'|'emergency';candidate_context:string|null;action_id:string;txid:string;wtxid:string;authorization_context:string};
type Source=Omit<ManagedRefundReference,'authorization_context'> & {record:RefundRecord};
type Verifier=Pick<EmergencyRefundVerifier,'validate_frozen_browser_funding'|'validate_browser_refund_record'> & {validate_browser_recovery_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string;validate_browser_watch_resume_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string};
const bad=()=>Error('managed refund projection conflict');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;}

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
function fields(v:unknown,names:string[]):Record<string,unknown>{const o=object(v);if(Object.keys(o).sort().join(',')!==names.sort().join(','))throw bad();return o;}
function sources(snapshot:BrowserSwapSnapshot,verifier:Verifier):Source[]{
 const material=snapshot.private_material,context=material.signed_context_json,actor=material.local_author_pubkey;
 if(typeof context!=='string'||typeof actor!=='string')throw bad();
 const frozen=object(material.frozen_funding),result:Source[]=[];
 const verified=JSON.parse(verifier.validate_frozen_browser_funding(context,frozen.request_json as string,actor,frozen.frozen_at_utc as string));
 if(Object.entries(verified).some(([k,v])=>!same(frozen[k],v)))throw bad();
 const add=(source:Source['source'],candidate_context:string|null,value:unknown)=>{
  const record=object(value) as RefundRecord;
  if(!same(record,JSON.parse(verifier.validate_browser_refund_record(context,frozen.request_json as string,actor,frozen.frozen_at_utc as string,JSON.stringify(record)))))throw bad();
  if(result.some(r=>r.txid===record.txid)||result.length===129)throw bad();
  result.push({source,candidate_context,action_id:'refund:'+record.txid,txid:record.txid,wtxid:record.wtxid,record});
 };
 if(material.queued_refund!==undefined)add('ordinary',null,object(material.queued_refund).record);
 if(material.emergency_refunds!==undefined){if(!Array.isArray(material.emergency_refunds))throw bad();for(const value of material.emergency_refunds){const c=object(value);if(typeof c.context!=='string'||!/^[0-9a-f]{64}$/.test(c.context))throw bad();add('emergency',c.context,object(c.body).record);}}
 return result;
}
function action(source:Source):BrowserAction{return {action_id:source.action_id,kind:'BROADCAST_REFUND',payload:{type:'BROADCAST_REFUND',txid:source.txid,raw_hex:source.record.signed_tx_hex},acknowledged:false};}
function authority(snapshot:BrowserSwapSnapshot,verifier:Verifier,revision:string,epoch:string,context:string,checked:Set<string>){
 if(checked.has(context))return;
 const records=snapshot.private_material.recovery_authorizations;
 if(!Array.isArray(records))throw bad();
 const record=records.find(v=>object(v).context===context);if(!record)throw bad();
 verifyRecoveryAuthorizationRecord(snapshot,verifier,record,revision,epoch);checked.add(context);
}
export function validateManagedRefundProjection(snapshot:BrowserSwapSnapshot,verifier:Verifier,revision:string,epoch:string):void{
 const raw=snapshot.private_material.managed_refunds;if(raw===undefined)return;
 const projection=fields(raw,['format','entries']),entries=projection.entries;
 if(projection.format!=='purity-browser-managed-refunds-v1'||!Array.isArray(entries)||!entries.length||entries.length>129)throw bad();
 const expected=sources(snapshot,verifier);if(entries.length>expected.length||!snapshot.state.recovery_only&&entries.length!==expected.length)throw bad();
 const checked=new Set<string>();
 for(const [index,value] of entries.entries()){
  const r=fields(value,['source','candidate_context','action_id','txid','wtxid','authorization_context']),{record,...source}=expected[index];
  if(typeof r.authorization_context!=='string'||!same(r,{...source,authorization_context:r.authorization_context}))throw bad();
  authority(snapshot,verifier,revision,epoch,r.authorization_context,checked);
  const found=snapshot.outbox.filter(a=>a.action_id===source.action_id);if(found.length!==1||!same({...found[0],acknowledged:false},action(expected[index])))throw bad();
 }
 for(const a of snapshot.outbox.filter(a=>a.kind==='BROADCAST_REFUND'))if(!entries.some(r=>object(r).action_id===a.action_id))throw bad();
}
export function projectManagedRefunds(snapshot:BrowserSwapSnapshot,verifier:Verifier,revision:string,epoch:string,authorizationContext:string):void{
 const all=sources(snapshot,verifier);if(!all.length){if(snapshot.private_material.managed_refunds!==undefined)throw bad();return;}
 authority(snapshot,verifier,revision,epoch,authorizationContext,new Set());
 validateManagedRefundProjection({...snapshot,state:{...snapshot.state,recovery_only:true}},verifier,revision,epoch);
 const old=snapshot.private_material.managed_refunds,entries=old===undefined?[]:structuredClone(object(old).entries) as ManagedRefundReference[];
 for(const source of all.slice(entries.length)){
  const {record,...reference}=source;entries.push({...reference,authorization_context:authorizationContext});
  const found=snapshot.outbox.find(a=>a.action_id===source.action_id),expected=action(source);
  if(found){if(!same({...found,acknowledged:false},expected))throw bad();}else snapshot.outbox.push(JSON.parse(canonicalJson(expected)) as BrowserAction);
 }
 snapshot.private_material.managed_refunds=JSON.parse(canonicalJson({format:'purity-browser-managed-refunds-v1',entries}));
 validateManagedRefundProjection(snapshot,verifier,revision,epoch);
}
export function latestManagedRefund(snapshot:BrowserSwapSnapshot,verifier:Verifier,revision:string,epoch:string):{reference:ManagedRefundReference;record:RefundRecord}|null{
 validateManagedRefundProjection(snapshot,verifier,revision,epoch);if(snapshot.private_material.managed_refunds===undefined)return null;
 const entries=object(snapshot.private_material.managed_refunds).entries as ManagedRefundReference[],reference=entries.at(-1)!;
 return {reference,record:sources(snapshot,verifier)[entries.length-1].record};
}
