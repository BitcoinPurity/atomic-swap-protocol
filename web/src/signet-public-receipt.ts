import {publicNetwork} from "./public-network.js";
import {canonicalJson} from "./canonical.js";
import {signetReceiptProposalFlags} from "./signet-receipt-proposal.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const signetPublicReceiptFlags=Object.freeze({...signetReceiptProposalFlags,publication_authorized:false} as const);
export const signetPublicReceiptDisclosure=Object.freeze({optional:true,identities_and_chains_linked:true,gross_amounts_price_and_chain_points_disclosed:true,
  signature_can_be_redistributed:true,disclosure_cannot_be_revoked:true,publication_authorized:false} as const);
export type SignetPublicReceipt=Readonly<typeof signetPublicReceiptFlags&{
  format:"purity-signet-wallet-public-receipt-v1";wallet_id:string;trade_id:string;operation_nonce:string;context_json:string;peer_inner_event_id:string;request_json:string;
  status:"consented"|"prepared"|"signed";created_at_utc:string;approval_deadline_utc:string;consented_at_utc:string;sign_approved_at_utc:string|null;
  signed_at_utc:string|null;native_result_json:string|null;completion_reserve:string;
}>;
export type SignetPublicReceiptApproval=(request:Readonly<typeof signetPublicReceiptFlags&{
  operation:"CONSENT_SIGNET_PUBLIC_RECEIPT"|"SIGN_SIGNET_PUBLIC_RECEIPT";wallet_id:string;trade_id:string;peer_inner_event_id:string;request_json:string;
  disclosure_json:string;consented_at_utc:string|null;approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
const invalid=()=>Error("invalid Signet public receipt consent history");
const hash=(s:string)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s)&&s!=="0".repeat(64);
const uint=(s:string)=>{if(typeof s!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(s)||BigInt(s)>18446744073709551615n)throw invalid();return BigInt(s);};
export function signetPublicReceiptReserve(request:string):string{return "0".repeat(new TextEncoder().encode(request).length*8+8192);}
export function validateSignetPublicReceipt(wallet:string,trade:string,actor:string,row:SignetPublicReceipt,wasm:SignetWalletVerifier,now:string):SignetPublicReceipt{
 if(!row||Object.keys(row).sort().join()!=="approval_deadline_utc,broadcast_authorized,completion_reserve,consented_at_utc,context_json,created_at_utc,format,funds_authorized,inventory_release_authorized,native_result_json,operation_nonce,peer_inner_event_id,publication_authorized,receipt_authorized,recovery_reactivated,request_json,secret_exposure_authorized,sign_approved_at_utc,signed_at_utc,status,trade_id,wallet_id"||
  row.format!=="purity-signet-wallet-public-receipt-v1"||row.wallet_id!==wallet||row.trade_id!==trade||![wallet,trade,row.operation_nonce,row.peer_inner_event_id].every(hash)||
  !wasm.validate_signet_receipt_proposal_claim||Object.keys(signetPublicReceiptFlags).some(k=>row[k as keyof typeof signetPublicReceiptFlags]!==false))throw invalid();
 const q=JSON.parse(row.request_json),p=q.proof,u=q.unsigned_event,c=JSON.parse(row.context_json),peer=c[c.order.author_pubkey===actor?"take":"order"].author_pubkey;
 if(![c.order.author_pubkey,c.take.author_pubkey].includes(actor)||Object.keys(q.binding).sort().join()!=="operation_nonce,source_digest,wallet_id"||q.binding.wallet_id!==wallet||q.binding.operation_nonce!==row.operation_nonce||!hash(q.binding.source_digest)||
  Object.keys(p).sort().join()!=="accept_event_id,broadcast_authorized,checked_at_utc,expires_at_utc,first_tip,format,funds_authorized,history_completeness_proved,inventory_release_authorized,isolated_settlement_request_id,local_author_pubkey,network,network_context,receipt_authorized,receipt_body,receipt_id,recovery_reactivated,second_tip,secret_exposure_authorized,source_authenticated"||
  p.format!=="purity-signet-current-receipt-proof-v1"||p.network!==publicNetwork||p.local_author_pubkey!==actor||p.network_context!==c.order.network_context||p.accept_event_id!==c.accept.event_id||
  ![p.first_tip,p.second_tip,p.isolated_settlement_request_id,p.receipt_id].every(hash)||p.checked_at_utc!==row.created_at_utc||!hash(u.nonce))throw invalid();
 const peerClaim=JSON.parse(wasm.validate_signet_receipt_proposal_claim(row.context_json,peer,q.peer_proposal_json,now)),pe=JSON.parse(q.peer_proposal_json);
 const deadline=String([uint(row.created_at_utc)+30n,uint(p.expires_at_utc),uint(u.expires_at),uint(pe.expires_at)].reduce((a,b)=>a<b?a:b));
 const expected={format:"purity-signet-public-receipt-request-v1",context_json:row.context_json,binding:q.binding,proof:p,peer_proposal_id:row.peer_inner_event_id,peer_proposal_json:q.peer_proposal_json,
  disclosure:signetPublicReceiptDisclosure,unsigned_event:{protocol:"purity-order",protocol_version:"1",message_type:"TRADE_RECEIPT",network_context:c.order.network_context,author_pubkey:actor,created_at:row.created_at_utc,expires_at:u.expires_at,nonce:u.nonce,extensions:[],payload:{receipt_id:p.receipt_id,receipt_body:p.receipt_body}},approval_deadline_utc:deadline,
  source_authenticated:false,history_completeness_proved:false,...signetReceiptProposalFlags};
 if(canonicalJson(q)!==row.request_json||canonicalJson(q)!==canonicalJson(expected)||peerClaim.inner_event_id!==row.peer_inner_event_id||peerClaim.receipt_id!==p.receipt_id||
  peerClaim.inner_event_json!==q.peer_proposal_json||peerClaim.settlement_verified!==false||canonicalJson(peerClaim.receipt_body)!==canonicalJson(p.receipt_body)||
  p.receipt_body.trade_id!==trade||p.receipt_body.agreement_id!==c.accept.payload.agreement_id||uint(row.created_at_utc)>uint(now)||uint(row.created_at_utc)>=uint(pe.expires_at)||
  uint(u.expires_at)<=uint(row.created_at_utc)||uint(u.expires_at)>uint(row.created_at_utc)+3600n||
  uint(row.approval_deadline_utc)>uint(deadline)||uint(row.approval_deadline_utc)<=uint(row.created_at_utc)||
  uint(row.consented_at_utc)<uint(row.created_at_utc)||uint(row.consented_at_utc)>=uint(row.approval_deadline_utc)||uint(row.consented_at_utc)>uint(now)||
  Object.keys({...signetReceiptProposalFlags,source_authenticated:false,history_completeness_proved:false}).some(k=>p[k]!==false))throw invalid();
 if(row.status==="consented") {if(row.sign_approved_at_utc!==null||row.signed_at_utc!==null||row.native_result_json!==null||row.completion_reserve!==signetPublicReceiptReserve(row.request_json))throw invalid();}
 else {
  if(!["prepared","signed"].includes(row.status)||row.sign_approved_at_utc===null||uint(row.sign_approved_at_utc)<uint(row.consented_at_utc)||uint(row.sign_approved_at_utc)>=uint(row.approval_deadline_utc)||uint(row.sign_approved_at_utc)>uint(now))throw invalid();
  if(row.status==="prepared") {if(row.signed_at_utc!==null||row.native_result_json!==null||row.completion_reserve!==signetPublicReceiptReserve(row.request_json))throw invalid();}
  else {
   if(!wasm.validate_signet_public_receipt_claim||row.signed_at_utc===null||row.native_result_json===null||row.completion_reserve!==""||uint(row.signed_at_utc)<uint(row.sign_approved_at_utc)||uint(row.signed_at_utc)>=uint(row.approval_deadline_utc)||uint(row.signed_at_utc)>uint(now))throw invalid();
   const r=JSON.parse(row.native_result_json),claim=JSON.parse(wasm.validate_signet_public_receipt_claim(row.context_json,actor,r.event_json,now)),e=JSON.parse(r.event_json),{event_id,signature,...unsigned}=e;
   const result={format:"purity-signet-local-public-receipt-v1",trade_id:trade,agreement_id:p.receipt_body.agreement_id,local_author_pubkey:actor,peer_proposal_id:row.peer_inner_event_id,receipt_id:p.receipt_id,event_id,event_json:r.event_json,checked_at_utc:row.signed_at_utc,approval_deadline_utc:deadline,source_authenticated:false,history_completeness_proved:false,...signetPublicReceiptFlags};
   if(canonicalJson(r)!==row.native_result_json||canonicalJson(r)!==canonicalJson(result)||canonicalJson(unsigned)!==canonicalJson(u)||claim.event_id!==event_id||claim.receipt_id!==p.receipt_id||claim.settlement_verified!==false||claim.publication_authorized!==false)throw invalid();
  }
 }
 return Object.freeze(row);
}
