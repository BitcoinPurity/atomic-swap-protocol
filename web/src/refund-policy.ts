const bad=()=>Error('refund fee assessment conflict');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;}
function fields(v:unknown,names:string[]):Record<string,unknown>{const o=object(v);if(Object.keys(o).sort().join(',')!==names.sort().join(','))throw bad();return o;}
const uint=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);};

export function validateRefundFeeAssessment(value:unknown):void{
 const a=fields(value,['record','node_hint','fee_policy','effective_sat_per_kvb','required_fee_sat','checked_at_utc','expires_at_utc','funds_authorized','broadcast_authorized']),r=object(a.record),obs=object(r.funding_observation),p=fields(a.fee_policy,['target_blocks','min_sat_per_kvb','max_sat_per_kvb','require_estimate']),h=object(a.node_hint);
 const target=uint(p.target_blocks),floor=uint(p.min_sat_per_kvb),cap=uint(p.max_sat_per_kvb),size=uint(r.vsize),fee=uint(r.fee_sat);
 if(a.funds_authorized!==false||a.broadcast_authorized!==false||typeof p.require_estimate!=='boolean'||target===0n||target>1008n||floor===0n||floor>cap||cap>2_100_000_000_000_000n||size===0n||size>400000n||fee===0n||fee>2_100_000_000_000_000n||h.funds_authorized!==false||h.broadcast_authorized!==false||h.requested_blocks!==p.target_blocks||['tip_hash','tip_height','tip_chainwork'].some(k=>h[k]!==obs[k]))throw bad();
 let rate=floor;
 if(h.source==='core_fee_policy_hint'){
  fields(h,['source','requested_blocks','tip_hash','tip_height','tip_mtp','tip_chainwork','mempool_min_sat_per_kvb','relay_min_sat_per_kvb','estimate','funds_authorized','broadcast_authorized','secret_exposure_authorized']);
  if(obs.source==='electrum'||h.secret_exposure_authorized!==false||h.tip_mtp!==r.tip_mtp)throw bad();
  for(const k of ['mempool_min_sat_per_kvb','relay_min_sat_per_kvb']){const n=uint(h[k]);if(n>cap)throw bad();if(n>rate)rate=n;}
 }else if(h.source==='core_policy_hint'||h.source==='electrum_fee_policy'){
  fields(h,['source','txid','wtxid','vsize','fee_sat','tip_hash','tip_height','tip_chainwork','requested_blocks','estimate','mempool_acceptance','funds_authorized','broadcast_authorized']);
  const electrum=h.source==='electrum_fee_policy';
  if(electrum!==(obs.source==='electrum')||h.mempool_acceptance!==(electrum?'not_requested':'allowed')||['txid','wtxid','vsize','fee_sat'].some(k=>h[k]!==r[k]))throw bad();
 }else throw bad();
 if(h.estimate===null){if(p.require_estimate)throw bad();}else{const e=fields(h.estimate,['blocks','sat_per_kvb']),blocks=uint(e.blocks),n=uint(e.sat_per_kvb);if(blocks===0n||blocks>target||n===0n||n>cap)throw bad();if(n>rate)rate=n;}
 const required=(rate*size+999n)/1000n;
 if(a.effective_sat_per_kvb!==String(rate)||a.required_fee_sat!==String(required)||fee<required||uint(a.checked_at_utc)<uint(r.prepared_at_utc)||a.expires_at_utc!==obs.expires_at_utc||uint(a.checked_at_utc)>uint(a.expires_at_utc))throw bad();
}
