import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {terminalRecoveryFlags, type AnySignetLocalSwapControl} from "./signet-terminal-signature-recovery.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const terminalPrivateFlags = Object.freeze({...terminalRecoveryFlags, source_authenticated: false, history_completeness_proved: false} as const);
export type SignetTerminalPrivate = Readonly<typeof terminalPrivateFlags & {
  format: "purity-signet-terminal-private-v1"; wallet_id: string; trade_id: string; message_type: "ABORT" | "ABORT_ACK";
  inner_event_id: string; recovery_operation_nonce: string; operation_nonce: string; source_digest: string; status: "prepared" | "sealed";
  created_at_utc: string; approved_at_utc: string; approval_deadline_utc: string; native_at_utc: string | null; sealed_at_utc: string | null;
  outer_event_json: string | null; outer_event_id: string | null; completion_reserve: string;
}>;
export type SignetTerminalPrivateApproval = (request: Readonly<typeof terminalPrivateFlags & {
  operation: "SEAL_SIGNET_RECOVERED_CONTROL_PRIVATE"; wallet_id: string; trade_id: string; message_type: "ABORT" | "ABORT_ACK";
  inner_event_json: string; recovery_operation_nonce: string; operation_nonce: string; source_digest: string;
  recipient_mailbox: string; recipient_key_id: string; approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet recovered control PRIVATE record");
const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
export const terminalPrivateReserve = (inner: string): number => new TextEncoder().encode(inner).length * 2 + 8192;
export function validateSignetTerminalPrivate(wallet: string, trade: string, kind: string, row: SignetTerminalPrivate,
  local: AnySignetLocalSwapControl | null, context: string, wasm: SignetWalletVerifier, now: string): SignetTerminalPrivate {
  if (!row || Object.keys(row).sort().join() !== ["format", "wallet_id", "trade_id", "message_type", "inner_event_id", "recovery_operation_nonce", "operation_nonce", "source_digest", "status", "created_at_utc", "approved_at_utc", "approval_deadline_utc", "native_at_utc", "sealed_at_utc", "outer_event_json", "outer_event_id", "completion_reserve", ...Object.keys(terminalPrivateFlags)].sort().join() ||
      row.format !== "purity-signet-terminal-private-v1" || row.wallet_id !== wallet || row.trade_id !== trade || row.message_type !== kind || !["ABORT", "ABORT_ACK"].includes(kind) ||
      ![wallet, trade, row.inner_event_id, row.recovery_operation_nonce, row.operation_nonce, row.source_digest].every(hash) ||
      !local || !("signature_recovery" in local) || local.message_type !== kind || local.event_id !== row.inner_event_id ||
      local.signature_recovery.operation_nonce !== row.recovery_operation_nonce || !wasm.validate_event || Object.keys(terminalPrivateFlags).some(k => row[k as keyof typeof terminalPrivateFlags] !== false)) throw invalid();
  const inner = JSON.parse(wasm.validate_event(local.event_json, JSON.parse(local.event_json).created_at)), c = JSON.parse(context);
  const peer = inner.author_pubkey === c.order.author_pubkey ? c.take : inner.author_pubkey === c.take.author_pubkey ? c.order : null;
  const created = transportUint(row.created_at_utc), approved = transportUint(row.approved_at_utc), deadline = transportUint(row.approval_deadline_utc);
  if (!peer || canonicalJson(inner) !== local.event_json || inner.payload.trade_id !== trade || inner.message_type !== kind ||
      created < transportUint(local.signature_recovery.completed_at_utc) || approved < created || approved > transportUint(now) ||
      deadline <= approved || deadline > created + 30n || deadline > transportUint(inner.expires_at)) throw invalid();
  if (row.status === "prepared") {
    if ([row.native_at_utc, row.sealed_at_utc, row.outer_event_id, row.outer_event_json].some(v => v !== null) || row.completion_reserve !== "0".repeat(terminalPrivateReserve(local.event_json))) throw invalid();
  } else if (row.status === "sealed") {
    if (row.native_at_utc === null || row.sealed_at_utc === null || typeof row.outer_event_json !== "string" || row.completion_reserve !== "" ||
        transportUint(row.native_at_utc) < approved || transportUint(row.sealed_at_utc) < transportUint(row.native_at_utc) ||
        transportUint(row.sealed_at_utc) >= deadline || transportUint(row.sealed_at_utc) > transportUint(now)) throw invalid();
    const outer = JSON.parse(wasm.validate_event(row.outer_event_json, row.native_at_utc));
    if (canonicalJson(outer) !== row.outer_event_json || outer.message_type !== "PRIVATE" || outer.event_id !== row.outer_event_id || outer.nonce !== row.operation_nonce ||
        ["author_pubkey", "network_context", "created_at", "expires_at"].some(k => outer[k] !== inner[k]) ||
        outer.payload.recipient_mailbox !== peer.payload.contact.recipient_mailbox || outer.payload.recipient_key_id !== peer.payload.contact.recipient_key_id) throw invalid();
  } else throw invalid();
  return Object.freeze(row);
}
export function terminalControlTransport(local: AnySignetLocalSwapControl | null | undefined, envelope: SignetTerminalPrivate | null) {
  if (!local || local.status !== "signed") return null;
  if (local.outer_event_json && local.outer_event_id && local.completed_at_utc !== null)
    return Object.freeze({outer_event_json: local.outer_event_json, outer_event_id: local.outer_event_id, ready_at_utc: local.completed_at_utc});
  if (envelope?.status === "sealed" && envelope.outer_event_json && envelope.outer_event_id && envelope.sealed_at_utc !== null)
    return Object.freeze({outer_event_json: envelope.outer_event_json, outer_event_id: envelope.outer_event_id, ready_at_utc: envelope.sealed_at_utc});
  return null;
}
