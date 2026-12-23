import {canonicalJson} from "./canonical.js";
import {signetPublicReceiptFlags,type SignetPublicReceipt} from "./signet-public-receipt.js";
import type {ReceiptDeliverySource} from "./signet-receipt-transport.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export type SignetPublicPrivate=Readonly<typeof signetPublicReceiptFlags&{
 format:"purity-signet-public-private-v1";wallet_id:string;trade_id:string;operation_nonce:string;context_json:string;event_json:string;envelope_nonce:string;source_digest:string;
 status:"prepared"|"sealed";created_at_utc:string;approval_deadline_utc:string;sealed_at_utc:string|null;native_result_json:string|null;completion_reserve:string;
}>;
const invalid=()=>Error("invalid Signet public signature private envelope history");
const uint=(s:string)=>{if(typeof s!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(s)||BigInt(s)>18446744073709551615n)throw invalid();return BigInt(s);};
const hash=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
export function publicPrivateReserve(event:string):string{return "0".repeat(new TextEncoder().encode(event).length*8+8192);}
export function publicPrivateSource(row:SignetPublicPrivate):ReceiptDeliverySource{return {operation_nonce:row.operation_nonce,status:row.status==="sealed"?"signed":"prepared",native_result_json:row.native_result_json,signed_at_utc:row.sealed_at_utc};}
export function validateSignetPublicPrivate(wallet:string,trade:string,row:SignetPublicPrivate,local:SignetPublicReceipt,wasm:SignetWalletVerifier,now:string):SignetPublicPrivate{
 if(!row||Object.keys(row).sort().join()!=="approval_deadline_utc,broadcast_authorized,completion_reserve,context_json,created_at_utc,envelope_nonce,event_json,format,funds_authorized,inventory_release_authorized,native_result_json,operation_nonce,publication_authorized,receipt_authorized,recovery_reactivated,sealed_at_utc,secret_exposure_authorized,source_digest,status,trade_id,wallet_id"||
 row.format!=="purity-signet-public-private-v1"||row.wallet_id!==wallet||row.trade_id!==trade||![wallet,trade,row.operation_nonce,row.envelope_nonce,row.source_digest].every(hash)||
 local.status!=="signed"||!local.native_result_json||!local.signed_at_utc||row.operation_nonce!==local.operation_nonce||!wasm.validate_signet_public_receipt_claim||!wasm.validate_event||
 Object.keys(signetPublicReceiptFlags).some(k=>row[k as keyof typeof signetPublicReceiptFlags]!==false))throw invalid();
 const original=JSON.parse(local.native_result_json),c=JSON.parse(row.context_json),inner=JSON.parse(row.event_json),claim=JSON.parse(wasm.validate_signet_public_receipt_claim(row.context_json,original.local_author_pubkey,row.event_json,now));
 if(row.event_json!==original.event_json||claim.event_id!==original.event_id||uint(row.created_at_utc)<uint(local.signed_at_utc)||uint(row.created_at_utc)>uint(now)||
 uint(row.approval_deadline_utc)<=uint(row.created_at_utc)||uint(row.approval_deadline_utc)>uint(row.created_at_utc)+30n||uint(row.approval_deadline_utc)>uint(inner.expires_at))throw invalid();
 if(row.status==="prepared"){if(row.sealed_at_utc!==null||row.native_result_json!==null||row.completion_reserve!==publicPrivateReserve(row.event_json))throw invalid();}
 else {
  if(row.status!=="sealed"||row.sealed_at_utc===null||row.native_result_json===null||row.completion_reserve!==""||uint(row.sealed_at_utc)<uint(row.created_at_utc)||uint(row.sealed_at_utc)>=uint(row.approval_deadline_utc)||uint(row.sealed_at_utc)>uint(now))throw invalid();
  const r=JSON.parse(row.native_result_json),outer=JSON.parse(wasm.validate_event(r.outer_event_json,row.sealed_at_utc)),peer=c[original.local_author_pubkey===c.order.author_pubkey?"take":"order"].payload.contact;
  const expected={format:"purity-signet-private-public-receipt-v1",wallet_id:wallet,trade_id:trade,agreement_id:claim.agreement_id,local_author_pubkey:original.local_author_pubkey,receipt_id:claim.receipt_id,inner_event_id:inner.event_id,inner_event_json:row.event_json,outer_event_id:outer.event_id,outer_event_json:r.outer_event_json,checked_at_utc:row.sealed_at_utc,source_authenticated:false,history_completeness_proved:false,...signetPublicReceiptFlags};
  if(canonicalJson(r)!==row.native_result_json||canonicalJson(r)!==canonicalJson(expected)||canonicalJson(outer)!==r.outer_event_json||outer.message_type!=="PRIVATE"||outer.author_pubkey!==inner.author_pubkey||outer.network_context!==inner.network_context||
  outer.created_at!==inner.created_at||outer.expires_at!==inner.expires_at||outer.nonce!==row.envelope_nonce||outer.payload.recipient_mailbox!==peer.recipient_mailbox||outer.payload.recipient_key_id!==peer.recipient_key_id)throw invalid();
 }
 return Object.freeze(row);
}
