import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {readySigningFlags,readySigningReserve,validateReadySigningIntent,type ReadySigningIntent,type ReadySigningIntentView} from "./signet-ready-signing-intent.js";
import type {SignetLocalReady,SignetSwapWatch} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const readyRecoveryFormat = "purity-signet-wallet-ready-signature-recovery-v1";
export const readyRecoveryFlags = readySigningFlags;
export type ReadyRecoveryStamp = Readonly<typeof readyRecoveryFlags & {
  operation_nonce:string;source_digest:string;created_at_utc:string;approved_at_utc:string;completed_at_utc:string;approval_deadline_utc:string;
  recovery_only_at_adoption:boolean;signature_time:"not_proved";prior_propagation_possible:true;
}>;
export type RecoveredReadyRecord = Readonly<{format:typeof readyRecoveryFormat;original_intent_json:string;event_json:string;signature_recovery:ReadyRecoveryStamp}>;
export type ReadyRecoveryIntentView = ReadySigningIntentView & Readonly<{signature_recovery?:ReadyRecoveryStamp & Readonly<{event_id:string}>}>;
export type ReadyRecoveryApproval = (request:Readonly<typeof readyRecoveryFlags & {
  operation:"RECOVER_SIGNET_READY_SIGNATURE";wallet_id:string;trade_id:string;original_intent_json:string;candidate_json:string;
  operation_nonce:string;source_digest:string;recovery_only:boolean;signature_time:"not_proved";prior_propagation_possible:true;
  adoption_clock:"approved_at_utc";approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet original READY signature recovery");
const hash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)&&v!=="0".repeat(64);
export function prepareReadySignatureRecovery(seed:Uint8Array,nonce:string,watch:SignetSwapWatch,context:string,original:ReadySigningIntent,raw:string,wasm:SignetWalletVerifier,now:string):string {
  validateReadySigningIntent(seed,nonce,watch,context,original,wasm,now);
  if(original.status!=="prepared"||original.result!==null||original.completed_at_utc!==null||typeof raw!=="string"||new TextEncoder().encode(raw).length>131072||!wasm.verify_signet_local_ready)throw invalid();
  const event_id=wasm.verify_signet_local_ready(seed,nonce,original.context_json,original.watch_json,raw),e=JSON.parse(raw),{event_id:id,signature:_,...body}=e;
  if(canonicalJson(e)!==raw||id!==event_id||canonicalJson(body)!==original.unsigned_json)throw invalid();
  return canonicalJson({format:"purity-signet-ready-signature-recovery-candidate-v1",event_json:raw,event_id,evaluated_at_utc:original.prepared_at_utc,
    signature_time:"not_proved",prior_propagation_possible:true,...readyRecoveryFlags});
}
export function validateReadySignatureRecovery(seed:Uint8Array,nonce:string,watch:SignetSwapWatch,context:string,row:RecoveredReadyRecord,wasm:SignetWalletVerifier,now:string) {
  if(!row||row.format!==readyRecoveryFormat||Object.keys(row).sort().join()!=="event_json,format,original_intent_json,signature_recovery")throw invalid();
  const compact=JSON.parse(row.original_intent_json),q=row.signature_recovery;
  if(canonicalJson(compact)!==row.original_intent_json||compact.completion_reserve!==""||!q||
    Object.keys(q).sort().join()!==["operation_nonce","source_digest","created_at_utc","approved_at_utc","completed_at_utc","approval_deadline_utc","recovery_only_at_adoption","signature_time","prior_propagation_possible",...Object.keys(readyRecoveryFlags)].sort().join()||
    !hash(q.operation_nonce)||!hash(q.source_digest)||typeof q.recovery_only_at_adoption!=="boolean"||q.signature_time!=="not_proved"||q.prior_propagation_possible!==true||
    Object.keys(readyRecoveryFlags).some(k=>q[k as keyof typeof readyRecoveryFlags]!==false))throw invalid();
  const original:ReadySigningIntent={...compact,completion_reserve:"0".repeat(readySigningReserve(compact.unsigned_json))};
  const candidate_json=prepareReadySignatureRecovery(seed,nonce,watch,context,original,row.event_json,wasm,now),candidate=JSON.parse(candidate_json);
  if(transportUint(q.created_at_utc)<transportUint(original.prepared_at_utc)||transportUint(q.approved_at_utc)<transportUint(q.created_at_utc)||
    transportUint(q.completed_at_utc)<transportUint(q.approved_at_utc)||transportUint(q.completed_at_utc)>=transportUint(q.approval_deadline_utc)||
    transportUint(q.approval_deadline_utc)>transportUint(q.created_at_utc)+30n||transportUint(q.completed_at_utc)>transportUint(now))throw invalid();
  const ready:SignetLocalReady=Object.freeze({format:"purity-signet-local-ready-v1",wallet_id:watch.wallet_id,trade_id:watch.ownership.trade_id,
    event_json:row.event_json,event_id:candidate.event_id,funds_authorized:false,broadcast_authorized:false});
  return {original,ready,candidate_json,stamp:q};
}
