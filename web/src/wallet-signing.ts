import {canonicalJson} from './canonical.js';
import type {WalletBindingPublic,WalletSessionPublic} from './local-wallet.js';
export type WalletSigningVerifier = {
 build_swap_funding(context:string,request:string):string;
 build_swap_spend(context:string,request:string):string;
 finalize_swap_funding(context:string,request:string,unsigned:string,signatures:string,pubkey:string):string;
 verify_swap_spend_signature(context:string,request:string,unsigned:string,signature:string):string;
 build_browser_funding_fee?(context:string,request:string,actor:string,at:string,parameters:string):string;
 finalize_browser_funding_fee?(context:string,request:string,actor:string,at:string,parameters:string,unsigned:string,signatures:string):string;
};
export type WalletSigningBody = Readonly<{format:'purity-local-wallet-signing-request-v1';wallet_id:string;session_id:string;binding_id:string;nonce:string;operation:'SIGN_FUNDING'|'SIGN_HTLC_SPEND'|'SIGN_FUNDING_FEE';request_json:string;unsigned_tx_hex:string;max_fee_sat:string;reviewed_at_utc:string;expires_at_utc:string;template:Readonly<Record<string,unknown>>}>;
export type WalletSigningApproval = Readonly<{operation:WalletSigningBody['operation'];body:WalletSigningBody;context:string;binding:WalletBindingPublic;funds_authorized:false;broadcast_authorized:false}>;
export type WalletSigningOptions = {approve:(request:WalletSigningApproval,signal:AbortSignal)=>boolean|Promise<boolean>;clock?:()=>string;monotonic?:()=>number;signal?:AbortSignal};
export type WalletSigningEntry = Readonly<{status:'approved'|'signed';body:WalletSigningBody;context:string;signed_at_utc:string|null;result_json:string|null;funds_authorized:false;broadcast_authorized:false}>;
const invalid=()=>Error('Invalid wallet signing request or expired approval');
export function signingUint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw invalid();return BigInt(v);}
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw invalid();return v as Record<string,unknown>;}
export function walletSigningPlan(verifier:WalletSigningVerifier,binding:WalletBindingPublic,session:WalletSessionPublic,context:string,operation:WalletSigningBody['operation'],request:string,unsigned:string,cap:string){
 if(typeof request!=='string'||request.length>32768||typeof unsigned!=='string'||unsigned.length>400000||typeof cap!=='string')throw invalid();
 if(operation==='SIGN_FUNDING_FEE'){
  const packet=object(JSON.parse(request));if(Object.keys(packet).sort().join()!=='frozen_at_utc,frozen_request_json,parameters_json'||typeof packet.frozen_request_json!=='string'||typeof packet.parameters_json!=='string'||!verifier.build_browser_funding_fee)throw invalid();signingUint(packet.frozen_at_utc);
  const source=object(JSON.parse(packet.frozen_request_json)),funding=object(source.funding),candidate=object(source.candidate),leg=object(binding.terms[funding.leg as string]),asset=leg.chain_profile===binding.bitcoin_profile?'bitcoin':leg.chain_profile===binding.purity_profile?'purity':null;
  if(!asset||funding.leg!==(session.role==='Initiator'?'first':'second')||funding.change_script!==session[asset].script_pubkey||candidate.change_pubkey!==session[asset].pubkey||!Array.isArray(funding.inputs)||funding.inputs.some(i=>object(i).script_pubkey!==session[asset].script_pubkey))throw invalid();
  const template=object(JSON.parse(verifier.build_browser_funding_fee(context,packet.frozen_request_json,session.identity_pubkey,packet.frozen_at_utc as string,packet.parameters_json))),params=object(template.parameters),ceiling=signingUint(cap);
  if(ceiling===0n||signingUint(template.fee_sat)>ceiling||signingUint(template.fee_cap)>ceiling||params.kind==='CANCEL'&&params.return_script!==session[asset].script_pubkey||template.unsigned_tx_hex!==unsigned||template.trade_id!==binding.trade_id||template.agreement_id!==binding.agreement_id||template.chain_profile!==leg.chain_profile||template.leg!==funding.leg||!Array.isArray(template.sign_requests)||template.sign_requests.some(r=>object(r).pubkey!==session[asset].pubkey))throw invalid();
  return {template,asset} as const;
 }
 const r=object(JSON.parse(request)),ceiling=signingUint(cap);if(ceiling===0n||signingUint(r.fee_sat)===0n||signingUint(r.fee_sat)>ceiling||signingUint(r.local_fee_cap)>ceiling||!['first','second'].includes(r.leg as string))throw invalid();
 const leg=object(binding.terms[r.leg as string]),asset=leg.chain_profile===binding.bitcoin_profile?'bitcoin':leg.chain_profile===binding.purity_profile?'purity':null;if(!asset)throw invalid();
 if(operation==='SIGN_FUNDING'){
  if(r.leg!==(session.role==='Initiator'?'first':'second')||r.change_script!==session[asset].script_pubkey||!Array.isArray(r.inputs)||r.inputs.some(i=>object(i).script_pubkey!==session[asset].script_pubkey))throw invalid();
 }else if(operation==='SIGN_HTLC_SPEND'){
  const refund=(r.leg==='first')===(session.role==='Initiator');if(r.branch!==(refund?'refund':'redeem'))throw invalid();
 }else throw invalid();
 const template=object(JSON.parse(operation==='SIGN_FUNDING'?verifier.build_swap_funding(context,request):verifier.build_swap_spend(context,request)));
 if(template.unsigned_tx_hex!==unsigned||template.trade_id!==binding.trade_id||template.agreement_id!==binding.agreement_id||template.leg!==r.leg||template.chain_profile!==leg.chain_profile||template.asset_profile!==leg.asset_profile)throw invalid();
 if(operation==='SIGN_HTLC_SPEND'&&template.signing_pubkey!==session[asset][r.branch==='refund'?'refund_pubkey':'redeem_pubkey'])throw invalid();return {template,asset} as const;
}
export function validateWalletSigningResult(verifier:WalletSigningVerifier,binding:WalletBindingPublic,session:WalletSessionPublic,context:string,body:WalletSigningBody,result:string):void{
 const {template,asset}=walletSigningPlan(verifier,binding,session,context,body.operation,body.request_json,body.unsigned_tx_hex,body.max_fee_sat),r=object(JSON.parse(result));
 if(body.operation==='SIGN_FUNDING_FEE'){
  const packet=object(JSON.parse(body.request_json));if(Object.keys(r).sort().join()!=='broadcast_authorized,fee_sat,format,funds_authorized,secret_exposure_authorized,signatures'||r.format!=='purity-wallet-funding-fee-signature-v1'||r.fee_sat!==template.fee_sat||r.funds_authorized!==false||r.broadcast_authorized!==false||r.secret_exposure_authorized!==false||!Array.isArray(r.signatures)||r.signatures.some(s=>object(s).pubkey!==session[asset].pubkey)||!verifier.finalize_browser_funding_fee)throw invalid();
  verifier.finalize_browser_funding_fee(context,packet.frozen_request_json as string,session.identity_pubkey,packet.frozen_at_utc as string,packet.parameters_json as string,body.unsigned_tx_hex,JSON.stringify(r.signatures));return;
 }
 for(const name of ['trade_id','agreement_id','leg','chain_profile','asset_profile','unsigned_tx_hex','txid'])if(r[name]!==template[name])throw invalid();
 if(body.operation==='SIGN_FUNDING'){
  if(Object.keys(r).sort().join()!=='agreement_id,asset_profile,chain_profile,leg,signatures,trade_id,txid,unsigned_tx_hex'||!Array.isArray(r.signatures)||r.signatures.some(s=>object(s).pubkey!==session[asset].pubkey))throw invalid();verifier.finalize_swap_funding(context,body.request_json,body.unsigned_tx_hex,JSON.stringify(r.signatures),session[asset].pubkey);
 }else{
  const proof=object(JSON.parse(verifier.verify_swap_spend_signature(context,body.request_json,body.unsigned_tx_hex,r.signature_hex as string)));
  const signature=object({...proof});for(const name of ['branch','broadcast_authorized','fee_sat','funds_authorized','secret_exposure_authorized','secret_hash','sighash'])delete signature[name];
  if(canonicalJson(signature)!==canonicalJson(r))throw invalid();
 }
}
export async function walletSigningDigest(body:WalletSigningBody):Promise<string>{const encoder=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/LocalWalletSigning/v1'))),data=encoder.encode(canonicalJson(body)),all=new Uint8Array(64+data.length);all.set(tag);all.set(tag,32);all.set(data,64);return [...new Uint8Array(await crypto.subtle.digest('SHA-256',all))].map(x=>x.toString(16).padStart(2,'0')).join('');}
