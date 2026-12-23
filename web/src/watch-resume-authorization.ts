import {canonicalJson} from './canonical.js';
import {prepareBrowserWatchResumeSession,type WatchResumeApprovalOptions,type BrowserWatchResumeApprovalEvidence} from './watch-resume-approval.js';
import {verifyRecoveryAuthorizationRecord,type RecoveryAuthorizationVerifier} from './recovery-authorization.js';
import {validateWatchPauseCauses} from './watch-pauses.js';
import type {BrowserWriter,BrowserSwapSnapshot} from './journal.js';
import type {FundingObservation} from './chain-backend.js';
export type WatchResumeAuthorizationRecord=BrowserWatchResumeApprovalEvidence['record'];
export type BrowserWatchResumeResult=Readonly<{format:'purity-browser-watch-resume-result-v1';context:string;revision:string;watch_reactivated:true;new_trades_allowed:false;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
const bad=()=>Error('browser watch resume checkpoint conflict');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;}

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const uint=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);};
export async function prepareBrowserWatchResumeAuthorization(writer:BrowserWriter,verifier:RecoveryAuthorizationVerifier,options:WatchResumeApprovalOptions){
 if(typeof verifier.validate_browser_watch_resume_authorization!=='function'||typeof verifier.BrowserSwapState.recover_watch_authorized!=='function')throw bad();
 const p=await prepareBrowserWatchResumeSession(writer,verifier,options);if(p===null)return null;
 return {record:p.evidence.record,original:p.original,check:p.check,revalidate:p.revalidate,close:p.close};
}
export function projectWatchResume(snapshot:BrowserSwapSnapshot,record:WatchResumeAuthorizationRecord):void{
 const {body}=record,watch={...structuredClone(body.watch_review.preserved_watch)};
 if(!same(snapshot.runtime.watch,watch)||!same(snapshot.runtime.watch_pause_causes,body.watch_review.pause_causes))throw bad();
 watch.round=String(uint(watch.round)+1n);watch.paused=false;watch.checked_at_utc=body.risk.checked_at_utc;
 for(const name of ['first','second'] as const){
  const current=body.risk.chains[name],leg=watch.legs[name];leg.birthday_block_hash=current.birthday.block_hash;leg.last=structuredClone(current.discovery);leg.error=null;leg.reorg_seen=false;
  leg.known_outputs=current.discovery.matches.map(({confirmations:_confirmations,chain_status:_status,spend:_spend,...output})=>structuredClone(output));
  leg.known_spends=current.discovery.matches.flatMap(out=>out.spend?[{outpoint_txid:out.txid,outpoint_vout:out.vout,txid:out.spend.txid,block_hash:out.spend.block_hash,height:out.spend.height}]:[]);
 }
 snapshot.runtime.watch=JSON.parse(JSON.stringify(watch));snapshot.runtime.watch_resume_context=record.context;
 if(body.watch_review.scope==='funded'){
  const own=snapshot.state.role==='Initiator'?'first':'second',review=body.watch_review.review.chains[own];if(!('contract' in review))throw bad();
  const c=review.contract,d=body.risk.chains[own].discovery,match=d.matches.find(o=>o.txid===c.outpoint_txid&&o.vout===c.outpoint_vout),frozen=object(snapshot.private_material.frozen_funding);
  if(!match||!c.funding||frozen.txid!==match.txid||match.is_coinbase||match.creation_block_hash!==c.funding.creation_block_hash)throw bad();
  const observation:FundingObservation={...structuredClone(d),format:'purity-browser-funding-observation-v1',trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,accept_event_id:c.accept_event_id,local_author_pubkey:c.local_author_pubkey,leg:own,txid:c.outpoint_txid,wtxid:frozen.wtxid as string,vout:c.outpoint_vout,amount_sat:match.amount_sat,script_pubkey:match.script_pubkey,status:c.status==='confirmed_spent'?'confirmed_spent':'confirmed_no_confirmed_spend',funding:{...structuredClone(match),confirmed_wtxid:c.funding.wtxid},broadcast_authorized:false,secret_exposure_authorized:false};
  delete object(observation).matches;
  const keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith('funding_confirmation_'));
  if(!keys.some(k=>object(object(snapshot.private_material[k]).observation).funding&&object(object(object(snapshot.private_material[k]).observation).funding).creation_block_hash===match.creation_block_hash)){
   if(keys.length>=256)throw bad();snapshot.private_material['funding_confirmation_'+(keys.length+1)]=JSON.parse(JSON.stringify({format:'purity-browser-funding-confirmation-v1',observation}));
  }
  snapshot.runtime.funding_observation=JSON.parse(JSON.stringify(observation));snapshot.runtime.funding_observation_error=null;
  if(snapshot.runtime.funding_confirmation_lost!==true)snapshot.runtime.funding_confirmation_lost=keys.some(k=>object(object(object(snapshot.private_material[k]).observation).funding).creation_block_hash!==match.creation_block_hash);
 }
}
export function validateWatchResumeReference(snapshot:BrowserSwapSnapshot,verifier:RecoveryAuthorizationVerifier,revision:string,epoch:string):void{
 const context=snapshot.runtime.watch_resume_context;if(context===undefined)return;
 if(typeof context!=='string'||!/^[0-9a-f]{64}$/.test(context)||!Array.isArray(snapshot.private_material.recovery_authorizations))throw bad();
 const watches=snapshot.private_material.recovery_authorizations.filter(r=>object(object(r).body).kind==='browser-watch-resume-authorization-v1');
 const latest=watches.at(-1);if(!latest||object(latest).context!==context)throw bad();
 const record=verifyRecoveryAuthorizationRecord(snapshot,verifier,latest,revision,epoch);if(record.body.kind!=='browser-watch-resume-authorization-v1')throw bad();
 const watch=object(snapshot.runtime.watch),causes=validateWatchPauseCauses(snapshot.runtime.watch_pause_causes),before=record.body.watch_review.pause_causes;
 if(uint(watch.round)<=uint(record.body.watch_review.preserved_watch.round)||causes.length<before.length||before.some((cause,i)=>!same(cause,causes[i])))throw bad();
 if(snapshot.runtime.funding_confirmation_risk_round!==undefined&&uint(snapshot.runtime.funding_confirmation_risk_round)>uint(watch.round))throw bad();
}
export function fundingWatchRiskUnresolved(snapshot:BrowserSwapSnapshot):boolean{
 if(snapshot.runtime.funding_confirmation_lost!==true)return false;
 const history=snapshot.private_material.recovery_authorizations,context=snapshot.runtime.watch_resume_context;
 if(!Array.isArray(history)||typeof context!=='string')return true;
 const value=history.find(r=>object(r).context===context);if(!value)return true;
 const record=value as unknown as WatchResumeAuthorizationRecord;if(record.body.kind!=='browser-watch-resume-authorization-v1'||record.body.watch_review.scope!=='funded')return true;
 if(snapshot.runtime.funding_confirmation_risk_round!==undefined&&uint(snapshot.runtime.funding_confirmation_risk_round)>uint(record.body.watch_review.preserved_watch.round))return true;
 const proof=record.body.risk.chains[snapshot.state.role==='Initiator'?'first':'second'].funding_proof,observation=snapshot.runtime.funding_observation;
 if(!proof||!observation)return true;
 const current=object(observation),funding=current.funding;
 return !funding||current.txid!==proof.txid||object(funding).creation_block_hash!==proof.block_hash||object(funding).creation_height!==proof.height;
}
