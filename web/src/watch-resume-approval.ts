import {canonicalJson} from './canonical.js';
import {BrowserSwapWatcher,type BrowserWatchResumeReview} from './watcher.js';
import {comparableRecoveryReview,type RecoveryApprovalVerifier} from './recovery-approval.js';
import {validateFundedRecoveryOrigin} from './recovery-origin.js';
import type {BrowserWriter} from './journal.js';
import type {BrowserChainBackend,ChainTip,ChainScriptDiscovery,ChainTransactionProof,ElectrumFeeQuote,FeePolicyHint,FundingFeePolicy} from './chain-backend.js';

type ChainPolicy=Readonly<{min_confirmations:string;min_chainwork_delta:string;mtp_advance:string;mtp_lag:string;confirmation_budget:string;observation_budget:string;reorg_margin:string;fee_bump_margin:string;max_age:string;require_replacement:boolean;fee_policy:FundingFeePolicy}>;
export type BrowserWatchRiskPolicy=Readonly<{format:'purity-browser-watch-risk-policy-v1';max_first_amount:string;max_second_amount:string;max_clock_uncertainty:string;first:ChainPolicy;second:ChainPolicy}>;
type Keys=Readonly<{identity_pubkey:string;first_pubkey:string;second_pubkey:string}>;
type KeyProof=Readonly<{identity_signature:string;first_signature:string;second_signature:string}>;
type RiskChain=Readonly<{tip:ChainTip;birthday:Readonly<{profile:string;height:string;block_hash:string}>;discovery:ChainScriptDiscovery;funding_proof:ChainTransactionProof|null;fee_hint:FeePolicyHint|ElectrumFeeQuote;required_seconds:string;refund_locktime:string}>;
export type BrowserWatchRisk=Readonly<{format:'purity-browser-watch-risk-assessment-v1';decision:'passes_declared_fixed_path_watch_assumptions';policy:BrowserWatchRiskPolicy;checked_at_utc:string;expires_at_utc:string;chains:Readonly<Record<'first'|'second',RiskChain>>;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;watch_reactivation_authorized:false}>;
export type WatchResumeApprovalBody=Readonly<{kind:'browser-watch-resume-authorization-v1';nonce:string;watch_review:BrowserWatchResumeReview;risk:BrowserWatchRisk;origin:Readonly<Record<string,string>>;keys:Keys;deadlines_utc:Readonly<Record<string,string>>;reviewed_at_utc:string;expires_at_utc:string;new_trades_allowed:false}>;
export type WatchResumeOwnershipRequest=Readonly<{purpose:'local-watch-resume-ownership';trade_id:string;agreement_id:string;role:'Initiator'|'Participant';context:string;keys:Keys;expires_at_utc:string}>;
export type BrowserWatchResumeApprovalEvidence=Readonly<{format:'purity-browser-watch-resume-approval-v1';record:Readonly<{body:WatchResumeApprovalBody;context:string;key_proof:KeyProof}>;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;watch_reactivation_authorized:false}>;
export type WatchResumeApprovalOptions={first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;scope:'funded'|'locally-unfunded';peer_notice_json?:string;policy:BrowserWatchRiskPolicy;proof_provider:(request:WatchResumeOwnershipRequest)=>string|Promise<string>;approve:(request:Readonly<{operation:'APPROVE_WATCH_RESUME';body:WatchResumeApprovalBody;context:string;keys_verified:true}>)=>boolean|Promise<boolean>;clock?:()=>string;signal?:AbortSignal};
const conflict=()=>Error('browser watch resume approval conflict');
function object(v:unknown):Record<string,unknown>{if(v===null||typeof v!=='object'||Array.isArray(v))throw conflict();return v as Record<string,unknown>;}
function fields(v:unknown,names:string[]):Record<string,unknown>{const o=object(v);if(Object.keys(o).sort().join(',')!==[...names].sort().join(','))throw conflict();return o;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw conflict();return BigInt(v);}

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
function freeze<T>(v:T):T{if(v&&typeof v==='object'){for(const child of Object.values(v))freeze(child);Object.freeze(v);}return v;}
const hex=(v:Uint8Array)=>Array.from(v,b=>b.toString(16).padStart(2,'0')).join('');
function validatePolicy(value:unknown):BrowserWatchRiskPolicy{
 const p=fields(value,['format','max_first_amount','max_second_amount','max_clock_uncertainty','first','second']);
 if(p.format!=='purity-browser-watch-risk-policy-v1')throw conflict();for(const k of ['max_first_amount','max_second_amount','max_clock_uncertainty'])uint(p[k]);
 for(const name of ['first','second']){
  const c=fields(p[name],['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin','max_age','require_replacement','fee_policy']);
  for(const k of Object.keys(c).filter(k=>!['fee_policy','require_replacement'].includes(k)))uint(c[k]);
  if(typeof c.require_replacement!=='boolean'||uint(c.min_confirmations)===0n||uint(c.confirmation_budget)===0n||uint(c.observation_budget)===0n||uint(c.max_age)===0n||uint(c.max_age)>30n)throw conflict();
  const fee=fields(c.fee_policy,['target_blocks','min_sat_per_kvb','max_sat_per_kvb','require_estimate']);
  if(typeof fee.require_estimate!=='boolean'||uint(fee.target_blocks)===0n||uint(fee.target_blocks)>1008n||uint(fee.min_sat_per_kvb)===0n||uint(fee.min_sat_per_kvb)>uint(fee.max_sat_per_kvb)||uint(fee.max_sat_per_kvb)>2100000000000000n)throw conflict();
 }return freeze(structuredClone(p)) as BrowserWatchRiskPolicy;
}
function publicOnly(value:unknown):void{
 if(value&&typeof value==='object')for(const [key,child] of Object.entries(value)){
  if(['secret_hex','raw','raw_hex','unsigned_tx_hex','signed_tx_hex','private_key','preimage'].includes(key))throw conflict();publicOnly(child);
 }
}
export function comparableWatchResumeAssessment(watch:BrowserWatchResumeReview,risk:BrowserWatchRisk):unknown{
 const r=structuredClone(risk);delete object(r).checked_at_utc;delete object(r).expires_at_utc;
 for(const chain of Object.values(r.chains)){delete object(chain.tip).observed_at_utc;for(const k of ['observed_at_utc','checked_at_utc','expires_at_utc'])delete object(chain.discovery)[k];}
 return {watch:{...watch,review:comparableRecoveryReview(watch.review)},risk:r};
}

export async function prepareBrowserWatchResumeSession(writer:BrowserWriter,verifier:RecoveryApprovalVerifier,options:WatchResumeApprovalOptions):Promise<{evidence:BrowserWatchResumeApprovalEvidence;original:Awaited<ReturnType<BrowserWriter["read"]>>;check:()=>void;revalidate:()=>Promise<void>;close:()=>void}|null>{
 const {first_backend,second_backend,scope:kind,peer_notice_json,proof_provider,approve,clock:suppliedClock,signal}=options;
 const policy=validatePolicy(options.policy),clock=suppliedClock??(()=>String(Math.floor(Date.now()/1000))),scope=new AbortController(),abort=()=>scope.abort();
 signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();let timer:ReturnType<typeof setTimeout>|undefined,retained=false;const close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();};
 try{
  const started=performance.now(),at=uint(clock()),epoch=writer.epoch;let last=at;
  const live=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw conflict();last=now;};
  timer=setTimeout(abort,30000);live();const initial=await writer.read();live();
  if(!['funded','locally-unfunded'].includes(kind)||kind==='funded'&&typeof peer_notice_json!=='string'||kind==='locally-unfunded'&&peer_notice_json!==undefined)throw conflict();
  const snapshot=initial.snapshot,material=snapshot.private_material,context=material.signed_context_json,actor=material.local_author_pubkey,origin=fields(material.recovery_origin,['format','source_revision','source_epoch','state_digest']);
  if(typeof context!=='string'||typeof actor!=='string'||!snapshot.state.recovery_only||origin.format!=='purity-browser-recovery-origin-v1'||uint(origin.source_revision)>uint(initial.revision)||uint(origin.source_epoch)===0n||uint(origin.source_epoch)>uint(epoch)||typeof origin.state_digest!=='string'||!/^[0-9a-f]{64}$/.test(origin.state_digest))throw conflict();
  if(kind==='funded')validateFundedRecoveryOrigin(snapshot,verifier,initial.revision,epoch);
  const commitment=object(JSON.parse(verifier.browser_recovery_key_commitment(context,actor)));live();
  if(commitment.format!=='purity-browser-recovery-keys-v1'||commitment.trade_id!==snapshot.trade_id||commitment.agreement_id!==snapshot.agreement_id||commitment.role!==snapshot.state.role||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'].some(k=>commitment[k]!==false))throw conflict();
  const terms=object(object(object(JSON.parse(context)).accept).payload).settlement as Record<string,unknown>,signedRisk=object(terms.risk),budgets={} as Record<'first'|'second',bigint>;
  if(uint(policy.max_first_amount)<uint(object(terms.first).amount)||uint(policy.max_second_amount)<uint(object(terms.second).amount)||uint(policy.max_clock_uncertainty)<uint(signedRisk.clock_uncertainty_seconds))throw conflict();
  for(const name of ['first','second'] as const){
   const c=policy[name],declared=(signedRisk.chains as Record<string,unknown>[]).find(r=>r.chain_profile===object(terms[name]).chain_profile);if(!declared)throw conflict();
   for(const k of ['min_confirmations','min_chainwork_delta'] as const)if(uint(c[k])<uint(declared[k]))throw conflict();
   for(const k of ['mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin'] as const)if(uint(c[k])<uint(declared[k+'_seconds']))throw conflict();
   if(declared.require_replacement===true&&!c.require_replacement)throw conflict();
   budgets[name]=['mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin'].reduce((sum,k)=>sum+uint(object(c)[k]),30n+uint(policy.max_clock_uncertainty));if(budgets[name]>0xffffffffffffffffn)throw conflict();
  }
  const check=async()=>{live();const current=await writer.read();live();if(current.revision!==initial.revision||!same(current.snapshot,snapshot))throw conflict();};
  const readers={first:first_backend,second:second_backend};
  const observe=async()=>{
   await check();const watcher=new BrowserSwapWatcher(writer,context,actor,verifier,readers,{clock}),watch=await watcher.getWatchResumeReview({scope:kind,peer_notice_json,signal:scope.signal});await check();
   if(watch.review.journal_revision!==initial.revision||watch.review.writer_epoch!==epoch)throw conflict();
   const now=uint(clock()),deadlines=object(terms.deadlines);
   const time=(name:'first'|'second',tip:ChainTip)=>{
    const current=uint(clock()),upper=current+uint(policy.max_clock_uncertainty),p=policy[name],lock=uint(object(terms[name]).refund_locktime);
    if(current<uint(tip.observed_at_utc)||current>uint(tip.observed_at_utc)+uint(p.max_age)||upper+budgets[name]>=lock||uint(tip.mtp)+budgets[name]>=lock||
      kind==='locally-unfunded'&&upper>=uint(deadlines.first_funding_utc)||snapshot.state.role==='Initiator'&&!snapshot.state.secret_exposure_possible&&upper>=uint(deadlines.latest_reveal_utc))throw conflict();
   };
   const chains={} as Record<'first'|'second',RiskChain>;
   for(const name of ['first','second'] as const){
    const reader=readers[name],p=policy[name],expected=watch.review.chains[name],saved=watch.preserved_watch.legs[name],owned=await reader.getVerifiedSnapshot(scope.signal,[saved.birthday_height],'electrum');await check();
    if(['profile','chain','network','source','tip_hash','height','mtp','block_time','chainwork'].some(k=>object(owned.tip)[k]!==object(expected.tip)[k])||p.require_replacement&&expected.pool.rbf!=='always')throw conflict();time(name,owned.tip);
    let funding:ChainTransactionProof|null=null;
    if('contract' in expected){
     const c=expected.contract;if(!c.funding||!['confirmed_no_confirmed_spend','confirmed_spent'].includes(c.status)||c.spend&&(!c.spend.agreed_payment||!['redeem','refund'].includes(c.spend.branch as string))||expected.pool_contract.spend&&(!expected.pool_contract.spend.agreed_payment||expected.pool_contract.spend.branch==='unknown'))throw conflict();
     funding=await reader.getConfirmedTransaction(owned,c.outpoint_txid,c.funding.creation_height,scope.signal,c.funding.wtxid);
     await check();
     if(funding.block_hash!==c.funding.creation_block_hash||uint(funding.confirmations)<uint(p.min_confirmations)||!/^[0-9a-f]{64}$/.test(funding.chainwork_delta)||BigInt('0x'+funding.chainwork_delta)<uint(p.min_chainwork_delta)||!funding.outputs.some(o=>o.vout===c.outpoint_vout&&o.amount_sat===object(terms[name]).amount&&o.script_pubkey===saved.script_pubkey))throw conflict();
    }
    const fee=await reader.getFundingSigningFeeHint(owned,p.fee_policy.target_blocks,scope.signal);await check();
    if(fee.source!=='electrum_fee_quote'||(fee.estimate===null?p.fee_policy.require_estimate:
      uint(fee.estimate.sat_per_kvb)>uint(p.fee_policy.max_sat_per_kvb)))throw conflict();
    const discovery=await reader.discoverConfirmedScript(owned,saved.script_pubkey,saved.birthday_height,scope.signal);await check();
    if(kind==='locally-unfunded'&&discovery.matches.length)throw conflict();
    chains[name]={tip:owned.tip,birthday:reader.getSnapshotBlock(owned,saved.birthday_height),discovery,funding_proof:funding,fee_hint:fee,required_seconds:String(budgets[name]),refund_locktime:object(terms[name]).refund_locktime as string};
   }
   for(const name of ['first','second'] as const){
    const reader=readers[name],owned=await reader.getVerifiedSnapshot(scope.signal,[],'electrum');await check();if(['profile','source','tip_hash','height','mtp','chainwork','block_time'].some(k=>object(owned.tip)[k]!==object(chains[name].tip)[k]))throw conflict();
    const pool=await reader.getElectrumRecoveryMempoolSnapshot(owned,watch.preserved_watch.legs[name].script_pubkey,scope.signal);
    await check();const digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(pool)))));await check();if(digest!==watch.review.chains[name].pool.digest)throw conflict();time(name,chains[name].tip);
   }
   const risk:BrowserWatchRisk={format:'purity-browser-watch-risk-assessment-v1',decision:'passes_declared_fixed_path_watch_assumptions',policy,checked_at_utc:String(now),expires_at_utc:String(now+30n),chains,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,watch_reactivation_authorized:false};await check();return freeze({watch,risk});
  };
  const observed=await observe();await check();
  const body=freeze({kind:'browser-watch-resume-authorization-v1',nonce:hex(crypto.getRandomValues(new Uint8Array(32))),watch_review:observed.watch,risk:observed.risk,origin:structuredClone(origin),keys:structuredClone(commitment.keys),deadlines_utc:structuredClone(terms.deadlines),reviewed_at_utc:String(at),expires_at_utc:String(at+30n),new_trades_allowed:false}) as WatchResumeApprovalBody;
  publicOnly(body);if(new TextEncoder().encode(JSON.stringify(body)).length>1048576)throw conflict();
  const encoder=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/LocalWatchResumeAuthorization/v1'))),plain=encoder.encode(canonicalJson(body)),bytes=new Uint8Array(64+plain.length);bytes.set(tag);bytes.set(tag,32);bytes.set(plain,64);let challenge:string;
  try{challenge=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{plain.fill(0);bytes.fill(0);}await check();
  const request=freeze({purpose:'local-watch-resume-ownership',trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,role:snapshot.state.role,context:challenge,keys:body.keys,expires_at_utc:body.expires_at_utc}) as WatchResumeOwnershipRequest;
  const proof=await proof_provider(request);await check();if(typeof proof!=='string')throw conflict();const verified=object(JSON.parse(verifier.verify_browser_recovery_key_proof(context,actor,challenge,proof)));
  if(verified.keys_verified!==true||verified.context!==challenge||!same(verified.keys,body.keys)||verified.trade_id!==snapshot.trade_id||verified.agreement_id!==snapshot.agreement_id||verified.role!==snapshot.state.role)throw conflict();
  const before=await observe();if(!same(comparableWatchResumeAssessment(before.watch,before.risk),comparableWatchResumeAssessment(observed.watch,observed.risk)))throw conflict();
  const approved=await approve(freeze({operation:'APPROVE_WATCH_RESUME',body,context:challenge,keys_verified:true}));await check();if(typeof approved!=='boolean')throw conflict();if(!approved)return null;
  const after=await observe();if(!same(comparableWatchResumeAssessment(after.watch,after.risk),comparableWatchResumeAssessment(observed.watch,observed.risk)))throw conflict();await check();
  publicOnly(body);const result:BrowserWatchResumeApprovalEvidence={format:'purity-browser-watch-resume-approval-v1',record:{body,context:challenge,key_proof:JSON.parse(proof)},funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,watch_reactivation_authorized:false};if(encoder.encode(JSON.stringify(result)).length>1048576)throw conflict();live();
  const revalidate=async()=>{const current=await observe();if(!same(comparableWatchResumeAssessment(current.watch,current.risk),comparableWatchResumeAssessment(observed.watch,observed.risk)))throw conflict();await check();};
  retained=true;return {evidence:freeze(result),original:initial,check:live,revalidate,close};
 }finally{if(!retained)close();}
}

export async function prepareBrowserWatchResumeApproval(writer:BrowserWriter,verifier:RecoveryApprovalVerifier,options:WatchResumeApprovalOptions):Promise<BrowserWatchResumeApprovalEvidence|null>{
 const prepared=await prepareBrowserWatchResumeSession(writer,verifier,options);if(prepared===null)return null;
 try{return prepared.evidence;}finally{prepared.close();}
}
