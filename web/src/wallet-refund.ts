import type {WalletSigningApproval} from './wallet-signing.js';
import type {RefundPlan} from './chain-backend.js';
export type WalletRefundOptions={fee_sat:string;local_fee_cap:string;local_min_net_amount:string;approve:(request:Readonly<WalletSigningApproval & {refund_plan:RefundPlan}>,signal:AbortSignal)=>boolean|Promise<boolean>};
export type WalletPreparedRefund=Readonly<{leg:'first'|'second';chain_profile:string;txid:string;request_json:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
import {signingUint,type WalletSigningEntry} from './wallet-signing.js';
import type {RefundApproval} from './watcher.js';
export type WalletRefundQueueOptions={approve:(request:Readonly<Parameters<RefundApproval>[0] & {session_id:string;expires_at_utc:string}>,signal:AbortSignal)=>boolean|Promise<boolean>};
export function ownedRefundSignature(request:string,entries:readonly WalletSigningEntry[],funding:{leg:unknown;txid:unknown}):WalletSigningEntry{
 const invalid=()=>Error('The request for refund was not signed by the person concerned');if(typeof request!=='string'||request.length>32768)throw invalid();const p=JSON.parse(request) as Record<string,unknown>;if(!p||Array.isArray(p)||Object.keys(p).sort().join()!=='fee_sat,local_fee_cap,local_min_net_amount,signature_hex'||typeof p.signature_hex!=='string'||!/^(?:[0-9a-f]{2})+01$/.test(p.signature_hex))throw invalid();for(const k of ['fee_sat','local_fee_cap','local_min_net_amount'])signingUint(p[k]);
 const entry=entries.find(e=>{if(e.status!=='signed'||e.body.operation!=='SIGN_HTLC_SPEND'||typeof e.result_json!=='string')return false;const body=JSON.parse(e.body.request_json),signed=JSON.parse(e.result_json);return body.branch==='refund'&&body.leg===funding.leg&&body.funding_txid===funding.txid&&body.funding_vout==='0'&&['fee_sat','local_fee_cap','local_min_net_amount'].every(k=>body[k]===p[k])&&signed.signature_hex===p.signature_hex;});if(!entry)throw invalid();return entry;
}
