import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {fundingNoticeIntentFlags} from "./signet-funding-notice-intent.js";
import type {FundingNoticeSignatureEvidence} from "./signet-funding-notice-signature-recovery.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export type FundingNoticePrivateSource=Readonly<{wallet_id:string;context_json:string;evidence:FundingNoticeSignatureEvidence;original_outer_nonce:string;funding_cutoff_utc:string}>;
export type SignetFundingNoticePrivate=Readonly<typeof fundingNoticeIntentFlags & {
  format:"purity-signet-funding-notice-private-v1";wallet_id:string;trade_id:string;inner_event_id:string;recovery_operation_nonce:string;
  operation_nonce:string;source_digest:string;created_at_utc:string;approved_at_utc:string;deadline_utc:string;native_at_utc:string|null;sealed_at_utc:string|null;
  status:"prepared"|"sealed";outer_event_id:string|null;outer_event_json:string|null;completion_reserve:string;
}>;
export type SignetFundingNoticePrivateApproval=(request:Readonly<typeof fundingNoticeIntentFlags & {
  operation:"SEAL_SIGNET_RECOVERED_FUNDING_NOTICE_PRIVATE";wallet_id:string;trade_id:string;inner_event_json:string;recovery_operation_nonce:string;
  operation_nonce:string;source_digest:string;recipient_mailbox:string;recipient_key_id:string;approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet recovered FUNDING_NOTICE PRIVATE");
const hash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)&&v!=="0".repeat(64);
export const fundingNoticePrivateReserve=(raw:string)=>new TextEncoder().encode(raw).length*2+8192;
export function validateFundingNoticePrivate(source:FundingNoticePrivateSource,row:SignetFundingNoticePrivate,wasm:SignetWalletVerifier,now:string):SignetFundingNoticePrivate {
  const local=source.evidence;
  if(!row||Object.keys(row).sort().join()!==["format","wallet_id","trade_id","inner_event_id","recovery_operation_nonce","operation_nonce","source_digest","created_at_utc","approved_at_utc","deadline_utc","native_at_utc","sealed_at_utc","status","outer_event_id","outer_event_json","completion_reserve",...Object.keys(fundingNoticeIntentFlags)].sort().join()||
    row.format!=="purity-signet-funding-notice-private-v1"||row.wallet_id!==source.wallet_id||row.wallet_id!==local.wallet_id||row.trade_id!==local.trade_id||row.inner_event_id!==local.inner_event_id||row.recovery_operation_nonce!==local.signature_recovery.operation_nonce||
    ![row.wallet_id,row.trade_id,row.inner_event_id,row.recovery_operation_nonce,row.operation_nonce,row.source_digest,source.original_outer_nonce].every(hash)||row.operation_nonce===source.original_outer_nonce||!wasm.validate_event||Object.keys(fundingNoticeIntentFlags).some(k=>row[k as keyof typeof fundingNoticeIntentFlags]!==false))throw invalid();
  const inner=JSON.parse(wasm.validate_event(local.inner_event_json,JSON.parse(local.inner_event_json).created_at)),c=JSON.parse(source.context_json),peer=inner.author_pubkey===c.order.author_pubkey?c.take:inner.author_pubkey===c.take.author_pubkey?c.order:null;
  const created=transportUint(row.created_at_utc),approved=transportUint(row.approved_at_utc),deadline=transportUint(row.deadline_utc);
  if(!peer||canonicalJson(inner)!==local.inner_event_json||inner.message_type!=="FUNDING_NOTICE"||inner.payload.trade_id!==row.trade_id||created<transportUint(local.signature_recovery.completed_at_utc)||approved<created||approved>transportUint(now)||deadline<=approved||deadline>created+30n||deadline>transportUint(inner.expires_at)||deadline>transportUint(source.funding_cutoff_utc)||inner.payload.ready_events.some((e:any)=>deadline>transportUint(e.expires_at)))throw invalid();
  if(row.status==="prepared"){
    if([row.native_at_utc,row.sealed_at_utc,row.outer_event_id,row.outer_event_json].some(v=>v!==null)||row.completion_reserve!=="0".repeat(fundingNoticePrivateReserve(local.inner_event_json)))throw invalid();
  }else if(row.status==="sealed"){
    if(row.native_at_utc===null||row.sealed_at_utc===null||typeof row.outer_event_json!=="string"||row.completion_reserve!==""||transportUint(row.native_at_utc)<approved||transportUint(row.sealed_at_utc)<transportUint(row.native_at_utc)||transportUint(row.sealed_at_utc)>=deadline||transportUint(row.sealed_at_utc)>transportUint(now))throw invalid();
    const outer=JSON.parse(wasm.validate_event(row.outer_event_json,row.native_at_utc));
    if(canonicalJson(outer)!==row.outer_event_json||outer.message_type!=="PRIVATE"||outer.event_id!==row.outer_event_id||outer.nonce!==row.operation_nonce||["author_pubkey","network_context","created_at","expires_at"].some(k=>outer[k]!==inner[k])||outer.payload.recipient_mailbox!==peer.payload.contact.recipient_mailbox||outer.payload.recipient_key_id!==peer.payload.contact.recipient_key_id)throw invalid();
  }else throw invalid();
  return Object.freeze(row);
}
