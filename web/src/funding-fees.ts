import {canonicalJson} from './canonical.js';
import {BrowserChainBackend,type FundingFeePolicy,type IsolatedInputLocator,type FundingBroadcastOutcome} from './chain-backend.js';
import type {BrowserSwapSnapshot} from './journal.js';
import type {EmergencyRefundVerifier} from './emergency-refund.js';

type ObjectValue=Record<string,unknown>;
export type FundingFeeSignature={pubkey:string;signature_hex:string};
export type FundingFeeVerifier=EmergencyRefundVerifier & {
  build_browser_funding_fee(context:string,request:string,actor:string,at:string,parameters:string):string;
  finalize_browser_funding_fee(context:string,request:string,actor:string,at:string,parameters:string,unsigned:string,signatures:string):string;
};
export type FundingFeeCandidate={review:ObjectValue;context:string;record:ObjectValue;signatures:FundingFeeSignature[]};
export type FundingFeeOptions={
  first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;kind:'CANCEL'|'CPFP';fee_policy:FundingFeePolicy;
  fee_cap:string;min_fee_increment_sat:string;min_net_amount:string;return_script:string;local_abort:boolean;
  input_locators:readonly IsolatedInputLocator[];max_quote_age_seconds:string;
  approve:(request:Readonly<{operation:'STAGE_FUNDING_FEE';context:string;review:ObjectValue}>)=>boolean|Promise<boolean>;
  signer:(request:Readonly<{context_json:string;frozen_request_json:string;local_author_pubkey:string;frozen_at_utc:string;parameters_json:string;approval_context:string;template:ObjectValue}>)=>FundingFeeSignature[]|Promise<FundingFeeSignature[]>;
  clock?:()=>string;signal?:AbortSignal;
};
const bad=()=>Error('invalid browser funding fee authority or current quote');
function obj(v:unknown):ObjectValue{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as ObjectValue;}
function fields(v:unknown,names:string[]):ObjectValue{const o=obj(v);if(Object.keys(o).sort().join('\0')!==[...names].sort().join('\0'))throw bad();return o;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);}

function same(a:unknown,b:unknown):boolean{return canonicalJson(a)===canonicalJson(b);}
function freeze<T>(v:T):T{if(v&&typeof v==='object'){for(const c of Object.values(v))freeze(c);Object.freeze(v);}return v;}
async function digest(domain:string,value:unknown):Promise<string>{const enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(domain))),plain=enc.encode(canonicalJson(value)),all=new Uint8Array(64+plain.length);all.set(tag);all.set(tag,32);all.set(plain,64);try{return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',all)),b=>b.toString(16).padStart(2,'0')).join('');}finally{plain.fill(0);all.fill(0);}}
function source(snapshot:BrowserSwapSnapshot,verifier:FundingFeeVerifier){
  const m=snapshot.private_material,context=m.signed_context_json,actor=m.local_author_pubkey,frozen=obj(m.frozen_funding);
  if(typeof context!=='string'||typeof actor!=='string'||!snapshot.state.ready_sent||!snapshot.state.peer_ready||!snapshot.state.watch_installed||!snapshot.state.funding_released)throw bad();
  const binding=obj(JSON.parse(verifier.validate_frozen_browser_funding(context,frozen.request_json as string,actor,frozen.frozen_at_utc as string)));
  if(Object.entries(binding).some(([k,v])=>!same(frozen[k],v))||binding.trade_id!==snapshot.trade_id||binding.agreement_id!==snapshot.agreement_id||binding.leg!==(snapshot.state.role==='Initiator'?'first':'second'))throw bad();
  const control=verifier.BrowserSwapState.recover(context,actor,JSON.stringify(snapshot.runtime.control));
  try{const meta=obj(JSON.parse(control.snapshot())),state=obj(obj(snapshot.runtime.control).state);if(meta.trade_id!==snapshot.trade_id||meta.agreement_id!==snapshot.agreement_id||Object.entries(snapshot.state).some(([k,v])=>k!=='recovery_only'&&state[k]!==v))throw bad();}finally{control.free();}
  const transcript=obj(JSON.parse(context)),request=obj(JSON.parse(frozen.request_json as string)),funding=obj(request.funding),terms=obj(obj(transcript.accept).payload).settlement;
  // Frozen funds retain their recovery obligations after negotiation message expiry.
  const acceptedAt=[transcript.order,transcript.take,transcript.accept].reduce<bigint>((at,event)=>{const created=uint(obj(event).created_at);return created>at?created:at;},0n);
  const contracts=obj(JSON.parse(verifier.validate_swap_agreement(JSON.stringify(transcript.order),JSON.stringify(transcript.take),JSON.stringify(transcript.accept),JSON.stringify(transcript.asset_limits),String(acceptedAt))));
  const ready=[funding.initiator_ready,funding.participant_ready];
  if(!same(JSON.parse(snapshot.runtime.local_ready_json as string),ready.find(r=>obj(r).author_pubkey===actor))||!same(JSON.parse(snapshot.runtime.peer_ready_json as string),ready.find(r=>obj(r).author_pubkey!==actor)))throw bad();
  return {context,actor,frozen,binding,request,funding,terms:obj(terms),contracts,leg:binding.leg as 'first'|'second'};
}
function policy(v:unknown):FundingFeePolicy{
  const p=fields(v,['target_blocks','min_sat_per_kvb','max_sat_per_kvb','require_estimate']),target=uint(p.target_blocks),floor=uint(p.min_sat_per_kvb),cap=uint(p.max_sat_per_kvb);
  if(typeof p.require_estimate!=='boolean'||target===0n||target>1008n||floor===0n||floor>cap||cap>2100000000000000n)throw bad();return p as FundingFeePolicy;
}
function template(s:ReturnType<typeof source>,verifier:FundingFeeVerifier,parameters:unknown):ObjectValue{return obj(JSON.parse(verifier.build_browser_funding_fee(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(parameters))));}
function validateRecord(s:ReturnType<typeof source>,verifier:FundingFeeVerifier,record:unknown,signatures:unknown):ObjectValue{
  const r=obj(record),p=r.parameters,b=template(s,verifier,p),checked=obj(JSON.parse(verifier.finalize_browser_funding_fee(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(p),b.unsigned_tx_hex as string,JSON.stringify(signatures))));
  if(!same(r,checked)||uint(r.vsize)>uint(b.max_vsize)||uint(r.vsize)===0n)throw bad();return checked;
}
function electrumRate(value:unknown,p:FundingFeePolicy,tip:ObjectValue):bigint{
  const hint=fields(value,['source','requested_blocks',...Object.keys(tip),'estimate','funds_authorized','broadcast_authorized','secret_exposure_authorized']);
  if(hint.source!=='electrum_fee_quote'||hint.requested_blocks!==p.target_blocks||hint.funds_authorized!==false||hint.broadcast_authorized!==false||hint.secret_exposure_authorized!==false||!Object.entries(tip).every(([k,v])=>hint[k]===v))throw bad();
  const floor=uint(p.min_sat_per_kvb);
  if(hint.estimate===null){if(p.require_estimate)throw bad();return floor;}
  const estimate=fields(hint.estimate,['blocks','sat_per_kvb']),rate=uint(estimate.sat_per_kvb),blocks=uint(estimate.blocks);
  if(blocks===0n||blocks>uint(p.target_blocks)||rate===0n||rate>uint(p.max_sat_per_kvb))throw bad();
  return rate>floor?rate:floor;
}
function requiredElectrumFee(kind:unknown,rate:bigint,size:bigint,oldSize:bigint,oldFee:bigint,increment:bigint,prior:FundingFeeCandidate[]):bigint{
  const child=(rate*size+999n)/1000n;
  const packageFee=kind==='CPFP'?(rate*(oldSize+size)+999n)/1000n-oldFee:oldFee+increment;
  return prior.filter(c=>c.review.kind===kind).reduce((max,c)=>{
    const next=uint(c.record.fee_sat)+increment;
    return next>max?next:max;
  },[child,packageFee,increment].reduce((max,fee)=>fee>max?fee:max));
}
function cpfpChange(s:ReturnType<typeof source>,inputs:ObjectValue[],oldFee:bigint){
  const amount=inputs.reduce((total,input)=>total+uint(input.amount),0n)-uint(obj(s.terms[s.leg]).amount)-oldFee;
  if(amount<546n)throw bad();
  return {txid:s.frozen.txid,wtxid:s.frozen.wtxid,vout:'1',amount_sat:String(amount),script_pubkey:s.funding.change_script};
}
function validateQuote(s:ReturnType<typeof source>,verifier:FundingFeeVerifier,r:ObjectValue,record:ObjectValue,prior:FundingFeeCandidate[],dispatch=false):void{
  const q=fields(r.quote,['parameters','required_fee_sat','effective_sat_per_kvb','max_vsize','funding_observation','tips','pool','inputs','ancestors','package_hint','change','fee_hint']);
  const p=policy(r.fee_policy),parameters=obj(record.parameters),built=template(s,verifier,parameters),size=uint(built.max_vsize),oldFee=uint(built.frozen_funding_fee_sat),oldSize=uint(built.frozen_funding_vsize),increment=uint(r.min_fee_increment_sat);
  if(increment===0n||increment>uint(parameters.fee_cap)||q.max_vsize!==built.max_vsize||!same(q.parameters,parameters)||prior.some(c=>c.review.kind==='CANCEL')&&r.kind==='CPFP')throw bad();
  const tips=fields(q.tips,['first','second']);
  for(const leg of ['first','second']){
    const tip=fields(tips[leg],['profile','tip_hash','height','mtp','chainwork']);
    if(tip.profile!==obj(s.terms[leg]).chain_profile||typeof tip.tip_hash!=='string'||!/^[0-9a-f]{64}$/.test(tip.tip_hash)||typeof tip.chainwork!=='string'||!/^[0-9a-f]{64}$/.test(tip.chainwork)||uint(tip.height)===0n)throw bad();uint(tip.mtp);
  }
  const tip=obj(tips[s.leg]),tipFields={tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork};
  const observation=fields(q.funding_observation,['status','txid','wtxid','tip_hash']);
  if(!same(observation,{status:'not_observed',txid:s.frozen.txid,wtxid:s.frozen.wtxid,tip_hash:tip.tip_hash}))throw bad();
  const inputs=s.funding.inputs as ObjectValue[];
  if(!Array.isArray(q.inputs)||q.inputs.length!==inputs.length||!Array.isArray(r.input_locators)||r.input_locators.length!==inputs.length)throw bad();
  if(q.pool===null){
    const cpfp=r.kind==='CPFP';
    if(q.ancestors!==null||q.package_hint!==null||
      (cpfp?!same(q.change,cpfpChange(s,inputs,oldFee)):q.change!==null||
        (dispatch?uint(parameters.min_fee_increment_sat)>increment:parameters.min_fee_increment_sat!==r.min_fee_increment_sat)))throw bad();
    const height=uint(tip.height),oppositeHeight=uint(obj(tips[s.leg==='first'?'second':'first']).height),depth=uint(obj(s.request.policy).min_root_depth);
    for(let i=0;i<inputs.length;i++){
      const input=inputs[i],locator=fields(r.input_locators[i],['root_height','root_vout','outpoint_txid','outpoint_vout','steps']),
        out=fields(q.inputs[i],['txid','vout','amount_sat','script_pubkey','creation_height','creation_block_hash','confirmations','is_coinbase']);
      const root=uint(locator.root_height),creation=uint(out.creation_height);
      if(root===0n||root>height||root>oppositeHeight||height-root+1n<depth||oppositeHeight-root+1n<depth||uint(locator.root_vout)>0xffffffffn||
        locator.outpoint_txid!==input.txid||locator.outpoint_vout!==input.vout||out.txid!==input.txid||out.vout!==input.vout||out.amount_sat!==input.amount||
        out.script_pubkey!==input.script_pubkey||creation<root||creation>height||uint(out.confirmations)!==height-creation+1n||
        typeof out.creation_block_hash!=='string'||!/^[0-9a-f]{64}$/.test(out.creation_block_hash)||!Array.isArray(locator.steps)||locator.steps.length>128||
        out.is_coinbase!==(locator.steps.length===0))throw bad();
      let previous=root;
      for(const step of locator.steps){const row=fields(step,['txid','height','next_output_vout']),h=uint(row.height);
        if(typeof row.txid!=='string'||!/^[0-9a-f]{64}$/.test(row.txid)||h<previous||h>height||uint(row.next_output_vout)>0xffffffffn)throw bad();previous=h;}
      const end=locator.steps.at(-1);
      if(creation!==previous||(end?end.txid!==out.txid||end.next_output_vout!==out.vout:locator.root_vout!==out.vout))throw bad();
    }
    const rate=electrumRate(q.fee_hint,p,tipFields),required=requiredElectrumFee(r.kind,rate,size,oldSize,oldFee,increment,prior),
      cutoff=uint(obj(s.terms.deadlines)[s.leg==='first'?'first_funding_utc':'second_funding_utc']),uncertainty=uint(obj(s.terms.risk).clock_uncertainty_seconds);
    if(q.effective_sat_per_kvb!==String(rate)||q.required_fee_sat!==String(required)||(dispatch?uint(record.fee_sat)<required:uint(record.fee_sat)!==required)||
      required>uint(parameters.fee_cap)||cpfp&&uint(r.reviewed_at_utc)+uncertainty>=cutoff||
      r.termination==='CUTOFF_PASSED'&&uint(r.reviewed_at_utc)<cutoff+uncertainty)throw bad();
    return;
  }
  const pool=fields(q.pool,['source',...Object.keys(tipFields),'node_version','mempool_sequence','rbf','txids','funds_authorized','broadcast_authorized','secret_exposure_authorized']);
  if(pool.source!=='core_mempool_snapshot_hint'||pool.funds_authorized!==false||pool.broadcast_authorized!==false||pool.secret_exposure_authorized!==false||pool.rbf!=='always'||!['310100','290400'].includes(pool.node_version as string)||!Object.entries(tipFields).every(([k,v])=>pool[k]===v)||!Array.isArray(pool.txids)||pool.txids.length>256||pool.txids.some((id,i,a)=>typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id)||i>0&&(a[i-1] as string)>=id))throw bad();uint(pool.mempool_sequence);
  const shared={...tipFields,node_version:pool.node_version,mempool_sequence:pool.mempool_sequence,rbf:pool.rbf,funds_authorized:false,broadcast_authorized:false};
  const old={raw:s.frozen.signed_tx_hex,wtxid:s.frozen.wtxid,fee:oldFee,size:oldSize};
  const known=new Map<string,typeof old>([[s.frozen.txid as string,old]]),children=new Map<string,ObjectValue>();
  for(const c of prior){if(c.review.kind==='CANCEL')known.set(c.record.txid as string,{raw:c.record.signed_tx_hex,wtxid:c.record.wtxid,fee:uint(c.record.fee_sat),size:uint(c.record.vsize)});else children.set(c.record.txid as string,c.record);}
  let conflict:string|undefined;
  const outpoint=(value:unknown,txid:unknown,vout:unknown)=>{
    const h=fields(value,['source','txid','vout',...Object.keys(shared),'chain_utxo','mempool_utxo','spend']);
    if(h.source!=='core_outpoint_hint'||h.txid!==txid||h.vout!==vout||!Object.entries(shared).every(([k,v])=>h[k]===v))throw bad();return h;
  };
  for(let i=0;i<inputs.length;i++){
    const input=inputs[i],locator=fields(r.input_locators[i],['root_height','root_vout','outpoint_txid','outpoint_vout','steps']),h=outpoint(q.inputs[i],input.txid,input.vout),u=fields(h.chain_utxo,['amount_sat','script_pubkey','confirmations','coinbase']);
    if(locator.outpoint_txid!==input.txid||locator.outpoint_vout!==input.vout||uint(locator.root_height)===0n||uint(locator.root_vout)>0xffffffffn||!Array.isArray(locator.steps)||locator.steps.length>256||u.amount_sat!==input.amount||u.script_pubkey!==input.script_pubkey||uint(u.confirmations)===0n||typeof u.coinbase!=='boolean')throw bad();
    for(const step of locator.steps){const st=fields(step,['txid','height','next_output_vout']);if(typeof st.txid!=='string'||!/^[0-9a-f]{64}$/.test(st.txid)||uint(st.height)===0n||uint(st.next_output_vout)>0xffffffffn)throw bad();}
    if(h.spend!==null){const spend=fields(h.spend,['txid','wtxid','raw_hex']),k=known.get(spend.txid as string);if(!k||!pool.txids.includes(spend.txid)||h.mempool_utxo!==null||!same(spend,{txid:spend.txid,wtxid:k.wtxid,raw_hex:k.raw})||conflict!==undefined&&conflict!==spend.txid)throw bad();conflict=spend.txid as string;}
    else if(!same(h.mempool_utxo,u)||conflict!==undefined)throw bad();
  }
  if(conflict!==undefined&&q.inputs.some(h=>obj(obj(h).spend).txid!==conflict))throw bad();
  let ancestors:ObjectValue|null=null,predecessor:typeof old|undefined;
  if(r.kind==='CPFP'){
    if(conflict!==s.frozen.txid)throw bad();
    ancestors=fields(q.ancestors,['source','txid',...Object.keys(shared),'base_fee_sat','base_vsize','ancestor_fee_sat','ancestor_vsize','ancestor_count']);
    const count=uint(ancestors.ancestor_count),fee=uint(ancestors.ancestor_fee_sat),vsize=uint(ancestors.ancestor_vsize);
    if(ancestors.source!=='core_mempool_ancestors_hint'||ancestors.txid!==s.frozen.txid||!Object.entries(shared).every(([k,v])=>ancestors![k]===v)||uint(ancestors.base_fee_sat)!==oldFee||uint(ancestors.base_vsize)!==oldSize||count===0n||count>256n||fee<oldFee||vsize<oldSize||vsize>count*1000000n||count===1n&&(fee!==oldFee||vsize!==oldSize))throw bad();
    const change=outpoint(q.change,s.frozen.txid,'1'),output={amount_sat:String(inputs.reduce((n,i)=>n+uint(i.amount),0n)-uint(obj(s.terms[s.leg]).amount)-oldFee),script_pubkey:s.funding.change_script,confirmations:'0',coinbase:false};
    if(change.chain_utxo!==null)throw bad();
    if(change.spend!==null){const spend=fields(change.spend,['txid','wtxid','raw_hex']),c=children.get(spend.txid as string);if(!c||change.mempool_utxo!==null||!pool.txids.includes(spend.txid)||spend.raw_hex!==c.signed_tx_hex||spend.wtxid!==c.wtxid)throw bad();predecessor={raw:c.signed_tx_hex,wtxid:c.wtxid,fee:uint(c.fee_sat),size:uint(c.vsize)};}
    else if(!same(change.mempool_utxo,output))throw bad();
  }else{if(q.ancestors!==null||q.change!==null||(dispatch?uint(parameters.min_fee_increment_sat)>uint(r.min_fee_increment_sat):parameters.min_fee_increment_sat!==r.min_fee_increment_sat))throw bad();if(conflict)predecessor=known.get(conflict);}
  const hint=fields(q.fee_hint,['source','requested_blocks',...Object.keys(tipFields),'mempool_min_sat_per_kvb','relay_min_sat_per_kvb','estimate','funds_authorized','broadcast_authorized','secret_exposure_authorized']);
  if(hint.source!=='core_fee_policy_hint'||hint.requested_blocks!==p.target_blocks||hint.funds_authorized!==false||hint.broadcast_authorized!==false||hint.secret_exposure_authorized!==false||!Object.entries(tipFields).every(([k,v])=>hint[k]===v))throw bad();
  let rate=uint(p.min_sat_per_kvb);const rates=[uint(hint.mempool_min_sat_per_kvb),uint(hint.relay_min_sat_per_kvb)];
  if(hint.estimate===null){if(p.require_estimate)throw bad();}else{const estimate=fields(hint.estimate,['blocks','sat_per_kvb']);if(uint(estimate.blocks)===0n||uint(estimate.blocks)>uint(p.target_blocks)||uint(estimate.sat_per_kvb)===0n)throw bad();rates.push(uint(estimate.sat_per_kvb));}
  for(const n of rates){if(n>uint(p.max_sat_per_kvb))throw bad();if(n>rate)rate=n;}
  let required=(rate*size+999n)/1000n;const seed=r.kind==='CPFP'?increment:oldFee+increment;if(seed>required)required=seed;
  if(ancestors){const n=(rate*(uint(ancestors.ancestor_vsize)+size)+999n)/1000n-uint(ancestors.ancestor_fee_sat);if(n>required)required=n;}
  if(predecessor){const pack=fields(q.package_hint,['source','txid',...Object.keys(shared),'base_fee_sat','package_fee_sat','package_count']);
    const expected=r.kind==='CPFP'?obj(obj(q.change).spend).txid:conflict;
    if(pack.source!=='core_mempool_package_hint'||pack.txid!==expected||!Object.entries(shared).every(([k,v])=>pack[k]===v)||uint(pack.base_fee_sat)!==predecessor.fee||uint(pack.package_fee_sat)<predecessor.fee||uint(pack.package_count)===0n||uint(pack.package_count)>256n)throw bad();
    const n=uint(pack.package_fee_sat)+increment,higher=predecessor.fee*size/predecessor.size+1n;if(n>required)required=n;if(higher>required)required=higher;
  }else if(q.package_hint!==null)throw bad();
  for(const c of prior.filter(c=>c.review.kind===r.kind)){const n=uint(c.record.fee_sat)+increment;if(n>required)required=n;}
  const cutoff=uint(obj(s.terms.deadlines)[s.leg==='first'?'first_funding_utc':'second_funding_utc']),uncertainty=uint(obj(s.terms.risk).clock_uncertainty_seconds),at=uint(r.reviewed_at_utc);
  if(q.effective_sat_per_kvb!==String(rate)||q.required_fee_sat!==String(required)||(dispatch?uint(record.fee_sat)<required:uint(record.fee_sat)!==required)||required>uint(parameters.fee_cap)||r.kind==='CPFP'&&at+uncertainty>=cutoff||r.termination==='CUTOFF_PASSED'&&at<cutoff+uncertainty)throw bad();
}
export async function validateFundingFeeHistory(snapshot:BrowserSwapSnapshot,verifier:FundingFeeVerifier,revision:string,epoch:string):Promise<void>{
  const records=snapshot.private_material.funding_fee_candidates;if(records===undefined){if(['funding_fee_termination','funding_fee_attempts','funding_fee_deliveries'].some(k=>snapshot.private_material[k]!==undefined))throw bad();return;}
  if(!Array.isArray(records)||!records.length||records.length>128)throw bad();
  const s=source(snapshot,verifier);let previousRevision=0n;const contexts=new Set<string>();
  for(const value of records){
    const c=fields(value,['review','context','record','signatures']),r=fields(c.review,['format','trade_id','agreement_id','local_author_pubkey','leg','journal_revision','writer_epoch','state_digest','nonce','kind','termination','quote','input_locators','fee_policy','max_quote_age_seconds','min_fee_increment_sat','reviewed_at_utc','expires_at_utc']);
    if(r.format!=='purity-browser-funding-fee-review-v1'||r.trade_id!==snapshot.trade_id||r.agreement_id!==snapshot.agreement_id||r.local_author_pubkey!==s.actor||r.leg!==s.leg||uint(r.journal_revision)<=previousRevision||uint(r.journal_revision)>=uint(revision)||uint(r.writer_epoch)===0n||uint(r.writer_epoch)>uint(epoch)||typeof r.nonce!=='string'||!/^[0-9a-f]{64}$/.test(r.nonce)||typeof r.state_digest!=='string'||!/^[0-9a-f]{64}$/.test(r.state_digest)||c.context!==await digest('Purity/BrowserFundingFeeCandidate/v1',r)||contexts.has(c.context as string)||!['CPFP','CANCEL'].includes(r.kind as string))throw bad();
    const record=validateRecord(s,verifier,c.record,c.signatures),parameters=obj(record.parameters),q=obj(r.quote);
    if(parameters.kind!==r.kind||record.leg!==s.leg||record.frozen_funding_txid!==s.frozen.txid||uint(q.required_fee_sat)>uint(record.fee_sat)||uint(r.reviewed_at_utc)>uint(r.expires_at_utc)||uint(r.expires_at_utc)-uint(r.reviewed_at_utc)>uint(r.max_quote_age_seconds)||uint(r.max_quote_age_seconds)===0n||uint(r.max_quote_age_seconds)>30n||!same(q.parameters,parameters)||r.kind==='CANCEL'&&!['LOCAL_ABORT','CUTOFF_PASSED'].includes(r.termination as string)||r.kind==='CPFP'&&r.termination!==null)throw bad();
    validateQuote(s,verifier,r,record,records.slice(0,records.indexOf(value)) as FundingFeeCandidate[]);previousRevision=uint(r.journal_revision);contexts.add(c.context as string);
  }
  const cancel=records.find(c=>obj(obj(c).review).kind==='CANCEL');
  const termination=snapshot.private_material.funding_fee_termination;
  if(cancel){const c=obj(cancel),r=obj(c.review);if((!snapshot.state.recovery_only&&!Array.isArray(snapshot.private_material.recovery_authorizations))||!same(termination,{format:'purity-browser-funding-fee-termination-v1',candidate_context:c.context,reason:r.termination,terminated_at_utc:r.reviewed_at_utc}))throw bad();}
  else if(termination!==undefined)throw bad();
  await validateDispatchHistory(snapshot,verifier,revision,epoch,s,records as unknown as FundingFeeCandidate[]);
}
async function validateDispatchHistory(snapshot:BrowserSwapSnapshot,verifier:FundingFeeVerifier,revision:string,epoch:string,s:ReturnType<typeof source>,candidates:FundingFeeCandidate[]):Promise<void>{
  const attempts=snapshot.private_material.funding_fee_attempts,deliveries=snapshot.private_material.funding_fee_deliveries;
  if(attempts===undefined){if(deliveries!==undefined)throw bad();return;}
  if(!Array.isArray(attempts)||!attempts.length||attempts.length>128||deliveries!==undefined&&(!Array.isArray(deliveries)||deliveries.length>attempts.length))throw bad();
  let previous=0n;const contexts=new Map<string,ObjectValue>();
  for(const item of attempts){
    const a=fields(item,['review','context']),r=fields(a.review,['format','trade_id','agreement_id','local_author_pubkey','leg','journal_revision','writer_epoch','state_digest','nonce','kind','termination','quote','input_locators','fee_policy','max_quote_age_seconds','min_fee_increment_sat','reviewed_at_utc','expires_at_utc','candidate_context','max_fee_sat']);
    const index=candidates.findIndex(c=>c.context===r.candidate_context),c=candidates[index];
    if(!c||r.format!=='purity-browser-funding-fee-dispatch-v1'||r.trade_id!==snapshot.trade_id||r.agreement_id!==snapshot.agreement_id||r.local_author_pubkey!==s.actor||r.leg!==s.leg||r.kind!==c.review.kind||r.termination!==c.review.termination||uint(r.journal_revision)<=previous||uint(r.journal_revision)>=uint(revision)||uint(r.journal_revision)<=uint(c.review.journal_revision)||candidates[index+1]&&uint(candidates[index+1].review.journal_revision)<=uint(r.journal_revision)||uint(r.writer_epoch)===0n||uint(r.writer_epoch)>uint(epoch)||typeof r.nonce!=='string'||!/^[0-9a-f]{64}$/.test(r.nonce)||typeof r.state_digest!=='string'||!/^[0-9a-f]{64}$/.test(r.state_digest)||a.context!==await digest('Purity/BrowserFundingFeeDispatch/v1',r)||contexts.has(a.context as string)||!same(r.input_locators,c.review.input_locators)||uint(r.min_fee_increment_sat)<uint(c.review.min_fee_increment_sat)||uint(r.max_fee_sat)<uint(c.record.fee_sat)||uint(r.max_fee_sat)>2100000000000000n||uint(r.max_quote_age_seconds)===0n||uint(r.max_quote_age_seconds)>30n||uint(r.reviewed_at_utc)<uint(c.review.reviewed_at_utc)||uint(r.reviewed_at_utc)>uint(r.expires_at_utc)||uint(r.expires_at_utc)-uint(r.reviewed_at_utc)>uint(r.max_quote_age_seconds))throw bad();
    validateQuote(s,verifier,r,c.record,candidates.slice(0,index),true);previous=uint(r.journal_revision);contexts.set(a.context as string,r);
  }
  const seen=new Set<string>();
  for(const item of (deliveries??[]) as unknown[]){
    const d=fields(item,['attempt_context','observed_at_utc','result']),r=contexts.get(d.attempt_context as string),result=obj(d.result);
    if(!r||seen.has(d.attempt_context as string)||uint(d.observed_at_utc)<uint(r.reviewed_at_utc)||!['accepted','rejected','unknown'].includes(result.state as string)||!same(Object.keys(result).sort(),(result.state==='rejected'?['code','state','txid']:['state','txid']))||result.state==='rejected'&&(typeof result.code!=='number'||!Number.isSafeInteger(result.code))||result.txid!==candidates.find(c=>c.context===r.candidate_context)!.record.txid)throw bad();seen.add(d.attempt_context as string);
  }
}
async function bounded<T>(run:()=>T|Promise<T>,signal:AbortSignal|undefined,live:()=>unknown):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;let abort=()=>{};const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(bad());signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(abort,30000);if(signal?.aborted)abort();});
  try{live();const result=await Promise.race([Promise.resolve().then(()=>{live();return run();}),cancelled]);live();return result;}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
async function fundingFeeScope(snapshot:BrowserSwapSnapshot,revision:string,epoch:string,verifier:FundingFeeVerifier,options:Omit<FundingFeeOptions,'approve'|'signer'>,check:()=>Promise<void>,selected?:FundingFeeCandidate){
  options={...options,input_locators:freeze(structuredClone(options.input_locators)),fee_policy:freeze(structuredClone(options.fee_policy)),signal:AbortSignal.any([...(options.signal?[options.signal]:[]),AbortSignal.timeout(30000)])};
  const s=source(snapshot,verifier),readers={first:options.first_backend,second:options.second_backend};
  if(snapshot.state.settled||snapshot.state.secret_exposure_possible||['observed_secret','observed_mempool_preimage','first_reveal_exposure','queued_first_redeem'].some(k=>snapshot.private_material[k]!==undefined)||Object.keys(snapshot.private_material).some(k=>k.startsWith('funding_confirmation_'))||snapshot.runtime.public_secret_observed!==undefined||snapshot.runtime.public_mempool_preimage_observed!==undefined)throw bad();
  if(readers.first===readers.second||!Object.entries(readers).every(([leg,r])=>r instanceof BrowserChainBackend&&r.usesVerifier(verifier,obj(s.terms[leg]).chain_profile as string)))throw bad();
  if(options.kind==='CPFP'&&(snapshot.state.recovery_only||snapshot.private_material.funding_fee_termination!==undefined))throw bad();
  const p=policy(structuredClone(options.fee_policy)),cap=uint(options.fee_cap),increment=uint(options.min_fee_increment_sat),age=uint(options.max_quote_age_seconds),minNet=uint(options.min_net_amount);
  if(cap===0n||cap>2100000000000000n||increment===0n||increment>cap||minNet<546n||age===0n||age>30n)throw bad();
  await validateFundingFeeHistory(snapshot,verifier,String(uint(revision)+1n),epoch);
  const inputList=s.funding.inputs;if(!Array.isArray(inputList)||!Array.isArray(options.input_locators)||options.input_locators.length!==inputList.length||options.input_locators.some((l,i)=>l.outpoint_txid!==obj(inputList[i]).txid||l.outpoint_vout!==obj(inputList[i]).vout))throw bad();
  const clock=options.clock??(()=>readers[s.leg].currentUtc()),start=performance.now();let last=uint(clock()),lastReader={first:uint(readers.first.currentUtc()),second:uint(readers.second.currentUtc())},expiry:bigint|undefined;
  const uncertainty=uint(obj(s.terms.risk).clock_uncertainty_seconds),cutoff=uint(obj(s.terms.deadlines)[s.leg==='first'?'first_funding_utc':'second_funding_utc']);
  const live=()=>{
    const now=uint(clock()),a=uint(readers.first.currentUtc()),b=uint(readers.second.currentUtc());
    if(options.signal?.aborted||performance.now()-start>=30000||now<last||a<lastReader.first||b<lastReader.second||[a,b].some(n=>(n>now?n-now:now-n)>uncertainty)||expiry!==undefined&&(now>expiry||a>expiry||b>expiry))throw bad();
    last=now;lastReader={first:a,second:b};if(options.kind==='CPFP'&&[now,a,b].some(n=>n+uncertainty>=cutoff))throw bad();return String(now);
  };
  const begun=uint(live()),termination=options.kind==='CPFP'?null:options.local_abort?'LOCAL_ABORT':begun>=cutoff+uncertainty?'CUTOFF_PASSED':undefined;
  if(termination===undefined)throw bad();
  const snapshots={first:await readers.first.getVerifiedSnapshot(options.signal),second:await readers.second.getVerifiedSnapshot(options.signal)};
  live();await check();const own=readers[s.leg],other=readers[s.leg==='first'?'second':'first'],ownSnapshot=snapshots[s.leg],otherSnapshot=snapshots[s.leg==='first'?'second':'first'];
  const seed=options.kind==='CPFP'?increment:uint(s.funding.fee_sat)+increment;
  const params=(fee:bigint)=>options.kind==='CPFP'?{kind:'CPFP',fee_sat:String(fee),fee_cap:options.fee_cap,min_net_amount:options.min_net_amount}:{kind:'CANCEL',fee_sat:String(fee),fee_cap:options.fee_cap,min_fee_increment_sat:options.min_fee_increment_sat,return_script:options.return_script};
  const fixed=selected?obj(selected.record.parameters):undefined;
  const initialTemplate=template(s,verifier,fixed??params(seed)),size=uint(initialTemplate.max_vsize),oldSize=uint(initialTemplate.frozen_funding_vsize),oldFee=uint(initialTemplate.frozen_funding_fee_sat);
  if(size===0n||size>400000n||oldSize===0n||oldSize>400000n||oldFee!==uint(s.funding.fee_sat))throw bad();
  const all=(snapshot.private_material.funding_fee_candidates??[]) as unknown as FundingFeeCandidate[];
  const prior=selected?all.slice(0,-1):all;
  const cpfp=options.kind==='CPFP',pending=cpfp?s.frozen.signed_tx_hex as string:undefined;
  const read=async()=>{
    live();await check();
    for(const leg of ['first','second'] as const){const tip=(await readers[leg].getVerifiedSnapshot(options.signal)).tip;if(!same([tip.profile,tip.tip_hash,tip.height,tip.mtp,tip.chainwork],[snapshots[leg].tip.profile,snapshots[leg].tip.tip_hash,snapshots[leg].tip.height,snapshots[leg].tip.mtp,snapshots[leg].tip.chainwork]))throw bad();}
    const observation=await own.getFundingObservation(ownSnapshot,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,obj(s.contracts[s.leg]).script_pubkey as string,'1',options.signal);
    if(observation.status!=='not_observed')throw bad();
    const funding_observation={status:observation.status,txid:observation.txid,wtxid:observation.wtxid,tip_hash:observation.tip_hash},
      tips=Object.fromEntries(Object.entries(snapshots).map(([leg,snap])=>[leg,{profile:snap.tip.profile,tip_hash:snap.tip.tip_hash,height:snap.tip.height,mtp:snap.tip.mtp,chainwork:snap.tip.chainwork}]));
    const isolationPolicy={min_root_height:'0',min_root_depth:String(obj(s.request.policy).min_root_depth)};
    const inputs=[];
    let proofExpiry=uint(observation.expires_at_utc);
    for(let i=0;i<inputList.length;i++){
      const input=obj(inputList[i]),evidence=await own.getIsolatedInputEvidence(ownSnapshot,other,otherSnapshot,options.input_locators[i],isolationPolicy,options.signal,pending),
        proof=evidence.consumption;
      if(proof.chain_status!=='no_confirmed_spend'||proof.amount_sat!==input.amount||proof.script_pubkey!==input.script_pubkey||
        (cpfp?!same(evidence.pending_spender,{txid:s.frozen.txid,wtxid:s.frozen.wtxid}):evidence.pending_spender!==undefined))throw bad();
      inputs.push({txid:proof.txid,vout:proof.vout,amount_sat:proof.amount_sat,script_pubkey:proof.script_pubkey,creation_height:proof.creation_height,
        creation_block_hash:proof.creation_block_hash,confirmations:proof.confirmations,is_coinbase:proof.is_coinbase});
      if(uint(evidence.expires_at_utc)<proofExpiry)proofExpiry=uint(evidence.expires_at_utc);
    }
    const change=cpfp?await own.getAvailableCpfpChange(ownSnapshot,{txid:s.frozen.txid as string,raw:pending!,script:s.funding.change_script as string},options.signal):null;
    if(cpfp&&!same(change,cpfpChange(s,inputList as ObjectValue[],oldFee)))throw bad();
    const tip=ownSnapshot.tip,hint=await own.getFundingSigningFeeHint(ownSnapshot,p.target_blocks,options.signal),
      rate=electrumRate(hint,p,{tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork}),
      required=requiredElectrumFee(options.kind,rate,size,oldSize,oldFee,increment,prior);
    if(required>cap||selected&&required>uint(selected.record.fee_sat))throw bad();
    live();await check();if(expiry===undefined)expiry=begun+age<proofExpiry?begun+age:proofExpiry;live();
    return freeze({parameters:fixed??params(required),required_fee_sat:String(required),effective_sat_per_kvb:String(rate),max_vsize:String(size),
      funding_observation,tips,pool:null,inputs,ancestors:null,package_hint:null,change,fee_hint:hint});
  };
  const quote=await read(),built=freeze(template(s,verifier,quote.parameters));
  const review=freeze({format:'purity-browser-funding-fee-review-v1',trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,local_author_pubkey:s.actor,leg:s.leg,journal_revision:revision,writer_epoch:epoch,state_digest:await digest('Purity/LocalRecoveryState/v1',snapshot),nonce:Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''),kind:options.kind,termination,quote,input_locators:structuredClone(options.input_locators),fee_policy:p,max_quote_age_seconds:options.max_quote_age_seconds,min_fee_increment_sat:options.min_fee_increment_sat,reviewed_at_utc:live(),expires_at_utc:String(expiry)});
  const revalidate=async()=>{if(!same(await read(),quote))throw bad();live();await check();};
  return {s,own,ownSnapshot,quote,built,review,live,revalidate,signal:options.signal};
}
export async function prepareFundingFee(snapshot:BrowserSwapSnapshot,revision:string,epoch:string,verifier:FundingFeeVerifier,options:FundingFeeOptions,check:()=>Promise<void>){
  const allowed=['first_backend','second_backend','kind','fee_policy','fee_cap','min_fee_increment_sat','min_net_amount','return_script','local_abort','input_locators','max_quote_age_seconds','approve','signer','clock','signal'];
  if(Object.keys(options).some(k=>!allowed.includes(k))||!['CPFP','CANCEL'].includes(options.kind)||typeof options.local_abort!=='boolean'||typeof options.approve!=='function'||typeof options.signer!=='function'||options.clock!==undefined&&typeof options.clock!=='function')throw bad();
  options={...options};
  const {s,quote,built,review,live,revalidate,signal}=await fundingFeeScope(snapshot,revision,epoch,verifier,options,check);
  const context=await digest('Purity/BrowserFundingFeeCandidate/v1',review);
  if(await bounded(()=>options.approve(freeze({operation:'STAGE_FUNDING_FEE' as const,context,review})),signal,live)!==true)throw bad();await revalidate();
  const signatures=await bounded(()=>options.signer(freeze({context_json:s.context,frozen_request_json:s.frozen.request_json as string,local_author_pubkey:s.actor,frozen_at_utc:s.frozen.frozen_at_utc as string,parameters_json:JSON.stringify(quote.parameters),approval_context:context,template:built})),signal,live);
  const record=validateRecord(s,verifier,JSON.parse(verifier.finalize_browser_funding_fee(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(quote.parameters),built.unsigned_tx_hex as string,JSON.stringify(signatures))),signatures);
  await revalidate();return {candidate:{review,context,record,signatures} as FundingFeeCandidate,check:live,revalidate};
}
export type FundingFeeDispatchOptions={
  first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;candidate_context:string;fee_policy:FundingFeePolicy;
  max_fee_sat:string;min_fee_increment_sat:string;max_quote_age_seconds:string;
  approve:(request:Readonly<{operation:'BROADCAST_FUNDING_FEE';context:string;review:ObjectValue}>)=>boolean|Promise<boolean>;
  clock?:()=>string;signal?:AbortSignal;
};
export async function dispatchFundingFee(snapshot:BrowserSwapSnapshot,revision:string,epoch:string,verifier:FundingFeeVerifier,options:FundingFeeDispatchOptions,check:()=>Promise<void>,
  save:(field:'funding_fee_attempts'|'funding_fee_deliveries',value:unknown,gate:()=>void,revalidate:()=>Promise<void>)=>Promise<void>):Promise<FundingBroadcastOutcome>{
  if(Object.keys(options).some(k=>!['first_backend','second_backend','candidate_context','fee_policy','max_fee_sat','min_fee_increment_sat','max_quote_age_seconds','approve','clock','signal'].includes(k))||typeof options.approve!=='function'||options.clock!==undefined&&typeof options.clock!=='function')throw bad();
  options={...options,fee_policy:freeze(structuredClone(options.fee_policy))};
  await validateFundingFeeHistory(snapshot,verifier,revision,epoch);
  const candidates=snapshot.private_material.funding_fee_candidates;
  if(!Array.isArray(candidates)||!candidates.length)throw bad();
  const selected=obj(candidates.at(-1)) as FundingFeeCandidate,p=obj(selected.record.parameters),cap=uint(options.max_fee_sat),increment=uint(options.min_fee_increment_sat);
  if(selected.context!==options.candidate_context||cap===0n||cap>2100000000000000n||uint(selected.record.fee_sat)>cap||increment<uint(selected.review.min_fee_increment_sat)||!Array.isArray(snapshot.private_material.funding_fee_attempts??[])||(snapshot.private_material.funding_fee_attempts as unknown[]|undefined)?.length===128)throw bad();
  const scoped=await fundingFeeScope(snapshot,revision,epoch,verifier,{first_backend:options.first_backend,second_backend:options.second_backend,kind:p.kind as 'CPFP'|'CANCEL',fee_policy:options.fee_policy,fee_cap:options.max_fee_sat,min_fee_increment_sat:options.min_fee_increment_sat,min_net_amount:(p.min_net_amount??'546') as string,return_script:(p.return_script??'') as string,local_abort:selected.review.termination==='LOCAL_ABORT',input_locators:selected.review.input_locators as IsolatedInputLocator[],max_quote_age_seconds:options.max_quote_age_seconds,clock:options.clock,signal:options.signal},check,selected);
  const {s,review:base,live,revalidate,signal,own,ownSnapshot}=scoped;
  const review=freeze({...base,format:'purity-browser-funding-fee-dispatch-v1',candidate_context:selected.context,max_fee_sat:options.max_fee_sat}),context=await digest('Purity/BrowserFundingFeeDispatch/v1',review);
  if(uint(review.reviewed_at_utc)<uint(selected.review.reviewed_at_utc)||await bounded(()=>options.approve(freeze({operation:'BROADCAST_FUNDING_FEE' as const,context,review})),signal,live)!==true)throw bad();
  await revalidate();
  const result=await own.dispatchFundingFee(ownSnapshot,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,canonicalJson(selected.record),JSON.stringify(selected.signatures),options.fee_policy,review.expires_at_utc as string,
    async()=>{await revalidate();await save('funding_fee_attempts',{review,context},live,revalidate);},revalidate,()=>{live();},signal);
  await check();
  const observed=options.clock?.()??own.currentUtc();if(uint(observed)<uint(review.reviewed_at_utc))throw bad();
  await save('funding_fee_deliveries',{attempt_context:context,observed_at_utc:observed,result},()=>{},check);
  return result;
}
