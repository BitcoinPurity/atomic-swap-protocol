import type {BrowserSwapSnapshot} from './journal.js';
import {checkedPrivateRelayEndpoint} from './private-relay.js';
export type PeerReceiptVerifier={
 validate_browser_peer_receipt_proposal(context:string,actor:string,ready:string,inner:string,now:string):string;
 open_browser_peer_receipt_proposal(context:string,actor:string,ready:string,outer:string,key:string,now:string):string;
 validate_browser_peer_receipt_history(snapshot:string,revision:string,epoch:string):string;
};
export type PeerReceiptOptions={outer_json:string;private_key:string;source:{relay_url:string;subscription_id:string;cursor:string};now_utc:string;check?:()=>void};
type Obj=Record<string,unknown>;
const failure=()=>Error('browser peer receipt proposal rejected');
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw failure();return v as Obj;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw failure();return BigInt(v);}
function hash(v:unknown):string{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw failure();return v;}
export function validatePeerReceiptHistory(s:BrowserSwapSnapshot,w:PeerReceiptVerifier,revision:string,epoch:string):void{
 if(typeof w?.validate_browser_peer_receipt_history!=='function')throw failure();
 const r=object(JSON.parse(w.validate_browser_peer_receipt_history(JSON.stringify(s),revision,epoch))),entries=s.private_material.peer_receipt_proposals,sources=s.runtime.receipt_proposal_sources;
 if(r.format!=='purity-browser-native-peer-receipt-history-v1'||r.trade_id!==s.trade_id||r.agreement_id!==s.agreement_id||r.local_author_pubkey!==s.private_material.local_author_pubkey||r.role!==s.state.role||r.journal_revision!==revision||r.writer_epoch!==epoch||r.proposal_count!==String(entries===undefined?0:(entries as unknown[]).length)||r.source_count!==String(sources===undefined?0:Object.keys(object(sources)).length)||r.settlement_verified!==false||flags.some(k=>r[k]!==false))throw failure();hash(r.history_digest);
}
export function preparePeerReceiptProposal(s:BrowserSwapSnapshot,w:PeerReceiptVerifier,revision:string,epoch:string,o:PeerReceiptOptions):{next:BrowserSwapSnapshot|null;inner_event_id:string;outer_event_id:string;changed:boolean}{
 o.check?.();validatePeerReceiptHistory(s,w,revision,epoch);
 const context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey,ready=s.runtime.local_ready_json,keys=object(s.private_material.negotiation_keys);
 if(s.state.recovery_only||!s.state.ready_sent||!s.state.watch_installed||typeof context!=='string'||typeof actor!=='string'||typeof ready!=='string'||keys.encryption_key_hex!==o.private_key||typeof w.open_browser_peer_receipt_proposal!=='function'||typeof o.outer_json!=='string'||new TextEncoder().encode(o.outer_json).length>32768)throw failure();
 uint(revision);uint(epoch);const now=uint(o.now_utc),from=object(o.source);
 if(Object.keys(from).sort().join(',')!=='cursor,relay_url,subscription_id'||typeof from.relay_url!=='string'||checkedPrivateRelayEndpoint(from.relay_url)!==from.relay_url||typeof from.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(from.subscription_id)||typeof from.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(from.cursor))throw failure();
 const decoded=object(JSON.parse(w.open_browser_peer_receipt_proposal(context,actor,ready,o.outer_json,o.private_key,o.now_utc))),inner=hash(decoded.inner_event_id),outer=hash(decoded.outer_event_id);
 if(decoded.format!=='purity-browser-peer-receipt-proposal-v1'||decoded.trade_id!==s.trade_id||decoded.agreement_id!==s.agreement_id||decoded.local_author_pubkey!==actor||decoded.local_role!==s.state.role||decoded.settlement_verified!==false||flags.some(k=>decoded[k]!==false))throw failure();
 const records=(s.private_material.peer_receipt_proposals??[]) as unknown as Obj[],sources=s.runtime.receipt_proposal_sources===undefined?{}:object(s.runtime.receipt_proposal_sources),url=from.relay_url,existing=records.find(r=>r.inner_event_id===inner),prior=sources[url];
 if(records.length&&now<uint(records.at(-1)!.received_at_utc)||existing&&now<uint(existing.received_at_utc)||prior!==undefined&&now<uint(object(prior).observed_at_utc)||Object.keys(sources).length>=8&&prior===undefined||existing===undefined&&records.length>=32)throw failure();
 const progress={subscription_id:from.subscription_id,cursor:from.cursor,inner_event_id:inner,outer_event_id:outer,observed_at_utc:o.now_utc};
 if(existing!==undefined&&prior!==undefined&&Object.entries(progress).every(([k,v])=>k==='observed_at_utc'||object(prior)[k]===v)){o.check?.();return {next:null,inner_event_id:inner,outer_event_id:outer,changed:false};}
 const next=structuredClone(s);
 if(existing===undefined)next.private_material.peer_receipt_proposals=[...records,{...decoded,outer_event_json:o.outer_json,first_source:structuredClone(from),received_at_utc:o.now_utc,source_revision:revision,source_epoch:epoch}] as BrowserSwapSnapshot['private_material'][string];
 next.runtime.receipt_proposal_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];validatePeerReceiptHistory(next,w,String(uint(revision)+1n),epoch);o.check?.();return {next,inner_event_id:inner,outer_event_id:outer,changed:existing===undefined};
}
