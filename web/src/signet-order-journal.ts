import {type PublicNetwork} from "./public-network.js";
import type {AnySignetMakerAccept} from "./signet-accept-signature-recovery.js";
import type {AnySignetMakerControl} from "./signet-control-signature-recovery.js";
import {canonicalJson} from "./canonical.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
import type {AnySignetMakerOrder} from "./signet-wallet-vault.js";
import type {SignetInventoryResolution} from "./signet-inventory-journal.js";

export type SignetTakeDraft = Readonly<{observed_revision: string; fill_amount: string; expires_at: string; constraints: unknown}>;
export type SignetAcceptDraft = Readonly<{
  expires_at: string; reservation_deadline: string; first_locktime: string; second_locktime: string;
  first_funding_utc: string; second_funding_utc: string; latest_reveal_utc: string;
}>;
export type SignetTakerBinding = Readonly<{context_json: string; approved_at_utc: string}>;
type Original = Readonly<{
  wallet_id: string; session_nonce: string; created_at_utc: string; approval_deadline_utc: string;
  draft_json: string; prepared_json: string; status: "prepared" | "signed";
  event_json: string | null; event_id: string | null; funds_authorized: false; broadcast_authorized: false;
}>;
export type SignetTakerTake = Original & Readonly<{
  format: "purity-signet-taker-take-v1"; order_json: string; controls_json: string; binding: SignetTakerBinding | null;
}>;
export type SignetMakerAccept = Original & Readonly<{
  format: "purity-signet-maker-accept-v1"; order_nonce: string; sequence: string; take_json: string;
  ledger_before_json: string; ledger_after_json: string | null; completed_at_utc: string | null; context_json: string | null;
}>;
export type SignetControlDraft = Readonly<{message_type: "ORDER_UPDATE"; expires_at: string} | {message_type: "CANCEL"; reason_code: string; expires_at: string}>;
export type SignetRejectDraft = Readonly<{reason_code: string; expires_at: string}>;
export type SignetMakerControl = Original & Readonly<{
  format: "purity-signet-maker-control-v1"; order_nonce: string; sequence: string;
  ledger_before_json: string; ledger_after_json: string | null; completed_at_utc: string | null;
}>;
export type SignetMakerReject = Original & Readonly<{
  format: "purity-signet-maker-reject-v1"; order_nonce: string; take_json: string; take_id: string;
  ledger_before_json: string; completed_at_utc: string | null;
}>;
export type SignetOrderActionApproval = (
  request: Readonly<{
    operation: "SIGN_SIGNET_CONTROL" | "SIGN_SIGNET_REJECT"; network: PublicNetwork; wallet_id: string;
    order_nonce: string; session_nonce: string; order_id: string; take_id: string | null; prepared_json: string;
    approval_deadline_utc: string; funds_authorized: false; broadcast_authorized: false;
  }>, signal: AbortSignal,
) => boolean | Promise<boolean>;
export type SignetOrderLedgerRow = Readonly<{
  format: "purity-signet-order-ledger-v1"; wallet_id: string; order_nonce: string; ledger_json: string;
  funds_authorized: false; broadcast_authorized: false;
}>;
export type SignetMakerLedger = SignetOrderLedgerRow & Readonly<{
  order_id: string; completed_accepts: number; pending_accept_nonce: string | null;
  completed_controls: number; pending_control_nonce: string | null;
  completed_resolutions?: number; pending_resolution_trade_id?: string | null;
}>;
export type SignetNegotiationApproval = (
  request: Readonly<{
    operation: "SIGN_SIGNET_TAKE" | "SIGN_SIGNET_ACCEPT" | "BIND_SIGNET_ACCEPT";
    network: PublicNetwork; wallet_id: string; session_nonce: string; order_id: string; take_id: string | null;
    prepared_json: string; approval_deadline_utc: string; funds_authorized: false; broadcast_authorized: false;
  }>, signal: AbortSignal,
) => boolean | Promise<boolean>;

const invalid = () => Error("invalid Signet negotiation journal");
const nonce = (value: string) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) && value !== "0".repeat(64);
function uint(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 18446744073709551615n) throw invalid();
  return BigInt(value);
}
function keys(value: object, expected: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== expected) throw invalid();
}
function original(row: Original, wallet: string, id: string, now: string): void {
  if (!nonce(id) || row.wallet_id !== wallet || row.session_nonce !== id || typeof row.prepared_json !== "string" ||
      typeof row.draft_json !== "string" || row.funds_authorized !== false || row.broadcast_authorized !== false ||
      uint(row.created_at_utc) > uint(now) || uint(row.approval_deadline_utc) <= uint(row.created_at_utc) ||
      uint(row.approval_deadline_utc) > uint(row.created_at_utc) + 30n) throw invalid();
}
function event(row: Original, expected: string, wasm: SignetWalletVerifier): void {
  if (!wasm.validate_event || typeof row.event_json !== "string" || typeof row.event_id !== "string") throw invalid();
  const signed = JSON.parse(wasm.validate_event(row.event_json, row.created_at_utc));
  if (canonicalJson(signed) !== row.event_json || signed.event_id !== row.event_id) throw invalid();
  delete signed.event_id; delete signed.signature;
  if (canonicalJson(signed) !== canonicalJson(JSON.parse(expected).body)) throw invalid();
}
export function sameSignetContext(first: string, second: string): boolean {
  const tuple = (raw: string) => {
    const c = JSON.parse(raw);
    return canonicalJson([c.order, c.take, c.accept, c.asset_limits, c.maker_identity_nonce ?? null]);
  };
  return tuple(first) === tuple(second);
}

export function validateSignetTakerTake(
  seed: Uint8Array, wallet: string, id: string, row: SignetTakerTake, wasm: SignetWalletVerifier, now: string,
): SignetTakerTake {
  keys(row, "approval_deadline_utc,binding,broadcast_authorized,controls_json,created_at_utc,draft_json,event_id,event_json,format,funds_authorized,order_json,prepared_json,session_nonce,status,wallet_id");
  original(row, wallet, id, now);
  if (row.format !== "purity-signet-taker-take-v1" || !wasm.prepare_signet_take || typeof row.order_json !== "string" ||
      typeof row.controls_json !== "string") throw invalid();
  const prepared = JSON.parse(row.prepared_json);
  const expected = wasm.prepare_signet_take(seed, id, row.order_json, row.controls_json, row.draft_json, prepared.body.nonce, row.created_at_utc);
  if (canonicalJson(JSON.parse(expected)) !== canonicalJson(prepared) || uint(row.approval_deadline_utc) > uint(prepared.body.expires_at)) throw invalid();
  if (row.status === "prepared") {
    if (row.event_json !== null || row.event_id !== null || row.binding !== null) throw invalid();
  } else if (row.status === "signed") {
    event(row, expected, wasm);
    if (row.binding !== null) {
      keys(row.binding, "approved_at_utc,context_json");
      if (!wasm.verify_signet_swap_ownership || !wasm.public_signet_market_profile_for_context || typeof row.binding.context_json !== "string") throw invalid();
      const context = JSON.parse(row.binding.context_json), at = uint(row.binding.approved_at_utc);
      if (context.maker_identity_nonce !== undefined || canonicalJson(context.order) !== canonicalJson(JSON.parse(row.order_json)) ||
          canonicalJson(context.take) !== canonicalJson(JSON.parse(row.event_json!)) ||
          canonicalJson(context.asset_limits) !== canonicalJson(JSON.parse(wasm.public_signet_market_profile_for_context(context.order.network_context)).asset_limits) ||
          at < uint(context.now_utc) || at < uint(row.created_at_utc) || at > uint(now) ||
          at >= uint(context.accept.expires_at) || at >= uint(context.accept.payload.reservation_deadline) ||
          at >= uint(context.accept.payload.settlement.deadlines.first_funding_utc) ||
          JSON.parse(wasm.verify_signet_swap_ownership(seed, id, row.binding.context_json)).party !== "taker") throw invalid();
      Object.freeze(row.binding);
    }
  } else throw invalid();
  return Object.freeze(row);
}

export function validateSignetMakerAccept(
  seed: Uint8Array, wallet: string, id: string, row: SignetMakerAccept, wasm: SignetWalletVerifier, now: string,
): SignetMakerAccept {
  keys(row, "approval_deadline_utc,broadcast_authorized,completed_at_utc,context_json,created_at_utc,draft_json,event_id,event_json,format,funds_authorized,ledger_after_json,ledger_before_json,order_nonce,prepared_json,sequence,session_nonce,status,take_json,wallet_id");
  original(row, wallet, id, now);
  if (row.format !== "purity-signet-maker-accept-v1" || !nonce(row.order_nonce) || row.order_nonce === id ||
      uint(row.sequence) === 0n || !wasm.prepare_signet_accept || typeof row.take_json !== "string" ||
      typeof row.ledger_before_json !== "string") throw invalid();
  const prepared = JSON.parse(row.prepared_json);
  const expected = wasm.prepare_signet_accept(seed, row.order_nonce, id, row.ledger_before_json, row.take_json,
    row.draft_json, prepared.body.nonce, row.created_at_utc);
  if (canonicalJson(JSON.parse(expected)) !== canonicalJson(prepared) || uint(row.approval_deadline_utc) > uint(prepared.body.expires_at) ||
      uint(row.approval_deadline_utc) > uint(prepared.body.payload.reservation_deadline)) throw invalid();
  if (row.status === "prepared") {
    if ([row.event_json, row.event_id, row.ledger_after_json, row.completed_at_utc, row.context_json].some(v => v !== null)) throw invalid();
  } else if (row.status === "signed") {
    event(row, expected, wasm);
    if (!wasm.prepare_browser_order_accept || !wasm.verify_signet_swap_ownership || !wasm.public_signet_market_profile_for_context ||
        typeof row.ledger_after_json !== "string" || typeof row.context_json !== "string" || typeof row.completed_at_utc !== "string" ||
        uint(row.completed_at_utc) < uint(row.created_at_utc) || uint(row.completed_at_utc) >= uint(row.approval_deadline_utc) ||
        uint(row.completed_at_utc) > uint(now)) throw invalid();
    const replay = JSON.parse(wasm.prepare_browser_order_accept(row.ledger_before_json, row.take_json, row.event_json!, row.completed_at_utc));
    const order = JSON.parse(JSON.parse(row.ledger_before_json).order_json);
    const context = {order, take: JSON.parse(row.take_json),
      accept: JSON.parse(row.event_json!), asset_limits: JSON.parse(wasm.public_signet_market_profile_for_context(order.network_context)).asset_limits,
      now_utc: row.completed_at_utc, maker_identity_nonce: row.order_nonce};
    if (replay.ledger_json !== row.ledger_after_json || canonicalJson(context) !== canonicalJson(JSON.parse(row.context_json)) ||
        JSON.parse(wasm.verify_signet_swap_ownership(seed, id, row.context_json)).party !== "maker") throw invalid();
  } else throw invalid();
  return Object.freeze(row);
}

function completedAction(row: Original & {completed_at_utc: string | null}, now: string): void {
  if (typeof row.completed_at_utc !== "string" || uint(row.completed_at_utc) < uint(row.created_at_utc) ||
      uint(row.completed_at_utc) >= uint(row.approval_deadline_utc) || uint(row.completed_at_utc) > uint(now)) throw invalid();
}
export function validateSignetMakerControl(seed: Uint8Array, wallet: string, id: string, row: SignetMakerControl, wasm: SignetWalletVerifier, now: string): SignetMakerControl {
  keys(row, "approval_deadline_utc,broadcast_authorized,completed_at_utc,created_at_utc,draft_json,event_id,event_json,format,funds_authorized,ledger_after_json,ledger_before_json,order_nonce,prepared_json,sequence,session_nonce,status,wallet_id");
  original(row, wallet, id, now);
  if (row.format !== "purity-signet-maker-control-v1" || !nonce(row.order_nonce) || row.order_nonce === id ||
      uint(row.sequence) === 0n || typeof row.ledger_before_json !== "string" || !wasm.prepare_signet_order_control) throw invalid();
  const prepared = JSON.parse(row.prepared_json);
  const expected = wasm.prepare_signet_order_control(seed, row.order_nonce, row.ledger_before_json, row.draft_json, prepared.body.nonce, row.created_at_utc);
  if (canonicalJson(JSON.parse(expected)) !== canonicalJson(prepared) || prepared.body.payload.revision !== row.sequence ||
      uint(row.approval_deadline_utc) > uint(prepared.body.expires_at)) throw invalid();
  if (row.status === "prepared") {
    if ([row.event_json, row.event_id, row.ledger_after_json, row.completed_at_utc].some(value => value !== null)) throw invalid();
  } else if (row.status === "signed") {
    event(row, expected, wasm); completedAction(row, now);
    if (!wasm.prepare_browser_order_control || typeof row.ledger_after_json !== "string" ||
        JSON.parse(wasm.prepare_browser_order_control(row.ledger_before_json, row.event_json!, row.completed_at_utc!)).ledger_json !== row.ledger_after_json) throw invalid();
  } else throw invalid();
  return Object.freeze(row);
}
export function validateSignetMakerReject(seed: Uint8Array, wallet: string, id: string, row: SignetMakerReject, wasm: SignetWalletVerifier, now: string): SignetMakerReject {
  keys(row, "approval_deadline_utc,broadcast_authorized,completed_at_utc,created_at_utc,draft_json,event_id,event_json,format,funds_authorized,ledger_before_json,order_nonce,prepared_json,session_nonce,status,take_id,take_json,wallet_id");
  original(row, wallet, id, now);
  if (row.format !== "purity-signet-maker-reject-v1" || !nonce(row.order_nonce) || row.order_nonce === id ||
      typeof row.ledger_before_json !== "string" || typeof row.take_json !== "string" || !wasm.prepare_signet_reject) throw invalid();
  const prepared = JSON.parse(row.prepared_json);
  const expected = wasm.prepare_signet_reject(seed, row.order_nonce, row.ledger_before_json, row.take_json, row.draft_json, prepared.body.nonce, row.created_at_utc);
  if (canonicalJson(JSON.parse(expected)) !== canonicalJson(prepared) || prepared.body.payload.take_id !== row.take_id ||
      uint(row.approval_deadline_utc) > uint(prepared.body.expires_at)) throw invalid();
  if (row.status === "prepared") {
    if ([row.event_json, row.event_id, row.completed_at_utc].some(value => value !== null)) throw invalid();
  } else if (row.status === "signed") { event(row, expected, wasm); completedAction(row, now); }
  else throw invalid();
  return Object.freeze(row);
}

export function replaySignetMakerLedger(
  wallet: string, parent: string, order: AnySignetMakerOrder, records: readonly AnySignetMakerAccept[],
  stored: SignetOrderLedgerRow | null, wasm: SignetWalletVerifier, controls: readonly AnySignetMakerControl[] = [],
  resolutions: readonly SignetInventoryResolution[] = [],
): SignetMakerLedger {
  if (!wasm.create_browser_order_ledger || !wasm.public_signet_market_profile_for_context || order.status !== "signed" ||
      order.event_json === null || order.event_id === null) throw invalid();
  const raw = JSON.parse(order.event_json);
  let ledger = wasm.create_browser_order_ledger(order.event_json, JSON.stringify(JSON.parse(wasm.public_signet_market_profile_for_context(raw.network_context)).asset_limits),
    raw.author_pubkey, raw.created_at);
  let completed = 0, completedControls = 0, pending: string | null = null, pendingControl: string | null = null;
  let completedResolutions = 0, pendingResolution: string | null = null;
  const remaining: (AnySignetMakerAccept | AnySignetMakerControl | SignetInventoryResolution)[] = [...records, ...controls, ...resolutions];
  while (remaining.length) {
    const next = remaining.filter(row => row.ledger_before_json === ledger);
    if (pending !== null || pendingControl !== null || pendingResolution !== null || next.length !== 1) throw invalid();
    const row = next[0];
    if (row.format === "purity-signet-wallet-inventory-resolution-v1") {
      if (row.order_nonce !== parent || row.sequence !== String(completedResolutions + 1)) throw invalid();
      if (row.status === "completed") { if (!row.ledger_candidate_json || row.ledger_candidate_json === ledger) throw invalid(); ledger = row.ledger_candidate_json; completedResolutions++; }
      else pendingResolution = row.trade_id;
      remaining.splice(remaining.indexOf(row), 1); continue;
    }
    const control = row.format === "purity-signet-maker-control-v1" || row.format === "purity-signet-maker-control-recovered-v1";
    if (row.order_nonce !== parent || row.sequence !== String((control ? completedControls : completed) + 1)) throw invalid();
    if (row.status === "signed") {
      if (!row.ledger_after_json || row.ledger_after_json === ledger) throw invalid();
      ledger = row.ledger_after_json; if (control) completedControls++; else completed++;
    } else if (row.status === "prepared") { if (control) pendingControl = row.session_nonce; else pending = row.session_nonce; }
    else throw invalid();
    remaining.splice(remaining.indexOf(row), 1);
  }
  if (stored) {
    keys(stored, "broadcast_authorized,format,funds_authorized,ledger_json,order_nonce,wallet_id");
    if (stored.format !== "purity-signet-order-ledger-v1" || stored.wallet_id !== wallet || stored.order_nonce !== parent ||
        stored.ledger_json !== ledger || stored.funds_authorized !== false || stored.broadcast_authorized !== false) throw invalid();
  } else if (records.length || controls.length || resolutions.length) throw invalid();
  return Object.freeze({format: "purity-signet-order-ledger-v1", wallet_id: wallet, order_nonce: parent, order_id: order.event_id,
    ledger_json: ledger, completed_accepts: completed, pending_accept_nonce: pending, completed_controls: completedControls,
    pending_control_nonce: pendingControl, ...(resolutions.length ? {completed_resolutions: completedResolutions,pending_resolution_trade_id: pendingResolution} : {}),
    funds_authorized: false, broadcast_authorized: false});
}
