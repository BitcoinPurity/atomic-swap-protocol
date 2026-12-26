import {publicNetwork} from "./public-network.js";
import {canonicalJson} from "./canonical.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";

export const signetReceiptProposalFlags = Object.freeze({funds_authorized: false,broadcast_authorized: false,secret_exposure_authorized: false,
  recovery_reactivated: false,inventory_release_authorized: false,receipt_authorized: false} as const);
export type SignetReceiptProposal = Readonly<typeof signetReceiptProposalFlags & {
  format: "purity-signet-wallet-receipt-proposal-v1"; wallet_id: string; trade_id: string; operation_nonce: string;
  context_json: string; request_json: string; status: "prepared" | "signed"; created_at_utc: string; approval_deadline_utc: string;
  signed_at_utc: string | null; native_result_json: string | null; completion_reserve: string;
}>;
export type SignetReceiptProposalApproval = (request: Readonly<typeof signetReceiptProposalFlags & {
  operation: "SIGN_SIGNET_RECEIPT_PROPOSAL"; wallet_id: string; trade_id: string; request_json: string; approval_deadline_utc: string;
}>, signal: AbortSignal) => boolean | Promise<boolean>;
const invalid = () => Error("invalid Signet private receipt proposal history");
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s) && s !== "0".repeat(64);
const uint = (s: string) => {if (typeof s !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(s) || BigInt(s)>18446744073709551615n) throw invalid();return BigInt(s);};
export function signetReceiptProposalReserve(request: string): string {return "0".repeat(new TextEncoder().encode(request).length * 8 + 8192);}
export function validateSignetReceiptProposal(wallet: string, trade: string, row: SignetReceiptProposal, wasm: SignetWalletVerifier, now: string): SignetReceiptProposal {
  if (!row || Object.keys(row).sort().join() !== "approval_deadline_utc,broadcast_authorized,completion_reserve,context_json,created_at_utc,format,funds_authorized,inventory_release_authorized,native_result_json,operation_nonce,receipt_authorized,recovery_reactivated,request_json,secret_exposure_authorized,signed_at_utc,status,trade_id,wallet_id" ||
      row.format !== "purity-signet-wallet-receipt-proposal-v1" || row.wallet_id!==wallet || row.trade_id!==trade || !hash(wallet) || !hash(trade) || !hash(row.operation_nonce) ||
      Object.keys(signetReceiptProposalFlags).some(k=>row[k as keyof typeof signetReceiptProposalFlags]!==false)) throw invalid();
  const q=JSON.parse(row.request_json),c=JSON.parse(row.context_json),u=q.unsigned_event,p=q.proof;
  if (Object.keys(q).sort().join()!=="approval_deadline_utc,binding,broadcast_authorized,context_json,format,funds_authorized,history_completeness_proved,inventory_release_authorized,proof,receipt_authorized,recovery_reactivated,secret_exposure_authorized,source_authenticated,unsigned_event" ||
      Object.keys(p).sort().join()!=="accept_event_id,broadcast_authorized,checked_at_utc,expires_at_utc,first_tip,format,funds_authorized,history_completeness_proved,inventory_release_authorized,isolated_settlement_request_id,local_author_pubkey,network,network_context,receipt_authorized,receipt_body,receipt_id,recovery_reactivated,second_tip,secret_exposure_authorized,source_authenticated" ||
      Object.keys(u).sort().join()!=="author_pubkey,created_at,expires_at,extensions,message_type,network_context,nonce,payload,protocol,protocol_version" ||
      Object.keys(u.payload).sort().join()!=="agreement_id,receipt_body,receipt_id,trade_id" ||
      p.format!=="purity-signet-current-receipt-proof-v1" || p.network!==publicNetwork ||
      ![p.first_tip,p.second_tip,p.isolated_settlement_request_id,p.receipt_id].every(hash) ||
      canonicalJson(q)!==row.request_json || q.format!=="purity-signet-private-receipt-request-v1" || q.context_json!==row.context_json ||
      Object.keys(q.binding).sort().join()!=="operation_nonce,source_digest,wallet_id" || q.binding.wallet_id!==wallet || q.binding.operation_nonce!==row.operation_nonce || !hash(q.binding.source_digest) ||
      u.protocol!=="purity-swap" || u.protocol_version!=="1" || u.message_type!=="RECEIPT_PROPOSE" || u.network_context!==c.order.network_context ||
      ![c.order.author_pubkey,c.take.author_pubkey].includes(u.author_pubkey) || !hash(u.nonce) || canonicalJson(u.extensions)!=="[]" ||
      u.created_at!==row.created_at_utc || uint(u.created_at)>uint(now) || uint(u.expires_at)<=uint(u.created_at) || uint(u.expires_at)>uint(u.created_at)+3600n ||
      uint(row.approval_deadline_utc)>uint(q.approval_deadline_utc) || uint(row.approval_deadline_utc)<=uint(row.created_at_utc) ||
      uint(row.approval_deadline_utc)>uint(row.created_at_utc)+30n || uint(row.approval_deadline_utc)>uint(p.expires_at_utc) || uint(row.approval_deadline_utc)>uint(u.expires_at) ||
      p.checked_at_utc!==u.created_at || p.local_author_pubkey!==u.author_pubkey || p.network_context!==u.network_context || p.accept_event_id!==c.accept.event_id ||
      u.payload.trade_id!==trade || u.payload.agreement_id!==c.accept.payload.agreement_id || u.payload.receipt_id!==p.receipt_id ||
      canonicalJson(u.payload.receipt_body)!==canonicalJson(p.receipt_body) ||
      Object.keys({...signetReceiptProposalFlags,source_authenticated:false,history_completeness_proved:false}).some(k=>q[k]!==false||p[k]!==false)) throw invalid();
  if (row.status==="prepared") {
    if (row.signed_at_utc!==null || row.native_result_json!==null || row.completion_reserve!==signetReceiptProposalReserve(row.request_json)) throw invalid();
  } else {
    if (row.status!=="signed" || row.signed_at_utc===null || row.native_result_json===null || row.completion_reserve!=="" || !wasm.validate_signet_receipt_proposal_claim || !wasm.validate_event ||
        uint(row.signed_at_utc)<uint(row.created_at_utc) || uint(row.signed_at_utc)>=uint(row.approval_deadline_utc) || uint(row.signed_at_utc)>uint(now)) throw invalid();
    const r=JSON.parse(row.native_result_json),claim=JSON.parse(wasm.validate_signet_receipt_proposal_claim(row.context_json,u.author_pubkey,r.inner_event_json,now)),
      inner=JSON.parse(r.inner_event_json),outer=JSON.parse(wasm.validate_event(r.outer_event_json,u.created_at)),{event_id:_,signature:__,...unsigned}=inner;
    const peer=c[u.author_pubkey===c.order.author_pubkey?"take":"order"].payload.contact;
    const expected={format:"purity-signet-local-receipt-proposal-v1",trade_id:trade,agreement_id:u.payload.agreement_id,local_author_pubkey:u.author_pubkey,
      receipt_id:u.payload.receipt_id,inner_event_id:inner.event_id,inner_event_json:r.inner_event_json,outer_event_id:outer.event_id,outer_event_json:r.outer_event_json,
      checked_at_utc:row.signed_at_utc,approval_deadline_utc:q.approval_deadline_utc,source_authenticated:false,history_completeness_proved:false,...signetReceiptProposalFlags};
    if (canonicalJson(r)!==row.native_result_json || canonicalJson(r)!==canonicalJson(expected) || canonicalJson(unsigned)!==canonicalJson(u) ||
        claim.inner_event_id!==inner.event_id || claim.receipt_id!==u.payload.receipt_id || claim.settlement_verified!==false ||
        canonicalJson(outer)!==r.outer_event_json || outer.message_type!=="PRIVATE" || outer.author_pubkey!==u.author_pubkey || outer.network_context!==u.network_context ||
        outer.created_at!==u.created_at || outer.expires_at!==u.expires_at || outer.payload.recipient_mailbox!==peer.recipient_mailbox || outer.payload.recipient_key_id!==peer.recipient_key_id) throw invalid();
  }
  return Object.freeze(row);
}
