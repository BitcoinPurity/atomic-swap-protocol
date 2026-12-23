import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {fundingNoticeIntentFlags,validateFundingNoticeIntent,type FundingNoticeIntent,type FundingNoticeSource} from "./signet-funding-notice-intent.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const fundingNoticeRecoveryFormat="purity-signet-wallet-funding-notice-signature-recovery-v1";
export type FundingNoticeRecoveryStamp=Readonly<typeof fundingNoticeIntentFlags & {
  operation_nonce:string;source_digest:string;created_at_utc:string;approved_at_utc:string;completed_at_utc:string;approval_deadline_utc:string;
  recovery_only_at_adoption:boolean;signature_time:"not_proved";prior_propagation_possible:true;
}>;
export type RecoveredFundingNoticeRecord=Readonly<{format:typeof fundingNoticeRecoveryFormat;original_intent_json:string;event_json:string;signature_recovery:FundingNoticeRecoveryStamp}>;
export type FundingNoticeSignatureEvidence=Readonly<typeof fundingNoticeIntentFlags & {
  format:"purity-signet-funding-notice-signature-evidence-v1";wallet_id:string;trade_id:string;inner_event_json:string;inner_event_id:string;
  funding_txid:string;funding_wtxid:string;signature_recovery:FundingNoticeRecoveryStamp;
}>;
export type FundingNoticeRecoveryApproval=(request:Readonly<typeof fundingNoticeIntentFlags & {
  operation:"RECOVER_SIGNET_FUNDING_NOTICE_SIGNATURE";wallet_id:string;trade_id:string;original_intent_json:string;candidate_json:string;
  operation_nonce:string;source_digest:string;recovery_only:boolean;signature_time:"not_proved";prior_propagation_possible:true;
  adoption_clock:"approved_at_utc";approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet original FUNDING_NOTICE signature recovery");
const hash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)&&v!=="0".repeat(64);
export function prepareFundingNoticeSignatureRecovery(source:FundingNoticeSource,seed:Uint8Array,nonce:string,request:string,signed:string,
  original:FundingNoticeIntent,raw:string,wasm:SignetWalletVerifier,now:string):string {
  validateFundingNoticeIntent(source,original,wasm,now);
  if(original.status!=="prepared"||typeof raw!=="string"||new TextEncoder().encode(raw).length>131072||!wasm.verify_signet_local_funding_notice)throw invalid();
  const candidate=JSON.parse(wasm.verify_signet_local_funding_notice(seed,nonce,original.context_json,request,signed,original.unsigned_json,raw)),event=JSON.parse(raw),own=source.watch.ownership;
  if(!hash(event.event_id)||canonicalJson(candidate)!==canonicalJson({format:"purity-signet-local-funding-notice-verification-v1",
    trade_id:own.trade_id,agreement_id:own.agreement_id,leg:own.local_leg,funding_txid:source.funding.txid,funding_wtxid:source.funding.wtxid,
    inner_event_id:event.event_id,inner_event_json:raw,signature_time:"not_proved",prior_propagation_possible:true,...fundingNoticeIntentFlags}))throw invalid();
  return canonicalJson(candidate);
}
export function validateFundingNoticeSignatureRecovery(source:FundingNoticeSource,seed:Uint8Array,nonce:string,request:string,signed:string,
  row:RecoveredFundingNoticeRecord,wasm:SignetWalletVerifier,now:string) {
  if(!row||row.format!==fundingNoticeRecoveryFormat||Object.keys(row).sort().join()!=="event_json,format,original_intent_json,signature_recovery")throw invalid();
  const compact=JSON.parse(row.original_intent_json),q=row.signature_recovery;
  if(canonicalJson(compact)!==row.original_intent_json||compact.completion_reserve!==""||typeof compact.unsigned_json!=="string"||!q||
    Object.keys(q).sort().join()!==["operation_nonce","source_digest","created_at_utc","approved_at_utc","completed_at_utc","approval_deadline_utc","recovery_only_at_adoption","signature_time","prior_propagation_possible",...Object.keys(fundingNoticeIntentFlags)].sort().join()||
    !hash(q.operation_nonce)||!hash(q.source_digest)||typeof q.recovery_only_at_adoption!=="boolean"||q.signature_time!=="not_proved"||q.prior_propagation_possible!==true||
    Object.keys(fundingNoticeIntentFlags).some(k=>q[k as keyof typeof fundingNoticeIntentFlags]!==false))throw invalid();
  const original:FundingNoticeIntent={...compact,completion_reserve:"0".repeat(new TextEncoder().encode(compact.unsigned_json).length*3+8192)};
  const candidate_json=prepareFundingNoticeSignatureRecovery(source,seed,nonce,request,signed,original,row.event_json,wasm,now),candidate=JSON.parse(candidate_json);
  if(transportUint(q.created_at_utc)<transportUint(original.prepared_at_utc)||transportUint(q.approved_at_utc)<transportUint(q.created_at_utc)||
    transportUint(q.completed_at_utc)<transportUint(q.approved_at_utc)||transportUint(q.completed_at_utc)>=transportUint(q.approval_deadline_utc)||
    transportUint(q.approval_deadline_utc)>transportUint(q.created_at_utc)+30n||transportUint(q.completed_at_utc)>transportUint(now))throw invalid();
  const evidence:FundingNoticeSignatureEvidence=Object.freeze({format:"purity-signet-funding-notice-signature-evidence-v1",wallet_id:source.wallet_id,
    trade_id:original.trade_id,inner_event_json:row.event_json,inner_event_id:candidate.inner_event_id,funding_txid:source.funding.txid,
    funding_wtxid:source.funding.wtxid,signature_recovery:Object.freeze({...q}),...fundingNoticeIntentFlags});
  return {original,candidate_json,evidence,stamp:q};
}
