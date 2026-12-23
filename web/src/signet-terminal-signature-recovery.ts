import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {signetInventoryFlags} from "./signet-inventory-journal.js";
import type {SignetLocalSwapControl} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const terminalRecoveryFlags = Object.freeze({...signetInventoryFlags, signing_authorized: false} as const);
export type SignetTerminalRecoveryStamp = Readonly<typeof terminalRecoveryFlags & {
  original_control_json: string; operation_nonce: string; source_digest: string;
  created_at_utc: string; approved_at_utc: string; completed_at_utc: string; approval_deadline_utc: string;
  recovery_only_at_adoption: boolean; signature_time: "not_proved"; prior_propagation_possible: true;
  source_authenticated: false; history_completeness_proved: false;
}>;
export type SignetRecoveredSwapControl = Readonly<Omit<SignetLocalSwapControl, "status" | "event_json" | "event_id" | "completed_at_utc" | "outer_event_json" | "outer_event_id"> & typeof terminalRecoveryFlags & {
  format: "purity-signet-local-swap-control-recovered-v1"; status: "signed"; event_json: string; event_id: string;
  completed_at_utc: null; outer_event_json: null; outer_event_id: null; signature_recovery: SignetTerminalRecoveryStamp;
}>;
export type AnySignetLocalSwapControl = SignetLocalSwapControl | SignetRecoveredSwapControl;
export type SignetTerminalRecoveryApproval = (request: Readonly<typeof terminalRecoveryFlags & {
  operation: "RECOVER_SIGNET_SWAP_CONTROL_SIGNATURE"; wallet_id: string; trade_id: string; message_type: "ABORT" | "ABORT_ACK";
  original_control_json: string; candidate_json: string; operation_nonce: string; source_digest: string;
  recovery_only: boolean; signature_time: "not_proved"; prior_propagation_possible: true; adoption_clock: "approved_at_utc";
  approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet original swap control signature recovery");
const hash = (v: string) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
export function prepareSignetTerminalRecovery(seed: Uint8Array, nonce: string, context: string, original: SignetLocalSwapControl, raw: string, wasm: SignetWalletVerifier): string {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 131072 || !wasm.prepare_signet_swap_control || !wasm.verify_signet_swap_control ||
      original.status !== "prepared" || [original.completed_at_utc, original.event_json, original.event_id, original.outer_event_json, original.outer_event_id].some(v => v !== null)) throw invalid();
  const p = JSON.parse(original.prepared_json), at = p.body.created_at, scoped = canonicalJson({...JSON.parse(context), now_utc: at});
  if (canonicalJson(JSON.parse(wasm.prepare_signet_swap_control(seed, nonce, scoped, original.draft_json, p.body.nonce))) !== original.prepared_json) throw invalid();
  const checked = JSON.parse(wasm.verify_signet_swap_control(seed, nonce, scoped, raw, true)), e = JSON.parse(raw), {event_id, signature: _, ...body} = e;
  if (canonicalJson(e) !== raw || checked.inner_event_json !== raw || checked.inner_event_id !== event_id || checked.message_type !== original.message_type ||
      canonicalJson(body) !== canonicalJson(p.body) || Object.keys(signetInventoryFlags).some(k => checked[k] !== false)) throw invalid();
  return canonicalJson({format: "purity-signet-terminal-signature-recovery-v1", message_type: original.message_type,
    event_json: raw, event_id, evaluated_at_utc: at, signature_time: "not_proved", prior_propagation_possible: true,
    source_authenticated: false, history_completeness_proved: false, ...terminalRecoveryFlags});
}
export function validateSignetTerminalRecovery(seed: Uint8Array, nonce: string, context: string, row: SignetRecoveredSwapControl, wasm: SignetWalletVerifier, now: string) {
  const q = row?.signature_recovery;
  if (!q || Object.keys(q).sort().join() !== ["original_control_json", "operation_nonce", "source_digest", "created_at_utc", "approved_at_utc", "completed_at_utc", "approval_deadline_utc", "recovery_only_at_adoption", "signature_time", "prior_propagation_possible", "source_authenticated", "history_completeness_proved", ...Object.keys(terminalRecoveryFlags)].sort().join() ||
      !hash(q.operation_nonce) || !hash(q.source_digest) || typeof q.recovery_only_at_adoption !== "boolean" || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
      q.source_authenticated !== false || q.history_completeness_proved !== false || Object.keys(terminalRecoveryFlags).some(k => q[k as keyof typeof terminalRecoveryFlags] !== false)) throw invalid();
  const compact = JSON.parse(q.original_control_json), body = JSON.parse(row.prepared_json).body;
  if (canonicalJson(compact) !== q.original_control_json || compact.completion_reserve !== "" || compact.draft_json !== "" || compact.prepared_json !== "") throw invalid();
  const original: SignetLocalSwapControl = {...compact, draft_json: row.draft_json, prepared_json: row.prepared_json, completion_reserve: "0".repeat(new TextEncoder().encode(canonicalJson(body)).length * 3 + 8192)};
  const candidate_json = prepareSignetTerminalRecovery(seed, nonce, context, original, row.event_json, wasm), c = JSON.parse(candidate_json);
  const expected: SignetRecoveredSwapControl = {...original, format: "purity-signet-local-swap-control-recovered-v1", status: "signed", completion_reserve: "", completed_at_utc: null, outer_event_json: null, outer_event_id: null, event_json: c.event_json, event_id: c.event_id, signature_recovery: q, ...terminalRecoveryFlags};
  if (canonicalJson(row) !== canonicalJson(expected) || transportUint(q.created_at_utc) < transportUint(body.created_at) ||
      transportUint(q.approved_at_utc) < transportUint(q.created_at_utc) || transportUint(q.completed_at_utc) < transportUint(q.approved_at_utc) ||
      transportUint(q.completed_at_utc) >= transportUint(q.approval_deadline_utc) || transportUint(q.approval_deadline_utc) > transportUint(q.created_at_utc) + 30n || transportUint(q.completed_at_utc) > transportUint(now)) throw invalid();
  return {original, recovered: Object.freeze(row), candidate_json};
}
