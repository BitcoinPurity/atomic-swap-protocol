import {canonicalJson} from './canonical.js';
import {validateFundedRecoveryOrigin,type RecoveryOriginVerifier} from './recovery-origin.js';
import {validateRefundFeeAssessment} from './refund-policy.js';
import { BrowserChainBackend, type BrowserChainSnapshot, type ChainVerifier, type RefundPlan, type RefundRecord, type OutpointStatusHint, type ElectrumOutpointHint, type FundingObservation, type FundingFeePolicy, type FundingBroadcastOutcome, type CheckedRefundAssessment } from "./chain-backend.js";
import type { BrowserSwapSnapshot } from "./journal.js";
export type EmergencyRefundVerifier = ChainVerifier & RecoveryOriginVerifier & {
  validate_browser_negotiated_binding?(snapshot:string):string;
  validate_browser_preserved_metadata?(snapshot:string,revision:string,epoch:string):string;
  build_swap_spend(context:string,request:string):string;
  validate_browser_refund_record(context:string,request:string,actor:string,frozenAt:string,record:string):string;
  BrowserSwapState:{recover(context:string,actor:string,checkpoint:string):{snapshot():string;free():void}};
};
export type EmergencyRefundCandidate = {body:{review:Record<string,unknown>;record:RefundRecord};context:string;raw_hex:string;txid:string};
export type EmergencyRefundSignRequest = Readonly<{context_json:string;spend_request_json:string;unsigned_tx_hex:string;signing_pubkey:string;sighash:string;secret_hash:string;approval_context:string}>;
export type EmergencyRefundOptions = {
  backend:BrowserChainBackend;parameters_json:string;
  approve:(request:Readonly<{operation:"STAGE_EMERGENCY_REFUND";context:string;review:Readonly<Record<string,unknown>>}>)=>boolean|Promise<boolean>;
  signer:(request:EmergencyRefundSignRequest)=>string|Promise<string>;
  clock?:()=>string;signal?:AbortSignal;
};
export type RefundReplacementOptions = Omit<EmergencyRefundOptions,"approve"> & {min_fee_increment_sat:string;fee_policy:FundingFeePolicy;
  approve:(request:Readonly<{operation:"STAGE_REFUND_REPLACEMENT";context:string;review:Readonly<Record<string,unknown>>}>)=>boolean|Promise<boolean>};
type RefundPredecessor = {kind:"ordinary"|"emergency";context:string;txid:string;wtxid:string;fee_sat:string;vsize:string;raw_hex:string};
type RefundOutpointHint = OutpointStatusHint | ElectrumOutpointHint;
export type EmergencyRefundDispatchOptions = {backend:BrowserChainBackend;fee_policy:FundingFeePolicy;max_fee_sat:string;
  approve:(request:Readonly<{operation:"BROADCAST_EMERGENCY_REFUND"|"BROADCAST_REFUND_REPLACEMENT";context:string;review:Readonly<Record<string,unknown>>}>)=>boolean|Promise<boolean>;
  clock?:()=>string;signal?:AbortSignal;};
export type EmergencyRefundDispatchResult = FundingBroadcastOutcome | Readonly<{state:"observed_spend";txid:string;source:"confirmed_proof"|"mempool_hint";funds_authorized:false;broadcast_authorized:false}> | Readonly<{state:"unavailable";funds_authorized:false;broadcast_authorized:false}>;
const bad=()=>Error("invalid emergency refund authority");
function rejectPublicParticipantRefund(snapshot:BrowserSwapSnapshot){if(snapshot.state.role==="Participant"&&(snapshot.private_material.observed_secret!==undefined||snapshot.runtime.public_secret_observed!==undefined||snapshot.private_material.observed_mempool_preimage!==undefined||snapshot.runtime.public_mempool_preimage_observed!==undefined))throw Error("participant public preimage forbids refund");}
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw bad();return v as Record<string,unknown>;}
function fields(v:unknown,names:string[]):Record<string,unknown>{const o=obj(v);if(Object.keys(o).sort().join("\0")!==[...names].sort().join("\0"))throw bad();return o;}
function uint(v:unknown):bigint{if(typeof v!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);}

function same(a:unknown,b:unknown):boolean{return a===b||canonicalJson(a)===canonicalJson(b);}
function freeze<T>(v:T):T{if(v&&typeof v==="object"){for(const c of Object.values(v))freeze(c);Object.freeze(v);}return v;}
async function digest(domain:string,value:unknown):Promise<string>{
  const enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(domain))),plain=enc.encode(canonicalJson(value)),input=new Uint8Array(64+plain.length);
  input.set(tag);input.set(tag,32);input.set(plain,64);
  try{return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",input)),x=>x.toString(16).padStart(2,"0")).join("");}finally{plain.fill(0);input.fill(0);}
}
function source(snapshot:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,revision:string,epoch:string){
  const material=snapshot.private_material,context=material.signed_context_json,actor=material.local_author_pubkey,frozen=obj(material.frozen_funding),origin=obj(material.recovery_origin);
  if(typeof context!=="string"||typeof actor!=="string"||(!snapshot.state.recovery_only&&!Array.isArray(material.recovery_authorizations))||!snapshot.state.funding_released||!snapshot.state.ready_sent||!snapshot.state.peer_ready||!snapshot.state.watch_installed)throw bad();
  uint(origin.source_revision);validateFundedRecoveryOrigin(snapshot,verifier,revision,epoch);
  const checked=obj(JSON.parse(verifier.validate_frozen_browser_funding(context,frozen.request_json as string,actor,frozen.frozen_at_utc as string)));
  if(Object.entries(checked).some(([k,v])=>!same(frozen[k],v))||frozen.trade_id!==snapshot.trade_id||frozen.agreement_id!==snapshot.agreement_id||frozen.leg!==(snapshot.state.role==="Initiator"?"first":"second"))throw bad();
  const control=verifier.BrowserSwapState.recover(context,actor,JSON.stringify(snapshot.runtime.control));
  try{const meta=obj(JSON.parse(control.snapshot())),state=obj(obj(snapshot.runtime.control).state);if(meta.trade_id!==snapshot.trade_id||meta.agreement_id!==snapshot.agreement_id||Object.entries(snapshot.state).some(([k,v])=>k!=="recovery_only"&&state[k]!==v))throw bad();}finally{control.free();}
  const funding=obj(obj(JSON.parse(frozen.request_json as string)).funding),ready=[funding.initiator_ready,funding.participant_ready];
  if(!same(JSON.parse(snapshot.runtime.local_ready_json as string),ready.find(v=>obj(v).author_pubkey===actor))||!same(JSON.parse(snapshot.runtime.peer_ready_json as string),ready.find(v=>obj(v).author_pubkey!==actor)))throw bad();
  return {context,actor,frozen,origin};
}
function parameters(raw:string){const p=fields(JSON.parse(raw),["fee_sat","local_fee_cap","local_min_net_amount"]);for(const v of Object.values(p))uint(v);if(uint(p.fee_sat)===0n||uint(p.fee_sat)>uint(p.local_fee_cap))throw bad();return p;}
function positive(hint:RefundOutpointHint,plan:Pick<RefundPlan,"funding_observation"|"tip_mtp"|"frozen_funding_txid">,chain:string){
  const funding=plan.funding_observation.funding!;
  const out={amount_sat:funding.amount_sat,script_pubkey:funding.script_pubkey,confirmations:funding.confirmations,coinbase:false};
  if(hint.funds_authorized!==false||hint.broadcast_authorized!==false||hint.tip_hash!==plan.funding_observation.tip_hash||hint.tip_height!==plan.funding_observation.tip_height||hint.tip_chainwork!==plan.funding_observation.tip_chainwork||hint.tip_mtp!==plan.tip_mtp||hint.txid!==plan.frozen_funding_txid||hint.vout!=="0"||!same(hint.chain_utxo,out))throw bad();
  const common=["source","txid","vout","tip_hash","tip_height","tip_mtp","tip_chainwork","node_version","chain_utxo","funds_authorized","broadcast_authorized"];
  if(hint.source==="electrum_outpoint_hint"){
    fields(hint,common);
    if(hint.node_version!==null||plan.funding_observation.source!=="electrum")throw bad();
    return;
  }
  fields(hint,[...common,"mempool_sequence","rbf","mempool_utxo","spend"]);
  if(hint.source!=="core_outpoint_hint"||hint.node_version!==(chain==="bitcoin"?"310100":chain==="purity"?"290400":"")||!["always","unknown"].includes(hint.rbf)||hint.spend!==null||!same(hint.mempool_utxo,out)||uint(hint.mempool_sequence)===0n)throw bad();
}
async function refundOutpointHint(backend:BrowserChainBackend,snapshot:BrowserChainSnapshot,observation:FundingObservation,signal?:AbortSignal):Promise<ElectrumOutpointHint>{
  const funding=observation.funding;
  if(observation.status!=="confirmed_no_confirmed_spend"||!funding?.confirmed_wtxid)throw bad();
  const {outpoint}=await backend.getElectrumUnspentOutput(snapshot,observation.txid,"0",funding.creation_height,observation.script_pubkey,signal,funding.confirmed_wtxid);
  if(outpoint.creation_block_hash!==funding.creation_block_hash||outpoint.amount_sat!==funding.amount_sat||outpoint.confirmations!==funding.confirmations||outpoint.is_coinbase)throw bad();
  return freeze({source:"electrum_outpoint_hint",txid:outpoint.txid,vout:outpoint.vout,tip_hash:outpoint.tip_hash,tip_height:outpoint.tip_height,
    tip_mtp:snapshot.tip.mtp,tip_chainwork:outpoint.tip_chainwork,node_version:null,
    chain_utxo:{amount_sat:outpoint.amount_sat,script_pubkey:outpoint.script_pubkey,confirmations:outpoint.confirmations,coinbase:false},
    funds_authorized:false,broadcast_authorized:false});
}
function feePolicy(value:unknown):FundingFeePolicy{
  const p=fields(value,["target_blocks","min_sat_per_kvb","max_sat_per_kvb","require_estimate"]),target=uint(p.target_blocks),floor=uint(p.min_sat_per_kvb),cap=uint(p.max_sat_per_kvb);
  if(typeof p.require_estimate!=="boolean"||target===0n||target>1008n||floor===0n||floor>cap||cap>2_100_000_000_000_000n)throw bad();return p as FundingFeePolicy;
}
function predecessor(record:RefundRecord,kind:"ordinary"|"emergency",context:string):RefundPredecessor{
  return {kind,context,txid:record.txid,wtxid:record.wtxid,fee_sat:record.fee_sat,vsize:record.vsize,raw_hex:record.signed_tx_hex};
}
async function ordinaryPredecessor(snapshot:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,revision:string,epoch:string):Promise<RefundPredecessor|undefined>{
  if(snapshot.private_material.queued_refund===undefined)return;
  const s=source(snapshot,verifier,revision,epoch),r=obj(obj(snapshot.private_material.queued_refund).record) as RefundRecord;
  if(!same(r,JSON.parse(verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(r)))))throw bad();
  return predecessor(r,"ordinary",await digest("Purity/BrowserRefundPredecessor/v1",r));
}
function replacementEvidence(hint:OutpointStatusHint,plan:Pick<RefundPlan,"funding_observation"|"tip_mtp"|"frozen_funding_txid">,chain:string,prior:RefundPredecessor,packageHint:unknown,fee:string,increment:unknown,size?:string){
  positive({...hint,spend:null,mempool_utxo:hint.chain_utxo},plan,chain);
  if(hint.rbf!=="always"||hint.mempool_utxo!==null||!same(hint.spend,{txid:prior.txid,wtxid:prior.wtxid,raw_hex:prior.raw_hex}))throw bad();
  const h=fields(packageHint,["source","txid","tip_hash","tip_height","tip_mtp","tip_chainwork","node_version","mempool_sequence","rbf","base_fee_sat","package_fee_sat","package_count","funds_authorized","broadcast_authorized"]),inc=uint(increment),total=uint(h.package_fee_sat),count=uint(h.package_count);
  if(h.source!=="core_mempool_package_hint"||h.txid!==prior.txid||h.rbf!=="always"||h.funds_authorized!==false||h.broadcast_authorized!==false||!["tip_hash","tip_height","tip_mtp","tip_chainwork","node_version","mempool_sequence"].every(k=>h[k]===obj(hint)[k])||h.base_fee_sat!==prior.fee_sat||count===0n||count>256n||total<uint(prior.fee_sat)||total>2_100_000_000_000_000n||inc===0n||inc>2_100_000_000_000_000n||uint(fee)<total+inc||uint(fee)<=uint(prior.fee_sat))throw bad();
  if(size!==undefined&&(uint(size)===0n||uint(prior.vsize)===0n||uint(fee)*uint(prior.vsize)<=uint(prior.fee_sat)*uint(size)))throw bad();
}
function replacementFee(fee:string,size:string,prior:RefundPredecessor,increment:unknown){
  const next=uint(fee),old=uint(prior.fee_sat),inc=uint(increment);
  if(inc===0n||inc>2_100_000_000_000_000n||next<old+inc||next*uint(prior.vsize)<=old*uint(size))throw bad();
}
export async function validateEmergencyRefundHistory(snapshot:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,revision:string,epoch:string):Promise<void>{
  const records=snapshot.private_material.emergency_refunds;if(records===undefined)return;
  if(!Array.isArray(records)||!records.length||records.length>128)throw bad();
  const s=source(snapshot,verifier,revision,epoch);let previousFee=0n,previousRevision=0n,previous=await ordinaryPredecessor(snapshot,verifier,revision,epoch);
  if(snapshot.private_material.queued_refund!==undefined){
    const old=obj(obj(snapshot.private_material.queued_refund).record);verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(old));previousFee=uint(old.fee_sat);
  }
  for(const value of records){
    const candidate=fields(value,["body","context","raw_hex","txid"]),body=fields(candidate.body,["review","record"]);
    const replacing=obj(body.review).kind==="purity-browser-refund-replacement-v1";
    const review=fields(body.review,["kind","trade_id","agreement_id","local_author_pubkey","leg","journal_revision","writer_epoch","origin","state_digest","nonce","chain","plan","node_hint","reviewed_at_utc","expires_at_utc",...(replacing?["predecessor","package_hint","min_fee_increment_sat","fee_policy"]:[])]),plan=obj(review.plan) as RefundPlan,record=obj(body.record) as RefundRecord;
    if((!replacing&&review.kind!=="purity-browser-emergency-refund-v1")||review.trade_id!==snapshot.trade_id||review.agreement_id!==snapshot.agreement_id||review.local_author_pubkey!==s.actor||review.leg!==s.frozen.leg||!same(review.origin,s.origin)||uint(review.journal_revision)<=previousRevision||uint(review.journal_revision)>=uint(revision)||uint(review.writer_epoch)===0n||uint(review.writer_epoch)>uint(epoch)||typeof review.state_digest!=="string"||!/^[0-9a-f]{64}$/.test(review.state_digest)||typeof review.nonce!=="string"||!/^[0-9a-f]{64}$/.test(review.nonce)||candidate.context!==await digest(replacing?"Purity/BrowserRefundReplacement/v1":"Purity/BrowserEmergencyRefund/v1",review))throw bad();
    fields(plan,["format","frozen_funding_txid","frozen_funding_wtxid","frozen_at_utc","parameters_json","funding_observation","tip_mtp","refund_locktime","spend_request_json","template","prepared_at_utc","expires_at_utc","funds_authorized","broadcast_authorized","secret_exposure_authorized"]);
    const p=parameters(plan.parameters_json),request=JSON.parse(record.request_json);
    if(plan.format!=="purity-browser-refund-plan-v1"||plan.frozen_funding_txid!==s.frozen.txid||plan.frozen_funding_wtxid!==s.frozen.wtxid||plan.frozen_at_utc!==s.frozen.frozen_at_utc||plan.funds_authorized!==false||plan.broadcast_authorized!==false||plan.secret_exposure_authorized!==false||!same(JSON.parse(plan.spend_request_json),{leg:s.frozen.leg,branch:"refund",funding_txid:s.frozen.txid,funding_vout:"0",...p})||!same(plan.template,JSON.parse(verifier.build_swap_spend(s.context,plan.spend_request_json)))||!same(request,{...p,signature_hex:request.signature_hex}))throw bad();
    const valid=JSON.parse(verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(record)));
    if(!same(valid,record)||candidate.raw_hex!==record.signed_tx_hex||candidate.txid!==record.txid||record.unsigned_tx_hex!==plan.template.unsigned_tx_hex||record.txid!==plan.template.txid||record.tip_mtp!==plan.tip_mtp||record.refund_locktime!==plan.refund_locktime||record.frozen_funding_txid!==plan.frozen_funding_txid||uint(record.fee_sat)<=previousFee||uint(record.prepared_at_utc)<uint(review.reviewed_at_utc)||uint(record.prepared_at_utc)>uint(review.expires_at_utc)||review.reviewed_at_utc!==plan.prepared_at_utc||review.expires_at_utc!==plan.expires_at_utc||uint(plan.expires_at_utc)>uint(plan.prepared_at_utc)+30n||uint(plan.expires_at_utc)<uint(plan.prepared_at_utc)||uint(plan.expires_at_utc)!==(uint(plan.funding_observation.expires_at_utc)<uint(plan.prepared_at_utc)+30n?uint(plan.funding_observation.expires_at_utc):uint(plan.prepared_at_utc)+30n))throw bad();
    if(replacing){
      if(!previous||!same(review.predecessor,previous))throw bad();const policy=feePolicy(review.fee_policy);
      if(uint(record.fee_sat)<(uint(policy.min_sat_per_kvb)*uint(record.vsize)+999n)/1000n)throw bad();
      const hint=obj(review.node_hint) as RefundOutpointHint;
      if(hint.source==="electrum_outpoint_hint"){
        if(review.package_hint!==null)throw bad();
        positive(hint,plan,review.chain as string);replacementFee(record.fee_sat,record.vsize,previous,review.min_fee_increment_sat);
      }else replacementEvidence(hint,plan,review.chain as string,previous,review.package_hint,record.fee_sat,review.min_fee_increment_sat,record.vsize);
    }else positive(obj(review.node_hint) as RefundOutpointHint,plan,review.chain as string);
    const atPlan={...record,funding_observation:plan.funding_observation,prepared_at_utc:plan.prepared_at_utc};
    if(!same(atPlan,JSON.parse(verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(atPlan)))))throw bad();
    previousRevision=uint(review.journal_revision);previousFee=uint(record.fee_sat);previous=predecessor(record,"emergency",candidate.context as string);
  }
  await validateDispatchHistory(snapshot,verifier,revision,epoch);
}
export async function prepareEmergencyRefund(snapshot:BrowserSwapSnapshot,revision:string,epoch:string,verifier:EmergencyRefundVerifier,options:EmergencyRefundOptions|RefundReplacementOptions,check:()=>Promise<void>,replacing=false){
  const config=obj(options),allowed=["backend","parameters_json","approve","signer","clock","signal",...(replacing?["min_fee_increment_sat","fee_policy"]:[])];
  if(Object.keys(config).some(k=>!allowed.includes(k))||!(options.backend instanceof BrowserChainBackend)||!options.backend.usesVerifier(verifier)||typeof options.approve!=="function"||typeof options.signer!=="function"||(options.clock!==undefined&&typeof options.clock!=="function"))throw bad();
  const {backend,parameters_json,approve,signer,signal}=options;
  if(!snapshot.state.recovery_only&&!replacing)throw bad();
  const s=source(snapshot,verifier,revision,epoch),fees=parameters(parameters_json);
  if(!backend.usesVerifier(verifier,s.frozen.chain_profile as string))throw bad();
  rejectPublicParticipantRefund(snapshot);
  if(snapshot.state.settled)throw bad();
  await validateEmergencyRefundHistory(snapshot,verifier,revision,epoch);
  const old=snapshot.private_material.emergency_refunds;if(Array.isArray(old)&&old.length>=128)throw bad();
  const prior=Array.isArray(old)&&old.length?obj(obj(obj(old.at(-1)).body).record):snapshot.private_material.queued_refund===undefined?undefined:obj(obj(snapshot.private_material.queued_refund).record);
  if(prior!==undefined){verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(prior));if(uint(fees.fee_sat)<=uint(prior.fee_sat))throw bad();}
  const previous=replacing?(Array.isArray(old)&&old.length?predecessor(prior as RefundRecord,"emergency",obj(old.at(-1)).context as string):await ordinaryPredecessor(snapshot,verifier,revision,epoch)):undefined;
  const replacementOptions=options as RefundReplacementOptions,minIncrement=replacing?String(uint(replacementOptions.min_fee_increment_sat)):undefined,policy=replacing?feePolicy(structuredClone(replacementOptions.fee_policy)):undefined;
  if(replacing&&(!previous||uint(minIncrement)===0n||uint(minIncrement)>2_100_000_000_000_000n||uint(fees.fee_sat)<uint(previous.fee_sat)+uint(minIncrement)))throw bad();
  const clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));let last=uint(clock()),lastReader=uint(backend.currentUtc()),lower:bigint|undefined,expires:bigint|undefined,started:number|undefined;
  const live=()=>{if(signal?.aborted)throw bad();const now=uint(clock()),readerNow=uint(backend.currentUtc());if(now<last||readerNow<lastReader||(lower!==undefined&&(now<lower||readerNow<lower))||(expires!==undefined&&(now>expires||readerNow>expires))||(started!==undefined&&performance.now()-started>30000))throw bad();last=now;lastReader=readerNow;return String(now);};
  const observe=async<T>(consume:(plan:RefundPlan,hint:ElectrumOutpointHint,chain:string)=>T|Promise<T>):Promise<T>=>{
    live();await check();const chain=await backend.getVerifiedSnapshot(signal,[],"electrum");live();
    return backend.withReviewedRefundPlan(chain,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,parameters_json,async(_handle,plan)=>{
      const hint=await refundOutpointHint(backend,chain,plan.funding_observation,signal);live();await check();
      positive(hint,plan,chain.tip.chain);return consume(plan,hint,chain.tip.chain);
    },signal);
  };
  let initialPlan!:RefundPlan,initialHint!:ElectrumOutpointHint,chainName!:string;
  await observe((p,h,c)=>{initialPlan=p;initialHint=h;chainName=c;});
  started=performance.now();lower=uint(initialPlan.prepared_at_utc);expires=uint(initialPlan.expires_at_utc);
  const review={kind:replacing?"purity-browser-refund-replacement-v1":"purity-browser-emergency-refund-v1",trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,local_author_pubkey:s.actor,leg:s.frozen.leg,journal_revision:revision,writer_epoch:epoch,origin:s.origin,
    state_digest:await digest("Purity/LocalRecoveryState/v1",snapshot),nonce:Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join(""),chain:chainName,plan:initialPlan,node_hint:initialHint,reviewed_at_utc:initialPlan.prepared_at_utc,expires_at_utc:initialPlan.expires_at_utc,...(replacing?{predecessor:previous!,package_hint:null,min_fee_increment_sat:minIncrement!,fee_policy:policy!}:{})};
  const context=await digest(replacing?"Purity/BrowserRefundReplacement/v1":"Purity/BrowserEmergencyRefund/v1",review);live();await check();
  const binding=(p:RefundPlan,h:ElectrumOutpointHint,c:string)=>{live();if(c!==chainName||!same(h,initialHint)||!same(p.template,initialPlan.template)||p.tip_mtp!==initialPlan.tip_mtp||p.frozen_funding_txid!==initialPlan.frozen_funding_txid||p.parameters_json!==initialPlan.parameters_json)throw bad();};
  const grant=freeze(structuredClone({operation:replacing?"STAGE_REFUND_REPLACEMENT":"STAGE_EMERGENCY_REFUND",context,review}));
  if(await (approve as (request:typeof grant)=>boolean|Promise<boolean>)(grant)!==true)throw bad();
  await observe(binding);live();await check();
  const t=initialPlan.template,signature=await signer(freeze({context_json:s.context,spend_request_json:initialPlan.spend_request_json,unsigned_tx_hex:t.unsigned_tx_hex,signing_pubkey:t.signing_pubkey,sighash:t.sighash,secret_hash:t.secret_hash,approval_context:context}));
  live();await check();if(typeof signature!=="string"||!/^(?:[0-9a-f]{2}){9,73}$/.test(signature))throw bad();
  let record!:RefundRecord;
  await observe(async(p,h,c)=>{
    binding(p,h,c);const chain=await backend.getVerifiedSnapshot(signal,[],"electrum");live();
    record=await backend.withReviewedRefund(chain,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify({...fees,signature_hex:signature}),(_handle,r)=>r,signal);
    live();if(record.unsigned_tx_hex!==t.unsigned_tx_hex||record.txid!==t.txid||record.tip_mtp!==initialPlan.tip_mtp)throw bad();
  });
  const admission=async()=>{
    if(!replacing)return;live();await check();const chain=await backend.getVerifiedSnapshot(signal,[],"electrum");live();
    await backend.withCheckedRefund(chain,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,record.request_json,policy!,(_r,a)=>{
      live();replacementFee(a.record.fee_sat,a.record.vsize,previous!,minIncrement);
      if(a.record.signed_tx_hex!==record.signed_tx_hex||a.record.funding_observation.tip_hash!==initialPlan.funding_observation.tip_hash)throw bad();
    },signal);live();await check();
  };
  await observe(binding);await admission();await observe(binding);
  const candidate:EmergencyRefundCandidate={body:{review,record},context,raw_hex:record.signed_tx_hex,txid:record.txid};
  return {candidate,check:live,revalidate:async()=>{await observe(binding);await admission();await observe(binding);live();await check();}};
}

function assessmentBinding(a:CheckedRefundAssessment,b:CheckedRefundAssessment):boolean{
  return same(a.node_hint,b.node_hint)&&same(a.fee_policy,b.fee_policy)&&a.required_fee_sat===b.required_fee_sat&&a.effective_sat_per_kvb===b.effective_sat_per_kvb&&
    ["signed_tx_hex","unsigned_tx_hex","txid","wtxid","request_json","tip_mtp","refund_locktime"].every(k=>obj(a.record)[k]===obj(b.record)[k]);
}
async function validateDispatchHistory(snapshot:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,revision:string,epoch:string){
  const attempts=snapshot.private_material.emergency_refund_attempts,deliveries=snapshot.private_material.emergency_refund_deliveries;
  if(attempts===undefined){if(deliveries!==undefined)throw bad();return;}
  if(!Array.isArray(attempts)||!attempts.length||attempts.length>64||(deliveries!==undefined&&(!Array.isArray(deliveries)||!deliveries.length||deliveries.length>attempts.length)))throw bad();
  const s=source(snapshot,verifier,revision,epoch),candidates=snapshot.private_material.emergency_refunds as unknown as EmergencyRefundCandidate[];
  let previousRevision=0n;const contexts=new Map<string,Record<string,unknown>>();
  for(const value of attempts){
    const a=fields(value,["body","context"]),replacing=obj(a.body).kind==="purity-browser-refund-replacement-dispatch-v1",b=fields(a.body,["kind","trade_id","agreement_id","candidate_context","txid","journal_revision","writer_epoch","origin","state_digest","nonce","max_fee_sat","assessment","node_hint","reviewed_at_utc","expires_at_utc",...(replacing?["package_hint","min_fee_increment_sat"]:[]),...(Object.hasOwn(obj(a.body),"admission")?["admission"]:[])]);
    const candidate=candidates.find(c=>c.context===b.candidate_context);if(!candidate)throw bad();
    if((!replacing&&b.kind!=="purity-browser-emergency-refund-dispatch-v1")||replacing!==(candidate.body.review.kind==="purity-browser-refund-replacement-v1")||b.trade_id!==snapshot.trade_id||b.agreement_id!==snapshot.agreement_id||b.txid!==candidate.txid||!same(b.origin,s.origin)||uint(b.journal_revision)<=previousRevision||uint(b.journal_revision)>=uint(revision)||uint(b.journal_revision)<=uint(candidate.body.review.journal_revision)||uint(b.writer_epoch)===0n||uint(b.writer_epoch)>uint(epoch)||![b.nonce,b.state_digest].every(v=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v))||a.context!==await digest(replacing?"Purity/BrowserRefundReplacementDispatch/v1":"Purity/BrowserEmergencyRefundDispatch/v1",b)||contexts.has(a.context as string))throw bad();
    const x=fields(b.assessment,["record","node_hint","fee_policy","effective_sat_per_kvb","required_fee_sat","checked_at_utc","expires_at_utc","funds_authorized","broadcast_authorized"]) as CheckedRefundAssessment,r=obj(x.record) as RefundRecord;
    if(!same(r,JSON.parse(verifier.validate_browser_refund_record(s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,JSON.stringify(r))))||r.signed_tx_hex!==candidate.raw_hex||r.txid!==candidate.txid||r.request_json!==candidate.body.record.request_json||x.funds_authorized!==false||x.broadcast_authorized!==false||x.checked_at_utc!==b.reviewed_at_utc||x.expires_at_utc!==r.funding_observation.expires_at_utc||uint(r.prepared_at_utc)>uint(x.checked_at_utc)||uint(b.expires_at_utc)!==(uint(x.expires_at_utc)<uint(b.reviewed_at_utc)+30n?uint(x.expires_at_utc):uint(b.reviewed_at_utc)+30n)||uint(b.expires_at_utc)<uint(b.reviewed_at_utc)||uint(b.max_fee_sat)===0n||uint(r.fee_sat)>uint(b.max_fee_sat))throw bad();
    validateRefundFeeAssessment(x);
    const admission=Object.hasOwn(b,"admission")?b.admission:(replacing?"replacement":"unspent");if(!["replacement","unspent"].includes(admission as string)||!replacing&&admission!=="unspent"||replacing&&admission==="unspent"&&b.package_hint!==null)throw bad();
    if(replacing&&b.min_fee_increment_sat!==candidate.body.review.min_fee_increment_sat)throw bad();
    if(admission==="replacement"){replacementEvidence(obj(b.node_hint) as OutpointStatusHint,r,candidate.body.review.chain as string,obj(candidate.body.review.predecessor) as RefundPredecessor,b.package_hint,r.fee_sat,b.min_fee_increment_sat,r.vsize);}
    else{
      const hint=obj(b.node_hint) as RefundOutpointHint;positive(hint,r,candidate.body.review.chain as string);
      if(replacing&&hint.source==="electrum_outpoint_hint")replacementFee(r.fee_sat,r.vsize,obj(candidate.body.review.predecessor) as RefundPredecessor,b.min_fee_increment_sat);
    }
    contexts.set(a.context as string,b);previousRevision=uint(b.journal_revision);
  }
  const seen=new Set<string>();let previousIndex=-1;
  for(const value of (deliveries??[]) as unknown[]){
    const d=fields(value,["attempt_context","observed_at_utc","result"]),b=contexts.get(d.attempt_context as string),r=obj(d.result),index=attempts.findIndex(a=>obj(a).context===d.attempt_context);
    fields(r,r.state==="rejected"?["state","txid","code"]:["state","txid"]);
    if(!b||index<=previousIndex||seen.has(d.attempt_context as string)||!["accepted","rejected","unknown"].includes(r.state as string)||r.txid!==b.txid||uint(d.observed_at_utc)<uint(b.reviewed_at_utc)||(r.state==="rejected"&&(typeof r.code!=="number"||!Number.isSafeInteger(r.code))))throw bad();
    seen.add(d.attempt_context as string);previousIndex=index;
  }
}
export async function dispatchEmergencyRefund(snapshot:BrowserSwapSnapshot,revision:string,epoch:string,verifier:EmergencyRefundVerifier,options:EmergencyRefundDispatchOptions,check:()=>Promise<void>,save:(field:"emergency_refund_attempts"|"emergency_refund_deliveries",value:unknown,gate:()=>void,revalidate:()=>Promise<void>)=>Promise<void>):Promise<EmergencyRefundDispatchResult>{
  const cfg=obj(options);if(Object.keys(cfg).some(k=>!["backend","fee_policy","max_fee_sat","approve","clock","signal"].includes(k))||!(options.backend instanceof BrowserChainBackend)||!options.backend.usesVerifier(verifier)||typeof options.approve!=="function"||(options.clock!==undefined&&typeof options.clock!=="function"))throw bad();
  const {backend,approve,signal}=options,cap=uint(options.max_fee_sat),policy=structuredClone(options.fee_policy),s=source(snapshot,verifier,revision,epoch);
  rejectPublicParticipantRefund(snapshot);
  if(!backend.usesVerifier(verifier,s.frozen.chain_profile as string)||snapshot.state.settled)throw bad();
  await validateEmergencyRefundHistory(snapshot,verifier,revision,epoch);
  const list=snapshot.private_material.emergency_refunds;if(!Array.isArray(list)||!list.length||cap===0n)throw bad();const candidate=obj(list.at(-1)) as EmergencyRefundCandidate;
  const replacing=candidate.body.review.kind==="purity-browser-refund-replacement-v1",prior=replacing?obj(candidate.body.review.predecessor) as RefundPredecessor:undefined;
  if(uint(candidate.body.record.fee_sat)>cap)throw bad();
  const clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));let last=uint(clock()),lastReader=uint(backend.currentUtc()),lower:bigint|undefined,expiry:bigint|undefined,started:number|undefined;
  const live=()=>{const now=uint(clock()),reader=uint(backend.currentUtc());if(signal?.aborted||now<last||reader<lastReader||(lower!==undefined&&(now<lower||reader<lower))||(expiry!==undefined&&(now>expiry||reader>expiry))||(started!==undefined&&performance.now()-started>30000))throw bad();last=now;lastReader=reader;return String(now);};
  live();await check();const chain=await backend.getVerifiedSnapshot(signal,[],"electrum");live();
  const script=candidate.body.record.funding_observation.script_pubkey;
  const lifecycle=await backend.getFundingLifecycle(chain,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,script,"1",signal);live();await check();
  if(lifecycle.spend)return freeze({state:"observed_spend",txid:lifecycle.spend.spending_txid,source:"confirmed_proof",funds_authorized:false,broadcast_authorized:false});
  if(lifecycle.observation.status!=="confirmed_no_confirmed_spend")
    return freeze({state:"unavailable",funds_authorized:false,broadcast_authorized:false});
  const pending=lifecycle.pending_spend;
  if(pending?.txid===candidate.txid&&pending.wtxid===candidate.body.record.wtxid&&pending.tx_hex===candidate.raw_hex)
    return freeze({state:"observed_spend",txid:candidate.txid,source:"mempool_hint",funds_authorized:false,broadcast_authorized:false});
  const old=snapshot.private_material.emergency_refund_attempts;
  if(pending||
    (Array.isArray(old)&&old.some(a=>obj(obj(a).body).candidate_context===candidate.context)))
    return freeze({state:"unavailable",funds_authorized:false,broadcast_authorized:false});
  const hint=await refundOutpointHint(backend,chain,lifecycle.observation,signal);live();await check();
  if(Array.isArray(old)&&old.length>=64)throw bad();
  return backend.withCheckedRefund(chain,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,candidate.body.record.request_json,policy,async(_native,assessment,send)=>{
    const validateTarget=(target:ElectrumOutpointHint,record:RefundRecord,chainName:string)=>{
      positive(target,record,chainName);
      if(prior)replacementFee(record.fee_sat,record.vsize,prior,candidate.body.review.min_fee_increment_sat);
    };
    validateTarget(hint,assessment.record,chain.tip.chain);
    if(assessment.record.signed_tx_hex!==candidate.raw_hex||assessment.record.txid!==candidate.txid)throw bad();
    lower=uint(assessment.checked_at_utc);expiry=uint(assessment.expires_at_utc)<lower+30n?uint(assessment.expires_at_utc):lower+30n;started=performance.now();live();await check();
    const review={kind:replacing?"purity-browser-refund-replacement-dispatch-v1":"purity-browser-emergency-refund-dispatch-v1",trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,candidate_context:candidate.context,txid:candidate.txid,journal_revision:revision,writer_epoch:epoch,origin:s.origin,state_digest:await digest("Purity/LocalRecoveryState/v1",snapshot),nonce:Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join(""),max_fee_sat:String(cap),assessment,node_hint:hint,admission:"unspent",reviewed_at_utc:String(lower),expires_at_utc:String(expiry),...(replacing?{package_hint:null,min_fee_increment_sat:candidate.body.review.min_fee_increment_sat}:{})};
    const context=await digest(replacing?"Purity/BrowserRefundReplacementDispatch/v1":"Purity/BrowserEmergencyRefundDispatch/v1",review);
    const revalidate=async()=>{
      live();await check();const current=await backend.getVerifiedSnapshot(signal,[],"electrum");live();
      const h=await refundOutpointHint(backend,current,lifecycle.observation,signal);live();
      if(!same(h,hint))throw bad();
      await backend.withCheckedRefund(current,s.context,s.frozen.request_json as string,s.actor,s.frozen.frozen_at_utc as string,candidate.body.record.request_json,policy,(_r,a)=>{
        live();validateTarget(h,a.record,current.tip.chain);if(!assessmentBinding(assessment,a))throw bad();
      },signal);live();await check();
    };
    live();await check();if(await approve(freeze(structuredClone({operation:replacing?"BROADCAST_REFUND_REPLACEMENT" as const:"BROADCAST_EMERGENCY_REFUND" as const,context,review})))!==true)throw bad();await revalidate();
    await save("emergency_refund_attempts",{body:review,context},live,revalidate);
    const result=await send(revalidate,()=>{live();});live();await check();
    await save("emergency_refund_deliveries",{attempt_context:context,observed_at_utc:live(),result},live,async()=>{live();await check();});return result;
  },signal);
}
