import {transportUint} from "./signet-order-transport.js";
import {readyPrivateIntentFormat,readyPrivateFlags,validateReadyPrivateIntent,type ReadyPrivateIntent} from "./signet-ready-private-intent.js";
import type {SignetLocalReady} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const readyPrivateContinuationFormat="purity-signet-ready-private-continuation-v1";
export type ReadyPrivateContinuation=Readonly<Omit<ReadyPrivateIntent,"format">&{
  format:typeof readyPrivateContinuationFormat;original_nonce:string;original_source_digest:string;approved_at_utc:string;
}>;
export type ReadyPrivateContinuationApproval=(request:Readonly<typeof readyPrivateFlags&{
  operation:"CONTINUE_SIGNET_READY_PRIVATE";wallet_id:string;trade_id:string;inner_event_json:string;original_nonce:string;original_source_digest:string;
  operation_nonce:string;source_digest:string;recipient_mailbox:string;recipient_key_id:string;approval_deadline_utc:string;
}>,signal:AbortSignal)=>boolean|Promise<boolean>;
export function validateReadyPrivateContinuation(wallet:string,trade:string,context:string,ready:SignetLocalReady,original:ReadyPrivateIntent,
  fundingCutoff:string,row:ReadyPrivateContinuation,wasm:SignetWalletVerifier,now:string):ReadyPrivateContinuation {
  validateReadyPrivateIntent(wallet,trade,context,ready,original,wasm,now);
  if(!row||row.format!==readyPrivateContinuationFormat||original.status!=="prepared"||row.original_nonce!==original.nonce||
    row.original_source_digest!==original.source_digest||row.nonce===original.nonce)throw Error("invalid Signet READY PRIVATE continuation");
  const {format:_,original_nonce:__,original_source_digest:___,approved_at_utc,...intent}=row;
  validateReadyPrivateIntent(wallet,trade,context,ready,{...intent,format:readyPrivateIntentFormat},wasm,now);
  const approved=transportUint(approved_at_utc);
  if(transportUint(row.prepared_at_utc)<transportUint(original.prepared_at_utc)||approved<transportUint(row.prepared_at_utc)||approved>=transportUint(row.deadline_utc)||
    approved>transportUint(now)||transportUint(row.deadline_utc)>transportUint(fundingCutoff)||row.native_at_utc!==null&&transportUint(row.native_at_utc)<approved)
    throw Error("invalid Signet READY PRIVATE continuation clock");
  return Object.freeze(row);
}
