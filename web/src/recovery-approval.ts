import {canonicalJson} from './canonical.js';
import {validateFundedRecoveryOrigin} from './recovery-origin.js';
import {BrowserSwapWatcher,type BrowserAnyRecoveryReview,type WatchVerifier} from './watcher.js';
import type {BrowserChainBackend} from './chain-backend.js';
import type {BrowserWriter} from './journal.js';

type RecoveryKeys=Readonly<{identity_pubkey:string;first_pubkey:string;second_pubkey:string}>;
type KeyProof=Readonly<{identity_signature:string;first_signature:string;second_signature:string}>;
export type RecoveryApprovalVerifier=WatchVerifier & {
  validate_browser_recovery_authorization?:(context:string,actor:string,record:string,revision:string,epoch:string)=>string;
  browser_recovery_key_commitment(context:string,actor:string):string;
  verify_browser_recovery_key_proof(context:string,actor:string,challenge:string,proof:string):string;
};
export type RecoveryApprovalBody=Readonly<{
  kind:'browser-recovery-authorization-v1';nonce:string;review:BrowserAnyRecoveryReview;
  origin:Readonly<{format:'purity-browser-recovery-origin-v1';source_revision:string;source_epoch:string;state_digest:string}>;
  keys:RecoveryKeys;deadlines_utc:Readonly<Record<string,string>>;
  reviewed_at_utc:string;expires_at_utc:string;new_trades_allowed:false;
}>;
export type RecoveryOwnershipRequest=Readonly<{purpose:'local-recovery-ownership';trade_id:string;agreement_id:string;
  role:'Initiator'|'Participant';context:string;keys:RecoveryKeys;expires_at_utc:string}>;
export type BrowserRecoveryApprovalEvidence=Readonly<{format:'purity-browser-recovery-approval-v1';
  record:Readonly<{body:RecoveryApprovalBody;context:string;key_proof:KeyProof}>;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type RecoveryApprovalOptions={
  first_backend:BrowserChainBackend;second_backend:BrowserChainBackend;peer_notice_json?:string;scope?:'funded'|'locally-unfunded';
  proof_provider:(request:RecoveryOwnershipRequest,details?:Readonly<{body_json:string}>)=>string|Promise<string>;
  approve:(request:Readonly<{operation:'APPROVE_RECOVERY';body:RecoveryApprovalBody;context:string;keys_verified:true}>)=>boolean|Promise<boolean>;
  include_proof_body?:boolean;signal?:AbortSignal;clock?:()=>string;
};
const bad=()=>Error('browser recovery approval conflict');
function object(v:unknown):Record<string,unknown>{if(v===null||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;}
function uint(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw bad();return BigInt(v);}

const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
function freeze<T>(v:T):T{if(v&&typeof v==='object'){for(const c of Object.values(v))freeze(c);Object.freeze(v);}return v;}
const hex=(v:Uint8Array)=>Array.from(v,b=>b.toString(16).padStart(2,'0')).join('');
export function comparableRecoveryReview(review:BrowserAnyRecoveryReview):unknown{
  const v=structuredClone(review);delete object(v).reviewed_at_utc;delete object(v).expires_at_utc;
  for(const chain of Object.values(v.chains))for(const part of [chain.tip,...('contract' in chain?[chain.contract,chain.pool_contract]:[chain.script]),chain.candidate_scan]){
    for(const field of ['observed_at_utc','checked_at_utc','expires_at_utc'])delete object(part)[field];
  }
  return v;
}

export async function prepareBrowserRecoveryApproval(writer:BrowserWriter,verifier:RecoveryApprovalVerifier,options:RecoveryApprovalOptions):Promise<BrowserRecoveryApprovalEvidence|null>{
  const {first_backend,second_backend,peer_notice_json,scope:kind,proof_provider,approve,include_proof_body,signal,clock:suppliedClock}=options;
  const clock=suppliedClock??(()=>String(Math.floor(Date.now()/1000))),scope=new AbortController(),abort=()=>scope.abort();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const started=performance.now(),at=uint(clock()),epoch=writer.epoch;let last=at;
    const live=()=>{writer.check();const now=uint(clock());if(scope.signal.aborted||writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw bad();last=now;};
    timer=setTimeout(abort,30000);live();if(include_proof_body!==undefined&&typeof include_proof_body!=='boolean')throw bad();const initial=await writer.read();live();
    const unfunded=kind==='locally-unfunded';if(kind!==undefined&&kind!=='funded'&&!unfunded||unfunded&&peer_notice_json!==undefined||!unfunded&&typeof peer_notice_json!=='string')throw bad();
    const snapshot=initial.snapshot,material=snapshot.private_material,origin=object(material.recovery_origin),context=material.signed_context_json,actor=material.local_author_pubkey;
    if(!snapshot.state.recovery_only||typeof context!=='string'||typeof actor!=='string'||Object.keys(origin).sort().join(',')!=='format,source_epoch,source_revision,state_digest'||
      origin.format!=='purity-browser-recovery-origin-v1'||uint(origin.source_revision)>uint(initial.revision)||uint(origin.source_epoch)===0n||uint(origin.source_epoch)>uint(epoch)||typeof origin.state_digest!=='string'||!/^[0-9a-f]{64}$/.test(origin.state_digest))throw bad();
    if(!unfunded)validateFundedRecoveryOrigin(snapshot,verifier,initial.revision,epoch);
    const check=async()=>{live();const now=await writer.read();live();if(now.revision!==initial.revision||!same(now.snapshot,snapshot))throw bad();};
    const observe=async()=>{
      await check();const watcher=new BrowserSwapWatcher(writer,context,actor,verifier,{first:first_backend,second:second_backend},{clock}),review=unfunded?await watcher.getUnfundedRecoveryReview(scope.signal):await watcher.getRecoveryReview(peer_notice_json!,scope.signal);
      await check();
      if(review.journal_revision!==initial.revision||review.writer_epoch!==epoch||!review.preserved_state.recovery_only)throw bad();
      for(const c of Object.values(review.chains)){
        if('contract' in c&&(c.contract.status==='confirmed_spend_unchecked'||c.contract.spend&&(c.contract.spend.branch==='unknown'||c.contract.spend.branch===null||!c.contract.spend.agreed_payment)||c.pool_contract.spend&&(c.pool_contract.spend.branch==='unknown'||!c.pool_contract.spend.agreed_payment)))throw bad();
      }
      return review;
    };
    const review=await observe(),commitment=object(JSON.parse(verifier.browser_recovery_key_commitment(context,actor)));live();
    if(commitment.format!=='purity-browser-recovery-keys-v1'||commitment.trade_id!==snapshot.trade_id||commitment.agreement_id!==snapshot.agreement_id||commitment.role!==snapshot.state.role||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'].some(k=>commitment[k]!==false))throw bad();
    const terms=object(object(object(JSON.parse(context)).accept).payload),settlement=object(terms.settlement);
    const body=freeze({kind:'browser-recovery-authorization-v1',nonce:hex(crypto.getRandomValues(new Uint8Array(32))),review,origin:structuredClone(origin),keys:structuredClone(commitment.keys),deadlines_utc:structuredClone(settlement.deadlines),reviewed_at_utc:String(at),expires_at_utc:String(at+30n),new_trades_allowed:false}) as RecoveryApprovalBody;
    const encoder=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/LocalRecoveryAuthorization/v1'))),plain=encoder.encode(canonicalJson(body)),bytes=new Uint8Array(64+plain.length);bytes.set(tag);bytes.set(tag,32);bytes.set(plain,64);
    let challenge:string;try{challenge=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{plain.fill(0);bytes.fill(0);}
    await check();
    const request=freeze({purpose:'local-recovery-ownership',trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,role:snapshot.state.role,context:challenge,keys:body.keys,expires_at_utc:body.expires_at_utc}) as RecoveryOwnershipRequest;
    const proof=await (include_proof_body?proof_provider(request,freeze({body_json:canonicalJson(body)})):proof_provider(request));await check();if(typeof proof!=='string')throw bad();
    const verified=object(JSON.parse(verifier.verify_browser_recovery_key_proof(context,actor,challenge,proof)));
    if(verified.keys_verified!==true||verified.context!==challenge||!same(verified.keys,body.keys)||verified.trade_id!==snapshot.trade_id||verified.agreement_id!==snapshot.agreement_id||verified.role!==snapshot.state.role)throw bad();
    const before=await observe();if(!same(comparableRecoveryReview(before),comparableRecoveryReview(review)))throw bad();
    const approved=await approve(freeze({operation:'APPROVE_RECOVERY',body,context:challenge,keys_verified:true}));await check();
    if(typeof approved!=='boolean')throw bad();if(!approved)return null;
    const after=await observe();if(!same(comparableRecoveryReview(after),comparableRecoveryReview(review)))throw bad();await check();
    const result:BrowserRecoveryApprovalEvidence={format:'purity-browser-recovery-approval-v1',record:{body,context:challenge,key_proof:JSON.parse(proof)},funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false};
    if(encoder.encode(JSON.stringify(result)).length>1048576)throw bad();live();return freeze(result);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();}
}
