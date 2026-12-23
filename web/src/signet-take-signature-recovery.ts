import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {validateSignetTakerTake, type SignetTakerTake, type SignetTakerBinding} from "./signet-order-journal.js";
import {signetInventoryFlags} from "./signet-inventory-journal.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const signetTakeRecoveryFlags = signetInventoryFlags;
export type SignetTakeSignatureRecoveryRecord = Readonly<typeof signetTakeRecoveryFlags & {
  format: "purity-signet-wallet-take-signature-recovery-v1"; wallet_id: string; session_nonce: string;
  original_record_json: string; candidate_json: string; binding: SignetTakerBinding | null;
  operation_nonce: string; source_digest: string; capacity_mode: "reserved" | "legacy_unreserved";
  created_at_utc: string; approved_at_utc: string; completed_at_utc: string; approval_deadline_utc: string;
  recovery_only_at_adoption: boolean; signature_time: "not_proved"; prior_propagation_possible: true;
  source_authenticated: false; history_completeness_proved: false;
}>;
export type SignetTakeSignatureRecoverySummary = Readonly<Omit<SignetTakeSignatureRecoveryRecord,
  "format" | "wallet_id" | "session_nonce" | "original_record_json" | "candidate_json" | "binding"> & {
  format: "purity-signet-take-signature-recovery-summary-v1"; original_prepared_record_json: string;
}>;
export type SignetRecoveredTakerTake = Readonly<Omit<SignetTakerTake, "format" | "status"> & {
  format: "purity-signet-taker-take-recovered-v1"; status: "signed"; signature_recovery: SignetTakeSignatureRecoverySummary;
}>;
export type AnySignetTakerTake = SignetTakerTake | SignetRecoveredTakerTake;
export type SignetTakeSignatureRecoveryApproval = (request: Readonly<typeof signetTakeRecoveryFlags & {
  operation: "RECOVER_SIGNET_TAKE_SIGNATURE"; wallet_id: string; session_nonce: string; original_record_json: string; candidate_json: string;
  operation_nonce: string; source_digest: string; recovery_only: boolean; capacity_mode: "reserved" | "legacy_unreserved";
  signature_time: "not_proved"; prior_propagation_possible: true; adoption_clock: "approved_at_utc"; approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet original TAKE signature recovery");
const hash = (v: string) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
export function prepareSignetTakeSignatureRecovery(seed: Uint8Array, wallet: string, nonce: string, raw: SignetTakerTake,
  event: string, adopted: string, wasm: SignetWalletVerifier): string {
  const original = validateSignetTakerTake(seed, wallet, nonce, raw, wasm, adopted);
  if (original.status !== "prepared" || !wasm.validate_event) throw invalid();
  const event_id = JSON.parse(wasm.validate_event(event, original.created_at_utc)).event_id;
  validateSignetTakerTake(seed, wallet, nonce, {...original, status: "signed", event_json: event, event_id}, wasm, adopted);
  return canonicalJson({format: "purity-signet-take-signature-recovery-v1", event_json: event, event_id,
    evaluated_at_utc: original.created_at_utc, adopted_at_utc: adopted, inventory_changed: false,
    signature_time: "not_proved", prior_propagation_possible: true, source_authenticated: false, history_completeness_proved: false, ...signetTakeRecoveryFlags});
}
export function validateSignetTakeSignatureRecovery(seed: Uint8Array, wallet: string, nonce: string,
  row: SignetTakeSignatureRecoveryRecord, wasm: SignetWalletVerifier, now: string): SignetRecoveredTakerTake {
  if (!row || Object.keys(row).sort().join() !== "approval_deadline_utc,approved_at_utc,binding,broadcast_authorized,candidate_json,capacity_mode,completed_at_utc,created_at_utc,format,funds_authorized,history_completeness_proved,inventory_release_authorized,operation_nonce,original_record_json,prior_propagation_possible,receipt_authorized,recovery_only_at_adoption,recovery_reactivated,secret_exposure_authorized,session_nonce,signature_time,source_authenticated,source_digest,wallet_id" ||
      row.format !== "purity-signet-wallet-take-signature-recovery-v1" || row.wallet_id !== wallet || row.session_nonce !== nonce ||
      ![wallet, nonce, row.operation_nonce, row.source_digest].every(hash) || !["reserved", "legacy_unreserved"].includes(row.capacity_mode) ||
      typeof row.recovery_only_at_adoption !== "boolean" || row.signature_time !== "not_proved" || row.prior_propagation_possible !== true ||
      row.source_authenticated !== false || row.history_completeness_proved !== false ||
      Object.keys(signetTakeRecoveryFlags).some(k => row[k as keyof typeof signetTakeRecoveryFlags] !== false)) throw invalid();
  const raw = JSON.parse(row.original_record_json);
  if (canonicalJson(raw) !== row.original_record_json) throw invalid();
  const original = validateSignetTakerTake(seed, wallet, nonce, raw, wasm, now), candidate = JSON.parse(row.candidate_json);
  if (original.status !== "prepared" || typeof candidate.event_json !== "string" ||
      transportUint(row.created_at_utc) < transportUint(original.created_at_utc) || transportUint(row.approved_at_utc) < transportUint(row.created_at_utc) ||
      transportUint(row.completed_at_utc) < transportUint(row.approved_at_utc) || transportUint(row.completed_at_utc) >= transportUint(row.approval_deadline_utc) ||
      transportUint(row.approval_deadline_utc) > transportUint(row.created_at_utc) + 30n || transportUint(row.completed_at_utc) > transportUint(now) ||
      row.candidate_json !== prepareSignetTakeSignatureRecovery(seed, wallet, nonce, original, candidate.event_json, row.approved_at_utc, wasm) ||
      row.binding !== null && transportUint(row.binding.approved_at_utc) < transportUint(row.completed_at_utc)) throw invalid();
  const signed = validateSignetTakerTake(seed, wallet, nonce, {...original, status: "signed", event_json: candidate.event_json,
    event_id: candidate.event_id, binding: row.binding}, wasm, now);
  const {format: _format, wallet_id: _wallet, session_nonce: _nonce, original_record_json, candidate_json: _candidate, binding: _binding, ...summary} = row;
  return Object.freeze({...signed, format: "purity-signet-taker-take-recovered-v1", status: "signed", signature_recovery: Object.freeze({...summary,
    format: "purity-signet-take-signature-recovery-summary-v1", original_prepared_record_json: original_record_json})});
}
