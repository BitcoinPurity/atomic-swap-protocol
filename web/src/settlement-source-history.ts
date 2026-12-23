import type {BrowserSettlementSourceCatalogue} from './watcher.js';
import type {SettlementRecordedHistory,SettlementHistoryTip,SettlementLegHistory} from './chain-backend.js';

const legs=['first','second'] as const;
type Leg=typeof legs[number];
type Anchor=SettlementLegHistory['anchors'][number];
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('invalid settlement source object');return v as Record<string,unknown>;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw Error('invalid settlement source integer');return BigInt(v);}
function hash(v:unknown):string{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw Error('invalid settlement source hash');return v;}

export function projectSettlementSourceHistory(source:BrowserSettlementSourceCatalogue):SettlementRecordedHistory{
 const tips={first:new Map<string,SettlementHistoryTip>(),second:new Map<string,SettlementHistoryTip>()},works={first:new Map<string,string>(),second:new Map<string,string>()},anchors={first:new Map<string,Anchor>(),second:new Map<string,Anchor>()},unanchored={first:new Set<string>(),second:new Set<string>()},faults={first:false,second:false};
 const at=uint(source.checked_at_utc);
 const tip=(name:Leg,value:unknown,short=false):SettlementHistoryTip=>{
  const v=object(value),t={tip_hash:hash(v.tip_hash),tip_height:(short?v.height:v.tip_height) as string,tip_chainwork:hash(short?v.chainwork:v.tip_chainwork),observed_at_utc:v.observed_at_utc as string};
  uint(t.tip_height);if(uint(t.observed_at_utc)>at)throw Error('settlement source observation is in the future');
  const work=t.tip_height+':'+t.tip_chainwork,old=works[name].get(t.tip_hash);if(old!==undefined&&old!==work)throw Error('conflicting settlement source tip');works[name].set(t.tip_hash,work);
  tips[name].set(t.tip_hash+':'+t.observed_at_utc,t);if(tips[name].size>256)throw Error('settlement source tip quota exceeded');return t;
 };
 const anchor=(name:Leg,spend:unknown,t: SettlementHistoryTip)=>{
  const v=object(spend),a={spending_txid:hash(v.txid),spending_block:hash(v.block_hash),spending_height:v.height as string,tip:t};
  if(uint(a.spending_height)===0n||uint(a.spending_height)>uint(t.tip_height))throw Error('invalid settlement source spend height');
  const id=a.spending_txid+':'+a.spending_block+':'+t.tip_hash+':'+t.observed_at_utc,old=anchors[name].get(id);if(old&&old.spending_height!==a.spending_height)throw Error('conflicting settlement source spend');anchors[name].set(id,a);
  if(anchors[name].size>256)throw Error('settlement source anchor quota exceeded');
 };
 const match=(name:Leg,value:unknown,t: SettlementHistoryTip)=>{
  const v=object(value),c=source.contracts[name];if(v.txid!==c.outpoint_txid||v.vout!==c.outpoint_vout)return;
  if(v.spend!==null&&v.spend!==undefined)anchor(name,v.spend,t);
 };
 const observation=(name:Leg,value:unknown)=>{
  const v=object(value);if(v.profile!==source.contracts[name].chain_profile)throw Error('settlement observation profile changed');const t=tip(name,v);
  if(Array.isArray(v.matches))for(const out of v.matches)match(name,out,t);
  if(v.funding!==null&&v.funding!==undefined){match(name,v.funding,t);if(v.spend!==null&&v.spend!==undefined){const c=source.contracts[name];if(v.outpoint_txid!==c.outpoint_txid||v.outpoint_vout!==c.outpoint_vout)throw Error('archived settlement outpoint changed');anchor(name,v.spend,t);}}
 };
 const causes=(values:readonly unknown[])=>{for(const value of values){const c=object(value);if(['CHAIN_REORG','CHAIN_READ_FAILED','FUNDING_CONFIRMATION_LOST','LEGACY_UNKNOWN'].includes(c.reason as string))for(const name of legs)if(c.leg===null||c.leg===name)faults[name]=true;}};
 const watch=(value:unknown,pauseCauses:readonly unknown[])=>{
  const v=object(value),pair=object(v.legs);
  if(v.paused===true&&pauseCauses.length===0)faults.first=faults.second=true;
  for(const name of legs){const leg=object(pair[name]),c=source.contracts[name];if(leg.chain_profile!==c.chain_profile||leg.script_pubkey!==c.script_pubkey)throw Error('archived settlement watch changed');
   if(leg.error!==null||leg.reorg_seen===true)faults[name]=true;if(leg.last!==null)observation(name,leg.last);
   for(const value of leg.known_spends as unknown[]){const s=object(value);if(s.outpoint_txid!==c.outpoint_txid||s.outpoint_vout!==c.outpoint_vout)continue;
    if(s.first_tip===undefined)unanchored[name].add(hash(s.txid)+':'+hash(s.block_hash));else anchor(name,s,tip(name,s.first_tip));
   }
  }
 };
 watch(source.current_watch,source.pause_causes);causes(source.pause_causes);
 for(const record of source.recovery_authorizations){
  const b=record.body,review=b.kind==='browser-watch-resume-authorization-v1'?b.watch_review.review:b.review;
  if(b.kind==='browser-watch-resume-authorization-v1'){watch(b.watch_review.preserved_watch,b.watch_review.pause_causes);causes(b.watch_review.pause_causes);for(const name of legs){tip(name,b.risk.chains[name].tip,true);observation(name,b.risk.chains[name].discovery);}}
  for(const name of legs){const c=object(review.chains[name]);tip(name,c.tip,true);observation(name,c.candidate_scan);
   if(review.format==='purity-browser-recovery-review-v1'){observation(name,c.contract);tip(name,c.pool_contract);}else observation(name,c.script);
  }
 }
 const own=source.role==='Initiator'?'first':'second';
 for(const entry of source.funding_confirmations)observation(own,entry.observation);
 for(const entry of source.funding_spends)observation(own,entry.record.funding_observation);
 if(source.funding_status.observation!==null)observation(own,source.funding_status.observation);
 if(source.funding_status.error!==null||source.funding_status.lost)faults[own]=true;
 const build=(name:Leg):SettlementLegHistory=>Object.freeze({anchors:Object.freeze(Array.from(anchors[name].values(),a=>Object.freeze({...a,tip:Object.freeze(a.tip)}))),prior_tip:null,
  prior_tips:Object.freeze(Array.from(tips[name].values(),t=>Object.freeze(t))),prior_reorg_depth:'0',observation_fault:faults[name],unanchored_spend_count:String(unanchored[name].size)});
 return Object.freeze({first:build('first'),second:build('second')});
}
