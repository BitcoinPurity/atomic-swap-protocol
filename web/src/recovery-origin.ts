import {canonicalJson} from './canonical.js';
import type {BrowserSwapSnapshot} from './journal.js';
import {verifyRecoveryAuthorizationRecord,recoveryAuthorizationReview} from './recovery-authorization.js';
export type RecoveryOriginVerifier={validate_browser_recovery_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string;validate_browser_watch_resume_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string};
const bad=()=>Error('invalid funded recovery origin');
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw bad();return value as Record<string,unknown>;}

export function validateFundedRecoveryOrigin(snapshot:BrowserSwapSnapshot,verifier:RecoveryOriginVerifier,revision:string,epoch:string):void{
 const origin=object(snapshot.private_material.recovery_origin);if(origin.source_revision!=='0')return;
 const context=snapshot.private_material.signed_context_json,actor=snapshot.private_material.local_author_pubkey,history=snapshot.private_material.recovery_authorizations;
 if(typeof context!=='string'||typeof actor!=='string'||!Array.isArray(history)||!history.some(value=>{
  const record=object(value),body=object(record.body);
  const review=body.kind==='browser-watch-resume-authorization-v1'?object(object(body.watch_review).review):object(body.review);
  if(review.format!=='purity-browser-unfunded-recovery-review-v1'||canonicalJson(body.origin)!==canonicalJson(origin))return false;
  return recoveryAuthorizationReview(verifyRecoveryAuthorizationRecord(snapshot,verifier,value,revision,epoch)).format==='purity-browser-unfunded-recovery-review-v1';
 }))throw bad();
}
