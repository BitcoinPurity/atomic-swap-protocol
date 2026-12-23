import {canonicalJson} from "./canonical.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";

export const signetInventoryFlags = Object.freeze({funds_authorized: false, broadcast_authorized: false,
  secret_exposure_authorized: false, recovery_reactivated: false, inventory_release_authorized: false, receipt_authorized: false} as const);
export type SignetInventoryResolution = Readonly<typeof signetInventoryFlags & {
  format: "purity-signet-wallet-inventory-resolution-v1"; wallet_id: string; trade_id: string; order_nonce: string;
  sequence: string; operation_nonce: string; context_json: string; record_json: string;
  ledger_before_json: string; ledger_candidate_json: string | null;
  status: "signing_prepared" | "signed" | "resolution_prepared" | "completed";
  created_at_utc: string; approval_deadline_utc: string; signed_at_utc: string | null;
  resolution_approved_at_utc: string | null; completed_at_utc: string | null; completion_reserve: string;
}>;
export type SignetInventoryApproval = (request: Readonly<typeof signetInventoryFlags & {
  operation: "SIGN_SIGNET_INVENTORY" | "RESOLVE_SIGNET_INVENTORY"; wallet_id: string; trade_id: string;
  record_json: string; ledger_before_json: string; ledger_candidate_json: string | null; approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet inventory decision history");
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s) && s !== "0".repeat(64);
const uint = (s: string) => { if (typeof s !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(s) || BigInt(s) > 18446744073709551615n) throw invalid(); return BigInt(s); };
export function signetInventoryReserve(record: string, ledger: string): string {
  return "0".repeat(new TextEncoder().encode(canonicalJson(JSON.parse(record).body)).length * 8 + new TextEncoder().encode(ledger).length * 4 + 8192);
}
export function validateSignetInventoryResolution(wallet: string, trade: string, row: SignetInventoryResolution, wasm: SignetWalletVerifier, now: string): SignetInventoryResolution {
  if (!row || Object.keys(row).sort().join() !== "approval_deadline_utc,broadcast_authorized,completed_at_utc,completion_reserve,context_json,created_at_utc,format,funds_authorized,inventory_release_authorized,ledger_before_json,ledger_candidate_json,operation_nonce,order_nonce,receipt_authorized,record_json,recovery_reactivated,resolution_approved_at_utc,secret_exposure_authorized,sequence,signed_at_utc,status,trade_id,wallet_id" ||
      row.format !== "purity-signet-wallet-inventory-resolution-v1" || row.wallet_id !== wallet || row.trade_id !== trade || !hash(trade) ||
      !hash(row.order_nonce) || !hash(row.operation_nonce) || uint(row.sequence) === 0n || !wasm.validate_browser_order_ledger ||
      Object.keys(signetInventoryFlags).some(k => row[k as keyof typeof signetInventoryFlags] !== false)) throw invalid();
  const record = JSON.parse(row.record_json), body = record.body, c = JSON.parse(row.context_json), before = JSON.parse(row.ledger_before_json);
  if (canonicalJson(record) !== row.record_json || record.format !== "purity-signet-inventory-resolution-v1" ||
      body.context_json !== row.context_json || body.trade_id !== trade || body.order_id !== c.order.event_id ||
      body.agreement_id !== c.accept.payload.agreement_id || body.accept_event_id !== c.accept.event_id ||
      body.binding.wallet_id !== wallet || body.binding.order_nonce !== row.order_nonce || body.binding.operation_nonce !== row.operation_nonce ||
      body.issued_at_utc !== row.created_at_utc || uint(row.created_at_utc) > uint(now) ||
      uint(row.approval_deadline_utc) <= uint(row.created_at_utc) || uint(row.approval_deadline_utc) > uint(body.expires_at_utc) ||
      uint(row.approval_deadline_utc) > uint(row.created_at_utc) + 30n ||
      wasm.validate_browser_order_ledger(row.ledger_before_json, now) !== row.ledger_before_json) throw invalid();
  if (row.status === "signing_prepared") {
    if (record.key_proof !== null || [row.ledger_candidate_json,row.signed_at_utc,row.resolution_approved_at_utc,row.completed_at_utc].some(v => v !== null) ||
        row.completion_reserve !== signetInventoryReserve(row.record_json, row.ledger_before_json)) throw invalid();
  } else {
    if (!["signed","resolution_prepared","completed"].includes(row.status) || row.completion_reserve !== "" || !record.key_proof ||
        row.signed_at_utc === null || uint(row.signed_at_utc) < uint(row.created_at_utc) || uint(row.signed_at_utc) >= uint(row.approval_deadline_utc) ||
        uint(row.signed_at_utc) > uint(now) || typeof row.ledger_candidate_json !== "string" ||
        wasm.validate_browser_order_ledger(row.ledger_candidate_json, now) !== row.ledger_candidate_json) throw invalid();
    const after = JSON.parse(row.ledger_candidate_json), {entries: oldEntries, remaining_amount: _r, reserved_amount: _s, available_amount: _a, ...oldRoot} = before;
    const {entries: newEntries, remaining_amount: _rr, reserved_amount: _ss, available_amount: _aa, ...newRoot} = after;
    const at = row.resolution_approved_at_utc ?? row.signed_at_utc;
    if (canonicalJson(oldRoot) !== canonicalJson(newRoot) || newEntries.length !== oldEntries.length + 1 ||
        canonicalJson(newEntries.slice(0,-1)) !== canonicalJson(oldEntries) ||
        canonicalJson(newEntries.at(-1)) !== canonicalJson({kind: "Resolution",record_json: row.record_json,recorded_at_utc: at})) throw invalid();
    if (row.status === "signed") {
      if (row.resolution_approved_at_utc !== null || row.completed_at_utc !== null) throw invalid();
    } else if (row.resolution_approved_at_utc === null || uint(row.resolution_approved_at_utc) < uint(row.signed_at_utc) ||
        uint(row.resolution_approved_at_utc) >= uint(row.approval_deadline_utc) || uint(row.resolution_approved_at_utc) > uint(now) ||
        (row.status === "resolution_prepared" ? row.completed_at_utc !== null : row.completed_at_utc === null ||
          uint(row.completed_at_utc) < uint(row.resolution_approved_at_utc) || uint(row.completed_at_utc) >= uint(row.approval_deadline_utc) || uint(row.completed_at_utc) > uint(now))) throw invalid();
  }
  return Object.freeze(row);
}
