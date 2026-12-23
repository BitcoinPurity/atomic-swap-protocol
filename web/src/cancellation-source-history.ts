import type {BrowserCancellationSourceCatalogue} from './watcher.js';
import type {SettlementHistoryTip,SettlementLegHistory} from './chain-backend.js';

type Anchor=SettlementLegHistory['anchors'][number];
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('invalid cancellation source object');return v as Record<string,unknown>;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw Error('invalid cancellation source integer');return BigInt(v);}
function hash(v:unknown):string{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw Error('invalid cancellation source hash');return v;}

export function projectCancellationSourceHistory(source:BrowserCancellationSourceCatalogue):SettlementLegHistory{
 const own=source.local_leg,request=object(JSON.parse(source.request_json)),original=hash(object(request.candidate).frozen_funding_txid),at=uint(source.checked_at_utc);
 const roots=new Set([original,...source.funding_fee_candidates.filter(c=>c.review.kind==='CANCEL').map(c=>hash(c.record.txid))]);
 const tips=new Map<string,SettlementHistoryTip>(),works=new Map<string,string>(),anchors=new Map<string,Anchor>(),unanchored=new Set<string>();let fault=false;
 const tip=(value:unknown,short=false):SettlementHistoryTip=>{
  const v=object(value),t={tip_hash:hash(v.tip_hash),tip_height:(short?v.height:v.tip_height) as string,tip_chainwork:hash(short?v.chainwork:v.tip_chainwork),observed_at_utc:v.observed_at_utc as string};
  uint(t.tip_height);if(uint(t.observed_at_utc)>at)throw Error('cancellation source observation is in the future');
  const work=t.tip_height+':'+t.tip_chainwork,old=works.get(t.tip_hash);if(old!==undefined&&old!==work)throw Error('conflicting cancellation source tip');works.set(t.tip_hash,work);
  tips.set(t.tip_hash+':'+t.observed_at_utc,t);if(tips.size>256)throw Error('cancellation source tip quota exceeded');return t;
 };
 const anchor=(txid:unknown,block:unknown,height:unknown,t:SettlementHistoryTip)=>{
  const a={spending_txid:hash(txid),spending_block:hash(block),spending_height:height as string,tip:t};
  if(!roots.has(a.spending_txid)||uint(a.spending_height)===0n||uint(a.spending_height)>uint(t.tip_height))throw Error('invalid cancellation source root spend');
  const id=a.spending_txid+':'+a.spending_block+':'+t.tip_hash+':'+t.observed_at_utc,old=anchors.get(id);if(old&&old.spending_height!==a.spending_height)throw Error('conflicting cancellation source anchor');anchors.set(id,a);
  if(anchors.size>256)throw Error('cancellation source anchor quota exceeded');
 };
 // Funding consumes the original inputs; an HTLC redeem/refund does not.
 const funding=(value:unknown,t:SettlementHistoryTip)=>{const v=object(value);if(v.txid===original)anchor(v.txid,v.creation_block_hash,v.creation_height,t);};
 const observation=(value:unknown)=>{
  const v=object(value);if(v.profile!==source.profile)throw Error('cancellation observation profile changed');const t=tip(v);
  if(Array.isArray(v.matches))for(const out of v.matches)funding(out,t);
  if(v.funding!==null&&v.funding!==undefined)funding(v.funding,t);
 };
 const causes=(values:readonly unknown[])=>{for(const value of values){const c=object(value);if((c.leg===null||c.leg===own)&&['CHAIN_REORG','CHAIN_READ_FAILED','FUNDING_CONFIRMATION_LOST','LEGACY_UNKNOWN'].includes(c.reason as string))fault=true;}};
 const watch=(value:unknown,pauseCauses:readonly unknown[])=>{
  const v=object(value),leg=object(object(v.legs)[own]);if(leg.chain_profile!==source.profile||leg.script_pubkey!==source.current_watch.legs[own].script_pubkey)throw Error('archived cancellation watch changed');
  if(v.paused===true&&pauseCauses.length===0||leg.error!==null||leg.reorg_seen===true)fault=true;if(leg.last!==null)observation(leg.last);
  for(const value of leg.known_outputs as unknown[]){const out=object(value);if(out.txid===original){if(out.first_tip===undefined)unanchored.add(hash(out.txid)+':'+hash(out.creation_block_hash));else funding(out,tip(out.first_tip));}}
  for(const value of leg.known_spends as unknown[]){const spend=object(value);if(spend.first_tip!==undefined)tip(spend.first_tip);}
  causes(pauseCauses);
 };
 watch(source.current_watch,source.pause_causes);
 for(const record of source.recovery_authorizations){
  const b=record.body,review=b.kind==='browser-watch-resume-authorization-v1'?b.watch_review.review:b.review;
  if(b.kind==='browser-watch-resume-authorization-v1'){watch(b.watch_review.preserved_watch,b.watch_review.pause_causes);tip(b.risk.chains[own].tip,true);observation(b.risk.chains[own].discovery);}
  const c=object(review.chains[own]);tip(c.tip,true);const scan=object(c.candidate_scan),t=tip(scan);
  if(scan.profile!==source.profile)throw Error('cancellation candidate scan profile changed');
  for(const value of scan.candidates as unknown[]){const candidate=object(value),status=object(candidate.status);if(roots.has(candidate.txid as string)&&status.state==='confirmed')anchor(candidate.txid,status.block_hash,status.height,t);}
  if(review.format==='purity-browser-recovery-review-v1'){observation(c.contract);tip(c.pool_contract);}else observation(c.script);
 }
 for(const entry of source.funding_confirmations)observation(entry.observation);
 for(const entry of source.funding_spends)observation(entry.record.funding_observation);
 if(source.funding_status.observation!==null)observation(source.funding_status.observation);
 if(source.funding_status.error!==null||source.funding_status.lost)fault=true;
 for(const value of [...source.funding_fee_candidates,...source.funding_fee_attempts]){const review=object(value.review),quote=object(review.quote);tip({...object(object(quote.tips)[own]),observed_at_utc:review.reviewed_at_utc},true);}
 return Object.freeze({anchors:Object.freeze(Array.from(anchors.values(),a=>Object.freeze({...a,tip:Object.freeze(a.tip)}))),prior_tip:null,
  prior_tips:Object.freeze(Array.from(tips.values(),t=>Object.freeze(t))),prior_reorg_depth:'0',observation_fault:fault,unanchored_spend_count:String(unanchored.size)});
}
