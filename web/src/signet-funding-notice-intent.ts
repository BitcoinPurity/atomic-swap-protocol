import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {readySigningFlags} from "./signet-ready-signing-intent.js";
import type {SignetLocalFundingNotice,SignetSwapWatch} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
export const fundingNoticeIntentFormat="purity-signet-wallet-funding-notice-intent-v1";
export const fundingNoticeIntentFlags=readySigningFlags;
export type FundingNoticeSource=Readonly<{wallet_id:string;watch:SignetSwapWatch;context_json:string;
  funding:Readonly<{txid:string;wtxid:string;vout:string;amount_sat:string;context_at_utc:string}>;ready_events:readonly any[]}>;
export type FundingNoticeIntent=Readonly<typeof fundingNoticeIntentFlags & {format:typeof fundingNoticeIntentFormat;wallet_id:string;trade_id:string;
  context_json:string;options_json:string;unsigned_json:string;funding_wtxid:string;source_digest:string;prepared_at_utc:string;deadline_utc:string;
  native_at_utc:string|null;completed_at_utc:string|null;status:"prepared"|"signed";result:SignetLocalFundingNotice|null;completion_reserve:string}>;
export type FundingNoticeIntentView=Readonly<typeof fundingNoticeIntentFlags & {format:"purity-signet-wallet-funding-notice-intent-view-v1";wallet_id:string;trade_id:string;
  status:"prepared"|"signed";prepared_at_utc:string;deadline_utc:string;native_at_utc:string|null;completed_at_utc:string|null;
  funding_txid:string;funding_wtxid:string;inner_nonce:string;outer_nonce:string;inner_event_id:string|null;outer_event_id:string|null;source_digest:string}>;
const invalid=()=>Error("invalid Signet FUNDING_NOTICE intent");
const hash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)&&v!=="0".repeat(64);
export function prepareFundingNoticeIntent(source:FundingNoticeSource,options_json:string,prepared_at_utc:string,deadline_utc:string,source_digest:string):FundingNoticeIntent {
  const c=JSON.parse(source.context_json),o=JSON.parse(options_json),own=source.watch.ownership,leg=own.local_leg,f=source.funding,at=transportUint(prepared_at_utc),end=transportUint(deadline_utc),ttl=transportUint(o.lifetime_seconds);
  if(Object.keys(o).sort().join()!=="inner_nonce,lifetime_seconds,outer_nonce"||canonicalJson(o)!==options_json||
    ![source.wallet_id,own.trade_id,f.txid,f.wtxid,o.inner_nonce,o.outer_nonce,source_digest].every(hash)||source.watch.wallet_id!==source.wallet_id||
    ttl<1n||ttl>3600n||end<=at||end>at+30n||at<transportUint(f.context_at_utc)||end>transportUint(leg==="first"?own.first_funding_utc:own.second_funding_utc)||
    source.ready_events.length!==2||source.ready_events.some(e=>at<transportUint(e.created_at)||end>transportUint(e.expires_at))||!/^0020[0-9a-f]{64}$/.test(own[leg].script_pubkey))throw invalid();
  const body={protocol:"purity-swap",protocol_version:"1",message_type:"FUNDING_NOTICE",network_context:c.order.network_context,author_pubkey:own.local_author_pubkey,
    created_at:prepared_at_utc,expires_at:String(at+ttl),nonce:o.inner_nonce,extensions:[],payload:{trade_id:own.trade_id,agreement_id:own.agreement_id,leg,txid:f.txid,vout:f.vout,amount:f.amount_sat,
      script_hash:own[leg].script_pubkey.slice(4),ready_events:source.ready_events}},unsigned_json=canonicalJson(body);
  return Object.freeze({format:fundingNoticeIntentFormat,wallet_id:source.wallet_id,trade_id:own.trade_id,context_json:canonicalJson({...c,now_utc:prepared_at_utc}),options_json,unsigned_json,
    funding_wtxid:f.wtxid,source_digest,prepared_at_utc,deadline_utc,native_at_utc:null,completed_at_utc:null,status:"prepared",result:null,
    completion_reserve:"0".repeat(new TextEncoder().encode(unsigned_json).length*3+8192),...fundingNoticeIntentFlags});
}
export function validateFundingNoticeIntent(source:FundingNoticeSource,row:FundingNoticeIntent,wasm:SignetWalletVerifier,now:string):FundingNoticeIntent {
  if(!row||Object.keys(row).sort().join()!==["format","wallet_id","trade_id","context_json","options_json","unsigned_json","funding_wtxid","source_digest","prepared_at_utc","deadline_utc","native_at_utc","completed_at_utc","status","result","completion_reserve",...Object.keys(fundingNoticeIntentFlags)].sort().join()||!wasm.validate_event||!wasm.validate_browser_funding_notice)throw invalid();
  const original=prepareFundingNoticeIntent(source,row.options_json,row.prepared_at_utc,row.deadline_utc,row.source_digest);
  for(const k of Object.keys(original) as (keyof FundingNoticeIntent)[])if(!["status","result","native_at_utc","completed_at_utc","completion_reserve"].includes(k)&&row[k]!==original[k])throw invalid();
  if(transportUint(row.prepared_at_utc)>transportUint(now))throw invalid();
  if(row.status==="prepared") {
    if(row.result!==null||row.native_at_utc!==null||row.completed_at_utc!==null||row.completion_reserve!==original.completion_reserve)throw invalid();
  }else if(row.status==="signed") {
    const r=row.result;if(!r||row.native_at_utc===null||row.completed_at_utc===null||row.completion_reserve!==""||transportUint(row.native_at_utc)<transportUint(row.prepared_at_utc)||
      transportUint(row.completed_at_utc)<transportUint(row.native_at_utc)||transportUint(row.completed_at_utc)>=transportUint(row.deadline_utc)||transportUint(row.completed_at_utc)>transportUint(now))throw invalid();
    const inner=JSON.parse(wasm.validate_event(r.inner_event_json,row.prepared_at_utc)),{event_id,signature:_,...body}=inner,outer=JSON.parse(wasm.validate_event(r.outbox.outer_event_json,row.prepared_at_utc)),o=JSON.parse(row.options_json),c=JSON.parse(source.context_json),own=source.watch.ownership,contact=c[own.party==="maker"?"take":"order"].payload.contact;
    wasm.validate_browser_funding_notice(source.context_json,own.local_author_pubkey,r.inner_event_json,row.prepared_at_utc);
    if(canonicalJson(body)!==row.unsigned_json||canonicalJson(inner)!==r.inner_event_json||canonicalJson(outer)!==r.outbox.outer_event_json||outer.message_type!=="PRIVATE"||outer.nonce!==o.outer_nonce||
      ["author_pubkey","network_context","created_at","expires_at"].some(k=>outer[k]!==inner[k])||outer.payload.recipient_mailbox!==contact.recipient_mailbox||outer.payload.recipient_key_id!==contact.recipient_key_id||
      canonicalJson(r)!==canonicalJson({format:"purity-signet-local-funding-notice-v1",trade_id:row.trade_id,prepared_at_utc:row.prepared_at_utc,inner_event_id:event_id,inner_event_json:r.inner_event_json,
        outbox:{kind:"FUNDING_NOTICE",action_id:outer.event_id,outer_event_json:r.outbox.outer_event_json},funds_authorized:false,broadcast_authorized:false}))throw invalid();
  }else throw invalid();
  return Object.freeze(row);
}
