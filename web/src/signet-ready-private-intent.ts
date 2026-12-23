import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {readySigningFlags} from "./signet-ready-signing-intent.js";
import type {SignetLocalReady,SignetPrivateReady} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const readyPrivateIntentFormat="purity-signet-wallet-ready-private-intent-v1";
export const readyPrivateFlags=readySigningFlags;
export type ReadyPrivateIntent=Readonly<typeof readyPrivateFlags & {
  format:typeof readyPrivateIntentFormat;wallet_id:string;trade_id:string;inner_event_id:string;inner_event_json:string;nonce:string;source_digest:string;
  prepared_at_utc:string;deadline_utc:string;native_at_utc:string|null;sealed_at_utc:string|null;status:"prepared"|"sealed";result:SignetPrivateReady|null;completion_reserve:string;
}>;
export type ReadyPrivateIntentView=Readonly<Omit<ReadyPrivateIntent,"format"|"inner_event_json"|"result"|"completion_reserve"> & {
  format:"purity-signet-wallet-ready-private-intent-view-v1";outer_event_id:string|null;
}>;
export const readyPrivateReserve=(raw:string):number=>new TextEncoder().encode(raw).length*2+8192;
const invalid=()=>Error("invalid Signet READY PRIVATE intent");
const hash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)&&v!=="0".repeat(64);
export function validateReadyPrivateIntent(wallet:string,trade:string,context:string,ready:SignetLocalReady,row:ReadyPrivateIntent,wasm:SignetWalletVerifier,now:string):ReadyPrivateIntent {
  if(!row||Object.keys(row).sort().join()!==["format","wallet_id","trade_id","inner_event_id","inner_event_json","nonce","source_digest","prepared_at_utc","deadline_utc","native_at_utc","sealed_at_utc","status","result","completion_reserve",...Object.keys(readyPrivateFlags)].sort().join()||
    row.format!==readyPrivateIntentFormat||row.wallet_id!==wallet||row.trade_id!==trade||ready.wallet_id!==wallet||ready.trade_id!==trade||ready.format!=="purity-signet-local-ready-v1"||ready.funds_authorized!==false||ready.broadcast_authorized!==false||
    ![wallet,trade,row.inner_event_id,row.nonce,row.source_digest].every(hash)||row.inner_event_id!==ready.event_id||row.inner_event_json!==ready.event_json||!wasm.validate_event||
    Object.keys(readyPrivateFlags).some(k=>row[k as keyof typeof readyPrivateFlags]!==false))throw invalid();
  const inner=JSON.parse(wasm.validate_event(ready.event_json,JSON.parse(ready.event_json).created_at)),c=JSON.parse(context),peer=inner.author_pubkey===c.order.author_pubkey?c.take:inner.author_pubkey===c.take.author_pubkey?c.order:null;
  const prepared=transportUint(row.prepared_at_utc),deadline=transportUint(row.deadline_utc);
  if(!peer||canonicalJson(inner)!==ready.event_json||inner.event_id!==ready.event_id||inner.message_type!=="READY"||inner.payload.trade_id!==trade||
    prepared<transportUint(inner.created_at)||prepared>transportUint(now)||deadline<=prepared||deadline>prepared+30n||deadline>transportUint(inner.expires_at))throw invalid();
  if(row.status==="prepared") {
    if(row.result!==null||row.native_at_utc!==null||row.sealed_at_utc!==null||row.completion_reserve!=="0".repeat(readyPrivateReserve(ready.event_json)))throw invalid();
  }else if(row.status==="sealed") {
    const r=row.result;
    if(!r||row.native_at_utc===null||row.sealed_at_utc===null||row.completion_reserve!==""||transportUint(row.native_at_utc)<prepared||transportUint(row.sealed_at_utc)<transportUint(row.native_at_utc)||
      transportUint(row.sealed_at_utc)>=deadline||transportUint(row.sealed_at_utc)>transportUint(now))throw invalid();
    const outer=JSON.parse(wasm.validate_event(r.outer_event_json,row.native_at_utc));
    if(canonicalJson(outer)!==r.outer_event_json||outer.message_type!=="PRIVATE"||outer.nonce!==row.nonce||
      ["author_pubkey","network_context","created_at","expires_at"].some(k=>outer[k]!==inner[k])||outer.payload.recipient_mailbox!==peer.payload.contact.recipient_mailbox||outer.payload.recipient_key_id!==peer.payload.contact.recipient_key_id||
      canonicalJson(r)!==canonicalJson({format:"purity-signet-private-ready-v1",trade_id:trade,inner_event_id:ready.event_id,outer_event_id:outer.event_id,outer_event_json:r.outer_event_json,funds_authorized:false,broadcast_authorized:false}))throw invalid();
  }else throw invalid();
  return Object.freeze(row);
}
