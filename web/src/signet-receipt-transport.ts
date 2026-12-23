import {canonicalJson} from "./canonical.js";
import {checkedPrivateRelayEndpoint,type PrivateMailboxSource} from "./private-relay.js";
import {signetReceiptProposalFlags as flags,type SignetReceiptProposal} from "./signet-receipt-proposal.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";

export type SignetReceiptDelivery = Readonly<typeof flags & {
  format:"purity-signet-receipt-delivery-v1";wallet_id:string;trade_id:string;operation_nonce:string;attempt_id:string;request_id:string;
  inner_event_id:string;outer_event_id:string;relay_url:string;approved_at_utc:string;started_at_utc:string;approval_deadline_utc:string;
  status:"pending"|"accepted"|"rejected"|"unknown";ack_json:string|null;reported_at_utc:string|null;completion_reserve:string;
}>;
export type SignetReceiptSendApproval=(request:Readonly<typeof flags & {
  operation:"SEND_SIGNET_RECEIPT_PROPOSAL";wallet_id:string;trade_id:string;operation_nonce:string;inner_event_json:string;outer_event_json:string;
  peer_pubkey:string;recipient_mailbox:string;relay_urls:readonly string[];prior_deliveries:readonly SignetReceiptDelivery[];approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
export type SignetReceiptSendResult=Readonly<typeof flags & {accepted:number;outcomes:readonly Readonly<{relay_url:string;status:"accepted"|"rejected"|"unknown"|"already_acknowledged"}>[]}>;
export type SignetPeerReceipt=Readonly<typeof flags & {format:"purity-signet-peer-receipt-v1";wallet_id:string;trade_id:string;context_json:string;claim_json:string;
  observations:readonly Readonly<{outer_event_json:string;received_at_utc:string;source:Readonly<PrivateMailboxSource>|null}>[]}>;
export type ReceiptTransportKind="proposal"|"public";
export type ReceiptDeliverySource=Pick<SignetReceiptProposal,"operation_nonce"|"status"|"native_result_json"|"signed_at_utc">;
export type SignetPublicReceiptDelivery=Omit<SignetReceiptDelivery,"format">&Readonly<{format:"purity-signet-public-receipt-delivery-v1";publication_authorized:false}>;
export type SignetPeerPublicReceipt=Omit<SignetPeerReceipt,"format">&Readonly<{format:"purity-signet-peer-public-receipt-v1";publication_authorized:false}>;
export type AnyReceiptDelivery=SignetReceiptDelivery|SignetPublicReceiptDelivery;
export type AnyPeerReceipt=SignetPeerReceipt|SignetPeerPublicReceipt;
export type ReceiptSendBase=Omit<Parameters<SignetReceiptSendApproval>[0],"operation"|"prior_deliveries">&Readonly<{prior_deliveries:readonly AnyReceiptDelivery[]}>;
export type SignetPublicReceiptPrivateSendApproval=(request:Readonly<Omit<ReceiptSendBase,"prior_deliveries">&{operation:"SEND_SIGNET_PUBLIC_RECEIPT_PRIVATE";prior_deliveries:readonly SignetPublicReceiptDelivery[];publication_authorized:false}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet receipt transport history");
const hash=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
const uint=(s:string)=>{if(typeof s!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(s)||BigInt(s)>18446744073709551615n)throw invalid();return BigInt(s);};
export function validateSignetReceiptDelivery(wallet:string,trade:string,row:SignetReceiptDelivery,local:ReceiptDeliverySource,wasm:SignetWalletVerifier,now:string):SignetReceiptDelivery;
export function validateSignetReceiptDelivery(wallet:string,trade:string,row:AnyReceiptDelivery,local:ReceiptDeliverySource,wasm:SignetWalletVerifier,now:string,kind:ReceiptTransportKind):AnyReceiptDelivery;
export function validateSignetReceiptDelivery(wallet:string,trade:string,row:AnyReceiptDelivery,local:ReceiptDeliverySource,wasm:SignetWalletVerifier,now:string,kind:ReceiptTransportKind="proposal"):AnyReceiptDelivery {
  const fields="ack_json,approval_deadline_utc,approved_at_utc,attempt_id,broadcast_authorized,completion_reserve,format,funds_authorized,inner_event_id,inventory_release_authorized,operation_nonce,outer_event_id,receipt_authorized,recovery_reactivated,relay_url,reported_at_utc,request_id,secret_exposure_authorized,started_at_utc,status,trade_id,wallet_id".split(",");if(kind==="public")fields.push("publication_authorized");
  if(!row||Object.keys(row).sort().join()!==fields.sort().join()||
    (kind==="public"&&(row as SignetPublicReceiptDelivery).publication_authorized!==false)||
    row.format!==(kind==="proposal"?"purity-signet-receipt-delivery-v1":"purity-signet-public-receipt-delivery-v1")||row.wallet_id!==wallet||row.trade_id!==trade||!hash(wallet)||!hash(trade)||!hash(row.attempt_id)||row.request_id!==row.attempt_id||
    local.status!=="signed"||row.operation_nonce!==local.operation_nonce||!local.native_result_json||!local.signed_at_utc||
    checkedPrivateRelayEndpoint(row.relay_url)!==row.relay_url||Object.keys(flags).some(k=>row[k as keyof typeof flags]!==false))throw invalid();
  const signed=JSON.parse(local.native_result_json),inner=JSON.parse(signed.inner_event_json);
  if(row.inner_event_id!==signed.inner_event_id||row.outer_event_id!==signed.outer_event_id||uint(row.approved_at_utc)<uint(local.signed_at_utc)||
    uint(row.started_at_utc)<uint(row.approved_at_utc)||uint(row.approval_deadline_utc)<=uint(row.started_at_utc)||
    uint(row.approval_deadline_utc)>uint(row.approved_at_utc)+30n||uint(row.approval_deadline_utc)>uint(inner.expires_at)||uint(row.started_at_utc)>uint(now))throw invalid();
  if(row.status==="pending") {if(row.ack_json!==null||row.reported_at_utc!==null||row.completion_reserve!=="0".repeat(65536))throw invalid();}
  else {
    if(!["accepted","rejected","unknown"].includes(row.status)||row.completion_reserve!==""||row.reported_at_utc===null||
      uint(row.reported_at_utc)<uint(row.started_at_utc)||uint(row.reported_at_utc)>uint(now))throw invalid();
    if(row.status==="unknown") {if(row.ack_json!==null)throw invalid();}
    else {
      if(!wasm.validate_relay_control||typeof row.ack_json!=="string"||new TextEncoder().encode(row.ack_json).length>8192||uint(row.reported_at_utc)>=uint(row.approval_deadline_utc))throw invalid();
      const ack=JSON.parse(wasm.validate_relay_control(row.ack_json));
      if(ack.type!=="ACK"||ack.request_id!==row.request_id||ack.event_id!==row.outer_event_id||ack.accepted!==(row.status==="accepted"))throw invalid();
    }
  }
  return Object.freeze(row);
}
export function validateSignetPeerReceipt(wallet:string,trade:string,actor:string,row:SignetPeerReceipt,wasm:SignetWalletVerifier,now:string):SignetPeerReceipt;
export function validateSignetPeerReceipt(wallet:string,trade:string,actor:string,row:AnyPeerReceipt,wasm:SignetWalletVerifier,now:string,kind:ReceiptTransportKind):AnyPeerReceipt;
export function validateSignetPeerReceipt(wallet:string,trade:string,actor:string,row:AnyPeerReceipt,wasm:SignetWalletVerifier,now:string,kind:ReceiptTransportKind="proposal"):AnyPeerReceipt {
  const fields="broadcast_authorized,claim_json,context_json,format,funds_authorized,inventory_release_authorized,observations,receipt_authorized,recovery_reactivated,secret_exposure_authorized,trade_id,wallet_id".split(","),checkClaim=kind==="proposal"?wasm.validate_signet_receipt_proposal_claim:wasm.validate_signet_public_receipt_claim;
  if(kind==="public")fields.push("publication_authorized");
  if(!row||Object.keys(row).sort().join()!==fields.sort().join()||(kind==="public"&&(row as SignetPeerPublicReceipt).publication_authorized!==false)||
    row.format!==(kind==="proposal"?"purity-signet-peer-receipt-v1":"purity-signet-peer-public-receipt-v1")||row.wallet_id!==wallet||row.trade_id!==trade||!hash(wallet)||!hash(trade)||
    !checkClaim||!wasm.validate_event||Object.keys(flags).some(k=>row[k as keyof typeof flags]!==false)||
    !Array.isArray(row.observations)||row.observations.length<1||row.observations.length>16)throw invalid();
  const c=JSON.parse(row.context_json),maker=c.order.author_pubkey===actor;if(!maker&&c.take.author_pubkey!==actor)throw invalid();
  const own=c[maker?"order":"take"],peer=c[maker?"take":"order"],claim=JSON.parse(row.claim_json);
  if(canonicalJson(claim)!==row.claim_json||claim.author_pubkey!==peer.author_pubkey||claim.trade_id!==trade||claim.settlement_verified!==false||
    canonicalJson(JSON.parse(checkClaim(row.context_json,peer.author_pubkey,claim[kind==="proposal"?"inner_event_json":"event_json"],now)))!==row.claim_json)throw invalid();
  const seen=new Set<string>();let previous=0n;
  for(const observation of row.observations){
    if(Object.keys(observation).sort().join()!=="outer_event_json,received_at_utc,source")throw invalid();
    const at=uint(observation.received_at_utc),outer=JSON.parse(wasm.validate_event(observation.outer_event_json,observation.received_at_utc)),source=observation.source;
    if(at>uint(now)||at<previous||outer.message_type!=="PRIVATE"||outer.author_pubkey!==peer.author_pubkey||outer.network_context!==own.network_context||
      outer.payload.recipient_mailbox!==own.payload.contact.recipient_mailbox||outer.payload.recipient_key_id!==own.payload.contact.recipient_key_id)throw invalid();
    previous=at;
    if(source!==null&&(Object.keys(source).sort().join()!=="cursor,relay_url,subscription_id"||checkedPrivateRelayEndpoint(source.relay_url)!==source.relay_url||
      !hash(source.subscription_id)||!/^(0|[1-9][0-9]{0,38}):(0|[1-9][0-9]{0,19})$/.test(source.cursor)))throw invalid();
    if(source){const [epoch,sequence]=source.cursor.split(":");if(BigInt(epoch)>340282366920938463463374607431768211455n)throw invalid();uint(sequence);}
    const identity=outer.event_id+"/"+(source?.relay_url??"direct");if(seen.has(identity))throw invalid();seen.add(identity);
  }
  return Object.freeze(row);
}
