import type {BrowserSwapSnapshot} from './journal.js';
export type FundingNoticeVerifier={
 validate_browser_funding_notice(context:string,actor:string,inner:string,now:string):string;
 validate_frozen_browser_funding(context:string,request:string,actor:string,at:string):string;
 validate_event(raw:string,now:string):string;
};
const bad=()=>Error('browser funding notice rejected');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;}
export function checkLocalFundingNotice(snapshot:BrowserSwapSnapshot,wasm:FundingNoticeVerifier,now:string):string{
 const value=object(snapshot.private_material.local_funding_notice),raw=value.inner_event_json,context=snapshot.private_material.signed_context_json,actor=snapshot.private_material.local_author_pubkey;
 if(Object.keys(value).sort().join(',')!=='format,inner_event_json,prepared_at_utc'||value.format!=='purity-browser-local-funding-notice-v1'||typeof raw!=='string'||raw.length>32768||typeof context!=='string'||typeof actor!=='string'||typeof value.prepared_at_utc!=='string'||!snapshot.state.funding_released||!snapshot.state.ready_sent||!snapshot.state.peer_ready||!snapshot.state.watch_installed)throw bad();
 const checked=object(JSON.parse(wasm.validate_browser_funding_notice(context,actor,raw,now))),event=object(JSON.parse(checked.inner_event_json as string)),payload=object(event.payload),f=object(snapshot.private_material.frozen_funding);
 if(checked.sender_pubkey!==actor||checked.trade_id!==snapshot.trade_id||checked.agreement_id!==snapshot.agreement_id||checked.leg!==(snapshot.state.role==='Initiator'?'first':'second')||checked.funds_authorized!==false||checked.secret_exposure_authorized!==false||checked.vout!=='0'||typeof f.request_json!=='string'||typeof f.frozen_at_utc!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value.prepared_at_utc)||BigInt(value.prepared_at_utc)>18446744073709551615n||BigInt(value.prepared_at_utc)>BigInt(now)||BigInt(value.prepared_at_utc)<BigInt(event.created_at as string)||BigInt(event.created_at as string)<BigInt(f.frozen_at_utc))throw bad();
 const frozen=object(JSON.parse(wasm.validate_frozen_browser_funding(context,f.request_json,actor,f.frozen_at_utc)));
 if(checked.txid!==f.txid||checked.txid!==frozen.txid||f.signed_tx_hex!==frozen.signed_tx_hex)throw bad();
 const pair=(snapshot.state.role==='Initiator'?[snapshot.runtime.local_ready_json,snapshot.runtime.peer_ready_json]:[snapshot.runtime.peer_ready_json,snapshot.runtime.local_ready_json]).map(r=>{if(typeof r!=='string')throw bad();return JSON.parse(wasm.validate_event(r,JSON.parse(r).created_at));});
 if(JSON.stringify(payload.ready_events)!==JSON.stringify(pair))throw bad();
 const id=(event.event_id as string)+':FUNDING_NOTICE',actions=snapshot.outbox.filter(a=>a.kind==='FUNDING_NOTICE');
 if(actions.length!==1||actions[0].action_id!==id||Object.keys(actions[0].payload).join()!=='inner_event_json'||actions[0].payload.inner_event_json!==raw)throw bad();return raw;
}
