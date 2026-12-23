import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
import {signetInventoryFlags} from "./signet-inventory-journal.js";
export type SignetCancelSignatureRecoveryRecord=Readonly<typeof signetInventoryFlags&{
 format:"purity-signet-wallet-cancel-signature-recovery-v1";wallet_id:string;trade_id:string;original_record_json:string;candidate_json:string;
 operation_nonce:string;source_digest:string;created_at_utc:string;approved_at_utc:string;completed_at_utc:string;approval_deadline_utc:string;recovery_only_at_adoption:boolean;
 signature_time:"not_proved";prior_propagation_possible:true;source_authenticated:false;history_completeness_proved:false;
}>;
export type SignetCancelSignatureRecovery=Readonly<Omit<SignetCancelSignatureRecoveryRecord,"format"|"wallet_id"|"trade_id"|"original_record_json"|"candidate_json">&{format:"purity-signet-cancel-signature-recovery-summary-v1";original_prepared_metadata_json:string}>;
export type SignetCancelSignatureRecoveryApproval=(request:Readonly<typeof signetInventoryFlags&{
 operation:"RECOVER_SIGNET_CANCEL_SIGNATURE";wallet_id:string;trade_id:string;request_digest:string;original_record_json:string;candidate_json:string;
 operation_nonce:string;source_digest:string;recovery_only:boolean;signature_time:"not_proved";prior_propagation_possible:true;approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet original cancellation signature recovery");
const hash=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
export function validateSignetCancelSignatureRecovery(wallet:string,trade:string,row:SignetCancelSignatureRecoveryRecord,pubkey:string,actor:string,wasm:SignetWalletVerifier,now:string):SignetCancelSignatureRecoveryRecord{
 if(!row||Object.keys(row).sort().join()!=="approval_deadline_utc,approved_at_utc,broadcast_authorized,candidate_json,completed_at_utc,created_at_utc,format,funds_authorized,history_completeness_proved,inventory_release_authorized,operation_nonce,original_record_json,prior_propagation_possible,receipt_authorized,recovery_only_at_adoption,recovery_reactivated,secret_exposure_authorized,signature_time,source_authenticated,source_digest,trade_id,wallet_id"||
 row.format!=="purity-signet-wallet-cancel-signature-recovery-v1"||row.wallet_id!==wallet||row.trade_id!==trade||![wallet,trade,row.operation_nonce,row.source_digest].every(hash)||typeof row.recovery_only_at_adoption!=="boolean"||row.signature_time!=="not_proved"||row.prior_propagation_possible!==true||row.source_authenticated!==false||row.history_completeness_proved!==false||Object.keys(signetInventoryFlags).some(k=>row[k as keyof typeof signetInventoryFlags]!==false)||!wasm.verify_signet_funding_cancel)throw invalid();
 const original=JSON.parse(row.original_record_json),candidate=JSON.parse(row.candidate_json),p=JSON.parse(original.prepared_json);
 if(canonicalJson(original)!==row.original_record_json||original.format!=="purity-signet-wallet-funding-cancel-record-v1"||original.wallet_id!==wallet||original.trade_id!==trade||original.status!=="prepared"||original.candidate_json!==null||original.completed_at_utc!==null||
 canonicalJson(candidate)!==row.candidate_json||typeof candidate.signed_tx_hex!=="string"||candidate.signed_tx_hex.length>800000||! /^(?:[0-9a-f]{2})+$/.test(candidate.signed_tx_hex)||candidate.request_digest!==p.request_digest||candidate.txid!==p.txid||
 canonicalJson(JSON.parse(wasm.verify_signet_funding_cancel(original.request_json,pubkey,actor,candidate.signed_tx_hex)))!==row.candidate_json||
 transportUint(row.created_at_utc)<transportUint(original.approved_at_utc)||transportUint(row.approved_at_utc)<transportUint(row.created_at_utc)||transportUint(row.completed_at_utc)<transportUint(row.approved_at_utc)||transportUint(row.completed_at_utc)>=transportUint(row.approval_deadline_utc)||transportUint(row.approval_deadline_utc)>transportUint(row.created_at_utc)+30n||transportUint(row.completed_at_utc)>transportUint(now))throw invalid();
 return Object.freeze(row);
}
export function recoveredCancelHistoryMatches(prior:Record<string,any>,current:Record<string,any>):boolean{
 if(canonicalJson(prior)===canonicalJson(current))return true;
 if(current?.format!=="purity-signet-wallet-funding-cancel-recovered-v1"||typeof current.signature_recovery?.original_prepared_metadata_json!=="string")return false;
 const raw=current.signature_recovery.original_prepared_metadata_json,original=JSON.parse(raw);if(canonicalJson(original)!==raw||original.format!=="purity-signet-wallet-funding-cancel-v1"||original.status!=="prepared")return false;
 const expected="sequence" in current?{...original,sequence:current.sequence,previous_request_digest:current.previous_request_digest,previous_txid:current.previous_txid,vsize:null}:original;
 return canonicalJson(prior)===canonicalJson(expected);
}
