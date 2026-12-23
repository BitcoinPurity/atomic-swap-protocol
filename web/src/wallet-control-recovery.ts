import {canonicalJson} from './canonical.js';
import {signingUint} from './wallet-signing.js';
import type {BrowserRecoveryApprovalEvidence,RecoveryApprovalOptions,RecoveryOwnershipRequest} from './recovery-approval.js';

export type WalletControlRecoveryOptions={
 approve_signature:(request:Readonly<{operation:'SIGN_SWAP_RECOVERY_OWNERSHIP';wallet_id:string;session_id:string;binding_id:string;body_json:string;request:RecoveryOwnershipRequest}>,signal:AbortSignal)=>boolean|Promise<boolean>;
 approve_recovery:(request:Parameters<RecoveryApprovalOptions['approve']>[0],signal:AbortSignal)=>boolean|Promise<boolean>;
 approve_commit:(request:Readonly<{operation:'COMMIT_SWAP_RECOVERY';wallet_id:string;session_id:string;binding_id:string;record:BrowserRecoveryApprovalEvidence['record'];expected_revision:string;expires_at_utc:string}>,signal:AbortSignal)=>boolean|Promise<boolean>;
 signal?:AbortSignal;clock?:()=>string;
};
export type WalletControlRecoveryReconcileOptions={approve:(request:Readonly<{operation:'RECONCILE_SWAP_RECOVERY';wallet_id:string;session_id:string;binding_id:string;nonce:string;context:string;sdk_revision:string}>,signal:AbortSignal)=>boolean|Promise<boolean>;signal?:AbortSignal;clock?:()=>string};

export type WalletControlRecoveryRecord={
 format:'purity-local-wallet-control-recovery-v1';wallet_id:string;session_id:string;binding_id:string;nonce:string;context:string;
 status:'intent'|'signed'|'commit-intent'|'committed';body_json:string;created_at_utc:string;signed_at_utc:string|null;
 proof_json:string|null;record_json:string|null;sdk_revision:string|null;completed_at_utc:string|null;
};
const invalid=()=>Error('invalid owned control recovery record');
function canonicalObject(value:unknown):Record<string,unknown>{
 if(typeof value!=='string')throw invalid();
 const parsed=JSON.parse(value);
 if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed)||canonicalJson(parsed)!==value)throw invalid();
 return parsed;
}

export function validateWalletControlRecoveryRecord(value:unknown,wallet:string,session:string,binding:string):WalletControlRecoveryRecord{
 const r=value as WalletControlRecoveryRecord;
 if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).sort().join()!=='binding_id,body_json,completed_at_utc,context,created_at_utc,format,nonce,proof_json,record_json,sdk_revision,session_id,signed_at_utc,status,wallet_id'||r.format!=='purity-local-wallet-control-recovery-v1'||!['intent','signed','commit-intent','committed'].includes(r.status))throw invalid();
 for(const id of [wallet,session,binding,r.wallet_id,r.session_id,r.binding_id,r.nonce,r.context])if(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))throw invalid();
 if(r.wallet_id!==wallet||r.session_id!==session||r.binding_id!==binding)throw invalid();
 const body=canonicalObject(r.body_json);
 if(Object.keys(body).sort().join()!=='deadlines_utc,expires_at_utc,keys,kind,new_trades_allowed,nonce,origin,review,reviewed_at_utc'||body.kind!=='browser-recovery-authorization-v1'||body.nonce!==r.nonce||body.new_trades_allowed!==false)throw invalid();
 const start=signingUint(body.reviewed_at_utc),end=signingUint(body.expires_at_utc),created=signingUint(r.created_at_utc);
 if(end<=start||end-start>30n||created<start||created>=end)throw invalid();
 if(body.review===null||typeof body.review!=='object'||Array.isArray(body.review))throw invalid();
 const review=body.review as Record<string,unknown>,revision=signingUint(review.journal_revision);
 if(signingUint(review.writer_epoch)===0n)throw invalid();
 if(r.status==='intent'){
  if([r.signed_at_utc,r.proof_json,r.record_json,r.sdk_revision,r.completed_at_utc].some(v=>v!==null))throw invalid();
  return r;
 }
 const signed=signingUint(r.signed_at_utc),proof=canonicalObject(r.proof_json);
 if(signed<created||signed>=end||Object.keys(proof).sort().join()!=='first_signature,identity_signature,second_signature'||Object.values(proof).some(v=>typeof v!=='string'||v.length===0))throw invalid();
 if(r.status==='signed'){
  if([r.record_json,r.sdk_revision,r.completed_at_utc].some(v=>v!==null))throw invalid();
  return r;
 }
 if(r.record_json!==canonicalJson({body,context:r.context,key_proof:proof}))throw invalid();
 if(r.status==='commit-intent'){
  if(r.sdk_revision!==null||r.completed_at_utc!==null)throw invalid();
 }else if(signingUint(r.sdk_revision)!==revision+1n||signingUint(r.completed_at_utc)<signed)throw invalid();
 return r;
}
