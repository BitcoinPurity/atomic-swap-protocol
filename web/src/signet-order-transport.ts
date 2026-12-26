import {canonicalJson} from "./canonical.js";
import {checkedPrivateRelayEndpoint, type PrivateMailboxSource} from "./private-relay.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";

export type SignetOrderRoute = "order" | "take" | "accept" | "control" | "reject";
export type SignetMailboxKind = "maker" | "taker";
export type SignetTransportSource = Readonly<{
  route: SignetOrderRoute; session_nonce: string; identity_nonce: string; inner_json: string;
  context_json: string; order_id: string; take_id: string | null; peer_pubkey: string | null; recipient_mailbox: string | null;
}>;
export type SignetOrderOutbox = Readonly<{
  format: "purity-signet-order-outbox-v1"; wallet_id: string; route: SignetOrderRoute; session_nonce: string;
  inner_event_id: string; event_id: string; publication_json: string; created_at_utc: string;
  funds_authorized: false; broadcast_authorized: false;
}>;
export type SignetOrderSendApproval = (
  request: Readonly<{
    operation: "PUBLISH_SIGNET_ORDER" | "SEND_SIGNET_TAKE" | "SEND_SIGNET_ACCEPT" | "PUBLISH_SIGNET_CONTROL" | "SEND_SIGNET_REJECT"; wallet_id: string;
    session_nonce: string; order_id: string; inner_event_json: string; event_id: string;
    peer_pubkey: string | null; recipient_mailbox: string | null; relay_urls: readonly string[];
    approval_deadline_utc: string; funds_authorized: false; broadcast_authorized: false;
  }>, signal: AbortSignal,
) => boolean | Promise<boolean>;
export type SignetOrderAttempt = Readonly<{
  format: "purity-signet-order-attempt-v1"; wallet_id: string; route: SignetOrderRoute; session_nonce: string;
  attempt_id: string; request_id: string; event_id: string; inner_event_id: string; relay_url: string;
  approved_at_utc: string; started_at_utc: string; approval_deadline_utc: string;
  funds_authorized: false; broadcast_authorized: false;
}>;
export type SignetOrderResult = Readonly<{
  format: "purity-signet-order-result-v1"; attempt_id: string; reported_at_utc: string;
  ack_json: string | null; status: "accepted" | "rejected" | "unknown";
}>;
export type SignetOrderDelivery = SignetOrderAttempt & Readonly<{
  reported_at_utc: string | null; ack_json: string | null; status: "accepted" | "rejected" | "unknown";
}>;
export type SignetOrderSendResult = Readonly<{accepted: number; outcomes: readonly Readonly<{
  relay_url: string; status: "accepted" | "rejected" | "unknown" | "already_acknowledged";
}>[]; funds_authorized: false; broadcast_authorized: false}>;
export type SignetInboxObservation = Readonly<{outer_event_json: string; source: Readonly<PrivateMailboxSource>; received_at_utc: string}>;
export type SignetOrderInboxMessage = Readonly<{
  format: "purity-signet-order-inbox-v1"; wallet_id: string; kind: SignetMailboxKind; session_nonce: string;
  order_id: string; inner_event_id: string; inner_event_json: string; message_type: "TAKE" | "ACCEPT" | "REJECT";
  observations: readonly SignetInboxObservation[]; funds_authorized: false; binding_authorized: false;
}>;
export type SignetOrderInbox = Readonly<{
  messages: readonly SignetOrderInboxMessage[]; conflict: boolean; rejected: boolean;
  funds_authorized: false; binding_authorized: false;
}>;

const invalid = () => Error("invalid Signet order transport history");
function fields(value: object, expected: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== expected) throw invalid();
}
export function transportUint(value: string, bits = 64n): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(value) || BigInt(value) >= 1n << bits) throw invalid();
  return BigInt(value);
}
export function transportRelays(values: readonly string[]): readonly string[] {
  if (!Array.isArray(values) || values.length < 1 || values.length > 8) throw invalid();
  const urls = values.map(value => { if (typeof value !== "string" || value.length > 2048) throw invalid(); return checkedPrivateRelayEndpoint(value); });
  if (new Set(urls).size !== urls.length) throw invalid();
  return Object.freeze(urls);
}
export function validateSignetOutbox(source: SignetTransportSource, row: SignetOrderOutbox, wallet: string, wasm: SignetWalletVerifier, now: string): SignetOrderOutbox {
  fields(row, "broadcast_authorized,created_at_utc,event_id,format,funds_authorized,inner_event_id,publication_json,route,session_nonce,wallet_id");
  const inner = JSON.parse(source.inner_json);
  if (row.format !== "purity-signet-order-outbox-v1" || row.wallet_id !== wallet || row.route !== source.route ||
      row.session_nonce !== source.session_nonce || row.inner_event_id !== inner.event_id || typeof row.publication_json !== "string" ||
      row.funds_authorized !== false || row.broadcast_authorized !== false || transportUint(row.created_at_utc) < transportUint(inner.created_at) ||
      transportUint(row.created_at_utc) > transportUint(now) || !wasm.validate_event) throw invalid();
  const event = JSON.parse(wasm.validate_event(row.publication_json, row.created_at_utc));
  if (event.event_id !== row.event_id || canonicalJson(event) !== row.publication_json) throw invalid();
  if (source.route === "order" || source.route === "control") {
    if (row.publication_json !== source.inner_json) throw invalid();
  } else {
    if (!wasm.validate_browser_negotiation_attempt || JSON.parse(wasm.validate_browser_negotiation_attempt(source.context_json,
        source.inner_json, row.publication_json, row.created_at_utc)).event_id !== row.event_id) throw invalid();
  }
  return Object.freeze(row);
}
export function validateSignetDelivery(
  source: SignetTransportSource, outbox: SignetOrderOutbox, attempt: SignetOrderAttempt, result: SignetOrderResult | null,
  wallet: string, wasm: SignetWalletVerifier, now: string,
): SignetOrderDelivery {
  fields(attempt, "approval_deadline_utc,approved_at_utc,attempt_id,broadcast_authorized,event_id,format,funds_authorized,inner_event_id,relay_url,request_id,route,session_nonce,started_at_utc,wallet_id");
  const inner = JSON.parse(source.inner_json);
  if (attempt.format !== "purity-signet-order-attempt-v1" || attempt.wallet_id !== wallet || attempt.route !== source.route ||
      attempt.session_nonce !== source.session_nonce || attempt.event_id !== outbox.event_id || attempt.inner_event_id !== inner.event_id ||
      !/^[0-9a-f]{64}$/.test(attempt.attempt_id) || !/^[0-9a-f]{64}$/.test(attempt.request_id) ||
      checkedPrivateRelayEndpoint(attempt.relay_url) !== attempt.relay_url || attempt.funds_authorized !== false || attempt.broadcast_authorized !== false ||
      transportUint(attempt.approved_at_utc) < transportUint(outbox.created_at_utc) || transportUint(attempt.started_at_utc) < transportUint(attempt.approved_at_utc) ||
      transportUint(attempt.started_at_utc) >= transportUint(attempt.approval_deadline_utc) || transportUint(attempt.started_at_utc) > transportUint(now) ||
      transportUint(attempt.approval_deadline_utc) > transportUint(inner.expires_at) ||
      transportUint(attempt.approval_deadline_utc) > transportUint(attempt.approved_at_utc) + 30n) throw invalid();
  if (result) {
    fields(result, "ack_json,attempt_id,format,reported_at_utc,status");
    if (result.format !== "purity-signet-order-result-v1" || result.attempt_id !== attempt.attempt_id ||
        transportUint(result.reported_at_utc) < transportUint(attempt.started_at_utc) || transportUint(result.reported_at_utc) > transportUint(now) ||
        !["accepted", "rejected", "unknown"].includes(result.status)) throw invalid();
    if (result.status === "unknown") { if (result.ack_json !== null) throw invalid(); }
    else {
      if (!wasm.validate_relay_control || typeof result.ack_json !== "string") throw invalid();
      const ack = JSON.parse(wasm.validate_relay_control(result.ack_json));
      if (ack.type !== "ACK" || ack.request_id !== attempt.request_id || ack.event_id !== attempt.event_id ||
          ack.accepted !== (result.status === "accepted")) throw invalid();
    }
  }
  return Object.freeze({...attempt, reported_at_utc: result?.reported_at_utc ?? null, ack_json: result?.ack_json ?? null, status: result?.status ?? "unknown"});
}
export function inboxView(messages: readonly SignetOrderInboxMessage[]): SignetOrderInbox {
  const accepted = messages.filter(m => m.message_type === "ACCEPT"), rejected = messages.some(m => m.message_type === "REJECT");
  return Object.freeze({messages: Object.freeze([...messages].sort((a, b) => a.inner_event_id.localeCompare(b.inner_event_id))),
    conflict: accepted.length > 1 || accepted.length > 0 && rejected, rejected, funds_authorized: false, binding_authorized: false});
}
