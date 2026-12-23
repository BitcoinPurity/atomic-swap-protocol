import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {signetInventoryFlags} from "./signet-inventory-journal.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const fundingRecoveryFlags = Object.freeze({...signetInventoryFlags, signing_authorized: false} as const);
export type SignetFundingSignatureRecoveryRecord = Readonly<typeof fundingRecoveryFlags & {
  format: "purity-signet-wallet-funding-signature-recovery-v1"; wallet_id: string; trade_id: string; leg: "first" | "second";
  original_intent_json: string; original_record_digest: string; candidate_json: string; operation_nonce: string; source_digest: string;
  created_at_utc: string; approved_at_utc: string; completed_at_utc: string; approval_deadline_utc: string;
  recovery_only_at_adoption: boolean; signature_time: "not_proved"; prior_propagation_possible: true;
  source_authenticated: false; history_completeness_proved: false;
}>;
export type SignetFundingSignatureRecoverySummary = Readonly<Omit<SignetFundingSignatureRecoveryRecord,
  "format" | "wallet_id" | "trade_id" | "leg" | "original_intent_json" | "candidate_json"> & {
  format: "purity-signet-funding-signature-recovery-summary-v1";
}>;
export type SignetFundingSignatureRecoveryApproval = (request: Readonly<typeof fundingRecoveryFlags & {
  operation: "RECOVER_SIGNET_FUNDING_SIGNATURE"; wallet_id: string; trade_id: string; leg: "first" | "second";
  original_record_json: string; original_record_digest: string; candidate_json: string; operation_nonce: string; source_digest: string;
  recovery_only: boolean; signature_time: "not_proved"; prior_propagation_possible: true; adoption_clock: "approved_at_utc";
  approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet original funding signature recovery");
const hash = (v: string) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
export function prepareSignetFundingSignatureRecovery(originalJson: string, pubkey: string, raw: string, wasm: SignetWalletVerifier): string {
  const o = JSON.parse(originalJson), t = o.template;
  if (canonicalJson(o) !== originalJson || o.format !== "purity-signet-wallet-funding-signing-intent-v1" || o.status !== "prepared" ||
      o.result !== null || o.completed_at_utc !== null || !hash(o.wallet_id) || JSON.parse(o.context_json).now_utc !== o.prepared_at_utc ||
      typeof raw !== "string" || raw.length > 800000 || !/^(?:[0-9a-f]{2})+$/.test(raw) ||
      !wasm.build_signet_funding_template || !wasm.verify_signet_signed_funding) throw invalid();
  const built = JSON.parse(wasm.build_signet_funding_template(t.chain, o.context_json, o.request_json, pubkey));
  if (canonicalJson(built) !== canonicalJson(t)) throw invalid();
  const v = JSON.parse(wasm.verify_signet_signed_funding(t.chain, o.context_json, o.request_json, pubkey, raw));
  if (v.txid !== t.txid || v.vout !== t.htlc_vout || v.amount_sat !== t.htlc_amount || !hash(v.wtxid) || v.wtxid === t.txid ||
      typeof v.vsize !== "string" || !/^[1-9][0-9]{0,6}$/.test(v.vsize)) throw invalid();
  return canonicalJson({format: "purity-signet-funding-signature-recovery-v1", chain: t.chain, leg: t.leg, trade_id: t.trade_id,
    agreement_id: t.agreement_id, txid: v.txid, wtxid: v.wtxid, vsize: v.vsize, signed_tx_hex: raw, verified_funding_json: canonicalJson(v),
    evaluated_at_utc: o.prepared_at_utc, signature_time: "not_proved", prior_propagation_possible: true,
    source_authenticated: false, history_completeness_proved: false, ...fundingRecoveryFlags});
}
export function validateSignetFundingSignatureRecovery(wallet: string, trade: string, leg: string, row: SignetFundingSignatureRecoveryRecord,
  originalJson: string, digest: string, pubkey: string, wasm: SignetWalletVerifier, now: string): SignetFundingSignatureRecoveryRecord {
  if (!row || Object.keys(row).sort().join() !== ["format", "wallet_id", "trade_id", "leg", "original_intent_json", "original_record_digest", "candidate_json",
    "operation_nonce", "source_digest", "created_at_utc", "approved_at_utc", "completed_at_utc", "approval_deadline_utc", "recovery_only_at_adoption",
    "signature_time", "prior_propagation_possible", "source_authenticated", "history_completeness_proved", ...Object.keys(fundingRecoveryFlags)].sort().join() ||
      row.format !== "purity-signet-wallet-funding-signature-recovery-v1" || row.wallet_id !== wallet || row.trade_id !== trade || row.leg !== leg ||
      ![wallet, trade, row.operation_nonce, row.source_digest, row.original_record_digest].every(hash) || row.original_record_digest !== digest ||
      typeof row.recovery_only_at_adoption !== "boolean" || row.signature_time !== "not_proved" || row.prior_propagation_possible !== true ||
      row.source_authenticated !== false || row.history_completeness_proved !== false ||
      Object.keys(fundingRecoveryFlags).some(k => row[k as keyof typeof fundingRecoveryFlags] !== false)) throw invalid();
  const o = JSON.parse(originalJson), c = JSON.parse(row.candidate_json);
  if (o.wallet_id !== wallet || o.template.trade_id !== trade || o.template.leg !== leg ||
      row.original_intent_json !== canonicalJson({...o, completion_reserve: ""}) ||
      row.candidate_json !== prepareSignetFundingSignatureRecovery(originalJson, pubkey, c.signed_tx_hex, wasm) ||
      transportUint(row.created_at_utc) < transportUint(o.prepared_at_utc) || transportUint(row.approved_at_utc) < transportUint(row.created_at_utc) ||
      transportUint(row.completed_at_utc) < transportUint(row.approved_at_utc) || transportUint(row.completed_at_utc) >= transportUint(row.approval_deadline_utc) ||
      transportUint(row.approval_deadline_utc) > transportUint(row.created_at_utc) + 30n || transportUint(row.completed_at_utc) > transportUint(now)) throw invalid();
  return Object.freeze(row);
}
