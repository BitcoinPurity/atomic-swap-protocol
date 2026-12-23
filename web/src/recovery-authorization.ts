import {canonicalJson} from './canonical.js';
import {prepareBrowserRecoveryApproval,comparableRecoveryReview,type RecoveryApprovalOptions,type RecoveryApprovalVerifier,type BrowserRecoveryApprovalEvidence} from './recovery-approval.js';
import {BrowserSwapWatcher} from './watcher.js';
import type {BrowserWriter,BrowserSwapSnapshot} from './journal.js';
import type {BrowserWatchResumeApprovalEvidence} from './watch-resume-approval.js';
import type {RecoveryOriginVerifier} from './recovery-origin.js';
export type RecoveryAuthorizationRecord=BrowserRecoveryApprovalEvidence['record']|BrowserWatchResumeApprovalEvidence['record'];
export type RecoveryAuthorizationVerifier=RecoveryApprovalVerifier & {
  validate_browser_recovery_authorization(context:string,actor:string,record:string,revision:string,epoch:string):string;
  validate_browser_watch_resume_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string;
};
export type BrowserRecoveryAuthorizationResult=Readonly<{format:'purity-browser-recovery-authorization-result-v1';context:string;revision:string;
  recovery_reactivated:true;new_trades_allowed:false;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
const bad=()=>Error('browser recovery authorization conflict');

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const uint=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);};

export function recoveryAuthorizationReview(record:RecoveryAuthorizationRecord){return record.body.kind==='browser-watch-resume-authorization-v1'?record.body.watch_review.review:record.body.review;}
export function verifyRecoveryAuthorizationRecord(snapshot:BrowserSwapSnapshot,verifier:RecoveryOriginVerifier,value:unknown,revision:string,epoch:string):RecoveryAuthorizationRecord{
 const r=value as RecoveryAuthorizationRecord,watch=r?.body?.kind==='browser-watch-resume-authorization-v1';
 if(!watch&&r?.body?.kind!=='browser-recovery-authorization-v1')throw bad();
 const validate=watch?verifier.validate_browser_watch_resume_authorization:verifier.validate_browser_recovery_authorization;
 if(!validate)throw bad();
 const context=snapshot.private_material.signed_context_json,actor=snapshot.private_material.local_author_pubkey;
 if(typeof context!=='string'||typeof actor!=='string')throw bad();
 const checked=JSON.parse(validate(context,actor,JSON.stringify(value),revision,epoch));
 if(checked.context!==r.context||checked.trade_id!==snapshot.trade_id||checked.agreement_id!==snapshot.agreement_id||checked.role!==snapshot.state.role||checked.keys_verified!==true||checked.format!==(watch?'purity-browser-watch-resume-authorization-verified-v1':'purity-browser-recovery-authorization-verified-v1')||['funds_authorized','broadcast_authorized','secret_exposure_authorized',watch?'watch_reactivation_authorized':'recovery_reactivated'].some(k=>checked[k]!==false)||!same(r.body.origin,snapshot.private_material.recovery_origin))throw bad();
 return r;
}

export function validateRecoveryAuthorizationHistory(snapshot:BrowserSwapSnapshot,verifier:RecoveryAuthorizationVerifier,revision:string,epoch:string):void{
  const records=snapshot.private_material.recovery_authorizations;
  if(records===undefined){if(!snapshot.state.recovery_only&&snapshot.private_material.recovery_origin!==undefined)throw bad();return;}
  const context=snapshot.private_material.signed_context_json,actor=snapshot.private_material.local_author_pubkey;
  if(typeof context!=='string'||typeof actor!=='string'||!Array.isArray(records)||!records.length||records.length>128)throw bad();
  let previous=0n,previousEpoch=0n;const challenges=new Set<string>(),nonces=new Set<string>();
  for(const value of records){
    const r=verifyRecoveryAuthorizationRecord(snapshot,verifier,value,revision,epoch),review=recoveryAuthorizationReview(r);
    if(uint(review.journal_revision)<=previous||uint(review.writer_epoch)<previousEpoch||challenges.has(r.context)||nonces.has(r.body.nonce))throw bad();
    for(const k of ['ready_sent','peer_ready','watch_installed','funding_released','secret_exposure_possible'] as const)if(review.preserved_state[k]&&!snapshot.state[k])throw bad();
    previous=uint(review.journal_revision);previousEpoch=uint(review.writer_epoch);challenges.add(r.context);nonces.add(r.body.nonce);
  }
}

export async function prepareBrowserRecoveryAuthorization(writer:BrowserWriter,verifier:RecoveryAuthorizationVerifier,options:RecoveryApprovalOptions){
  const {first_backend,second_backend,peer_notice_json,scope:kind,proof_provider,approve,include_proof_body,signal,clock:suppliedClock}=options;
  const clock=suppliedClock??(()=>String(Math.floor(Date.now()/1000))),scope=new AbortController(),abort=()=>scope.abort();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
  try{
    const at=uint(clock()),started=performance.now(),epoch=writer.epoch;let last=at;
    const check=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw bad();last=now;};
    timer=setTimeout(abort,30000);check();const original=await writer.read();check();
    const evidence=await prepareBrowserRecoveryApproval(writer,verifier,{first_backend,second_backend,peer_notice_json,scope:kind,proof_provider,approve,include_proof_body,signal:scope.signal,clock});check();
    if(evidence===null){close();return null;}
    const record=evidence.record,body=record.body;
    if(body.review.journal_revision!==original.revision||body.review.writer_epoch!==epoch||!same(body.origin,original.snapshot.private_material.recovery_origin))throw bad();
    const current=async()=>{check();const now=await writer.read();check();if(now.revision!==original.revision||!same(now.snapshot,original.snapshot)||uint(clock())>uint(body.expires_at_utc))throw bad();};
    const revalidate=async()=>{
      await current();const watcher=new BrowserSwapWatcher(writer,original.snapshot.private_material.signed_context_json as string,original.snapshot.private_material.local_author_pubkey as string,verifier,{first:first_backend,second:second_backend},{clock}),review=kind==='locally-unfunded'?await watcher.getUnfundedRecoveryReview(scope.signal):await watcher.getRecoveryReview(peer_notice_json!,scope.signal);
      await current();if(!same(comparableRecoveryReview(review),comparableRecoveryReview(body.review)))throw bad();
    };
    await current();
    return {record,original,check:()=>{check();if(uint(clock())>uint(body.expires_at_utc))throw bad();},revalidate,close};
  }catch(error){close();throw error;}
}
