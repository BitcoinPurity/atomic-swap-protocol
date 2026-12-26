import {publicNetwork} from "./public-network.js";
import {canonicalJson} from "./canonical.js";
import {checkedPrivateRelayEndpoint} from "./private-relay.js";
import {signetPublicReceiptFlags,type SignetPublicReceipt} from "./signet-public-receipt.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const signetPublicationDisclosure=Object.freeze({optional:true,pair_publicly_indexable:true,identities_and_chains_linked:true,gross_amounts_price_and_chain_points_disclosed:true,
  both_original_signatures_published:true,disclosure_cannot_be_revoked:true,publication_authorized:false} as const);
export type SignetPublication=Readonly<typeof signetPublicReceiptFlags&{format:"purity-signet-publication-v1";wallet_id:string;trade_id:string;publication_id:string;local_operation_nonce:string;peer_event_id:string;context_json:string;request_json:string;approved_at_utc:string}>;
export type SignetPublicationAttempt=Readonly<typeof signetPublicReceiptFlags&{format:"purity-signet-publication-attempt-v1";wallet_id:string;trade_id:string;publication_id:string;attempt_id:string;request_id:string;event_id:string;relay_url:string;started_at_utc:string;status:"pending"|"accepted"|"rejected"|"unknown";ack_json:string|null;reported_at_utc:string|null;completion_reserve:string}>;
export type SignetPublicationApproval=(request:Readonly<typeof signetPublicReceiptFlags&{operation:"PUBLISH_SIGNET_RECEIPT_PAIR";wallet_id:string;trade_id:string;request_json:string;disclosure_json:string;prior_attempts:readonly SignetPublicationAttempt[];approval_deadline_utc:string}>,signal:AbortSignal)=>boolean|Promise<boolean>;
export type SignetPublicationHistory=Readonly<{publications:readonly SignetPublication[];attempts:readonly SignetPublicationAttempt[]}>;
const invalid=()=>Error("invalid Signet public receipt publication history");
const hash=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
const uint=(s:string)=>{if(typeof s!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(s)||BigInt(s)>18446744073709551615n)throw invalid();return BigInt(s);};
export function validateSignetPublication(wallet:string,trade:string,row:SignetPublication,local:Pick<SignetPublicReceipt,"operation_nonce"|"native_result_json">,peerEvent:string,wasm:SignetWalletVerifier,now:string):SignetPublication{
 if(!row||Object.keys(row).sort().join()!=="approved_at_utc,broadcast_authorized,context_json,format,funds_authorized,inventory_release_authorized,local_operation_nonce,peer_event_id,publication_authorized,publication_id,receipt_authorized,recovery_reactivated,request_json,secret_exposure_authorized,trade_id,wallet_id"||row.format!=="purity-signet-publication-v1"||row.wallet_id!==wallet||row.trade_id!==trade||
 ![wallet,trade,row.publication_id,row.local_operation_nonce,row.peer_event_id].every(hash)||row.local_operation_nonce!==local.operation_nonce||!local.native_result_json||!wasm.validate_signet_receipt_pair_claim||Object.keys(signetPublicReceiptFlags).some(k=>row[k as keyof typeof signetPublicReceiptFlags]!==false))throw invalid();
 const q=JSON.parse(row.request_json),c=JSON.parse(row.context_json),p=q.proof,own=JSON.parse(local.native_result_json),actor=own.local_author_pubkey,maker=c.order.author_pubkey===actor,ownEvent=JSON.parse(own.event_json),peer=JSON.parse(peerEvent);
 if(![c.order.author_pubkey,c.take.author_pubkey].includes(actor)||peer.event_id!==row.peer_event_id||q.events?.[maker?"maker":"taker"]!==own.event_json||q.events?.[maker?"taker":"maker"]!==peerEvent||
 Object.keys(p).sort().join()!=="accept_event_id,broadcast_authorized,checked_at_utc,expires_at_utc,first_tip,format,funds_authorized,history_completeness_proved,inventory_release_authorized,isolated_settlement_request_id,local_author_pubkey,maker_event_id,network,network_context,receipt_authorized,receipt_body,receipt_id,recovery_reactivated,second_tip,secret_exposure_authorized,source_authenticated,taker_event_id"||
 p.format!=="purity-signet-current-receipt-pair-v1"||p.network!==publicNetwork||p.local_author_pubkey!==actor||p.network_context!==c.order.network_context||p.accept_event_id!==c.accept.event_id||p.receipt_body.trade_id!==trade||p.receipt_body.agreement_id!==c.accept.payload.agreement_id||
 ![p.first_tip,p.second_tip,p.isolated_settlement_request_id,p.receipt_id,p.maker_event_id,p.taker_event_id,q.binding?.source_digest].every(hash)||Object.keys({...signetPublicReceiptFlags,source_authenticated:false,history_completeness_proved:false}).filter(k=>k!=="publication_authorized").some(k=>p[k]!==false))throw invalid();
 const claim=JSON.parse(wasm.validate_signet_receipt_pair_claim(row.context_json,q.events.maker,q.events.taker,p.checked_at_utc));
 if(claim.settlement_verified!==false||claim.receipt_id!==p.receipt_id||canonicalJson(claim.receipt_body)!==canonicalJson(p.receipt_body)||claim.maker_event_id!==p.maker_event_id||claim.taker_event_id!==p.taker_event_id)throw invalid();
 if(!Array.isArray(q.relay_urls)||q.relay_urls.length<1||q.relay_urls.length>8||new Set(q.relay_urls).size!==q.relay_urls.length||q.relay_urls.some((u:string)=>checkedPrivateRelayEndpoint(u)!==u))throw invalid();
 const deadline=String([uint(p.checked_at_utc)+30n,uint(p.expires_at_utc),uint(ownEvent.expires_at),uint(peer.expires_at)].reduce((a,b)=>a<b?a:b));
 const expected={format:"purity-signet-publication-request-v1",context_json:row.context_json,binding:{wallet_id:wallet,publication_id:row.publication_id,local_operation_nonce:row.local_operation_nonce,peer_event_id:row.peer_event_id,source_digest:q.binding.source_digest},proof:p,
 events:{maker:maker?own.event_json:peerEvent,taker:maker?peerEvent:own.event_json},relay_urls:q.relay_urls,disclosure:signetPublicationDisclosure,approval_deadline_utc:q.approval_deadline_utc,source_authenticated:false,history_completeness_proved:false,...signetPublicReceiptFlags};
 if(uint(q.approval_deadline_utc)>uint(deadline)||uint(q.approval_deadline_utc)<=uint(p.checked_at_utc)||canonicalJson(q)!==row.request_json||canonicalJson(q)!==canonicalJson(expected)||uint(p.checked_at_utc)>uint(row.approved_at_utc)||uint(row.approved_at_utc)>=uint(q.approval_deadline_utc)||uint(row.approved_at_utc)>uint(now))throw invalid();return Object.freeze(row);
}
export function validateSignetPublicationAttempt(wallet:string,trade:string,row:SignetPublicationAttempt,publication:SignetPublication,wasm:SignetWalletVerifier,now:string):SignetPublicationAttempt{
 if(!row||Object.keys(row).sort().join()!=="ack_json,attempt_id,broadcast_authorized,completion_reserve,event_id,format,funds_authorized,inventory_release_authorized,publication_authorized,publication_id,receipt_authorized,recovery_reactivated,relay_url,reported_at_utc,request_id,secret_exposure_authorized,started_at_utc,status,trade_id,wallet_id"||row.format!=="purity-signet-publication-attempt-v1"||row.wallet_id!==wallet||row.trade_id!==trade||![wallet,trade,row.attempt_id,row.event_id].every(hash)||row.request_id!==row.attempt_id||row.publication_id!==publication.publication_id||Object.keys(signetPublicReceiptFlags).some(k=>row[k as keyof typeof signetPublicReceiptFlags]!==false))throw invalid();
 const q=JSON.parse(publication.request_json);
 if(![q.proof.maker_event_id,q.proof.taker_event_id].includes(row.event_id)||!q.relay_urls.includes(row.relay_url)||uint(row.started_at_utc)<uint(publication.approved_at_utc)||uint(row.started_at_utc)>=uint(q.approval_deadline_utc)||uint(row.started_at_utc)>uint(now))throw invalid();
 if(row.status==="pending"){if(row.ack_json!==null||row.reported_at_utc!==null||row.completion_reserve!=="0".repeat(65536))throw invalid();}
 else {
  if(!["accepted","rejected","unknown"].includes(row.status)||row.completion_reserve!==""||row.reported_at_utc===null||uint(row.reported_at_utc)<uint(row.started_at_utc)||uint(row.reported_at_utc)>uint(now))throw invalid();
  if(row.status==="unknown"){if(row.ack_json!==null)throw invalid();}
  else {if(!wasm.validate_relay_control||typeof row.ack_json!=="string"||new TextEncoder().encode(row.ack_json).length>8192||uint(row.reported_at_utc)>=uint(q.approval_deadline_utc))throw invalid();const a=JSON.parse(wasm.validate_relay_control(row.ack_json));if(a.type!=="ACK"||a.request_id!==row.request_id||a.event_id!==row.event_id||a.accepted!==(row.status==="accepted"))throw invalid();}
 }
 return Object.freeze(row);
}
