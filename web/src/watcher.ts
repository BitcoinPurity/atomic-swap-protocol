import {canonicalJson} from './canonical.js';
import type {NostrVerifier} from './nostr-relay.js';
import {checkLocalFundingNotice} from './funding-notice.js';
import {validateTerminalControlHistory,type TerminalVerifier} from './terminal-controls.js';
import {validatePeerAbortAckHistory,type PeerAbortAckVerifier} from './peer-abort-ack.js';
import {fundingWatchRiskUnresolved} from './watch-resume-authorization.js';
import {validateWatchPauseCauses,type WatchPauseCause,type WatchPauseReason} from './watch-pauses.js';
import {validateRefundFeeAssessment} from './refund-policy.js';
import {latestManagedRefund,validateManagedRefundProjection} from './managed-refunds.js';
import { BrowserChainBackend, type BrowserChainSnapshot, type ChainScriptDiscovery, type ChainScriptMatch, type IsolatedInputLocator, type FundingReview, type FundingFeePolicy, type CheckedFundingAssessment, type FundingSender, type FundingBroadcastOutcome, type FundingObservation, type FundingSpendObservation, type RefundReview, type RefundRecord, type CheckedRefundAssessment, type RevealReview, type RevealPlan, type RevealFeeAssessment, type CheckedRevealPreparation, type OutpointStatusHint, type FeePolicyHint, type FirstRedeemRecord, type MempoolPreimage, type RecoveryCandidate, type RecoveryContractProof, type RecoveryPoolProof, type RecoveryCandidateScan, type ChainTip } from "./chain-backend.js";
import type { BrowserSwapSnapshot, BrowserTradeState, BrowserWriter } from "./journal.js";
import type { ElectrumFeeQuote, ElectrumOutpointHint, ElectrumScriptDiscovery } from "./chain-backend.js";
import { BrowserPrivateReceiver, checkedPrivateRelayEndpoint, type PrivateMailboxResult } from './private-relay.js';
import {validateFundingFeeHistory,type FundingFeeCandidate,type FundingFeeVerifier} from './funding-fees.js';
import {validateEmergencyRefundHistory,type EmergencyRefundVerifier,type EmergencyRefundDispatchResult} from './emergency-refund.js';
import {validateParticipantRedeemHistory} from './participant-redeem.js';
import {validateInitiatorRedeemHistory} from './initiator-redeem.js';
import {projectCancellationSourceHistory} from './cancellation-source-history.js';
import {projectSettlementSourceHistory} from './settlement-source-history.js';
import type {SettlementParameters,SettlementAssessment,SettlementRecordedHistory,SettlementReview,SettlementLegHistory,CancellationParameters,CancellationLocation,CancellationReview,CancellationAssessment} from './chain-backend.js';
import {validateRecoveryAuthorizationHistory,type RecoveryAuthorizationRecord,type RecoveryAuthorizationVerifier} from './recovery-authorization.js';

type Control = {
  snapshot(): string;
  record_local_ready(raw: string, installed: boolean, now: string): void;
  record_peer_ready(raw: string, now: string): void;
  halt(reason: string): void;
  freeze_funding(review: FundingReview, now: string): string;
  funding_action(review: FundingReview, frozenRequest: string, now: string): string;
  record_mempool_preimage(request:string,frozenAt:string,record:string):void;
  record_public_secret(request: string, frozenAt: string, record: string): void;
  refund_action(review:RefundReview,frozenRequest:string,frozenAt:string,now:string):string;
  mark_reveal_exposure(review:RevealReview,frozenRequest:string,frozenAt:string,signature:string,now:string):string;
  free(): void;
};
export type WatchVerifier = NostrVerifier & Pick<TerminalVerifier,'validate_browser_local_abort'|'validate_browser_local_abort_ack'> & Pick<PeerAbortAckVerifier,'validate_browser_peer_abort_ack'|'open_browser_peer_abort_ack'> & {
  validate_browser_mempool_preimage(context:string,request:string,actor:string,frozenAt:string,record:string):string;
  validate_private_mailbox_frame(raw:string,now:string):string;
  browser_swap_mailbox(context:string,author:string,key:string):string;
  browser_swap_private_disposition(context:string,author:string,outer:string,key:string,now:string):string;
  open_browser_peer_ready(context:string,author:string,outer:string,key:string,now:string):string;
  open_browser_peer_abort(context:string,author:string,outer:string,key:string,now:string):string;
  validate_browser_peer_abort(context:string,author:string,inner:string,now:string):string;
  validate_browser_funding_notice(context:string,author:string,inner:string,now:string):string;
  open_browser_peer_funding_notice(context:string,author:string,outer:string,key:string,now:string):string;
  validate_event(raw:string,now:string):string;
  BrowserSwapState: {
    new (context: string, actor: string): Control;
    recover(context: string, actor: string, checkpoint: string): Control;
    recover_authorized?(context:string,actor:string,checkpoint:string,record:string):Control;
    recover_watch_authorized?(context:string,actor:string,checkpoint:string,record:string):Control;
  };
  validate_swap_agreement(order: string, take: string, accept: string, limits: string, now: string): string;
  validate_frozen_browser_spend(context: string, request: string, actor: string, frozenAt: string, record: string): string;
  validate_browser_refund_record(context:string,request:string,actor:string,frozenAt:string,record:string):string;
  validate_frozen_browser_funding(context: string, request: string, actor: string, frozenAt: string): string;
  validate_browser_reveal_exposure(context:string,request:string,actor:string,frozenAt:string,record:string):string;
  validate_browser_first_redeem(context:string,request:string,actor:string,frozenAt:string,exposure:string,record:string):string;
};
type LegName = "first" | "second";
type KnownOutput = Omit<ChainScriptMatch, "confirmations" | "chain_status" | "spend">;
type KnownSpend = { outpoint_txid: string; outpoint_vout: string; txid: string; block_hash: string; height: string;
  first_tip?:{tip_hash:string;tip_height:string;tip_chainwork:string;observed_at_utc:string} };
type WatchLeg = {
  chain_profile: string; script_pubkey: string; birthday_height: string; birthday_block_hash: string | null;
  last: ChainScriptDiscovery | ElectrumScriptDiscovery | null; known_outputs: KnownOutput[]; known_spends: KnownSpend[];
  error: "CHAIN_READ_FAILED" | null; reorg_seen: boolean;
};
type Watch = {
  format: "purity-browser-watch-v1"; local_author_pubkey: string; round: string;
  paused: boolean; checked_at_utc: string; legs: { first: WatchLeg; second: WatchLeg };
};
export type BrowserWatchStatus = Readonly<{
  round: string; paused: boolean; ready_sent: boolean; peer_ready: boolean; recovery_only: boolean;
  funds_authorized: false; secret_exposure_authorized: false;
  funding_status: FundingObservation["status"] | "unavailable" | null;
}>;
export type BrowserRecoveryCatalogue=Readonly<{
  format:'purity-browser-recovery-catalogue-v1';trade_id:string;agreement_id:string;local_author_pubkey:string;role:BrowserTradeState['role'];
  journal_revision:string;writer_epoch:string;state_digest:string;
  first:Readonly<{chain_profile:string;script_pubkey:string;start_height:string;candidates:readonly RecoveryCandidate[]}>;
  second:Readonly<{chain_profile:string;script_pubkey:string;start_height:string;candidates:readonly RecoveryCandidate[]}>;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;
}>;
export type BrowserSettlementSourceCatalogue=Readonly<{
  format:'purity-browser-settlement-source-v1';trade_id:string;agreement_id:string;local_author_pubkey:string;role:BrowserTradeState['role'];
  journal_revision:string;writer_epoch:string;state_digest:string;source_digest:string;checked_at_utc:string;expires_at_utc:string;
  bindings:Readonly<Record<LegName,string>>;contracts:Readonly<Record<LegName,Readonly<Record<string,unknown>>>>;
  current_watch:Readonly<Watch>;recovery_authorizations:readonly RecoveryAuthorizationRecord[];
  funding_confirmations:readonly Readonly<{source:string;observation:FundingObservation}>[];
  funding_spends:readonly Readonly<{source:string;record:FundingSpendObservation}>[];
  funding_status:Readonly<{observation:FundingObservation|null;error:'CHAIN_READ_FAILED'|null;lost:boolean;risk_round:string|null}>;
  preserved_state:Readonly<BrowserTradeState>;pause_causes:readonly Readonly<WatchPauseCause>[];
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;inventory_release_authorized:false;receipt_authorized:false;
}>;
export type BrowserJournalSettlementReview=Readonly<{
  format:'purity-browser-journal-settlement-review-v1';trade_id:string;agreement_id:string;local_author_pubkey:string;
  journal_revision:string;writer_epoch:string;state_digest:string;source_digest:string;checked_at_utc:string;expires_at_utc:string;
  history:SettlementRecordedHistory;assessment:SettlementAssessment;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;inventory_release_authorized:false;receipt_authorized:false;
}>;
export type BrowserCancellationSourceCatalogue=Readonly<Omit<BrowserSettlementSourceCatalogue,'format'|'bindings'|'contracts'> & {
  format:'purity-browser-cancellation-source-v1';candidate_context:string;local_leg:LegName;profile:string;request_json:string;
  funding_fee_termination:Readonly<Record<string,unknown>>;funding_fee_candidates:readonly FundingFeeCandidate[];funding_fee_attempts:readonly Readonly<Record<string,unknown>>[];
  funding_fee_deliveries:readonly Readonly<Record<string,unknown>>[];
}>;
export type BrowserJournalCancellationReview=Readonly<Omit<BrowserJournalSettlementReview,'format'|'history'|'assessment'> & {
  format:'purity-browser-journal-cancellation-review-v1';candidate_context:string;history:SettlementLegHistory;assessment:CancellationAssessment;
}>;
export type BrowserRecoveryReview=Readonly<{
  format:'purity-browser-recovery-review-v1';trade_id:string;agreement_id:string;local_author_pubkey:string;role:BrowserTradeState['role'];
  journal_revision:string;writer_epoch:string;state_digest:string;reviewed_at_utc:string;expires_at_utc:string;
  preserved_state:Readonly<BrowserTradeState>;new_trades_allowed:false;
  chains:Readonly<Record<LegName,Readonly<{tip:ChainTip;contract:RecoveryContractProof;pool_contract:RecoveryPoolProof;candidate_scan:RecoveryCandidateScan;
    pool:Readonly<{node_version:string|null;rbf:'always'|'unknown';mempool_sequence:string|null;digest:string}>}>>>;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;
}>;
export type BrowserUnfundedRecoveryReview=Readonly<Omit<BrowserRecoveryReview,'format'|'chains'> & {
  format:'purity-browser-unfunded-recovery-review-v1';
  chains:Readonly<Record<LegName,Readonly<{tip:ChainTip;script_pubkey:string;script:ChainScriptDiscovery;candidate_scan:RecoveryCandidateScan;
    pool:BrowserRecoveryReview['chains'][LegName]['pool']}>>>;
}>;
export type BrowserAnyRecoveryReview=BrowserRecoveryReview|BrowserUnfundedRecoveryReview;
export type BrowserWatchResumeReview=Readonly<{
  format:'purity-browser-watch-resume-review-v1';scope:'funded'|'locally-unfunded';review:BrowserAnyRecoveryReview;
  preserved_watch:Readonly<Watch>;pause_causes:readonly Readonly<WatchPauseCause>[];
  watch_reactivation_authorized:false;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;new_trades_allowed:false;
}>;
export type FundingApproval = (request: Readonly<{
  operation: "QUEUE_FUNDING" | "BROADCAST_FUNDING"; action_id: string; trade_id: string; agreement_id: string;
  txid: string; wtxid: string; leg: string; chain_profile: string; fee_sat: string; vsize: string;
  writer_epoch: string; revision: string; assessment: CheckedFundingAssessment;
}>) => boolean | Promise<boolean>;
export type RefundApproval = (request:Readonly<{operation:"QUEUE_REFUND";action_id:string;trade_id:string;agreement_id:string;
  writer_epoch:string;revision:string;record:RefundRecord}>)=>boolean|Promise<boolean>;
export type RefundBroadcastApproval=(request:Readonly<{operation:"BROADCAST_REFUND";action_id:string;trade_id:string;agreement_id:string;
  writer_epoch:string;revision:string;assessment:CheckedRefundAssessment;managed_candidate_context?:string;admission?:"replacement"|"unspent";review?:Readonly<Record<string,unknown>>}>)=>boolean|Promise<boolean>;
type RevealOutpointHint=OutpointStatusHint|ElectrumOutpointHint;
type RevealFeeHint=FeePolicyHint|ElectrumFeeQuote;
export type FirstRedeemPolicy=Readonly<{first_fee:FundingFeePolicy;second_fee:FundingFeePolicy;first_node_version:string|null;second_node_version:string|null;require_full_rbf:boolean}>;
export type FirstRedeemApproval=(request:Readonly<{operation:"REVEAL_SECRET";trade_id:string;agreement_id:string;writer_epoch:string;revision:string;preparation:CheckedRevealPreparation;policy:FirstRedeemPolicy;initial_outpoints:Readonly<Record<LegName,RevealOutpointHint>>;final_outpoints:Readonly<Record<LegName,RevealOutpointHint>>;first_fee_hint:RevealFeeHint}>)=>boolean|Promise<boolean>;
export type FirstRedeemBroadcastApproval=(request:Readonly<{operation:"BROADCAST_REDEEM";action_id:string;trade_id:string;agreement_id:string;writer_epoch:string;revision:string;preparation:CheckedRevealPreparation;policy:FirstRedeemPolicy;outpoints:Readonly<Record<LegName,RevealOutpointHint>>}>)=>boolean|Promise<boolean>;
const legs = ["first", "second"] as const;
function uint(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 0xffffffffffffffffn) throw Error("invalid watch integer");
  return BigInt(value);
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalid watch object");
  return value as Record<string, unknown>;
}
function fields(value: unknown, expected: string[]): Record<string, unknown> {
  const obj = object(value);
  if (Object.keys(obj).sort().join(",") !== [...expected].sort().join(",")) throw Error("invalid watch fields");
  return obj;
}
function hash(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw Error("invalid watch hash");
  return value;
}

function sameEvent(a: unknown,b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i)=>sameEvent(v,b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const x=object(a),y=object(b),keys=Object.keys(x);
    return keys.length === Object.keys(y).length && keys.every(k=>sameEvent(x[k],y[k]));
  }
  return false;
}


function freezeRecord<T>(value:T):T{
  if(value&&typeof value==='object'){for(const child of Object.values(value))freezeRecord(child);Object.freeze(value);}return value;
}

export class BrowserSwapWatcher {
  readonly #writer: BrowserWriter;
  readonly #context: string;
  readonly #actor: string;
  readonly #wasm: WatchVerifier;
  readonly #readers: Record<LegName, BrowserChainBackend>;
  readonly #interval: number;
  readonly #clock: () => string;
  readonly #meta: Record<string, unknown>;
  readonly #agreement: Record<string, unknown>;
  #control: Control;
  #watch!: Watch;
  #pauseCauses:WatchPauseCause[]=[];
  #used = false;
  #active = false;
  readonly #cancelled = Error("watch job cancelled or fenced");
  #inCallback = false;
  #mutating = false;
  #pending?: Promise<void>;
  #failed = false;
  #signal?: AbortSignal;
  #fundingObservationSnapshot?: BrowserChainSnapshot;
  #fundingStatus: BrowserWatchStatus["funding_status"] = null;

  constructor(writer: BrowserWriter, contextJson: string, localAuthor: string, verifier: WatchVerifier,
    readers: Record<LegName, BrowserChainBackend>, options: { interval_ms?: number; clock?: () => string; required_chain_source?: 'electrum' } = {}) {
    const interval = options.interval_ms ?? 1000;
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 60000 || readers.first === readers.second ||
        !(readers.first instanceof BrowserChainBackend) || !(readers.second instanceof BrowserChainBackend)) throw Error("invalid watch configuration");
    // Validate the original bytes before JSON.parse can erase duplicate fields.
    const control = new verifier.BrowserSwapState(contextJson, localAuthor);
    try {
      this.#meta = object(JSON.parse(control.snapshot()));
      const context = object(JSON.parse(contextJson));
      this.#agreement = object(JSON.parse(verifier.validate_swap_agreement(JSON.stringify(context.order), JSON.stringify(context.take),
        JSON.stringify(context.accept), JSON.stringify(context.asset_limits), context.now_utc as string)));
    } catch (error) { control.free(); throw error; }
    this.#control = control; this.#writer = writer; this.#context = contextJson; this.#actor = localAuthor;
    this.#wasm = verifier; this.#readers = { ...readers }; this.#interval = interval;
    this.#clock = options.clock ?? (() => String(Math.floor(Date.now() / 1000)));
  }

  get active(): boolean { return this.#active && !this.#failed && !this.#signal?.aborted; }

  async getRecoveryCandidateCatalogue(signal?:AbortSignal):Promise<BrowserRecoveryCatalogue>{
    if(this.#used)throw Error('watch job already used');this.#used=true;this.#signal=signal;
    try{
      const started=performance.now(),at=uint(this.#now()),epoch=this.#writer.epoch;let last=at;
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('historical recovery catalogue expired');last=now;};
      live();const current=await this.#current(),snapshot=current.snapshot;this.#restore(snapshot,current.revision);live();
      const catalogue=await this.#recoveryCatalogue(current,live);
      live();const after=await this.#current();live();if(after.revision!==current.revision||!sameEvent(after.snapshot,snapshot))throw Error('catalogue revision changed');
      return catalogue;
    }finally{this.#control.free();}
  }

  async #recoveryCatalogue(current:{revision:string;snapshot:BrowserSwapSnapshot},live:()=>void):Promise<BrowserRecoveryCatalogue>{
      const snapshot=current.snapshot;
      if(uint(current.revision)===0n||uint(current.revision)>1048575n||uint(this.#writer.epoch)===0n||uint(this.#writer.epoch)>1048575n||!legs.every(name=>this.#readers[name].usesVerifier(this.#wasm,object(this.#agreement[name]).chain_profile as string)))throw Error('invalid catalogue journal or profile');
      const ready=snapshot.runtime.local_ready_json;
      if(snapshot.state.ready_sent){
        if(typeof ready!=='string')throw Error('missing local READY history');const historical=new this.#wasm.BrowserSwapState(this.#context,this.#actor);
        try{historical.record_local_ready(ready,true,object(JSON.parse(ready)).created_at as string);}finally{historical.free();}
      }else if(ready!==undefined)throw Error('unbound local READY history');
      if(snapshot.private_material.frozen_funding!==undefined){
        const pair=object(object(JSON.parse(object(snapshot.private_material.frozen_funding).request_json as string)).funding);
        if(!sameEvent(JSON.parse(ready as string),object(pair.initiator_ready).author_pubkey===this.#actor?pair.initiator_ready:pair.participant_ready)||!sameEvent(JSON.parse(snapshot.runtime.peer_ready_json as string),object(pair.initiator_ready).author_pubkey===this.#actor?pair.participant_ready:pair.initiator_ready))throw Error('catalogue READY pair changed');
      }
      const verifier=this.#wasm as unknown as FundingFeeVerifier;
      if(snapshot.private_material.emergency_refunds===undefined&&['emergency_refund_attempts','emergency_refund_deliveries'].some(k=>snapshot.private_material[k]!==undefined))throw Error('orphan emergency history');
      await validateFundingFeeHistory(snapshot,verifier,current.revision,this.#writer.epoch);live();
      await validateEmergencyRefundHistory(snapshot,verifier,current.revision,this.#writer.epoch);live();
      await validateParticipantRedeemHistory(snapshot,verifier,current.revision,this.#writer.epoch);live();
      await validateInitiatorRedeemHistory(snapshot,verifier,current.revision,this.#writer.epoch);live();
      const known=['frozen_funding','queued_funding','queued_refund','queued_first_redeem','first_reveal_exposure','funding_fee_candidates','funding_fee_termination','funding_fee_attempts','funding_fee_deliveries','emergency_refunds','emergency_refund_attempts','emergency_refund_deliveries','participant_redeems','participant_redeem_attempts','participant_redeem_deliveries','initiator_redeems','initiator_redeem_attempts','initiator_redeem_deliveries'];
      for(const key of Object.keys(snapshot.private_material))if(/^(frozen_|queued_|funding_|refund_|first_redeem_|second_redeem_|cancel_|cpfp_|emergency_refund|participant_redeem|initiator_redeem)/.test(key)&&!known.includes(key)&&! /^(funding_(attempt|confirmation|spend)|refund_attempt|first_redeem_attempt)_[1-9][0-9]*$/.test(key))throw Error('unsupported money history');
      for(const key of Object.keys(snapshot.runtime))if(/^(frozen_|queued_|funding_|refund_|first_redeem_|second_redeem_|cancel_|cpfp_|emergency_refund|participant_redeem|initiator_redeem)/.test(key)&&!['funding_deliveries','funding_observation','funding_observation_error','funding_confirmation_lost','funding_confirmation_risk_round','refund_deliveries','first_redeem_deliveries'].includes(key))throw Error('unsupported runtime money history');
      const result={first:[] as RecoveryCandidate[],second:[] as RecoveryCandidate[]},ids=new Map<string,{leg:LegName;candidate:RecoveryCandidate}>();
      const add=(name:LegName,kind:string,prefix:string,value:unknown)=>{
        const record=object(value),txid=hash(record.txid),raw=record.signed_tx_hex;
        if(typeof raw!=='string'||!raw.length||raw.length>800000||raw.length%2||!/^[0-9a-f]+$/.test(raw))throw Error('invalid catalogue transaction');
        const candidate={action_id:prefix+':'+txid,kind,txid,raw_hex:raw},old=ids.get(txid);
        if(old){if(old.leg!==name||!sameEvent(old.candidate,candidate))throw Error('ambiguous catalogue candidate');return;}
        if(ids.size===1024)throw Error('catalogue candidate quota exceeded');ids.set(txid,{leg:name,candidate});result[name].push(candidate);
      };
      const own=snapshot.state.role==='Initiator'?'first':'second';
      if(snapshot.private_material.frozen_funding!==undefined)add(own,'BROADCAST_FUNDING','funding',snapshot.private_material.frozen_funding);
      if(snapshot.private_material.queued_refund!==undefined)add(own,'BROADCAST_REFUND','refund',object(snapshot.private_material.queued_refund).record);
      for(const value of (snapshot.private_material.emergency_refunds??[]) as unknown[])add(own,'BROADCAST_REFUND','refund',object(object(value).body).record);
      if(snapshot.private_material.queued_first_redeem!==undefined)add('second','BROADCAST_REDEEM','redeem',object(snapshot.private_material.queued_first_redeem).record);
      for(const value of (snapshot.private_material.participant_redeems??[]) as unknown[])add('first','BROADCAST_SECOND_REDEEM','second-redeem',object(value).record);
      for(const value of (snapshot.private_material.initiator_redeems??[]) as unknown[])add('second','BROADCAST_REDEEM','redeem',object(value).record);
      for(const value of (snapshot.private_material.funding_fee_candidates??[]) as unknown[]){const c=object(value),kind=object(c.review).kind as string;add(own,kind==='CPFP'?'BROADCAST_CPFP':'BROADCAST_CANCEL',kind==='CPFP'?'cpfp':'cancel',c.record);}
      for(const action of snapshot.outbox)if(action.kind.startsWith('BROADCAST_')){const entry=ids.get(action.payload.txid as string);if(!entry||entry.candidate.action_id!==action.action_id||entry.candidate.kind!==action.kind||!sameEvent(action.payload,{type:action.kind,txid:entry.candidate.txid,raw_hex:entry.candidate.raw_hex}))throw Error('unbound outbox money action');}
      const encoder=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/LocalRecoveryState/v1'))),plain=encoder.encode(canonicalJson(snapshot)),buffer=new Uint8Array(64+plain.length);buffer.set(tag);buffer.set(tag,32);buffer.set(plain,64);let stateDigest:string;
      try{stateDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');}finally{plain.fill(0);buffer.fill(0);}
      const catalogue={format:'purity-browser-recovery-catalogue-v1' as const,trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,local_author_pubkey:this.#actor,role:snapshot.state.role,journal_revision:current.revision,writer_epoch:this.#writer.epoch,state_digest:stateDigest,
        ...Object.fromEntries(legs.map(name=>[name,{chain_profile:this.#watch.legs[name].chain_profile,script_pubkey:this.#watch.legs[name].script_pubkey,start_height:this.#watch.legs[name].birthday_height,candidates:result[name]}])),funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const};
      if(encoder.encode(JSON.stringify(catalogue)).length>1048576)throw Error('catalogue encoded quota exceeded');return freezeRecord(catalogue) as BrowserRecoveryCatalogue;
  }

  async getCancellationSourceCatalogue(candidateContext:string,signal?:AbortSignal):Promise<BrowserCancellationSourceCatalogue>{
    if(this.#used)throw Error('watch job already used');this.#used=true;
    const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();this.#signal=scope.signal;
    let timer:ReturnType<typeof setTimeout>|undefined,stop!:()=>void;
    const stopped=new Promise<never>((_,reject)=>{stop=()=>reject(Error('cancellation source cancelled or timed out'));});scope.signal.addEventListener('abort',stop,{once:true});
    try{
      const at=uint(this.#now()),started=performance.now(),epoch=this.#writer.epoch;let last=at;
      if(at>0xffffffffffffffffn-30n)throw Error('cancellation source UTC overflow');hash(candidateContext);
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('cancellation source expired');last=now;};
      timer=setTimeout(abort,30000);
      const action=(async()=>{
        live();const initial=structuredClone(await this.#current());live();const snapshot=initial.snapshot;this.#restore(snapshot,initial.revision);live();
        const catalogue=await this.#recoveryCatalogue(initial,live);live();
        validateRecoveryAuthorizationHistory(snapshot,this.#wasm as unknown as RecoveryAuthorizationVerifier,initial.revision,epoch);live();
        const archives=(snapshot.private_material.recovery_authorizations??[]) as unknown as RecoveryAuthorizationRecord[];
        for(const record of archives)if(record.body.kind==='browser-watch-resume-authorization-v1')this.#validateWatch(record.body.watch_review.preserved_watch);
        if(snapshot.runtime.watch===undefined||!snapshot.state.ready_sent||!snapshot.state.peer_ready||!snapshot.state.watch_installed)throw Error('cancellation watch and READY history required');
        if(snapshot.runtime.funding_confirmation_lost!==undefined&&typeof snapshot.runtime.funding_confirmation_lost!=='boolean'||snapshot.runtime.funding_confirmation_risk_round!==undefined&&uint(snapshot.runtime.funding_confirmation_risk_round)>uint(this.#watch.round))throw Error('invalid cancellation funding risk history');
        const material=snapshot.private_material,candidates=material.funding_fee_candidates as unknown as FundingFeeCandidate[],selected=candidates?.find(c=>c.context===candidateContext);
        if(!selected||selected.review.kind!=='CANCEL'||object(selected.record.parameters).kind!=='CANCEL'||material.funding_fee_termination===undefined)throw Error('exact retained cancellation candidate required');
        const frozen=object(material.frozen_funding),own=snapshot.state.role==='Initiator'?'first':'second';
        const request={context_json:this.#context,local_author_pubkey:this.#actor,frozen_request_json:frozen.request_json,frozen_at_utc:frozen.frozen_at_utc,candidate:selected.record,signatures:selected.signatures};
        const confirmations=Object.keys(material).filter(k=>k.startsWith('funding_confirmation_')),spends=Object.keys(material).filter(k=>k.startsWith('funding_spend_'));
        const body={format:'purity-browser-cancellation-source-v1' as const,trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,local_author_pubkey:this.#actor,role:snapshot.state.role,
          journal_revision:initial.revision,writer_epoch:epoch,state_digest:catalogue.state_digest,checked_at_utc:String(at),expires_at_utc:String(at+30n),
          candidate_context:candidateContext,local_leg:own,profile:this.#watch.legs[own].chain_profile,request_json:JSON.stringify(request),
          current_watch:structuredClone(snapshot.runtime.watch),recovery_authorizations:structuredClone(archives),
          funding_confirmations:Array.from({length:confirmations.length},(_,i)=>({source:'funding_confirmation_'+(i+1),observation:structuredClone(object(material['funding_confirmation_'+(i+1)]).observation)})),
          funding_spends:Array.from({length:spends.length},(_,i)=>({source:'funding_spend_'+(i+1),record:structuredClone(material['funding_spend_'+(i+1)])})),
          funding_status:{observation:structuredClone(snapshot.runtime.funding_observation??null),error:snapshot.runtime.funding_observation_error??null,lost:snapshot.runtime.funding_confirmation_lost===true,risk_round:snapshot.runtime.funding_confirmation_risk_round??null},
          funding_fee_termination:structuredClone(material.funding_fee_termination),funding_fee_candidates:structuredClone(candidates),funding_fee_attempts:structuredClone(material.funding_fee_attempts??[]),funding_fee_deliveries:structuredClone(material.funding_fee_deliveries??[]),
          preserved_state:structuredClone(snapshot.state),pause_causes:structuredClone(validateWatchPauseCauses(snapshot.runtime.watch_pause_causes)),
          funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const};
        const encoder=new TextEncoder(),plain=encoder.encode(canonicalJson(body));if(plain.length>8388608)throw Error('cancellation source quota exceeded');
        const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/BrowserCancellationSourceCatalogue/v1'))),buffer=new Uint8Array(64+plain.length);buffer.set(tag);buffer.set(tag,32);buffer.set(plain,64);let digest:string;
        try{digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');}finally{plain.fill(0);buffer.fill(0);}
        live();const after=await this.#current();live();if(after.revision!==initial.revision||!sameEvent(after.snapshot,snapshot))throw Error('cancellation source revision changed');
        const result={...body,source_digest:digest};if(encoder.encode(JSON.stringify(result)).length>8388608)throw Error('cancellation source quota exceeded');
        return freezeRecord(result) as unknown as BrowserCancellationSourceCatalogue;
      })();return await Promise.race([action,stopped]);
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.signal.removeEventListener('abort',stop);scope.abort();this.#control.free();}
  }

  async withCancellationReview<T>(candidateContext:string,location:CancellationLocation,parameters:CancellationParameters,
    consume:(review:CancellationReview,summary:BrowserJournalCancellationReview)=>T|Promise<T>,signal?:AbortSignal,retainedSource?:BrowserCancellationSourceCatalogue):Promise<T>{
    if(this.#used)throw Error('watch job already used');this.#used=true;
    const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();this.#signal=scope.signal;
    let timer:ReturnType<typeof setTimeout>|undefined,stop!:()=>void;
    const stopped=new Promise<never>((_,reject)=>{stop=()=>reject(Error('journal cancellation review cancelled or timed out'));});scope.signal.addEventListener('abort',stop,{once:true});
    try{
      if(typeof consume!=='function')throw Error('cancellation consumer required');
      const local=structuredClone(parameters),locator=structuredClone(location),capturedSource=retainedSource===undefined?undefined:structuredClone(retainedSource),at=uint(this.#now()),started=performance.now(),epoch=this.#writer.epoch;let last=at;
      if(at>0xffffffffffffffffn-30n)throw Error('cancellation review UTC overflow');
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('journal cancellation review expired');last=now;};
      timer=setTimeout(abort,30000);
      const action=(async()=>{
        live();const initial=structuredClone(await this.#current());live();
        const source=capturedSource??await new BrowserSwapWatcher(this.#writer,this.#context,this.#actor,this.#wasm,this.#readers,{clock:this.#clock}).getCancellationSourceCatalogue(candidateContext,scope.signal);live();
        if(source.journal_revision!==initial.revision||source.writer_epoch!==epoch||source.candidate_context!==candidateContext)throw Error('cancellation source changed');
        const fresh=async()=>{live();const current=await this.#current();live();if(uint(this.#now())>uint(source.expires_at_utc)||current.revision!==initial.revision||!sameEvent(current.snapshot,initial.snapshot))throw Error('cancellation journal changed');};
        await fresh();const history=projectCancellationSourceHistory(source),reader=this.#readers[source.local_leg],chain=await reader.getVerifiedSnapshot(scope.signal,[],'electrum');await fresh();
        const request=object(JSON.parse(source.request_json)),candidate=object(request.candidate);
        const result=await reader.withCancellationReview(chain,source.request_json,locator,local,async(review,assessment)=>{
          const native=object(JSON.parse(review.verify_journal_source(JSON.stringify(initial.snapshot),JSON.stringify(source),this.#now())));
          if(native.source_digest!==source.source_digest||native.state_digest!==source.state_digest||native.journal_revision!==source.journal_revision||native.writer_epoch!==source.writer_epoch||!sameEvent(native.history,history))throw Error('native cancellation journal binding changed');
          await fresh();if(assessment.trade_id!==source.trade_id||assessment.agreement_id!==source.agreement_id||assessment.local_author_pubkey!==source.local_author_pubkey||assessment.leg!==source.local_leg||assessment.profile!==source.profile||assessment.cancel_txid!==candidate.txid||assessment.original_txid!==candidate.frozen_funding_txid||assessment.reorg_history!=='verified_supplied_recorded_paths'||typeof assessment.recorded_history_digest!=='string')throw Error('journal cancellation identity changed');
          const deadline=[at+30n,uint(source.expires_at_utc),uint(assessment.expires_at_utc)].reduce((a,b)=>a<b?a:b);
          const summary=freezeRecord({format:'purity-browser-journal-cancellation-review-v1' as const,trade_id:source.trade_id,agreement_id:source.agreement_id,local_author_pubkey:source.local_author_pubkey,
            journal_revision:source.journal_revision,writer_epoch:epoch,state_digest:source.state_digest,source_digest:source.source_digest,candidate_context:candidateContext,
            checked_at_utc:assessment.checked_at_utc,expires_at_utc:String(deadline),history,assessment,
            funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const});
          const value=await consume(review,summary);await fresh();if(uint(this.#now())>deadline)throw Error('journal cancellation deadline passed');return value;
        },scope.signal,history);await fresh();return result;
      })();return await Promise.race([action,stopped]);
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.signal.removeEventListener('abort',stop);scope.abort();this.#control.free();}
  }

  async getSettlementSourceCatalogue(signal?:AbortSignal):Promise<BrowserSettlementSourceCatalogue>{
    if(this.#used)throw Error('watch job already used');this.#used=true;this.#signal=signal;
    try{
      const at=uint(this.#now()),started=performance.now(),epoch=this.#writer.epoch;let last=at;
      if(at>0xffffffffffffffffn-30n)throw Error('settlement source UTC overflow');
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('settlement source expired');last=now;};
      live();const initial=await this.#current(),snapshot=initial.snapshot;this.#restore(snapshot,initial.revision);live();
      const candidateBefore=await this.#current();live();
      if(candidateBefore.revision!==initial.revision||!sameEvent(candidateBefore.snapshot,snapshot))throw Error('settlement source changed');
      const candidates=await this.#recoveryCatalogue(initial,live);live();
      const candidateAfter=await this.#current();live();
      if(candidateAfter.revision!==initial.revision||!sameEvent(candidateAfter.snapshot,snapshot))throw Error('settlement source changed');
      if(candidates.journal_revision!==initial.revision||candidates.writer_epoch!==epoch)throw Error('settlement source changed');
      validateRecoveryAuthorizationHistory(snapshot,this.#wasm as unknown as RecoveryAuthorizationVerifier,initial.revision,epoch);live();
      const archives=(snapshot.private_material.recovery_authorizations??[]) as unknown as RecoveryAuthorizationRecord[];
      for(const record of archives)if(record.body.kind==='browser-watch-resume-authorization-v1')this.#validateWatch(record.body.watch_review.preserved_watch);
      if(snapshot.runtime.watch===undefined||!snapshot.state.ready_sent||!snapshot.state.peer_ready||!snapshot.state.watch_installed)throw Error('settlement watch and READY history required');
      if(snapshot.runtime.funding_confirmation_lost!==undefined&&typeof snapshot.runtime.funding_confirmation_lost!=='boolean'||snapshot.runtime.funding_confirmation_risk_round!==undefined&&uint(snapshot.runtime.funding_confirmation_risk_round)>uint(this.#watch.round))throw Error('invalid settlement funding risk history');
      const frozen=object(snapshot.private_material.frozen_funding),request=object(JSON.parse(frozen.request_json as string)),own=snapshot.state.role==='Initiator'?'first':'second',peer=own==='first'?'second':'first';
      const notices:unknown[]=[];
      if(snapshot.private_material.private_peer_funding_notice!==undefined)notices.push(JSON.parse(object(snapshot.private_material.private_peer_funding_notice).inner_event_json as string));
      if(own==='second')notices.push(request.first_notice);
      if(snapshot.private_material.first_reveal_exposure!==undefined)notices.push(object(JSON.parse(object(object(object(snapshot.private_material.first_reveal_exposure).record).signature_record).risk_request_json as string)).second_notice);
      if(!notices.length||notices.some(n=>!sameEvent(n,notices[0])))throw Error('complete immutable peer funding notice required');
      const notice=object(notices[0]);this.#bindPeerFundingNotice(snapshot,notice);
      const funding=object(request.funding);if(!sameEvent(object(notice.payload).ready_events,[funding.initiator_ready,funding.participant_ready]))throw Error('settlement peer READY history changed');
      const bindings={first:'',second:''};bindings[own]=JSON.stringify({type:'frozen',request_json:frozen.request_json,frozen_at_utc:frozen.frozen_at_utc});bindings[peer]=JSON.stringify({type:'notice',leg:peer,event:notice});
      const verifier=this.#wasm as WatchVerifier & {validate_browser_recovery_binding?:(context:string,actor:string,binding:string,now:string)=>string};if(!verifier.validate_browser_recovery_binding)throw Error('native settlement source binding required');
      const contracts={} as Record<LegName,Record<string,unknown>>;
      for(const name of legs){
        const c=object(JSON.parse(verifier.validate_browser_recovery_binding(this.#context,this.#actor,bindings[name],String(last))));
        if(c.format!=='purity-browser-recovery-binding-v1'||c.trade_id!==snapshot.trade_id||c.agreement_id!==snapshot.agreement_id||c.local_author_pubkey!==this.#actor||c.leg!==name||c.chain_profile!==this.#watch.legs[name].chain_profile||c.script_pubkey!==this.#watch.legs[name].script_pubkey||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'].some(k=>c[k]!==false))throw Error('settlement source binding mismatch');contracts[name]=c;live();
      }
      const material=snapshot.private_material,confirmations=Object.keys(material).filter(k=>k.startsWith('funding_confirmation_')),spends=Object.keys(material).filter(k=>k.startsWith('funding_spend_'));
      const body={format:'purity-browser-settlement-source-v1' as const,trade_id:snapshot.trade_id,agreement_id:snapshot.agreement_id,local_author_pubkey:this.#actor,role:snapshot.state.role,
        journal_revision:initial.revision,writer_epoch:epoch,state_digest:candidates.state_digest,checked_at_utc:String(at),expires_at_utc:String(at+30n),bindings,contracts,
        current_watch:structuredClone(snapshot.runtime.watch),recovery_authorizations:structuredClone(archives),
        funding_confirmations:Array.from({length:confirmations.length},(_,i)=>({source:'funding_confirmation_'+(i+1),observation:structuredClone(object(material['funding_confirmation_'+(i+1)]).observation)})),
        funding_spends:Array.from({length:spends.length},(_,i)=>({source:'funding_spend_'+(i+1),record:structuredClone(material['funding_spend_'+(i+1)])})),
        funding_status:{observation:structuredClone(snapshot.runtime.funding_observation??null),error:snapshot.runtime.funding_observation_error??null,lost:snapshot.runtime.funding_confirmation_lost===true,risk_round:snapshot.runtime.funding_confirmation_risk_round??null},
        preserved_state:structuredClone(snapshot.state),pause_causes:structuredClone(validateWatchPauseCauses(snapshot.runtime.watch_pause_causes)),
        funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const};
      const encoder=new TextEncoder(),plain=encoder.encode(canonicalJson(body));if(plain.length>8388608)throw Error('settlement source quota exceeded');
      const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/BrowserSettlementSourceCatalogue/v1'))),buffer=new Uint8Array(64+plain.length);buffer.set(tag);buffer.set(tag,32);buffer.set(plain,64);let digest:string;
      try{digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');}finally{plain.fill(0);buffer.fill(0);}
      live();const after=await this.#current();live();if(after.revision!==initial.revision||!sameEvent(after.snapshot,snapshot))throw Error('settlement source revision changed');
      const result={...body,source_digest:digest};if(encoder.encode(JSON.stringify(result)).length>8388608)throw Error('settlement source quota exceeded');
      return freezeRecord(result) as unknown as BrowserSettlementSourceCatalogue;
    }finally{this.#control.free();}
  }

  async withSettlementReview<T>(parameters:SettlementParameters,consume:(review:SettlementReview,summary:BrowserJournalSettlementReview)=>T|Promise<T>,signal?:AbortSignal,retainedSource?:BrowserSettlementSourceCatalogue):Promise<T>{
    if(this.#used)throw Error('watch job already used');this.#used=true;this.#signal=signal;
    const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      if(typeof consume!=='function')throw Error('settlement consumer required');
      const local=structuredClone(parameters),capturedSource=retainedSource===undefined?undefined:structuredClone(retainedSource),at=uint(this.#now()),started=performance.now(),epoch=this.#writer.epoch;let last=at;
      if(at>0xffffffffffffffffn-30n)throw Error('settlement review UTC overflow');
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(scope.signal.aborted||this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('journal settlement review expired');last=now;};
      timer=setTimeout(abort,30000);live();const initial=await this.#current();live();
      const source=capturedSource??await new BrowserSwapWatcher(this.#writer,this.#context,this.#actor,this.#wasm,this.#readers,{clock:this.#clock}).getSettlementSourceCatalogue(scope.signal);live();
      if(source.journal_revision!==initial.revision||source.writer_epoch!==epoch)throw Error('settlement source changed');
      const fresh=async()=>{live();const now=await this.#current();live();if(uint(this.#now())>uint(source.expires_at_utc)||now.revision!==initial.revision||!sameEvent(now.snapshot,initial.snapshot))throw Error('settlement journal changed');};
      await fresh();const history=projectSettlementSourceHistory(source),first=await this.#readers.first.getVerifiedSnapshot(scope.signal,[],'electrum');await fresh();const second=await this.#readers.second.getVerifiedSnapshot(scope.signal,[],'electrum');await fresh();
      const result=await this.#readers.first.withSettlementReview(first,this.#readers.second,second,this.#context,this.#actor,source.bindings,
        {first:source.current_watch.legs.first.birthday_height,second:source.current_watch.legs.second.birthday_height},local,async(review,assessment)=>{
          await fresh();if(assessment.trade_id!==source.trade_id||assessment.agreement_id!==source.agreement_id||assessment.local_author_pubkey!==source.local_author_pubkey||assessment.reorg_history!=='verified_supplied_recorded_paths'||typeof assessment.recorded_history_digest!=='string')throw Error('journal settlement identity changed');
          const native=object(JSON.parse(review.verify_journal_source(JSON.stringify(initial.snapshot),JSON.stringify(source),this.#now())));
          if(native.format!=='purity-browser-native-settlement-source-v1'||native.trade_id!==source.trade_id||native.agreement_id!==source.agreement_id||native.local_author_pubkey!==source.local_author_pubkey||native.role!==source.role||native.journal_revision!==source.journal_revision||native.writer_epoch!==epoch||native.state_digest!==source.state_digest||native.source_digest!==source.source_digest||!sameEvent(native.history,history)||native.checked_at_utc!==source.checked_at_utc||native.expires_at_utc!==source.expires_at_utc||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].some(k=>native[k]!==false))throw Error('Native settlement source mismatch');
          await fresh();
          const expires=uint(source.expires_at_utc)<uint(assessment.expires_at_utc)?source.expires_at_utc:assessment.expires_at_utc;
          const summary=freezeRecord({format:'purity-browser-journal-settlement-review-v1' as const,trade_id:source.trade_id,agreement_id:source.agreement_id,local_author_pubkey:source.local_author_pubkey,
            journal_revision:source.journal_revision,writer_epoch:epoch,state_digest:source.state_digest,source_digest:source.source_digest,checked_at_utc:assessment.checked_at_utc,expires_at_utc:expires,history,assessment,
            funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const});
          const value=await consume(review,summary);await fresh();return value;
        },scope.signal,history);
      await fresh();return result;
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();this.#control.free();}
  }

  async getRecoveryReview(peerNoticeJson:string,signal?:AbortSignal):Promise<BrowserRecoveryReview>{
    return await this.#getRecoveryReview(peerNoticeJson,signal) as BrowserRecoveryReview;
  }
  async getUnfundedRecoveryReview(signal?:AbortSignal):Promise<BrowserUnfundedRecoveryReview>{
    return await this.#getRecoveryReview(undefined,signal,true) as BrowserUnfundedRecoveryReview;
  }
  async getWatchResumeReview(options:{scope:'funded'|'locally-unfunded';peer_notice_json?:string;signal?:AbortSignal}):Promise<BrowserWatchResumeReview>{
    const {scope,peer_notice_json,signal}=options;
    return await this.#getRecoveryReview(peer_notice_json,signal,scope==='locally-unfunded',true,scope) as BrowserWatchResumeReview;
  }
  async #getRecoveryReview(peerNoticeJson:string|undefined,signal?:AbortSignal,unfunded=false,watchResume=false,resumeScope?:string):Promise<BrowserAnyRecoveryReview|BrowserWatchResumeReview>{
    if(this.#used)throw Error('watch job already used');this.#used=true;
    const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    this.#signal=scope.signal;let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const started=performance.now(),at=uint(this.#now()),epoch=this.#writer.epoch;let last=at;
      const live=()=>{this.#check();this.#writer.check();const now=uint(this.#now());if(this.#writer.epoch!==epoch||now<last||now>at+30n||performance.now()-started>=30000)throw Error('joint recovery review expired');last=now;};
      timer=setTimeout(abort,30000);
      live();if(watchResume&&resumeScope!==(unfunded?'locally-unfunded':'funded'))throw Error('explicit watch resume scope required');
      if(!unfunded&&typeof peerNoticeJson!=='string'||unfunded&&peerNoticeJson!==undefined)throw Error('explicit recovery scope required');const initial=await this.#current();live();
      let resumeWatch:Watch|undefined,resumeCauses:WatchPauseCause[]=[];
      if(watchResume){
        const source=initial.snapshot,causes=validateWatchPauseCauses(source.runtime.watch_pause_causes);
        if(!source.state.recovery_only||source.runtime.watch===undefined||object(source.runtime.watch).paused!==true||!causes.length||
          causes.some(c=>['LOCAL_ABORT','PEER_ABORT','LEGACY_UNKNOWN','FUNDING_TERMINATED'].includes(c.reason))||
          source.private_material.private_peer_abort!==undefined||source.private_material.funding_fee_termination!==undefined)throw Error('nonresumable watch pause');
        this.#validateWatch(source.runtime.watch);resumeWatch=structuredClone(source.runtime.watch) as unknown as Watch;resumeCauses=causes;
      }
      const catalogue=await new BrowserSwapWatcher(this.#writer,this.#context,this.#actor,this.#wasm,this.#readers,{clock:this.#clock}).getRecoveryCandidateCatalogue(scope.signal);live();
      const current=await this.#current();live();if(current.revision!==initial.revision||catalogue.journal_revision!==current.revision||catalogue.writer_epoch!==epoch||!sameEvent(current.snapshot,initial.snapshot))throw Error('joint recovery journal changed');
      const bindings={first:'',second:''};
      if(unfunded){
        const snapshot=current.snapshot;
        if(!snapshot.state.recovery_only||snapshot.state.funding_released||snapshot.state.secret_exposure_possible||snapshot.state.settled||
          Object.keys(snapshot.private_material).some(k=>/^(frozen_|queued_|funding_|refund_|first_redeem_|second_redeem_|cancel_|cpfp_|emergency_refund|participant_redeem|initiator_redeem|observed_|first_reveal_|peer_funding_)/.test(k))||
          Object.keys(snapshot.runtime).some(k=>/^(funding_|refund_|first_redeem_|second_redeem_|cancel_|cpfp_|public_secret|public_mempool)/.test(k))||
          snapshot.outbox.some(a=>a.kind.startsWith('BROADCAST_'))||legs.some(name=>catalogue[name].candidates.length))throw Error('locally unfunded recovery history required');
        const watch=snapshot.runtime.watch;
        if(watch!==undefined){const plan=object(object(watch).legs);for(const name of legs){const leg=object(plan[name]);if((leg.known_outputs as unknown[]).length||(leg.known_spends as unknown[]).length||leg.last!==null&&(object(leg.last).matches as unknown[]).length)throw Error('historical funding hit prevents unfunded recovery');}}
      }else{
        const frozen=object(current.snapshot.private_material.frozen_funding),request=object(JSON.parse(frozen.request_json as string)),funding=object(request.funding),own=current.snapshot.state.role==='Initiator'?'first':'second',peer=own==='first'?'second':'first';
        if(!current.snapshot.state.ready_sent||!current.snapshot.state.peer_ready||!current.snapshot.state.watch_installed)throw Error('complete READY watch history required');
        bindings[own]=JSON.stringify({type:'frozen',request_json:frozen.request_json,frozen_at_utc:frozen.frozen_at_utc});
        bindings[peer]='{"type":"notice","leg":"'+peer+'","event":'+peerNoticeJson+'}';
        const verifier=this.#wasm as WatchVerifier & {validate_browser_recovery_binding?:(context:string,actor:string,binding:string,now:string)=>string};
        if(!verifier.validate_browser_recovery_binding)throw Error('native recovery binding required');
        for(const name of legs){verifier.validate_browser_recovery_binding(this.#context,this.#actor,bindings[name],String(last));live();}
        const notice=object(JSON.parse(peerNoticeJson!));this.#bindPeerFundingNotice(current.snapshot,notice);
        if(!sameEvent(object(notice.payload).ready_events,[funding.initiator_ready,funding.participant_ready]))throw Error('recovery peer READY binding changed');
        if(own==='second'&&!sameEvent(request.first_notice,notice))throw Error('peer funding notice changed');
        if(current.snapshot.private_material.first_reveal_exposure!==undefined){
          const exposure=object(object(current.snapshot.private_material.first_reveal_exposure).record),risk=object(JSON.parse(object(exposure.signature_record).risk_request_json as string));
          if(!sameEvent(risk.second_notice,notice))throw Error('revealed peer funding notice changed');
        }
      }
      const readBoth=async<T>(read:(name:LegName)=>Promise<T>):Promise<Record<LegName,T>>=>{
        const pending=legs.map(async name=>{live();const result=await read(name);live();return result;});
        try{
          const [first,second]=await Promise.all(pending);
          return {first,second};
        }catch(error){
          scope.abort();
          await Promise.allSettled(pending);
          throw error;
        }
      };
      const snapshots=await readBoth(name=>this.#readers[name].getVerifiedSnapshot(scope.signal,[],'electrum'));
      const observations=await readBoth(async name=>{
        const plan=catalogue[name],reader=this.#readers[name],snapshot=snapshots[name];
        const observation=unfunded
          ? await reader.getRecoveryCandidateObservation(snapshot,plan.script_pubkey,'1',[],scope.signal)
          : await reader.getRecoveryContractObservation(snapshot,plan.script_pubkey,plan.start_height,plan.candidates,this.#context,this.#actor,bindings[name],scope.signal);
        if(unfunded&&(observation.script.confirmed.matches.length||observation.script.mempool_matches.length))throw Error('observed funding prevents unfunded recovery');
        return observation;
      });
      // Both independent rechecks run after both full reads, within the same deadline and writer fence.
      for(const name of legs){
        const latest=await this.#readers[name].getVerifiedSnapshot(scope.signal,[],'electrum');live();
        if(['profile','chain','network','source','tip_hash','height','mtp','block_time','chainwork'].some(k=>object(latest.tip)[k]!==object(snapshots[name].tip)[k]))throw Error('joint recovery tip changed');
        const pool=await this.#readers[name].getElectrumRecoveryMempoolSnapshot(snapshots[name],catalogue[name].script_pubkey,scope.signal);
        live();
        if(!sameEvent(pool,observations[name].script.mempool.pool))throw Error('joint recovery pool changed');
      }
      const after=await this.#current();live();if(after.revision!==current.revision||!sameEvent(after.snapshot,current.snapshot))throw Error('joint recovery state changed');
      const chains={} as Record<string,unknown>;
      for(const name of legs){
        const observation=observations[name],{candidate_scan,script}=observation,tip=snapshots[name].tip,pool=script.mempool.pool;
        const parts='contract' in observation?[observation.contract,observation.pool_contract,candidate_scan]:[script.confirmed,candidate_scan];
        if(pool.source!=='electrum_script_mempool'||pool.node_version!==null||pool.mempool_sequence!==null||pool.rbf!=='unknown'||
            parts.some(v=>uint(v.checked_at_utc)>last||uint(v.expires_at_utc)<last))throw Error('unsupported or stale recovery evidence');
        const bytes=new TextEncoder().encode(canonicalJson(pool)),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');live();
        chains[name]={tip,...('contract' in observation?{contract:observation.contract,pool_contract:observation.pool_contract}:{script_pubkey:catalogue[name].script_pubkey,script:script.confirmed}),candidate_scan,pool:{node_version:pool.node_version,rbf:pool.rbf,mempool_sequence:pool.mempool_sequence,digest}};
      }
      const final=await this.#current();live();if(final.revision!==current.revision||!sameEvent(final.snapshot,current.snapshot))throw Error('recovery journal changed during hashing');
      const result={format:unfunded?'purity-browser-unfunded-recovery-review-v1':'purity-browser-recovery-review-v1',trade_id:catalogue.trade_id,agreement_id:catalogue.agreement_id,local_author_pubkey:this.#actor,role:catalogue.role,journal_revision:current.revision,writer_epoch:epoch,state_digest:catalogue.state_digest,reviewed_at_utc:String(at),expires_at_utc:String(at+30n),preserved_state:current.snapshot.state,new_trades_allowed:false,chains,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false};
      const output=watchResume?{format:'purity-browser-watch-resume-review-v1' as const,scope:unfunded?'locally-unfunded' as const:'funded' as const,review:result,preserved_watch:resumeWatch!,pause_causes:resumeCauses,watch_reactivation_authorized:false as const,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,new_trades_allowed:false as const}:result;
      if(new TextEncoder().encode(JSON.stringify(output)).length>1048576)throw Error('recovery review quota exceeded');live();return freezeRecord(output) as BrowserAnyRecoveryReview|BrowserWatchResumeReview;
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();this.#control.free();}
  }

  #now(): string { const now = this.#clock(); uint(now); return now; }

  #check(): void {
    if (this.#failed) throw Error("watch job cancelled or fenced");
    if (this.#signal?.aborted) throw this.#cancelled;
  }

  #binding(snapshot: BrowserSwapSnapshot): void {
    if (snapshot.trade_id !== this.#meta.trade_id || snapshot.agreement_id !== this.#meta.agreement_id ||
        snapshot.state.role !== object(this.#meta.state).role || snapshot.private_material.signed_context_json !== this.#context ||
        snapshot.private_material.local_author_pubkey !== this.#actor) throw Error("watch journal agreement mismatch");
  }

  async #current(): Promise<{ revision: string; snapshot: BrowserSwapSnapshot }> {
    try {
      this.#check();
      const current = await this.#writer.read(); this.#check(); this.#binding(current.snapshot);
      if(this.#watch){
        const saved=validateWatchPauseCauses(current.snapshot.runtime.watch_pause_causes);
        this.#pauseCauses=validateWatchPauseCauses([...saved,...this.#pauseCauses.filter(c=>!saved.some(s=>s.reason===c.reason&&s.leg===c.leg))]);
        if(current.snapshot.state.recovery_only&&!object(object(JSON.parse(this.#control.snapshot())).state).recovery_only)this.#pause('RECOVERY_ISOLATION');
      }
      if(current.snapshot.private_material.funding_fee_termination!==undefined&&this.#watch)this.#pause('FUNDING_TERMINATED');
      if(current.snapshot.private_material.terminal_controls!==undefined&&object(current.snapshot.private_material.terminal_controls).ABORT!==undefined&&this.#watch)this.#pause('LOCAL_ABORT');
      return current;
    } catch (error) { this.#failed = true; throw error; }
  }

  #restore(snapshot: BrowserSwapSnapshot,revision:string): void {
    this.#binding(snapshot);
    this.#pauseCauses=validateWatchPauseCauses(snapshot.runtime.watch_pause_causes);
    this.#validatePeerAbort(snapshot);
    validateTerminalControlHistory(snapshot,this.#wasm,revision,this.#writer.epoch);
    validatePeerAbortAckHistory(snapshot,this.#wasm,revision,this.#writer.epoch);
    validateManagedRefundProjection(snapshot,this.#wasm as unknown as EmergencyRefundVerifier,revision,this.#writer.epoch);
    if (snapshot.private_material.frozen_funding !== undefined) this.#validateFrozen(snapshot);
    if (snapshot.private_material.queued_funding !== undefined || snapshot.outbox.some(a=>a.kind === "BROADCAST_FUNDING") || Object.keys(snapshot.private_material).some(k=>k.startsWith("funding_attempt_")) || snapshot.runtime.funding_deliveries !== undefined) this.#validateFundingQueue(snapshot);
    if (snapshot.runtime.funding_observation!==undefined || snapshot.runtime.funding_observation_error!==undefined || Object.keys(snapshot.private_material).some(k=>k.startsWith("funding_confirmation_"))) {
      this.#validateFundingHistory(snapshot);
      this.#fundingStatus=snapshot.runtime.funding_observation_error===null ? object(snapshot.runtime.funding_observation).status as FundingObservation["status"] : "unavailable";
    }
    if(Object.keys(snapshot.private_material).some(k=>k.startsWith("funding_spend_"))||snapshot.private_material.observed_secret!==undefined||snapshot.runtime.public_secret_observed!==undefined)this.#validateSpendHistory(snapshot);
    if(snapshot.private_material.queued_refund!==undefined||(snapshot.private_material.managed_refunds===undefined&&snapshot.outbox.some(a=>a.kind==="BROADCAST_REFUND"))||Object.keys(snapshot.private_material).some(k=>k.startsWith("refund_attempt_"))||snapshot.runtime.refund_deliveries!==undefined)this.#validateRefundQueue(snapshot);
    this.#validateMempoolPreimage(snapshot);
    this.#validateFirstReveal(snapshot);
    if(Object.keys(snapshot.private_material).some(k=>k.startsWith("first_redeem_attempt_"))||snapshot.runtime.first_redeem_deliveries!==undefined)this.#validateFirstRedeemAttemptRecords(snapshot);
    const peerReady = snapshot.runtime.peer_ready_json;
    if (peerReady !== undefined) {
      if (typeof peerReady !== "string" || new TextEncoder().encode(peerReady).length > 32768 || !snapshot.state.peer_ready) throw Error("invalid saved peer READY");
      const historical = new this.#wasm.BrowserSwapState(this.#context, this.#actor);
      try {
        const event = object(JSON.parse(peerReady)), created = event.created_at;
        uint(created);
        historical.record_peer_ready(peerReady, created as string);
      } finally { historical.free(); }
    }
    const saved = snapshot.runtime.control;
    if (saved !== undefined) {
      const previous = object(object(saved).state);
      for (const [key, value] of Object.entries(snapshot.state)) {
        if (key !== "recovery_only" && previous[key] !== value) throw Error("watch control checkpoint mismatch");
      }
      const authorizations=snapshot.private_material.recovery_authorizations;
      const authorized=!snapshot.state.recovery_only&&Array.isArray(authorizations)&&authorizations.length>0;
      const watchAuthorization=authorized&&object(object(authorizations.at(-1)).body).kind==='browser-watch-resume-authorization-v1';
      const restore=watchAuthorization?this.#wasm.BrowserSwapState.recover_watch_authorized:this.#wasm.BrowserSwapState.recover_authorized;
      if(authorized&&!restore)throw Error('native authorized recovery required');
      const restored = authorized ? restore!(this.#context,this.#actor,JSON.stringify(saved),JSON.stringify(authorizations.at(-1))) : this.#wasm.BrowserSwapState.recover(this.#context, this.#actor, JSON.stringify(saved));
      this.#control.free(); this.#control = restored;
    } else {
      if (Object.entries(snapshot.state).some(([key, value]) => key !== "role" && key !== "recovery_only" && value)) throw Error("missing watch control checkpoint");
      if (snapshot.state.recovery_only) this.#control.halt("ABORT");
    }
    const watch = snapshot.runtime.watch;
    if (watch === undefined) {
      if (snapshot.state.watch_installed || snapshot.state.ready_sent) throw Error("missing historical watch plan");
      const make = (name: LegName): WatchLeg => {
        const leg = object(this.#agreement[name]);
        return { chain_profile: leg.chain_profile as string, script_pubkey: leg.script_pubkey as string,
          birthday_height: "1", birthday_block_hash: null, last: null, known_outputs: [], known_spends: [], error: null, reorg_seen: false };
      };
      this.#watch = { format: "purity-browser-watch-v1", local_author_pubkey: this.#actor, round: "0",
        paused: snapshot.state.recovery_only, checked_at_utc: this.#now(), legs: { first: make("first"), second: make("second") } };
    } else {
      this.#validateWatch(watch);
      this.#watch = structuredClone(watch) as unknown as Watch;
    }
    if(this.#watch.paused&&this.#pauseCauses.length===0&&watch!==undefined)this.#pause("LEGACY_UNKNOWN");
    if (object(object(JSON.parse(this.#control.snapshot())).state).recovery_only) this.#pause("RECOVERY_ISOLATION");
    if(snapshot.private_material.funding_fee_termination!==undefined)this.#pause("FUNDING_TERMINATED");
    if(snapshot.private_material.local_funding_notice!==undefined)checkLocalFundingNotice(snapshot,this.#wasm,object(snapshot.private_material.local_funding_notice).prepared_at_utc as string);
    this.#validatePeerFundingNotice(snapshot);
    if(snapshot.private_material.private_peer_abort!==undefined)this.#pause("PEER_ABORT");
    if (this.#watch.paused) this.#control.halt("ABORT");
  }

  #pause(reason:WatchPauseReason,leg:LegName|null=null):void {
    if(!this.#pauseCauses.some(cause=>cause.reason===reason&&cause.leg===leg)){
      this.#pauseCauses.push({reason,leg,round:this.#watch.round,observed_at_utc:this.#now(),tip_hash:leg===null?null:this.#watch.legs[leg].last?.tip_hash??null});
      validateWatchPauseCauses(this.#pauseCauses);
    }
    this.#watch.paused=true;this.#control.halt(reason==='CHAIN_REORG'||reason==='FUNDING_CONFIRMATION_LOST'?'CHAIN_REORG':'ABORT');
  }

  #validateWatch(value: unknown): void {
    const watch = fields(value, ["format", "local_author_pubkey", "round", "paused", "checked_at_utc", "legs"]);
    if (watch.format !== "purity-browser-watch-v1" || watch.local_author_pubkey !== this.#actor || typeof watch.paused !== "boolean") throw Error("invalid saved watch identity");
    uint(watch.round); uint(watch.checked_at_utc);
    const pair = fields(watch.legs, [...legs]);
    for (const name of legs) {
      const leg = fields(pair[name], ["chain_profile", "script_pubkey", "birthday_height", "birthday_block_hash", "last", "known_outputs", "known_spends", "error", "reorg_seen"]);
      const expected = object(this.#agreement[name]);
      if (leg.chain_profile !== expected.chain_profile || leg.script_pubkey !== expected.script_pubkey || leg.birthday_height !== "1" ||
          typeof leg.reorg_seen !== "boolean" || (leg.error !== null && leg.error !== "CHAIN_READ_FAILED") ||
          !Array.isArray(leg.known_outputs) || leg.known_outputs.length > 256 || !Array.isArray(leg.known_spends) || leg.known_spends.length > 256) throw Error("invalid saved watch leg");
      if (leg.birthday_block_hash !== null) hash(leg.birthday_block_hash);
      const outputs = new Set<string>();
      for (const value of leg.known_outputs) {
        const out = fields(value, ["txid", "vout", "amount_sat", "script_pubkey", "creation_height", "creation_block_hash", "is_coinbase"]);
        const id = `${hash(out.txid)}:${out.vout}:${hash(out.creation_block_hash)}`;
        uint(out.amount_sat);
        if (outputs.has(id) || uint(out.vout) > 0xffffffffn || uint(out.creation_height) < 1n ||
            out.script_pubkey !== leg.script_pubkey || typeof out.is_coinbase !== "boolean") throw Error("invalid saved watch output");
        outputs.add(id);
      }
      const spends = new Set<string>();
      for (const value of leg.known_spends) {
        const spend = fields(value, ["outpoint_txid", "outpoint_vout", "txid", "block_hash", "height",...(Object.hasOwn(object(value),'first_tip')?['first_tip']:[])]);
        const id = `${hash(spend.outpoint_txid)}:${spend.outpoint_vout}:${hash(spend.txid)}:${hash(spend.block_hash)}`;
        if (spends.has(id) || uint(spend.outpoint_vout) > 0xffffffffn || uint(spend.height) < 1n ||
            !leg.known_outputs.some(value => object(value).txid === spend.outpoint_txid && object(value).vout === spend.outpoint_vout)) throw Error("invalid saved watch spend");
        spends.add(id);
        if(spend.first_tip!==undefined){const tip=fields(spend.first_tip,['tip_hash','tip_height','tip_chainwork','observed_at_utc']);hash(tip.tip_hash);hash(tip.tip_chainwork);if(uint(tip.tip_height)<uint(spend.height)||uint(tip.observed_at_utc)>uint(watch.checked_at_utc))throw Error('invalid first spend tip');}
      }
      if (leg.last !== null) {
        const last = object(leg.last);
        if (last.profile !== leg.chain_profile || last.start_height !== leg.birthday_height || last.network !== "regtest" ||
            (last.source !== "browser_header_proof" && last.source !== "electrum") ||
            last.funds_authorized !== false || last.mempool_status !== "unknown" || last.utxo_status !== "unknown" ||
            !Array.isArray(last.matches) || last.matches.length > 256) throw Error("invalid saved watch observation");
        hash(last.tip_hash); uint(last.tip_height);
      }
    }
  }

  async #save(funding?: {observation: FundingObservation | null;spend?: FundingSpendObservation | null;error: "CHAIN_READ_FAILED" | null},mempool?:{record:MempoolPreimage|null;error:"CHAIN_READ_FAILED"|null}): Promise<void> {
    try {
      this.#check();
      const current = await this.#current();
      if(funding){this.#recordFundingObservation(current.snapshot,funding);if(funding.spend)this.#recordSpend(current.snapshot,funding.spend);}
      if(mempool){
        current.snapshot.runtime.mempool_preimage_observation_error=mempool.error;
        if(mempool.record){
          const frozen=this.#validateFrozen(current.snapshot);this.#control.record_mempool_preimage(frozen.request_json as string,frozen.frozen_at_utc as string,JSON.stringify(mempool.record));
          if(current.snapshot.private_material.observed_mempool_preimage===undefined)current.snapshot.private_material.observed_mempool_preimage=JSON.parse(JSON.stringify(mempool.record));
          current.snapshot.runtime.public_mempool_preimage_observed=true;
        }
      }
      const checkpoint = object(JSON.parse(this.#control.snapshot()));
      current.snapshot.state = checkpoint.state as BrowserTradeState;
      current.snapshot.runtime.control = JSON.parse(JSON.stringify(checkpoint));
      current.snapshot.runtime.watch = JSON.parse(JSON.stringify(this.#watch));
      current.snapshot.runtime.watch_pause_causes = JSON.parse(JSON.stringify(this.#pauseCauses));
      this.#validateMempoolPreimage(current.snapshot);
      await this.#writer.commit(current.revision, current.snapshot); this.#check();
    } catch (error) { this.#failed = true; throw error; }
  }

  async #observe(name: LegName): Promise<void> {
    const reader = this.#readers[name], leg = this.#watch.legs[name];
    try {
      const tip = await reader.getElectrumTip(this.#signal,"electrum"); this.#check();
      if (!tip || tip.profile !== leg.chain_profile) throw Error("Electrum watch source required");
      const previous = leg.last && uint(tip.height) >= uint(leg.last.tip_height) ? leg.last.tip_height : null;
      const heights = previous && previous !== leg.birthday_height ? [leg.birthday_height, previous] : [leg.birthday_height];
      const positions = await reader.getElectrumPositions(tip, heights, this.#signal); this.#check();
      const birthday = positions.get(leg.birthday_height)!;
      const reorg = leg.birthday_block_hash !== null && birthday !== leg.birthday_block_hash ||
        leg.last !== null && (previous === null || positions.get(previous) !== leg.last.tip_hash);
      if (reorg) { leg.reorg_seen = true; this.#pause("CHAIN_REORG",name); }
      if (leg.birthday_block_hash === null) leg.birthday_block_hash = birthday;
      const result = await reader.discoverElectrumScript(tip, leg.script_pubkey, leg.birthday_height, this.#signal); this.#check();
      const outputs = structuredClone(leg.known_outputs), spends = structuredClone(leg.known_spends);
      for (const match of result.matches) {
        const { confirmations: _confirmations, chain_status: _status, spend, ...output } = match;
        const existing = outputs.find(old => old.txid === output.txid && old.vout === output.vout && old.creation_block_hash === output.creation_block_hash);
        if (existing) {
          if (Object.keys(output).some(key => output[key as keyof KnownOutput] !== existing[key as keyof KnownOutput])) throw Error("watch output history conflict");
        } else outputs.push(output);
        if (spend && !spends.some(old => old.outpoint_txid === match.txid && old.outpoint_vout === match.vout && old.txid === spend.txid && old.block_hash === spend.block_hash)) {
          spends.push({ outpoint_txid: match.txid, outpoint_vout: match.vout, txid: spend.txid, block_hash: spend.block_hash, height: spend.height,
            first_tip:{tip_hash:result.tip_hash,tip_height:result.tip_height,tip_chainwork:result.tip_chainwork,observed_at_utc:result.observed_at_utc} });
        }
      }
      if (outputs.length > 256 || spends.length > 256) throw Error("watch history quota exceeded");
      leg.known_outputs = outputs; leg.known_spends = spends; leg.last = result; leg.error = null;
    } catch (error) {
      if (this.#signal?.aborted || this.#failed) throw error;
      leg.error = "CHAIN_READ_FAILED"; this.#pause("CHAIN_READ_FAILED",name);
    }
  }

  async run(observe: (status: BrowserWatchStatus) => void | Promise<void>, signal: AbortSignal): Promise<void> {
    if (this.#used) throw Error("watch job already used");
    this.#used = true; this.#signal = signal;
    try {
      if (signal.aborted) return;
      const current = await this.#current(); this.#restore(current.snapshot,current.revision);
      while (!signal.aborted) {
        const results = await Promise.allSettled(legs.map(name => this.#observe(name)));
        if (signal.aborted) return;
        for (const result of results) if (result.status === "rejected") throw result.reason;
        const funding=await this.#observeFunding();if(signal.aborted)return;
        const mempool=await this.#observeMempoolPreimage();if(signal.aborted)return;
        this.#check(); this.#watch.round = String(uint(this.#watch.round) + 1n); this.#watch.checked_at_utc = this.#now();
        await this.#save(funding,mempool); this.#active = true;
        const state = object(object(JSON.parse(this.#control.snapshot())).state);
        this.#inCallback = true;
        try {
          await observe(Object.freeze({ round: this.#watch.round, paused: this.#watch.paused,
            ready_sent: state.ready_sent as boolean, peer_ready: state.peer_ready as boolean, recovery_only: state.recovery_only as boolean,
            funds_authorized: false, secret_exposure_authorized: false, funding_status:this.#fundingStatus }));
        } finally { this.#inCallback = false; }
        if (this.#pending) await this.#pending;
        if (signal.aborted) return;
        await new Promise<void>(resolve => {
          const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
          const timer = setTimeout(done, this.#interval); signal.addEventListener("abort", done, { once: true });
          if (signal.aborted) done();
        });
      }
    } catch (error) {
      if (error !== this.#cancelled || !signal.aborted) throw error;
    } finally {
      this.#active = false; this.#inCallback = false;
      if (this.#pending) await Promise.allSettled([this.#pending]);
      this.#control.free();
    }
  }

  async #mutation(action: () => Promise<void>): Promise<void> {
    if (!this.active || !this.#inCallback || this.#mutating) throw Error("watch callback writer required");
    this.#mutating = true;
    try {
      this.#check();
      const operation = action(); this.#pending = operation;
      await operation;
    } finally { this.#pending = undefined; this.#mutating = false; }
  }

  async queueLocalFundingNotice(raw:string):Promise<string>{
    let id='';await this.#mutation(async()=>{
      const current=await this.#current(),snapshot=current.snapshot,old=snapshot.private_material.local_funding_notice;
      if(old!==undefined){const saved=object(old);checkLocalFundingNotice(snapshot,this.#wasm,saved.prepared_at_utc as string);if(saved.inner_event_json!==raw)throw Error('local notice already frozen');id=object(JSON.parse(raw)).event_id+':FUNDING_NOTICE';return;}
      if(this.#watch.paused||snapshot.state.recovery_only||snapshot.private_material.private_peer_abort!==undefined||snapshot.private_material.funding_fee_termination!==undefined||typeof raw!=='string'||raw.length>32768)throw Error('local funding notice requires active frozen funding');
      this.#validateFrozen(snapshot);const now=this.#now(),n=object(JSON.parse(this.#wasm.validate_browser_funding_notice(this.#context,this.#actor,raw,now)));
      id=hash(n.inner_event_id)+':FUNDING_NOTICE';snapshot.private_material.local_funding_notice={format:'purity-browser-local-funding-notice-v1',inner_event_json:raw,prepared_at_utc:now};
      snapshot.outbox.push({action_id:id,kind:'FUNDING_NOTICE',payload:{inner_event_json:raw},acknowledged:false});checkLocalFundingNotice(snapshot,this.#wasm,now);
      try{this.#check();await this.#writer.commit(current.revision,snapshot);this.#check();}catch(error){this.#failed=true;throw error;}
    });return id;
  }

  async queueLocalTerminalControl(raw:string):Promise<string>{
    let id='';await this.#mutation(async()=>{
      id=await this.#writer.stageTerminalControl({inner_event_json:raw,now_utc:this.#now(),check:()=>this.#check()});
      try{
        const current=await this.#current();this.#restore(current.snapshot,current.revision);this.#check();
      }catch(error){this.#failed=true;throw error;}
    });return id;
  }

  #bindPeerFundingNotice(snapshot:BrowserSwapSnapshot,notice:unknown):void{
    const saved=snapshot.private_material.private_peer_funding_notice;if(saved!==undefined&&!sameEvent(JSON.parse(object(saved).inner_event_json as string),notice))throw Error('saved peer funding notice changed');
  }

  #validatePeerFundingNotice(snapshot:BrowserSwapSnapshot):void{
    const v=snapshot.private_material.private_peer_funding_notice;if(v===undefined)return;const saved=object(v);
    if(typeof saved.inner_event_json!=='string'||typeof saved.outer_event_json!=='string'||saved.inner_event_json.length>32768||saved.outer_event_json.length>32768)throw Error('invalid peer notice history');
    const inner=object(JSON.parse(saved.inner_event_json)),checked=object(JSON.parse(this.#wasm.validate_browser_funding_notice(this.#context,this.#actor,saved.inner_event_json,inner.created_at as string))),outer=object(JSON.parse(this.#wasm.validate_event(saved.outer_event_json,object(JSON.parse(saved.outer_event_json)).created_at as string))),payload=object(outer.payload);
    const ctx=object(JSON.parse(this.#context)),own=object(ctx[object(ctx.order).author_pubkey===this.#actor?'order':'take']),contact=object(object(own.payload).contact),peer=object(ctx[object(ctx.order).author_pubkey===this.#actor?'take':'order']).author_pubkey;
    if(Object.keys(saved).sort().join(',')!==[...Object.keys(checked),'outer_event_id','outer_event_json','first_source','received_at_utc'].sort().join(',')||Object.entries(checked).some(([k,v])=>!sameEvent(v,saved[k]))||checked.sender_pubkey!==peer||checked.leg!==(snapshot.state.role==='Initiator'?'second':'first')||checked.trade_id!==snapshot.trade_id||checked.agreement_id!==snapshot.agreement_id||outer.message_type!=='PRIVATE'||outer.author_pubkey!==peer||outer.network_context!==own.network_context||payload.recipient_mailbox!==contact.recipient_mailbox||payload.recipient_key_id!==contact.recipient_key_id||outer.event_id!==saved.outer_event_id||uint(inner.created_at)>uint(saved.received_at_utc)||uint(outer.created_at)>uint(saved.received_at_utc)||uint(saved.received_at_utc)>=uint(inner.expires_at)||uint(saved.received_at_utc)>=uint(outer.expires_at))throw Error('peer notice binding mismatch');
    const ready=object(inner.payload).ready_events as unknown[],ownReady=ready.find(x=>object(x).author_pubkey===this.#actor),peerReady=ready.find(x=>object(x).author_pubkey===peer);
    if(typeof snapshot.runtime.local_ready_json!=='string'||!sameEvent(ownReady,JSON.parse(snapshot.runtime.local_ready_json))||snapshot.runtime.peer_ready_json!==undefined&&!sameEvent(peerReady,JSON.parse(snapshot.runtime.peer_ready_json as string)))throw Error('peer notice READY history mismatch');
    const source=fields(saved.first_source,['relay_url','subscription_id','cursor']);checkedPrivateRelayEndpoint(source.relay_url as string);
    if(typeof source.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(source.subscription_id)||typeof source.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(source.cursor))throw Error('invalid peer notice source');
    if(snapshot.state.role==='Participant'&&snapshot.private_material.frozen_funding!==undefined)this.#bindPeerFundingNotice(snapshot,object(JSON.parse(object(snapshot.private_material.frozen_funding).request_json as string)).first_notice);
    if(snapshot.state.role==='Initiator'&&snapshot.private_material.first_reveal_exposure!==undefined)this.#bindPeerFundingNotice(snapshot,object(JSON.parse(object(object(object(snapshot.private_material.first_reveal_exposure).record).signature_record).risk_request_json as string)).second_notice);
  }

  async recordPrivatePeerFundingNotice(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string}):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>{
    let result!:{inner_event_id:string;outer_event_id:string;changed:boolean};await this.#mutation(async()=>{result=await this.#storePrivatePeerFundingNotice(outer,key,source,()=>this.#check());});return result;
  }

  async #storePrivatePeerFundingNotice(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string},check:()=>void):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>{
    const url=checkedPrivateRelayEndpoint(source.relay_url);if(typeof outer!=='string'||outer.length>32768||typeof source.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(source.subscription_id)||typeof source.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(source.cursor))throw Error('invalid private funding notice source');
    check();const current=await this.#current(),s=current.snapshot;check();this.#validatePeerFundingNotice(s);
    if(!s.state.ready_sent||!s.state.watch_installed)throw Error('local READY obligation required');
    const decoded=object(JSON.parse(this.#wasm.open_browser_peer_funding_notice(this.#context,this.#actor,outer,key,this.#now()))),inner=hash(decoded.inner_event_id),outerId=hash(decoded.outer_event_id),old=s.private_material.private_peer_funding_notice;
    if(old!==undefined&&object(old).inner_event_id!==inner)throw Error('different peer notice already frozen');
    const sources=s.runtime.private_funding_notice_sources===undefined?{}:object(s.runtime.private_funding_notice_sources);
    if(Object.keys(sources).length>=8&&sources[url]===undefined)throw Error('private notice relay quota');
    const at=this.#now(),progress={subscription_id:source.subscription_id,cursor:source.cursor,inner_event_id:inner,outer_event_id:outerId,observed_at_utc:at};
    if(old!==undefined&&sources[url]!==undefined&&sameEvent({...object(sources[url]),observed_at_utc:at},progress))return {inner_event_id:inner,outer_event_id:outerId,changed:false};
    if(old===undefined)s.private_material.private_peer_funding_notice={...decoded,outer_event_json:outer,first_source:{relay_url:url,subscription_id:source.subscription_id,cursor:source.cursor},received_at_utc:at} as BrowserSwapSnapshot['private_material'][string];
    s.runtime.private_funding_notice_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];this.#validatePeerFundingNotice(s);
    try{check();this.#check();await this.#writer.commit(current.revision,s);check();this.#check();}catch(error){this.#failed=true;throw error;}
    return {inner_event_id:inner,outer_event_id:outerId,changed:old===undefined};
  }

  async queueLocalReady(raw: string): Promise<string> {
    let actionId = "";
    await this.#mutation(async () => {
      if (this.#watch.paused) throw Error("paused watcher cannot queue READY");
      if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 32768) throw Error("oversized READY event");
      const current = await this.#current();
      let now = this.#now();
      const cutoff = uint(object(object(this.#agreement.terms).deadlines).first_funding_utc);
      if (uint(now) >= cutoff) throw Error("first funding cutoff passed");
      for (const name of legs) {
        const saved = this.#watch.legs[name];
        if (saved.error || saved.last?.source !== "electrum" || saved.birthday_block_hash === null || saved.reorg_seen) throw Error("dual watch not installed");
        const reader = this.#readers[name];
        const tip = await reader.getElectrumTip(this.#signal,"electrum"); this.#check();
        if (!tip || tip.profile !== saved.chain_profile || tip.hash !== saved.last.tip_hash || tip.height !== saved.last.tip_height)
          throw Error("Electrum watch tip changed before READY");
        const birth = await reader.getElectrumPositions(tip, [saved.birthday_height], this.#signal); this.#check();
        const at = this.#now();
        if (birth.get(saved.birthday_height) !== saved.birthday_block_hash || uint(at) < uint(now) || uint(at) >= cutoff)
          throw Error("Electrum watch changed before READY");
        now = at;
        if (uint(now) > uint(saved.last.expires_at_utc) || uint(now) < uint(saved.last.observed_at_utc)) throw Error("watch observation expired");
      }
      if (legs.some(name => uint(now) > uint(this.#watch.legs[name].last!.expires_at_utc)))
        throw Error("watch observation expired");
      const event = object(JSON.parse(raw)), payload = object(event.payload);
      const actual = legs.map(name => { const leg = this.#watch.legs[name]; return { chain_profile: leg.chain_profile, height: leg.birthday_height, block_hash: leg.birthday_block_hash }; }).sort((a, b) => a.chain_profile.localeCompare(b.chain_profile));
      if (!Array.isArray(payload.observation_start) || payload.observation_start.length !== 2 ||
          payload.observation_start.some((value, i) => { const point = object(value); return Object.entries(actual[i]).some(([key, value]) => point[key] !== value); }) ||
          !Array.isArray(payload.capabilities) || payload.capabilities.length !== 2 || payload.capabilities.some((value, i) => {
            const capability = object(value); return capability.chain_profile !== actual[i].chain_profile || capability.mempool !== false || capability.rbf !== "Unknown" || !["raw-block", "block-hint"].includes(capability.history as string);
          })) throw Error("READY does not describe installed watch");
      actionId = hash(event.event_id) + ":READY";
      const existing = current.snapshot.outbox.find(action => action.action_id === actionId);
      if (existing) {
        if (existing.kind !== "READY" || existing.payload.inner_event_json !== raw) throw Error("READY outbox conflict");
        return;
      }
      if (current.snapshot.state.ready_sent || current.snapshot.runtime.local_ready_json !== undefined) throw Error("local READY already frozen");
      this.#control.record_local_ready(raw, true, now);
      try {
        const checkpoint = object(JSON.parse(this.#control.snapshot()));
        current.snapshot.state = checkpoint.state as BrowserTradeState;
        current.snapshot.runtime.control = JSON.parse(JSON.stringify(checkpoint));
        current.snapshot.runtime.watch = JSON.parse(JSON.stringify(this.#watch));
        current.snapshot.runtime.watch_pause_causes = JSON.parse(JSON.stringify(this.#pauseCauses));
        current.snapshot.runtime.local_ready_json = raw;
        current.snapshot.outbox.push({ action_id: actionId, kind: "READY", payload: { inner_event_json: raw }, acknowledged: false });
        this.#check(); await this.#writer.commit(current.revision, current.snapshot); this.#check();
      } catch (error) { this.#failed = true; throw error; }
    });
    return actionId;
  }

  async recordPeerReady(raw: string): Promise<void> {
    await this.#mutation(async () => {
      if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 32768) throw Error("oversized READY event");
      const current = await this.#current();
      const frozen = current.snapshot.runtime.peer_ready_json;
      if (frozen !== undefined && frozen !== raw) throw Error("peer READY already frozen");
      this.#control.record_peer_ready(raw, this.#now());
      if (frozen !== undefined) return;
      try {
        const checkpoint = object(JSON.parse(this.#control.snapshot()));
        current.snapshot.state = checkpoint.state as BrowserTradeState;
        current.snapshot.runtime.control = JSON.parse(JSON.stringify(checkpoint));
        current.snapshot.runtime.watch = JSON.parse(JSON.stringify(this.#watch));
        current.snapshot.runtime.watch_pause_causes = JSON.parse(JSON.stringify(this.#pauseCauses));
        current.snapshot.runtime.peer_ready_json = raw;
        this.#check(); await this.#writer.commit(current.revision, current.snapshot); this.#check();
      } catch (error) { this.#failed = true; throw error; }
    });
  }

  async recordPrivatePeerReady(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string}):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}> {
    let result!:{inner_event_id:string;outer_event_id:string;changed:boolean};
    await this.#mutation(async()=>{ result=await this.#storePrivatePeerReady(outer,key,source,()=>this.#check()); });
    return result;
  }

  async recordPrivatePeerAbort(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string}):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}> {
    let result!:{inner_event_id:string;outer_event_id:string;changed:boolean};
    await this.#mutation(async()=>{result=await this.#storePrivatePeerAbort(outer,key,source,()=>this.#check());});return result;
  }

  async recordPrivatePeerAbortAck(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string}):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>{
    let result!:{inner_event_id:string;outer_event_id:string;changed:boolean};await this.#mutation(async()=>{result=await this.#storePrivatePeerAbortAck(outer,key,source,()=>this.#check());});return result;
  }

  async #storePrivatePeerAbortAck(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string},check:()=>void):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>{
    check();const current=await this.#current(),s=current.snapshot;validatePeerAbortAckHistory(s,this.#wasm,current.revision,this.#writer.epoch);
    const ready=s.runtime.local_ready_json,abort=object(object(s.private_material.terminal_controls).ABORT).inner_event_json;
    if(typeof ready!=='string'||typeof abort!=='string')throw Error('durable local ABORT required for peer ACK');
    const decoded=object(JSON.parse(this.#wasm.open_browser_peer_abort_ack(this.#context,this.#actor,ready,abort,outer,key,this.#now())));
    if(typeof decoded.inner_event_json!=='string')throw Error('invalid peer ACK evidence');
    const active=()=>{check();this.#check();this.#wasm.validate_browser_peer_abort_ack(this.#context,this.#actor,ready,abort,decoded.inner_event_json as string,this.#now());check();};
    try{return await this.#writer.acceptPeerAbortAck({outer_json:outer,private_key:key,source,now_utc:this.#now(),check:active});}catch(error){this.#failed=true;throw error;}
  }

  async pollPrivateReceiptProposals(key:string,relayUrl:string,options:{timeout_ms?:number;signal?:AbortSignal;sourceGuard?:()=>Promise<void>}={}):Promise<PrivateMailboxResult>{
    const {sourceGuard,...receiverOptions}=options;let result!:PrivateMailboxResult;
    await this.#mutation(async()=>{
      await sourceGuard?.();const current=await this.#current();this.#check();if(current.snapshot.state.recovery_only)throw Error('cold watcher cannot receive receipt proposals');
      const receiver=new BrowserPrivateReceiver(this.#wasm,()=>this.#now());
      result=await receiver.receiveReady(this.#context,this.#actor,key,relayUrl,async(outer,source,check)=>{
        await sourceGuard?.();check();const disposition=object(JSON.parse(this.#wasm.browser_swap_private_disposition(this.#context,this.#actor,outer,key,this.#now())));check();
        if(disposition.message_type!=='RECEIPT_PROPOSE')return {changed:false};
        const accepted=await this.#writer.acceptPeerReceiptProposal({outer_json:outer,private_key:key,source,now_utc:this.#now(),check:()=>{check();this.#check();}});await sourceGuard?.();return accepted;
      },{...receiverOptions,check:()=>this.#check()});
    });return result;
  }

  async pollPrivateControl(key:string,relayUrl:string,options:{timeout_ms?:number;signal?:AbortSignal}={}):Promise<PrivateMailboxResult> {
    return this.#pollPrivate(key,relayUrl,options,true);
  }

  async pollPrivateReady(key:string,relayUrl:string,options:{timeout_ms?:number;signal?:AbortSignal}={}):Promise<PrivateMailboxResult> {
    return this.#pollPrivate(key,relayUrl,options,false);
  }

  async #pollPrivate(key:string,relayUrl:string,options:{timeout_ms?:number;signal?:AbortSignal},allowPaused:boolean):Promise<PrivateMailboxResult> {
    let result!:PrivateMailboxResult;
    await this.#mutation(async()=>{
      const current=await this.#current();this.#check();
      if(!allowPaused&&(this.#watch.paused||current.snapshot.state.recovery_only))throw Error('paused watcher cannot receive READY');
      const receiver=new BrowserPrivateReceiver(this.#wasm,()=>this.#now());
      result=await receiver.receiveReady(this.#context,this.#actor,key,relayUrl,
        async(outer,source,check)=>{
          check();const disposition=object(JSON.parse(this.#wasm.browser_swap_private_disposition(this.#context,this.#actor,outer,key,this.#now())));check();
          if(disposition.message_type==='RECEIPT_PROPOSE')return {changed:false};
          if(disposition.message_type==='ABORT')return this.#storePrivatePeerAbort(outer,key,source,check);
          if(disposition.message_type==='ABORT_ACK')return this.#storePrivatePeerAbortAck(outer,key,source,check);
          if(disposition.message_type==='FUNDING_NOTICE')return this.#storePrivatePeerFundingNotice(outer,key,source,check);
          if(disposition.message_type==='READY'&&(this.#watch.paused||(await this.#current()).snapshot.state.recovery_only)){this.#wasm.open_browser_peer_ready(this.#context,this.#actor,outer,key,this.#now());check();return {changed:false};}
          return this.#storePrivatePeerReady(outer,key,source,check);
        },{...options,check:()=>this.#check()});
    });
    return result;
  }

  #validatePeerAbort(snapshot:BrowserSwapSnapshot):void {
    const evidence=snapshot.private_material.private_peer_abort;if(evidence===undefined)return;
    const saved=object(evidence);
    if(typeof saved.inner_event_json!=='string'||typeof saved.outer_event_json!=='string'||saved.inner_event_json.length>32768||saved.outer_event_json.length>32768)throw Error('invalid peer ABORT evidence');
    const inner=object(JSON.parse(saved.inner_event_json)),outer=object(JSON.parse(saved.outer_event_json));
    const expected=object(JSON.parse(this.#wasm.validate_browser_peer_abort(this.#context,this.#actor,saved.inner_event_json,inner.created_at as string)));
    const verified=object(JSON.parse(this.#wasm.validate_event(saved.outer_event_json,outer.created_at as string))),payload=object(verified.payload);
    const context=object(JSON.parse(this.#context)),own=object(context[object(context.order).author_pubkey===this.#actor?'order':'take']),contact=object(object(own.payload).contact);
    if(Object.keys(saved).sort().join(',')!==[...Object.keys(expected),'outer_event_id','outer_event_json','first_source','received_at_utc'].sort().join(',')||
      Object.entries(expected).some(([k,v])=>!sameEvent(v,saved[k]))||verified.message_type!=='PRIVATE'||verified.author_pubkey!==expected.peer_pubkey||verified.network_context!==own.network_context||payload.recipient_mailbox!==contact.recipient_mailbox||payload.recipient_key_id!==contact.recipient_key_id||verified.event_id!==saved.outer_event_id||
      uint(inner.created_at)>uint(saved.received_at_utc)||uint(verified.created_at)>uint(saved.received_at_utc)||uint(saved.received_at_utc)>=uint(inner.expires_at)||uint(saved.received_at_utc)>=uint(verified.expires_at))throw Error('peer ABORT binding mismatch');
    const source=fields(saved.first_source,['relay_url','subscription_id','cursor']);checkedPrivateRelayEndpoint(source.relay_url as string);
    if(typeof source.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(source.subscription_id)||typeof source.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(source.cursor))throw Error('invalid peer ABORT source');
  }

  async #storePrivatePeerAbort(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string},check:()=>void):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}> {
    const url=checkedPrivateRelayEndpoint(source.relay_url);
    if(typeof outer!=='string'||outer.length>32768||typeof source.subscription_id!=='string'||!/^[\x21-\x7e]{1,64}$/.test(source.subscription_id)||typeof source.cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(source.cursor))throw Error('invalid private ABORT source');
    check();const current=await this.#current();check();this.#validatePeerAbort(current.snapshot);
    const decoded=object(JSON.parse(this.#wasm.open_browser_peer_abort(this.#context,this.#actor,outer,key,this.#now())));
    if(decoded.trade_id!==current.snapshot.trade_id||decoded.agreement_id!==current.snapshot.agreement_id||decoded.local_author_pubkey!==this.#actor||decoded.local_role!==current.snapshot.state.role||decoded.funds_authorized!==false||decoded.secret_exposure_authorized!==false||typeof decoded.inner_event_json!=='string')throw Error('private ABORT journal mismatch');
    const evidence=current.snapshot.private_material.private_peer_abort,inner=hash(decoded.inner_event_id),outerId=hash(decoded.outer_event_id);
    if(evidence!==undefined&&object(evidence).inner_event_id!==inner)throw Error('different peer ABORT already frozen');
    const previous=current.snapshot.runtime.private_abort_sources,sources=previous===undefined?{}:object(previous);
    if(Object.keys(sources).length>=8&&sources[url]===undefined)throw Error('private ABORT relay quota');
    const received=this.#now(),progress={subscription_id:source.subscription_id,cursor:source.cursor,inner_event_id:inner,outer_event_id:outerId,observed_at_utc:received};
    this.#wasm.validate_browser_peer_abort(this.#context,this.#actor,decoded.inner_event_json,received);
    if(evidence!==undefined&&sources[url]!==undefined&&sameEvent({...object(sources[url]),observed_at_utc:received},progress))return {inner_event_id:inner,outer_event_id:outerId,changed:false};
    try{
      this.#pause('PEER_ABORT');const checkpoint=object(JSON.parse(this.#control.snapshot()));
      current.snapshot.state=checkpoint.state as BrowserTradeState;current.snapshot.runtime.control=JSON.parse(JSON.stringify(checkpoint));
      current.snapshot.runtime.watch=JSON.parse(JSON.stringify(this.#watch));current.snapshot.runtime.watch_pause_causes=JSON.parse(JSON.stringify(this.#pauseCauses));
      if(evidence===undefined)current.snapshot.private_material.private_peer_abort={...decoded,outer_event_json:outer,first_source:{relay_url:url,subscription_id:source.subscription_id,cursor:source.cursor},received_at_utc:received} as BrowserSwapSnapshot['private_material'][string];
      current.snapshot.runtime.private_abort_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];this.#validatePeerAbort(current.snapshot);
      check();this.#check();await this.#writer.commit(current.revision,current.snapshot);check();this.#check();return {inner_event_id:inner,outer_event_id:outerId,changed:evidence===undefined};
    }catch(error){this.#failed=true;throw error;}
  }

  async #storePrivatePeerReady(outer:string,key:string,source:{relay_url:string;subscription_id:string;cursor:string},check:()=>void):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}> {
    const url=checkedPrivateRelayEndpoint(source.relay_url), subscription=source.subscription_id,cursor=source.cursor;
    if(typeof outer!=='string'||outer.length>32768||typeof subscription!=='string'||!/^[\x21-\x7e]{1,64}$/.test(subscription)||typeof cursor!=='string'||!/^[\x21-\x7e]{1,128}$/.test(cursor))throw Error('invalid private READY source');
    check();const current=await this.#current();check();
    const decoded=object(JSON.parse(this.#wasm.open_browser_peer_ready(this.#context,this.#actor,outer,key,this.#now())));
    if(decoded.trade_id!==current.snapshot.trade_id||decoded.agreement_id!==current.snapshot.agreement_id||decoded.local_author_pubkey!==this.#actor||decoded.local_role!==current.snapshot.state.role||decoded.funds_authorized!==false||decoded.secret_exposure_authorized!==false||typeof decoded.inner_event_json!=='string')throw Error('private READY journal mismatch');
    const raw=decoded.inner_event_json,inner=hash(decoded.inner_event_id),outerId=hash(decoded.outer_event_id),frozen=current.snapshot.runtime.peer_ready_json;
    if(frozen!==undefined){
      if(typeof frozen!=='string'||object(JSON.parse(frozen)).event_id!==inner)throw Error('different peer READY already frozen');
    }
    const evidence=current.snapshot.private_material.private_peer_ready;
    if(evidence!==undefined){
      const saved=object(evidence);
      if(saved.inner_event_id!==inner||saved.trade_id!==decoded.trade_id||saved.agreement_id!==decoded.agreement_id||saved.local_author_pubkey!==this.#actor)throw Error('private READY evidence mismatch');
    }
    const previous=current.snapshot.runtime.private_ready_sources;
    const sources=previous===undefined?{}:object(previous);
    if(Object.keys(sources).length>=8&&sources[url]===undefined)throw Error('private READY relay quota');
    const received=this.#now(),progress={subscription_id:subscription,cursor,outer_event_id:outerId,inner_event_id:inner,observed_at_utc:received};
    if(frozen!==undefined&&evidence!==undefined&&JSON.stringify(sources[url])===JSON.stringify(progress))return {inner_event_id:inner,outer_event_id:outerId,changed:false};
    try{
      this.#control.record_peer_ready(typeof frozen==='string'?frozen:raw,received);
      const checkpoint=object(JSON.parse(this.#control.snapshot()));
      current.snapshot.state=checkpoint.state as BrowserTradeState;
      current.snapshot.runtime.control=JSON.parse(JSON.stringify(checkpoint));
      current.snapshot.runtime.watch=JSON.parse(JSON.stringify(this.#watch));
      if(frozen===undefined)current.snapshot.runtime.peer_ready_json=raw;
      if(evidence===undefined)current.snapshot.private_material.private_peer_ready={...decoded,inner_event_json:typeof frozen==='string'?frozen:raw,outer_event_json:outer,first_source:{relay_url:url,subscription_id:subscription,cursor},received_at_utc:received} as BrowserSwapSnapshot['private_material'][string];
      current.snapshot.runtime.private_ready_sources={...sources,[url]:progress} as BrowserSwapSnapshot['runtime'][string];
      check();this.#check();await this.#writer.commit(current.revision,current.snapshot);check();this.#check();
      return {inner_event_id:inner,outer_event_id:outerId,changed:frozen===undefined};
    }catch(error){this.#failed=true;throw error;}
  }

  #validateFrozen(snapshot: BrowserSwapSnapshot): Record<string, unknown> {
    const frozen = fields(snapshot.private_material.frozen_funding,["format","trade_id","agreement_id","accept_event_id","local_author_pubkey","leg","chain_profile","request_json","signed_tx_hex","txid","wtxid","review","frozen_at_utc","funds_authorized","broadcast_authorized"]);
    if (frozen.format !== "purity-browser-frozen-funding-v1" || !snapshot.state.funding_released || typeof frozen.request_json !== "string" ||
        typeof frozen.frozen_at_utc !== "string" || frozen.funds_authorized !== false || frozen.broadcast_authorized !== false) throw Error("invalid frozen funding");
    const verified = object(JSON.parse(this.#wasm.validate_frozen_browser_funding(this.#context,frozen.request_json,this.#actor,frozen.frozen_at_utc)));
    for (const [key,value] of Object.entries(verified)) if (frozen[key] !== value) throw Error("frozen funding binding mismatch");
    const review = object(frozen.review),request = object(JSON.parse(frozen.request_json));
    if (review.decision !== "passes_declared_fixed_path_funding_assumptions" || review.funds_authorized !== false || review.broadcast_authorized !== false ||
        review.mempool_status !== "unknown" || review.utxo_status !== "unknown" || review.checked_at_utc !== frozen.frozen_at_utc ||
        !sameEvent(review.policy,request.policy)) throw Error("invalid frozen funding review");
    for (const key of ["trade_id","agreement_id","leg","chain_profile","txid","wtxid"]) if (frozen[key] !== review[key]) throw Error("frozen funding review mismatch");
    return frozen;
  }

  async freezeFunding(requestJson: string, inputLocators: readonly IsolatedInputLocator[], firstFundingHeight?: string): Promise<string> {
    let txid = "";
    await this.#mutation(async () => {
      if (this.#watch.paused) throw Error("paused watcher cannot freeze funding");
      const current = await this.#current();
      if (current.snapshot.state.recovery_only || current.snapshot.state.settled || current.snapshot.state.secret_exposure_possible ||
          !current.snapshot.state.ready_sent || !current.snapshot.state.peer_ready || !current.snapshot.state.watch_installed) throw Error("funding state not ready");
      if (typeof requestJson !== "string" || new TextEncoder().encode(requestJson).length > 32768) throw Error("oversized funding request");
      const request = object(JSON.parse(requestJson)),funding = object(request.funding);
      if(current.snapshot.state.role==='Participant')this.#bindPeerFundingNotice(current.snapshot,request.first_notice);
      const local = current.snapshot.runtime.local_ready_json,peer = current.snapshot.runtime.peer_ready_json;
      if (typeof local !== "string" || typeof peer !== "string") throw Error("exact durable READY pair required");
      const initiator = current.snapshot.state.role === "Initiator" ? local : peer,participant = current.snapshot.state.role === "Participant" ? local : peer;
      if (!sameEvent(funding.initiator_ready,JSON.parse(initiator)) || !sameEvent(funding.participant_ready,JSON.parse(participant))) throw Error("funding READY differs from durable pair");
      const frozen = current.snapshot.private_material.frozen_funding === undefined ? undefined : this.#validateFrozen(current.snapshot);
      if (frozen && frozen.request_json !== requestJson) throw Error("funding request already frozen");
      if (!frozen && current.snapshot.state.funding_released) throw Error("missing frozen funding history");
      const now = this.#now();
      const [first, second] = await this.#fundingSnapshots(now);
      const context = object(JSON.parse(this.#context));context.now_utc = now;
      let prepared = false;
      try { await this.#readers.first.withReviewedFunding(first,this.#readers.second,second,JSON.stringify(context),requestJson,this.#actor,inputLocators,
        async (_review,result) => {
          this.#check();
          if (frozen) {
            if (frozen.txid !== result.txid || frozen.wtxid !== result.wtxid) throw Error("funding candidate already frozen");
            txid = result.txid;return;
          }
          const record = object(JSON.parse(this.#control.freeze_funding(_review,this.#now())));prepared = true;
          try {
            const checkpoint = object(JSON.parse(this.#control.snapshot()));
            current.snapshot.state = checkpoint.state as BrowserTradeState;
            current.snapshot.runtime.control = JSON.parse(JSON.stringify(checkpoint));
            current.snapshot.runtime.watch = JSON.parse(JSON.stringify(this.#watch));
            current.snapshot.runtime.watch_pause_causes = JSON.parse(JSON.stringify(this.#pauseCauses));
            current.snapshot.private_material.frozen_funding = JSON.parse(JSON.stringify(record));
            this.#check();await this.#writer.commit(current.revision,current.snapshot);this.#check();txid = record.txid as string;
          } catch (error) { this.#failed = true;throw error; }
        },firstFundingHeight,this.#signal);
      } catch (error) { if (prepared) this.#failed = true;throw error; }
    });
    return txid;
  }

  #validateFundingQueue(snapshot: BrowserSwapSnapshot): { frozen: Record<string,unknown>; queue: Record<string,unknown>; action: BrowserSwapSnapshot["outbox"][number]; attempts: number } {
    const frozen = this.#validateFrozen(snapshot), queue = fields(snapshot.private_material.queued_funding,["format","action_id","writer_epoch","queued_at_utc","assessment"]);
    const id = "funding:"+frozen.txid, actions = snapshot.outbox.filter(a=>a.kind === "BROADCAST_FUNDING");
    if (queue.format !== "purity-browser-funding-queue-v1" || queue.action_id !== id || actions.length !== 1 || actions[0].action_id !== id || actions[0].acknowledged) throw Error("invalid funding queue");
    uint(queue.writer_epoch);uint(queue.queued_at_utc);
    const payload = fields(actions[0].payload,["type","txid","raw_hex"]);
    if (payload.type !== "BROADCAST_FUNDING" || payload.txid !== frozen.txid || payload.raw_hex !== frozen.signed_tx_hex) throw Error("funding outbox changed");
    const validateAssessment = (value: unknown) => {
      const assessment = object(value), review = object(assessment.review),hint = object(assessment.node_hint);
      const indexed = Array.isArray(review.inputs) && review.inputs.length !== 0 &&
        review.inputs.every(input => object(input).source === "electrum");
      for (const key of ["trade_id","agreement_id","leg","chain_profile","txid","wtxid"]) if (review[key] !== frozen[key]) throw Error("funding history binding mismatch");
      if (assessment.funds_authorized !== false || assessment.broadcast_authorized !== false || review.funds_authorized !== false || review.broadcast_authorized !== false ||
          review.utxo_status !== "unknown" || review.mempool_status !== "unknown" || hint.funds_authorized !== false || hint.broadcast_authorized !== false ||
          hint.source !== (indexed?"electrum_fee_policy":"core_policy_hint") || hint.mempool_acceptance !== (indexed?"not_requested":"allowed") || hint.txid !== frozen.txid || hint.wtxid !== frozen.wtxid ||
          hint.fee_sat !== review.fee_sat || hint.vsize !== review.vsize || uint(assessment.checked_at_utc) > uint(assessment.expires_at_utc) || uint(assessment.required_fee_sat) > uint(review.fee_sat)) throw Error("invalid historical funding policy");
    };
    validateAssessment(queue.assessment);
    const keys = Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_attempt_"));
    if (keys.length > 64) throw Error("funding attempt limit reached");
    for (let i=1;i<=keys.length;i++) {
      const attempt = fields(snapshot.private_material["funding_attempt_"+i],["format","index","action_id","writer_epoch","attempted_at_utc","assessment"]);
      if (attempt.format !== "purity-browser-funding-attempt-v1" || attempt.index !== String(i) || attempt.action_id !== id || uint(attempt.attempted_at_utc) < uint(queue.queued_at_utc)) throw Error("funding attempt lineage mismatch");
      uint(attempt.writer_epoch);validateAssessment(attempt.assessment);
    }
    const deliveries = snapshot.runtime.funding_deliveries ?? [];
    if (!Array.isArray(deliveries) || deliveries.length > keys.length) throw Error("invalid funding deliveries");
    for (const [i,value] of deliveries.entries()) {
      const delivery = fields(value,["index","observed_at_utc","result"]),result = object(delivery.result),attempt = object(snapshot.private_material["funding_attempt_"+(i+1)]);
      if (delivery.index !== String(i+1) || uint(delivery.observed_at_utc) < uint(attempt.attempted_at_utc) || result.txid !== frozen.txid || !["accepted","rejected","unknown"].includes(result.state as string) ||
          Object.keys(result).sort().join(",") !== (result.state === "rejected" ? "code,state,txid" : "state,txid") || result.state === "rejected" && (typeof result.code !== "number" || !Number.isSafeInteger(result.code))) throw Error("funding delivery lineage mismatch");
    }
    return {frozen,queue,action:actions[0],attempts:keys.length};
  }

  #validateFundingObservation(snapshot: BrowserSwapSnapshot,value: unknown): FundingObservation {
    const observation=fields(value,["format","trade_id","agreement_id","accept_event_id","local_author_pubkey","leg","txid","wtxid","vout","amount_sat","script_pubkey","status","funding","broadcast_authorized","secret_exposure_authorized","profile","network","source","start_height","tip_hash","tip_height","tip_chainwork","observed_at_utc","checked_at_utc","expires_at_utc","mempool_status","utxo_status","funds_authorized"]),frozen=this.#validateFrozen(snapshot),name=frozen.leg as LegName,leg=object(this.#agreement[name]);
    for(const key of ["trade_id","agreement_id","accept_event_id","local_author_pubkey","leg","txid","wtxid"])if(observation[key]!==frozen[key])throw Error("funding observation identity mismatch");
    if(observation.format!=="purity-browser-funding-observation-v1"||observation.profile!==frozen.chain_profile||observation.vout!=="0"||observation.script_pubkey!==leg.script_pubkey||observation.amount_sat!==object(object(this.#agreement.terms)[name]).amount||observation.network!=="regtest"||!["browser_header_proof","electrum"].includes(observation.source as string)||observation.start_height!=="1"||observation.funds_authorized!==false||observation.broadcast_authorized!==false||observation.secret_exposure_authorized!==false||observation.mempool_status!=="unknown"||observation.utxo_status!=="unknown"||!["not_observed","confirmed_no_confirmed_spend","confirmed_spent"].includes(observation.status as string)||(observation.status==="not_observed")!==(observation.funding===null))throw Error("invalid funding observation");
    hash(observation.tip_hash);hash(observation.tip_chainwork);
    const height=uint(observation.tip_height),checked=uint(observation.checked_at_utc);
    if(height<1n||uint(observation.observed_at_utc)>checked||checked>uint(observation.expires_at_utc)||checked<uint(frozen.frozen_at_utc))throw Error("invalid funding observation time");
    if(observation.funding!==null){
      const funding=fields(observation.funding,["txid","vout","amount_sat","script_pubkey","creation_height","creation_block_hash","is_coinbase","confirmations","chain_status","spend",...(Object.hasOwn(object(observation.funding),"confirmed_wtxid")?["confirmed_wtxid"]:[])]);
      if(observation.source==="electrum"||Object.hasOwn(funding,"confirmed_wtxid"))hash(funding.confirmed_wtxid);
      for(const key of ["txid","vout","amount_sat","script_pubkey"])if(funding[key]!==observation[key])throw Error("funding observed output changed");
      const creation=uint(funding.creation_height);hash(funding.creation_block_hash);
      if(creation<1n||creation>height||uint(funding.confirmations)!==height-creation+1n||funding.is_coinbase!==false||funding.chain_status!==(observation.status==="confirmed_spent"?"spent":"no_confirmed_spend")||(funding.spend!==null)!==(observation.status==="confirmed_spent"))throw Error("invalid funding confirmation");
      if(funding.spend!==null){const spend=fields(funding.spend,["txid","block_hash","height","confirmations"]),at=uint(spend.height);hash(spend.txid);hash(spend.block_hash);if(at<creation||at>height||uint(spend.confirmations)!==height-at+1n)throw Error("invalid confirmed funding spend");}
    }
    return observation as unknown as FundingObservation;
  }

  #validateFundingHistory(snapshot: BrowserSwapSnapshot): number {
    const keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_confirmation_")),blocks=new Set<string>();
    if(keys.length>256)throw Error("funding confirmation history quota exceeded");
    for(let i=1;i<=keys.length;i++){
      const record=fields(snapshot.private_material["funding_confirmation_"+i],["format","observation"]),observation=this.#validateFundingObservation(snapshot,record.observation);
      if(record.format!=="purity-browser-funding-confirmation-v1"||observation.funding===null||blocks.has(observation.funding.creation_block_hash))throw Error("invalid funding confirmation history");blocks.add(observation.funding.creation_block_hash);
    }
    if(snapshot.runtime.funding_observation!==undefined){
      const current=this.#validateFundingObservation(snapshot,snapshot.runtime.funding_observation);
      if(typeof snapshot.runtime.funding_confirmation_lost!=="boolean"||current.funding!==null&&!blocks.has(current.funding.creation_block_hash)||(keys.length>1||keys.length>0&&current.funding===null)&&snapshot.runtime.funding_confirmation_lost!==true)throw Error("missing funding confirmation history");
    }else if(keys.length>0)throw Error("missing current funding observation");
    if(snapshot.runtime.funding_observation_error!==null&&snapshot.runtime.funding_observation_error!=="CHAIN_READ_FAILED")throw Error("invalid funding observation error");
    return keys.length;
  }

  #recordFundingObservation(snapshot: BrowserSwapSnapshot,update: {observation: FundingObservation | null;spend?: FundingSpendObservation | null;error: "CHAIN_READ_FAILED" | null}): void {
    if(update.observation!==null){
      const observation=this.#validateFundingObservation(snapshot,update.observation),keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_confirmation_"));
      const histories=keys.map(k=>this.#validateFundingObservation(snapshot,object(snapshot.private_material[k]).observation));
      const block=observation.funding?.creation_block_hash;
      const lost=snapshot.runtime.funding_confirmation_lost===true||histories.some(old=>old.funding!.creation_block_hash!==block);
      if(block!==undefined&&!histories.some(old=>old.funding!.creation_block_hash===block)){
        if(keys.length===256)throw Error("funding confirmation history quota exceeded");
        snapshot.private_material["funding_confirmation_"+(keys.length+1)]=JSON.parse(JSON.stringify({format:"purity-browser-funding-confirmation-v1",observation}));
      }
      const previous=snapshot.runtime.funding_observation===undefined?null:object(snapshot.runtime.funding_observation).funding;
      if(histories.length&&(previous===null&&block!==undefined||previous!==null&&object(previous).creation_block_hash!==block))snapshot.runtime.funding_confirmation_risk_round=this.#watch.round;
      snapshot.runtime.funding_observation=JSON.parse(JSON.stringify(observation));snapshot.runtime.funding_confirmation_lost=lost;
      if(fundingWatchRiskUnresolved(snapshot)){this.#pause("FUNDING_CONFIRMATION_LOST",this.#validateFrozen(snapshot).leg as LegName);}
      this.#fundingStatus=observation.status;
    }else this.#fundingStatus="unavailable";
    snapshot.runtime.funding_observation_error=update.error;this.#validateFundingHistory(snapshot);
  }

  #validatedSpend(snapshot: BrowserSwapSnapshot,value: unknown): FundingSpendObservation {
    const record=fields(value,["format","funding_observation","spending_txid","spending_wtxid","spending_tx_hex","branch","agreed_payment","spend_parent_mtp","secret_hash","secret_hex","funds_authorized","secret_exposure_authorized"]);
    const observation=this.#validateFundingObservation(snapshot,record.funding_observation),frozen=this.#validateFrozen(snapshot);
    if(observation.status!=="confirmed_spent"||record.spending_txid!==observation.funding?.spend?.txid)throw Error("spend history lacks exact confirmation");
    const validated=JSON.parse(this.#wasm.validate_frozen_browser_spend(this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(record)));
    if(!sameEvent(validated,record))throw Error("invalid saved funding spend");
    return record as unknown as FundingSpendObservation;
  }

  #secretRecord(record: FundingSpendObservation): Record<string,unknown> {
    const observation=record.funding_observation,spend=observation.funding!.spend!;
    return {format:"purity-browser-observed-secret-v1",trade_id:observation.trade_id,agreement_id:observation.agreement_id,secret_hash:record.secret_hash,secret_hex:record.secret_hex,
      source_txid:record.spending_txid,source_wtxid:record.spending_wtxid,source_block_hash:spend.block_hash,source_height:spend.height,observed_at_utc:observation.checked_at_utc};
  }

  #validateSpendHistory(snapshot: BrowserSwapSnapshot): number {
    const keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_spend_")),seen=new Set<string>();let firstSecret: FundingSpendObservation | undefined;
    if(keys.length>256)throw Error("funding spend history quota exceeded");
    for(let i=1;i<=keys.length;i++){
      const record=this.#validatedSpend(snapshot,snapshot.private_material["funding_spend_"+i]),id=record.spending_wtxid+":"+record.funding_observation.funding!.spend!.block_hash;
      if(seen.has(id))throw Error("duplicate funding spend history");seen.add(id);
      const confirmation=Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_confirmation_")).some(k=>object(object(snapshot.private_material[k]).observation).funding!==null&&object(object(object(snapshot.private_material[k]).observation).funding).creation_block_hash===record.funding_observation.funding!.creation_block_hash);
      if(!confirmation)throw Error("spend history lacks original funding history");
      if(record.secret_hex!==null&&!firstSecret)firstSecret=record;
    }
    if(firstSecret){if(!sameEvent(snapshot.private_material.observed_secret,this.#secretRecord(firstSecret))||snapshot.runtime.public_secret_observed!==true||snapshot.state.role==="Initiator"&&!snapshot.state.secret_exposure_possible)throw Error("observed public secret history changed");}
    else if(snapshot.private_material.observed_secret!==undefined||snapshot.runtime.public_secret_observed!==undefined)throw Error("secret lacks exact spend history");
    return keys.length;
  }

  #recordSpend(snapshot: BrowserSwapSnapshot,value: FundingSpendObservation): void {
    const record=this.#validatedSpend(snapshot,value),keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("funding_spend_")),id=record.spending_wtxid+":"+record.funding_observation.funding!.spend!.block_hash;
    if(!keys.some(k=>{const old=this.#validatedSpend(snapshot,snapshot.private_material[k]);return old.spending_wtxid+":"+old.funding_observation.funding!.spend!.block_hash===id;})){
      if(keys.length===256)throw Error("funding spend history quota exceeded");snapshot.private_material["funding_spend_"+(keys.length+1)]=JSON.parse(JSON.stringify(record));
    }
    if(record.secret_hex!==null){
      if(snapshot.private_material.observed_secret===undefined)snapshot.private_material.observed_secret=this.#secretRecord(record) as BrowserSwapSnapshot["private_material"][string];
      snapshot.runtime.public_secret_observed=true;const frozen=this.#validateFrozen(snapshot);
      this.#control.record_public_secret(frozen.request_json as string,frozen.frozen_at_utc as string,JSON.stringify(record));
      snapshot.state=object(JSON.parse(this.#control.snapshot())).state as BrowserTradeState;
    }
    if(!record.agreed_payment){this.#pause("UNAGREED_SPEND",this.#validateFrozen(snapshot).leg as LegName);}
    this.#validateSpendHistory(snapshot);
  }

  async #observeFunding(): Promise<{observation: FundingObservation | null;spend?: FundingSpendObservation | null;error: "CHAIN_READ_FAILED" | null} | undefined> {
    this.#fundingObservationSnapshot=undefined;
    const current=await this.#current();if(current.snapshot.private_material.frozen_funding===undefined)return;
    const frozen=this.#validateFrozen(current.snapshot),name=frozen.leg as LegName,leg=this.#watch.legs[name],reader=this.#readers[name];
    try {
      if(leg.last?.source!=="electrum"||leg.error!==null)return {observation:null,error:"CHAIN_READ_FAILED"};
      const snapshot=await reader.getVerifiedSnapshot(this.#signal,[leg.birthday_height],"electrum");
      if(snapshot.tip.tip_hash!==leg.last.tip_hash||snapshot.tip.height!==leg.last.tip_height||
        reader.getSnapshotBlock(snapshot,leg.birthday_height).block_hash!==leg.birthday_block_hash)
        throw Error("Electrum funding watch changed");
      const lifecycle=await reader.getFundingLifecycle(snapshot,this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,leg.script_pubkey,leg.birthday_height,this.#signal);this.#check();
      this.#fundingObservationSnapshot=snapshot;
      return {...lifecycle,error:null};
    }catch(error){
      if(this.#signal?.aborted)return;if(this.#failed)throw error;
      leg.error="CHAIN_READ_FAILED";this.#pause("CHAIN_READ_FAILED",name);return {observation:null,error:"CHAIN_READ_FAILED"};
    }
  }

  #validateMempoolPreimage(snapshot:BrowserSwapSnapshot):void{
    const record=snapshot.private_material.observed_mempool_preimage,flag=snapshot.runtime.public_mempool_preimage_observed,error=snapshot.runtime.mempool_preimage_observation_error;
    if(error!==undefined&&error!==null&&error!=="CHAIN_READ_FAILED")throw Error("invalid mempool observation status");
    if(record===undefined){if(flag!==undefined)throw Error("mempool knowledge flag lacks exact record");return;}
    const frozen=this.#validateFrozen(snapshot),valid=JSON.parse(this.#wasm.validate_browser_mempool_preimage(this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(record)));
    if(flag!==true||!sameEvent(valid,record)||snapshot.state.role==="Initiator"&&!snapshot.state.secret_exposure_possible)throw Error("mempool public knowledge history changed");
    if(snapshot.private_material.observed_secret!==undefined&&object(snapshot.private_material.observed_secret).secret_hex!==object(record).secret_hex)throw Error("inconsistent public preimages");
  }

  async #observeMempoolPreimage():Promise<{record:MempoolPreimage|null;error:"CHAIN_READ_FAILED"|null}|undefined>{
    const current=await this.#current();if(current.snapshot.private_material.frozen_funding===undefined)return;
    const frozen=this.#validateFrozen(current.snapshot),name=frozen.leg as LegName,chain=this.#fundingObservationSnapshot;
    if(!chain)return {record:null,error:"CHAIN_READ_FAILED"};
    try{const record=await this.#readers[name].getMempoolPreimage(chain,this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,record=>this.#save(undefined,{record,error:null}),this.#signal);this.#check();return {record,error:null};}
    catch(error){if(this.#failed)throw error;if(this.#signal?.aborted)return;return {record:null,error:"CHAIN_READ_FAILED"};}
  }

  async #checkedFunding<T>(snapshot: BrowserSwapSnapshot, locators: readonly IsolatedInputLocator[], feePolicy: FundingFeePolicy,
    consume: (review: FundingReview, assessment: CheckedFundingAssessment, send: FundingSender) => T | Promise<T>, height?: string): Promise<T> {
    if (this.#watch.paused || snapshot.state.recovery_only || snapshot.state.settled || snapshot.state.secret_exposure_possible ||
        !snapshot.state.ready_sent || !snapshot.state.peer_ready || !snapshot.state.watch_installed) throw Error("funding runtime not active");
    const frozen = this.#validateFrozen(snapshot), request = object(JSON.parse(frozen.request_json as string)),funding = object(request.funding);
    const local = snapshot.runtime.local_ready_json,peer = snapshot.runtime.peer_ready_json;
    if (typeof local !== "string" || typeof peer !== "string" || !sameEvent(funding.initiator_ready,JSON.parse(snapshot.state.role === "Initiator" ? local : peer)) || !sameEvent(funding.participant_ready,JSON.parse(snapshot.state.role === "Participant" ? local : peer))) throw Error("durable READY pair changed");
    const now = this.#now();
    const [first, second] = await this.#fundingSnapshots(now);
    const context = object(JSON.parse(this.#context));context.now_utc = now;
    return this.#readers.first.withCheckedFunding(first,this.#readers.second,second,JSON.stringify(context),frozen.request_json as string,this.#actor,locators,feePolicy,consume,height,this.#signal);
  }

  async #fundingSnapshots(now: string): Promise<readonly [BrowserChainSnapshot,BrowserChainSnapshot]> {
    return Promise.all([this.#currentWatchSnapshot("first",now),this.#currentWatchSnapshot("second",now)]);
  }

  async #currentWatchSnapshot(name:LegName,now:string):Promise<BrowserChainSnapshot>{
    const leg = this.#watch.legs[name],reader = this.#readers[name];
    if (leg.last?.source!=="electrum" || leg.error || leg.reorg_seen || !leg.birthday_block_hash || uint(now) < uint(leg.last.observed_at_utc) ||
        uint(now) > uint(leg.last.expires_at_utc)) throw Error("watch snapshot not current");
    const current = await reader.getVerifiedSnapshot(this.#signal,[leg.birthday_height],"electrum");
    this.#check();
    if (current.tip.tip_hash !== leg.last.tip_hash || current.tip.height !== leg.last.tip_height ||
        uint(this.#now()) > uint(leg.last.expires_at_utc) ||
        reader.getSnapshotBlock(current,leg.birthday_height).block_hash !== leg.birthday_block_hash)
      throw Error("watch snapshot changed");
    return current;
  }

  async #approveFunding(operation: "QUEUE_FUNDING" | "BROADCAST_FUNDING", current: {revision:string;snapshot:BrowserSwapSnapshot}, locators: readonly IsolatedInputLocator[], policy: FundingFeePolicy, approve: FundingApproval, height?: string): Promise<void> {
    if (typeof approve !== "function" || typeof this.#writer.check !== "function") throw Error("explicit funding approval and live writer required");
    const assessment = await this.#checkedFunding(current.snapshot,locators,policy,(_review,result)=>result,height);
    this.#check();this.#writer.check();
    if (!this.active || !this.#inCallback) throw Error("watch callback writer required");
    if (await approve(Object.freeze({operation,action_id:"funding:"+assessment.review.txid,trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,
        txid:assessment.review.txid,wtxid:assessment.review.wtxid,leg:assessment.review.leg,chain_profile:assessment.review.chain_profile,fee_sat:assessment.review.fee_sat,vsize:assessment.review.vsize,
        writer_epoch:this.#writer.epoch,revision:current.revision,assessment})) !== true) throw Error("funding approval declined");
    this.#check();this.#writer.check();
    if (!this.active || !this.#inCallback) throw Error("watch callback writer required");
    const latest = await this.#current();
    if (latest.revision !== current.revision) { this.#failed = true;throw Error("funding approval revision changed"); }
  }

  async queueFunding(locators: readonly IsolatedInputLocator[], policy: FundingFeePolicy, approve: FundingApproval, height?: string): Promise<string> {
    let actionId = "";
    const inputLocators = structuredClone(locators),feePolicy = structuredClone(policy);
    await this.#mutation(async () => {
      const current = await this.#current();
      await this.#approveFunding("QUEUE_FUNDING",current,inputLocators,feePolicy,approve,height);
      let prepared = false;
      try { await this.#checkedFunding(current.snapshot,inputLocators,feePolicy,async (review,assessment) => {
        this.#check();this.#writer.check();
        if (!this.active || !this.#inCallback) throw Error("watch callback writer required");
        const frozen = this.#validateFrozen(current.snapshot),action = JSON.parse(this.#control.funding_action(review,frozen.request_json as string,this.#now()));
        actionId = action.action_id;
        if (current.snapshot.private_material.queued_funding !== undefined) {
          const existing = this.#validateFundingQueue(current.snapshot);
          if (!sameEvent(existing.action,action)) throw Error("funding already queued differently");return;
        }
        current.snapshot.outbox.push(action);
        current.snapshot.private_material.queued_funding = JSON.parse(JSON.stringify({format:"purity-browser-funding-queue-v1",action_id:actionId,writer_epoch:this.#writer.epoch,queued_at_utc:this.#now(),assessment}));
        this.#validateFundingQueue(current.snapshot);prepared = true;
        await this.#writer.commit(current.revision,current.snapshot);this.#check();
      },height); } catch (error) { if (prepared) this.#failed = true;throw error; }
    });
    return actionId;
  }

  async dispatchFunding(locators: readonly IsolatedInputLocator[], policy: FundingFeePolicy, approve: FundingApproval, height?: string): Promise<FundingBroadcastOutcome> {
    let result: FundingBroadcastOutcome | undefined;
    const inputLocators = structuredClone(locators),feePolicy = structuredClone(policy);
    await this.#mutation(async () => {
      const current = await this.#current(),queued = this.#validateFundingQueue(current.snapshot);
      for (let i=1;i<=queued.attempts;i++) {
        const attempt = object(current.snapshot.private_material["funding_attempt_"+i]);
        if (object(object(attempt.assessment).node_hint).source === "electrum_fee_policy")
          throw Error("Electrum funding already attempted. Check the original transaction.");
      }
      if (queued.attempts >= 64 || (current.snapshot.runtime.funding_deliveries as unknown[] | undefined)?.length !== queued.attempts && queued.attempts !== 0) throw Error("unresolved funding attempt requires recovery");
      await this.#approveFunding("BROADCAST_FUNDING",current,inputLocators,feePolicy,approve,height);
      let prepared = false;
      try { await this.#checkedFunding(current.snapshot,inputLocators,feePolicy,async (review,assessment,send) => {
        this.#check();this.#writer.check();
        if (!this.active || !this.#inCallback) throw Error("watch callback writer required");
        const native = JSON.parse(this.#control.funding_action(review,queued.frozen.request_json as string,this.#now()));
        if (!sameEvent(native,queued.action)) throw Error("funding native action mismatch");
        const index = String(queued.attempts+1),attemptKey = "funding_attempt_"+index;
        current.snapshot.private_material[attemptKey] = JSON.parse(JSON.stringify({format:"purity-browser-funding-attempt-v1",index,action_id:queued.action.action_id,writer_epoch:this.#writer.epoch,attempted_at_utc:this.#now(),assessment}));
        prepared = true;const revision = await this.#writer.commit(current.revision,current.snapshot);this.#check();
        result = await send(async () => {
          const latest = await this.#current(),verified = this.#validateFundingQueue(latest.snapshot);
          if (latest.revision !== revision || verified.attempts !== queued.attempts+1 || !sameEvent(verified.action,native)) throw Error("funding writer or outbox changed before send");
        },() => { this.#check();this.#writer.check();if (!this.active || !this.#inCallback) throw Error("watch callback writer required");this.#control.funding_action(review,queued.frozen.request_json as string,this.#now()); });
        this.#check();const latest = await this.#current();
        if (latest.revision !== revision) throw Error("funding writer changed after delivery");
        const deliveries = latest.snapshot.runtime.funding_deliveries ?? [];
        if (!Array.isArray(deliveries) || deliveries.length !== queued.attempts) throw Error("funding delivery prefix changed");
        deliveries.push(JSON.parse(JSON.stringify({index,observed_at_utc:this.#now(),result})));
        latest.snapshot.runtime.funding_deliveries = deliveries;
        this.#validateFundingQueue(latest.snapshot);await this.#writer.commit(latest.revision,latest.snapshot);this.#check();
      },height); } catch (error) { if (prepared) this.#failed = true;throw error; }
    });
    if (!result) throw Error("funding delivery absent");return result;
  }

  async halt(reason: "ABORT" | "CHAIN_REORG"): Promise<void> {
    await this.#mutation(async () => { this.#pause(reason==="ABORT"?"LOCAL_ABORT":"CHAIN_REORG"); await this.#save(); });
  }

  #checkedRevealPolicy(value:unknown):FirstRedeemPolicy{
    const policy=fields(value,["first_fee","second_fee","first_node_version","second_node_version","require_full_rbf"]) as FirstRedeemPolicy;
    if(typeof policy.require_full_rbf!=="boolean")throw Error("explicit first-reveal replacement policy required");
    if(policy.first_node_version===null||policy.second_node_version===null){
      if(policy.first_node_version!==null||policy.second_node_version!==null||policy.require_full_rbf)throw Error("Electrum does not report replacement policy");
    }else for(const name of legs)if(uint(policy[`${name}_node_version`])===0n||uint(policy[`${name}_node_version`])>0xffffffffn)
      throw Error("explicit first-reveal node versions required");
    return policy;
  }

  #revealFee(hint:RevealFeeHint,policy:FundingFeePolicy,size:string,budget:string,indexed:boolean):{effective_sat_per_kvb:string;required_fee_sat:string}{
    fields(policy,["target_blocks","min_sat_per_kvb","max_sat_per_kvb","require_estimate"]);
    fields(hint,["source","requested_blocks","tip_hash","tip_height","tip_mtp","tip_chainwork","estimate","funds_authorized","broadcast_authorized","secret_exposure_authorized",
      ...(indexed?[]:["mempool_min_sat_per_kvb","relay_min_sat_per_kvb"])]);
    hash(hint.tip_hash);hash(hint.tip_chainwork);uint(hint.tip_height);uint(hint.tip_mtp);
    if(hint.source!==(indexed?"electrum_fee_quote":"core_fee_policy_hint")||hint.funds_authorized!==false||hint.broadcast_authorized!==false||hint.secret_exposure_authorized!==false)throw Error("invalid first-reveal fee hint");
    const target=uint(policy.target_blocks),floor=uint(policy.min_sat_per_kvb),ceiling=uint(policy.max_sat_per_kvb),bytes=uint(size);
    if(target===0n||target>1008n||floor===0n||floor>ceiling||ceiling>2_100_000_000_000_000n||bytes===0n||bytes>400000n||typeof policy.require_estimate!=="boolean"||hint.requested_blocks!==policy.target_blocks)throw Error("invalid first-reveal fee policy");
    if(hint.estimate!==null){const estimate=fields(hint.estimate,["blocks","sat_per_kvb"]);if(uint(estimate.blocks)===0n||uint(estimate.blocks)>target||uint(estimate.sat_per_kvb)===0n)throw Error("invalid first-reveal fee estimate");}
    let rate=floor;
    if(hint.estimate===null&&policy.require_estimate)throw Error("first-reveal fee estimate unavailable");
    const minimums=hint.source==="core_fee_policy_hint"?[hint.mempool_min_sat_per_kvb,hint.relay_min_sat_per_kvb]:[];
    for(const value of [...minimums,...(hint.estimate?[hint.estimate.sat_per_kvb]:[])]){const fee=uint(value);if(fee>ceiling)throw Error("first-reveal fee exceeds local ceiling");if(fee>rate)rate=fee;}
    const required=(bytes*rate+999n)/1000n;
    if(required>uint(budget))throw Error("first-reveal fee reserve insufficient");
    return {effective_sat_per_kvb:String(rate),required_fee_sat:String(required)};
  }

  #validateRevealOutpoint(value:unknown,leg:Readonly<Record<string,unknown>>,policy:FirstRedeemPolicy,name:LegName):void{
    const indexed=policy[`${name}_node_version`]===null;
    const hint=fields(value,["source","txid","vout","tip_hash","tip_height","tip_mtp","tip_chainwork","node_version","chain_utxo","funds_authorized","broadcast_authorized",
      ...(indexed?[]:["mempool_sequence","rbf","mempool_utxo","spend"])]);
    const expected={amount_sat:leg.amount_sat,script_pubkey:leg.script_pubkey,confirmations:leg.confirmations,coinbase:false};
    if(hint.source!==(indexed?"electrum_outpoint_hint":"core_outpoint_hint")||hint.node_version!==policy[`${name}_node_version`]||
      hint.txid!==leg.funding_txid||hint.vout!==leg.funding_vout||hint.tip_hash!==leg.tip_hash||hint.tip_height!==leg.tip_height||
      hint.tip_mtp!==leg.mtp||hint.tip_chainwork!==leg.tip_chainwork||!sameEvent(hint.chain_utxo,expected)||hint.funds_authorized!==false||hint.broadcast_authorized!==false)
      throw Error("first-reveal outpoint or node capability unavailable");
    if(!indexed&&(uint(hint.mempool_sequence)===0n||hint.spend!==null||!sameEvent(hint.mempool_utxo,expected)||
      !["always","unknown"].includes(hint.rbf as string)||policy.require_full_rbf&&hint.rbf!=="always"))
      throw Error("first-reveal outpoint or node capability unavailable");
  }

  async #revealOutpoints(plan:Pick<RevealPlan,"risk">,policy:FirstRedeemPolicy,snapshots:Record<LegName,BrowserChainSnapshot>):Promise<Record<LegName,RevealOutpointHint>>{
    const result={} as Record<LegName,RevealOutpointHint>;
    for(const name of legs){
      const risk=plan.risk[name],reader=this.#readers[name],snapshot=snapshots[name];
      const hint=await reader.getElectrumRedeemHint(snapshot,risk,this.#signal);
      this.#validateRevealOutpoint(hint,risk,policy,name);
      result[name]=hint;
    }
    return freezeRecord(result);
  }

  #validateFirstReveal(snapshot:BrowserSwapSnapshot):void{
    const stored=snapshot.private_material.first_reveal_exposure,queue=snapshot.private_material.queued_first_redeem,actions=snapshot.outbox.filter(a=>a.kind==='BROADCAST_REDEEM');
    if(stored===undefined){if(queue!==undefined||actions.length||Object.keys(snapshot.private_material).some(k=>k.startsWith("first_redeem_attempt_"))||snapshot.runtime.first_redeem_deliveries!==undefined||snapshot.state.secret_exposure_possible&&snapshot.private_material.observed_secret===undefined&&snapshot.private_material.observed_mempool_preimage===undefined)throw Error("first reveal missing durable exposure");return;}
    const envelope=fields(stored,["format","context_json","record","writer_epoch","base_revision","policy","preparation","first_fee_hint","second_fee_hint","initial_outpoints","final_outpoints","approved_at_utc"]),frozen=this.#validateFrozen(snapshot),record=object(envelope.record),context=object(JSON.parse(envelope.context_json as string)),original=object(JSON.parse(this.#context));
    for(const key of ['order','take','accept','asset_limits'])if(!sameEvent(context[key],original[key]))throw Error("first reveal agreement changed");
    if(envelope.format!=="purity-browser-first-reveal-exposure-journal-v1"||!snapshot.state.secret_exposure_possible||snapshot.state.role!=="Initiator"||uint(envelope.writer_epoch)===0n||uint(envelope.base_revision)>1048575n||uint(context.now_utc)<uint(original.now_utc)||uint(envelope.approved_at_utc)>uint(record.marked_at_utc))throw Error("invalid first reveal exposure history");
    const validated=JSON.parse(this.#wasm.validate_browser_reveal_exposure(envelope.context_json as string,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(record)));
    if(!sameEvent(validated,record))throw Error("first reveal native exposure changed");
    const prep=fields(envelope.preparation,["format","signature","initial_node_hint","final_node_hint","fee_policy","fee_vsize_limit","effective_sat_per_kvb","required_fee_sat","checked_at_utc","funds_authorized","broadcast_authorized","secret_exposure_authorized"]),signed=object(prep.signature),marked=object(record.signature_record),policy=this.#checkedRevealPolicy(envelope.policy);
    if(prep.format!=="purity-browser-checked-reveal-preparation-v1"||prep.funds_authorized!==false||prep.broadcast_authorized!==false||prep.secret_exposure_authorized!==false||typeof policy.require_full_rbf!=="boolean"||uint(signed.signature_checked_at_utc)>uint(envelope.approved_at_utc)||prep.checked_at_utc!==signed.signature_checked_at_utc||!sameEvent(prep.fee_policy,policy.second_fee)||prep.fee_vsize_limit!==marked.max_vsize)throw Error("invalid first reveal preparation history");
    const signedBody={...signed},markedBody={...marked};delete signedBody.signature_checked_at_utc;delete markedBody.signature_checked_at_utc;
    if(!sameEvent(signedBody,markedBody))throw Error("first reveal signature preparation changed");
    const secondRisk=object(object(marked.risk).second);
    for(const value of [prep.initial_node_hint,prep.final_node_hint]){
      const hint=object(value) as unknown as RevealFeeHint;
      if(hint.tip_hash!==secondRisk.tip_hash||hint.tip_height!==secondRisk.tip_height||hint.tip_mtp!==secondRisk.mtp||hint.tip_chainwork!==secondRisk.tip_chainwork)throw Error("first reveal preparation fee tip changed");
      const summary=this.#revealFee(hint,policy.second_fee as FundingFeePolicy,marked.max_vsize as string,marked.fee_sat as string,policy.second_node_version===null);
      if(value===prep.final_node_hint&&(prep.effective_sat_per_kvb!==summary.effective_sat_per_kvb||prep.required_fee_sat!==summary.required_fee_sat))throw Error("first reveal preparation fee summary changed");
    }
    for(const name of legs){
      const risk=object(object(marked.risk)[name]),before=object(object(envelope.initial_outpoints)[name]),after=object(object(envelope.final_outpoints)[name]);
      for(const hint of [before,after])this.#validateRevealOutpoint(hint,risk,policy,name);
      if(!sameEvent(before,after))throw Error("first reveal changed mempool history");
      const fee=object(envelope[`${name}_fee_hint`]) as unknown as RevealFeeHint;
      if(fee.tip_hash!==risk.tip_hash||fee.tip_height!==risk.tip_height||fee.tip_mtp!==risk.mtp||fee.tip_chainwork!==risk.tip_chainwork||fee.funds_authorized!==false||fee.broadcast_authorized!==false||fee.secret_exposure_authorized!==false)throw Error("first reveal fee tip history changed");
      this.#revealFee(fee,policy[`${name}_fee`] as FundingFeePolicy,name==='first'?marked.first_max_vsize as string:marked.max_vsize as string,name==='first'?risk.declared_fee_budget as string:marked.fee_sat as string,policy[`${name}_node_version`]===null);
    }
    if(queue===undefined){if(actions.length||Object.keys(snapshot.private_material).some(k=>k.startsWith("first_redeem_attempt_"))||snapshot.runtime.first_redeem_deliveries!==undefined)throw Error("first redeem action lacks exact record");return;}
    const queued=fields(queue,["format","writer_epoch","queued_at_utc","record"]),redeem=object(queued.record);
    const validRedeem=JSON.parse(this.#wasm.validate_browser_first_redeem(envelope.context_json as string,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(record),JSON.stringify(redeem)));
    if(queued.format!=="purity-browser-first-redeem-queue-v1"||uint(queued.writer_epoch)===0n||uint(queued.queued_at_utc)<uint(redeem.assembled_at_utc)||uint(queued.queued_at_utc)>uint(object(marked.risk).expires_at_utc)||!sameEvent(validRedeem,redeem)||actions.length!==1||!sameEvent(actions[0],{action_id:'redeem:'+redeem.txid,kind:'BROADCAST_REDEEM',payload:{type:'BROADCAST_REDEEM',txid:redeem.txid,raw_hex:redeem.signed_tx_hex},acknowledged:false}))throw Error("first redeem queue history changed");
  }

  #validateFirstRedeemAttempts(snapshot:BrowserSwapSnapshot):number{
    this.#validateFirstReveal(snapshot);
    return this.#validateFirstRedeemAttemptRecords(snapshot);
  }

  #validateFirstRedeemAttemptRecords(snapshot:BrowserSwapSnapshot):number{
    const queued=object(snapshot.private_material.queued_first_redeem),record=object(queued.record),keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("first_redeem_attempt_"));
    if(keys.length>64)throw Error("first redeem attempt quota exceeded");
    const original=object(object(object(snapshot.private_material.first_reveal_exposure).record).signature_record);
    for(let i=1;i<=keys.length;i++){
      const attempt=fields(snapshot.private_material["first_redeem_attempt_"+i],["format","index","action_id","writer_epoch","base_revision","attempted_at_utc","preparation","policy","outpoints","first_fee_hint"]),prep=fields(attempt.preparation,["format","signature","initial_node_hint","final_node_hint","fee_policy","fee_vsize_limit","effective_sat_per_kvb","required_fee_sat","checked_at_utc","funds_authorized","broadcast_authorized","secret_exposure_authorized"]),signed=fields(prep.signature,["format","local_author_pubkey","risk","signed_context_json","risk_request_json","spend_request_json","template","max_vsize","first_max_vsize","prepared_at_utc","funds_authorized","broadcast_authorized","secret_exposure_authorized","signature_hex","fee_sat","vsize","signature_checked_at_utc"]),risk=fields(signed.risk,["trade_id","agreement_id","accept_event_id","decision","first","second","policy","utc_lower","utc_upper","checked_at_utc","expires_at_utc","mempool_status","utxo_status","fee_assumption","funds_authorized","secret_exposure_authorized"]),policy=this.#checkedRevealPolicy(attempt.policy);
      if(attempt.format!=="purity-browser-first-redeem-attempt-v1"||attempt.index!==String(i)||attempt.action_id!=="redeem:"+record.txid||uint(attempt.writer_epoch)===0n||uint(attempt.base_revision)>1048575n||uint(attempt.attempted_at_utc)<uint(record.assembled_at_utc)||uint(attempt.attempted_at_utc)<uint(prep.checked_at_utc)||uint(attempt.attempted_at_utc)>uint(risk.expires_at_utc)||uint(attempt.attempted_at_utc)<uint(risk.utc_lower)||uint(attempt.attempted_at_utc)>uint(risk.utc_upper)||policy.first_node_version===null&&keys.length>1||prep.format!=="purity-browser-checked-reveal-preparation-v1"||prep.funds_authorized!==false||prep.broadcast_authorized!==false||prep.secret_exposure_authorized!==false||!sameEvent(prep.fee_policy,policy.second_fee)||prep.fee_vsize_limit!==signed.max_vsize||prep.checked_at_utc!==signed.signature_checked_at_utc)throw Error("invalid first redeem attempt history");
      for(const key of ['template','signature_hex','spend_request_json','local_author_pubkey','fee_sat','vsize','max_vsize','first_max_vsize'])if(!sameEvent(signed[key],original[key]))throw Error("first redeem signature or template changed");
      const frozen=this.#validateFrozen(snapshot),marker=object(object(snapshot.private_material.first_reveal_exposure).record),signatureCheck={...marker,signature_record:signed,marked_at_utc:signed.signature_checked_at_utc};
      this.#wasm.validate_browser_reveal_exposure(signed.signed_context_json as string,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(signatureCheck));
      if(risk.trade_id!==snapshot.trade_id||risk.agreement_id!==snapshot.agreement_id||risk.accept_event_id!==object(object(JSON.parse(this.#context)).accept).event_id)throw Error("first redeem risk identity changed");
      if(risk.decision!=="passes_declared_fixed_path_assumptions"||risk.funds_authorized!==false||risk.secret_exposure_authorized!==false||risk.utxo_status!=="unknown"||risk.mempool_status!=="unknown"||risk.fee_assumption!=="declared-budget-only")throw Error("first redeem historical risk authority changed");
      fields(attempt.outpoints,["first","second"]);
      const riskRequest=fields(JSON.parse(signed.risk_request_json as string),["first_notice","second_notice","policy","utc_lower","utc_upper"]),riskPolicy=fields(risk.policy,["first","second","latest_reveal","max_clock_uncertainty","max_first_amount","max_second_amount","first_fee_budget","second_fee_budget"]);
      if(!sameEvent(riskPolicy,riskRequest.policy)||risk.utc_lower!==riskRequest.utc_lower||risk.utc_upper!==riskRequest.utc_upper||risk.checked_at_utc!==risk.utc_upper)throw Error("first redeem risk request changed");
      for(const name of legs)fields(riskPolicy[name],["min_confirmations","min_chainwork_delta","mtp_advance","mtp_lag","confirmation_budget","observation_budget","reorg_margin","fee_bump_margin","max_age","require_mempool","require_replacement"]);
      const context=object(JSON.parse(signed.signed_context_json as string)),base=object(JSON.parse(this.#context));for(const key of ['order','take','accept','asset_limits'])if(!sameEvent(context[key],base[key]))throw Error("first redeem agreement changed");
      for(const name of legs){
        const leg=fields(risk[name],["chain_profile","tip_hash","tip_height","tip_chainwork","mtp","observed_at_utc","funding_txid","funding_vout","funding_block","funding_height","amount_sat","script_pubkey","confirmations","chainwork_delta","refund_locktime","declared_fee_budget","notice_event_id"]),originalLeg=object(object(original.risk)[name]);
        for(const key of ['chain_profile','funding_txid','funding_vout','amount_sat','script_pubkey'])if(leg[key]!==originalLeg[key])throw Error("first redeem funding binding changed");
        this.#validateRevealOutpoint(object(attempt.outpoints)[name],leg,policy,name);
      }
      for(const hint of [prep.initial_node_hint,prep.final_node_hint]){
        const fee=object(hint) as unknown as RevealFeeHint,second=object(risk.second),summary=this.#revealFee(fee,policy.second_fee as FundingFeePolicy,signed.max_vsize as string,signed.fee_sat as string,policy.second_node_version===null);
        if(fee.tip_hash!==second.tip_hash||fee.tip_height!==second.tip_height||fee.tip_mtp!==second.mtp||fee.tip_chainwork!==second.tip_chainwork||hint===prep.final_node_hint&&!sameEvent(summary,{effective_sat_per_kvb:prep.effective_sat_per_kvb,required_fee_sat:prep.required_fee_sat}))throw Error("first redeem fee history changed");
      }
      const first=object(risk.first),fee=object(attempt.first_fee_hint) as unknown as RevealFeeHint;
      if(fee.tip_hash!==first.tip_hash||fee.tip_height!==first.tip_height||fee.tip_mtp!==first.mtp||fee.tip_chainwork!==first.tip_chainwork)throw Error("first redeem first fee binding changed");
      this.#revealFee(fee,policy.first_fee as FundingFeePolicy,signed.first_max_vsize as string,first.declared_fee_budget as string,policy.first_node_version===null);
    }
    const deliveries=snapshot.runtime.first_redeem_deliveries??[];
    if(!Array.isArray(deliveries)||deliveries.length>keys.length)throw Error("invalid first redeem deliveries");
    for(const [i,value] of deliveries.entries()){
      const delivery=fields(value,["index","observed_at_utc","result"]),result=object(delivery.result),attempt=object(snapshot.private_material["first_redeem_attempt_"+(i+1)]);
      if(delivery.index!==String(i+1)||uint(delivery.observed_at_utc)<uint(attempt.attempted_at_utc)||result.txid!==record.txid||!["accepted","rejected","unknown"].includes(result.state as string)||Object.keys(result).sort().join(",")!==(result.state==="rejected"?"code,state,txid":"state,txid")||result.state==="rejected"&&(typeof result.code!=="number"||!Number.isSafeInteger(result.code)))throw Error("first redeem delivery lineage changed");
    }
    return keys.length;
  }

  async dispatchFirstRedeem(riskJson:string,policy:FirstRedeemPolicy,approve:FirstRedeemBroadcastApproval):Promise<FundingBroadcastOutcome>{
    if(typeof approve!=="function")throw Error("explicit first redeem broadcast approval required");
    const requested=structuredClone(policy);
    fields(requested,["first_fee","second_fee","first_node_version","second_node_version","require_full_rbf"]);
    const localPolicy=freezeRecord(this.#checkedRevealPolicy({...requested,first_node_version:null,second_node_version:null}));
    let result:FundingBroadcastOutcome|undefined;
    await this.#mutation(async()=>{
      const current=await this.#current(),attempts=this.#validateFirstRedeemAttempts(current.snapshot),frozen=this.#validateFrozen(current.snapshot);
      if(attempts>0)throw Error("Electrum redemption already attempted; observe the original transaction");
      if(this.#watch.paused||current.snapshot.state.recovery_only||current.snapshot.state.settled||current.snapshot.state.role!=="Initiator"||!current.snapshot.state.funding_released||!current.snapshot.state.watch_installed||!current.snapshot.state.ready_sent||!current.snapshot.state.peer_ready||fundingWatchRiskUnresolved(current.snapshot)||current.snapshot.private_material.queued_refund!==undefined||attempts>=64||((current.snapshot.runtime.first_redeem_deliveries??[]) as unknown[]).length!==attempts)throw Error("first redeem requires current authority or recovery");
      const queue=object(current.snapshot.private_material.queued_first_redeem),record=object(queue.record) as unknown as FirstRedeemRecord,marked=object(object(current.snapshot.private_material.first_reveal_exposure).record),original=object(marked.signature_record),request=object(JSON.parse(riskJson)),heights={} as Record<LegName,string>;this.#bindPeerFundingNotice(current.snapshot,request.second_notice);
      for(const name of legs){const watch=this.#watch.legs[name],notice=object(object(request[`${name}_notice`]).payload),found=watch.known_outputs.filter(o=>o.txid===notice.txid&&o.vout===notice.vout);if(watch.error||watch.reorg_seen||!watch.last||found.length!==1||watch.known_spends.some(s=>s.outpoint_txid===notice.txid&&s.outpoint_vout===notice.vout))throw Error("first redeem watch not current");heights[name]=found[0].creation_height;}
      if(frozen.txid!==object(object(request.first_notice).payload).txid||!sameEvent(object(object(request.first_notice).payload).ready_events,[JSON.parse(current.snapshot.runtime.local_ready_json as string),JSON.parse(current.snapshot.runtime.peer_ready_json as string)]))throw Error("first redeem READY or frozen funding changed");
      const [first,second]=await this.#fundingSnapshots(this.#now()),snapshots={first,second};
      const context=object(JSON.parse(this.#context));context.now_utc=this.#now();const contextJson=JSON.stringify(context),reader=this.#readers.first;
      const reviewed=<T>(consume:(review:RevealReview,preparation:CheckedRevealPreparation,checkCurrent:()=>Promise<void>,signal:AbortSignal)=>T|Promise<T>,signal=this.#signal)=>reader.withCheckedSwapReveal(snapshots.first,this.#readers.second,snapshots.second,contextJson,this.#actor,riskJson,original.spend_request_json as string,heights,localPolicy.second_fee,(plan)=>{
        if(!sameEvent(plan.template,original.template)||plan.max_vsize!==original.max_vsize||plan.first_max_vsize!==original.first_max_vsize)throw Error("first redeem candidate changed");return original.signature_hex as string;
      },consume,signal);
      const preview=await reviewed(async(_review,preparation,checkCurrent)=>{await this.#revealOutpoints(preparation.signature,localPolicy,snapshots);await checkCurrent();return preparation;});
      const id="redeem:"+record.txid,index=String(attempts+1);let prepared=false,revision=current.revision;
      const checkLocal=()=>{this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("first redeem callback writer required");};
      const verifyWriter=async()=>{checkLocal();const latest=await this.#current();if(latest.revision!==revision||this.#validateFirstRedeemAttempts(latest.snapshot)!==attempts+1||!sameEvent(latest.snapshot.private_material["first_redeem_attempt_"+index],current.snapshot.private_material["first_redeem_attempt_"+index]))throw Error("first redeem writer or attempt changed");};
      try{
        result=await this.#readers.second.dispatchPrivateRedeem(snapshots.second,preview.signature.risk,record,localPolicy.second_fee,localPolicy.second_node_version,localPolicy.require_full_rbf,async signal=>{
          await reviewed(async(_review,preparation,checkCurrent,scopeSignal)=>{
            if(!sameEvent(preparation.signature.template,preview.signature.template)||!sameEvent(preparation.signature.risk,preview.signature.risk))throw Error("first redeem preview changed");
            const outpoints=await this.#revealOutpoints(preparation.signature,localPolicy,snapshots);await checkCurrent();
            let stop!:()=>void;const cancelled=new Promise<never>((_resolve,reject)=>{stop=()=>reject(Error("first redeem approval cancelled or expired"));scopeSignal.addEventListener('abort',stop,{once:true});if(scopeSignal.aborted)stop();});
            let accepted;try{accepted=await Promise.race([Promise.resolve().then(()=>approve(freezeRecord({operation:"BROADCAST_REDEEM",action_id:id,trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,writer_epoch:this.#writer.epoch,revision:current.revision,preparation,policy:localPolicy,outpoints}))),cancelled]);}finally{scopeSignal.removeEventListener('abort',stop);}
            if(accepted!==true)throw Error("first redeem broadcast approval declined");
            await checkCurrent();checkLocal();if((await this.#current()).revision!==current.revision)throw Error("first redeem approval revision changed");
            const final=await this.#revealOutpoints(preparation.signature,localPolicy,snapshots);await checkCurrent();if(!sameEvent(final,outpoints))throw Error("first redeem outpoints changed after consent");
            const firstFee=await reader.getFundingSigningFeeHint(snapshots.first,localPolicy.first_fee.target_blocks,scopeSignal);await checkCurrent();this.#revealFee(firstFee,localPolicy.first_fee,preparation.signature.first_max_vsize,preparation.signature.risk.first.declared_fee_budget,true);
            current.snapshot.private_material["first_redeem_attempt_"+index]=JSON.parse(JSON.stringify({format:"purity-browser-first-redeem-attempt-v1",index,action_id:id,writer_epoch:this.#writer.epoch,base_revision:current.revision,attempted_at_utc:this.#now(),preparation,policy:localPolicy,outpoints:final,first_fee_hint:firstFee}));
            this.#validateFirstRedeemAttempts(current.snapshot);await checkCurrent();checkLocal();prepared=true;revision=await this.#writer.commit(current.revision,current.snapshot);await verifyWriter();
          },signal);
          await verifyWriter();
        },async()=>{
          await verifyWriter();
          await this.#revealOutpoints(preview.signature,localPolicy,snapshots);await verifyWriter();
        },checkLocal,this.#signal);
        checkLocal();const latest=await this.#current();if(latest.revision!==revision)throw Error("first redeem writer changed after delivery");
        const deliveries=latest.snapshot.runtime.first_redeem_deliveries??[];if(!Array.isArray(deliveries)||deliveries.length!==attempts)throw Error("first redeem response prefix changed");
        deliveries.push(JSON.parse(JSON.stringify({index,observed_at_utc:this.#now(),result})));latest.snapshot.runtime.first_redeem_deliveries=deliveries;this.#validateFirstRedeemAttempts(latest.snapshot);await this.#writer.commit(latest.revision,latest.snapshot);this.#check();
      }catch(error){if(prepared)this.#failed=true;throw error;}
    });
    if(!result)throw Error("first redeem delivery missing");return result;
  }

  async queueFirstRedeem(riskJson:string,spendJson:string,policy:FirstRedeemPolicy,signer:(plan:RevealPlan,assessment:RevealFeeAssessment)=>string|Promise<string>,approve:FirstRedeemApproval):Promise<string>{
    if(typeof signer!=="function"||typeof approve!=="function")throw Error("explicit secret-free signer and first-reveal approval required");
    const requested=structuredClone(policy);
    fields(requested,["first_fee","second_fee","first_node_version","second_node_version","require_full_rbf"]);
    const localPolicy=freezeRecord(this.#checkedRevealPolicy({...requested,first_node_version:null,second_node_version:null}));
    let actionId='';
    await this.#mutation(async()=>{
      const current=await this.#current(),frozen=this.#validateFrozen(current.snapshot);
      if(this.#watch.paused||current.snapshot.state.recovery_only||current.snapshot.state.settled||current.snapshot.state.role!=="Initiator"||!current.snapshot.state.funding_released||current.snapshot.state.secret_exposure_possible||!current.snapshot.state.ready_sent||!current.snapshot.state.peer_ready||!current.snapshot.state.watch_installed||fundingWatchRiskUnresolved(current.snapshot)||current.snapshot.private_material.queued_refund!==undefined)throw Error("first-reveal runtime not active");
      const privateSecret=fields(current.snapshot.private_material.local_secret,["secret_hash","secret_hex"]);
      if(privateSecret.secret_hash!==object(this.#agreement.terms).secret_hash||typeof privateSecret.secret_hex!=="string"||!/^[0-9a-f]{64}$/.test(privateSecret.secret_hex))throw Error("first-reveal private secret missing");
      const secretBytes=Uint8Array.from(privateSecret.secret_hex.match(/../g)!,b=>parseInt(b,16));
      try{const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',secretBytes));if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==privateSecret.secret_hash)throw Error("first-reveal private preimage mismatch");}finally{secretBytes.fill(0);}
      this.#check();this.#writer.check();
      const heights={} as Record<LegName,string>,request=object(JSON.parse(riskJson));this.#bindPeerFundingNotice(current.snapshot,request.second_notice);
      for(const name of legs){const watch=this.#watch.legs[name],notice=object(object(request[`${name}_notice`]).payload),found=watch.known_outputs.filter(o=>o.txid===notice.txid&&o.vout===notice.vout);
        if(!watch.last||watch.error||watch.reorg_seen||!watch.birthday_block_hash||found.length!==1||watch.known_spends.some(s=>s.outpoint_txid===notice.txid&&s.outpoint_vout===notice.vout))throw Error("first-reveal watch not current");heights[name]=found[0].creation_height;}
      const ready=[JSON.parse(current.snapshot.runtime.local_ready_json as string),JSON.parse(current.snapshot.runtime.peer_ready_json as string)];
      if(frozen.txid!==object(object(request.first_notice).payload).txid||!sameEvent(object(object(request.first_notice).payload).ready_events,ready))throw Error("first-reveal frozen funding or READY changed");
      const [first,second]=await this.#fundingSnapshots(this.#now()),snapshots={first,second};
      const context=object(JSON.parse(this.#context));context.now_utc=this.#now();const contextJson=JSON.stringify(context);
      let initial:Record<LegName,RevealOutpointHint>|undefined,firstFee:RevealFeeHint|undefined,prepared=false;
      try{await this.#readers.first.withCheckedSwapReveal(snapshots.first,this.#readers.second,snapshots.second,contextJson,this.#actor,riskJson,spendJson,heights,localPolicy.second_fee,
        async(plan,assessment,checkCurrent)=>{
          await checkCurrent();initial=await this.#revealOutpoints(plan,localPolicy,snapshots);await checkCurrent();
          firstFee=await this.#readers.first.getFundingSigningFeeHint(snapshots.first,localPolicy.first_fee.target_blocks,this.#signal);await checkCurrent();this.#revealFee(firstFee,localPolicy.first_fee,plan.first_max_vsize,plan.risk.first.declared_fee_budget,true);
          if((await this.#current()).revision!==current.revision)throw Error("first-reveal writer changed before signing");
          await checkCurrent();this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("first-reveal writer not current");
          return signer(plan,assessment);
        },async(review,assessment,checkCurrent,scopeSignal)=>{
          if(!initial||!firstFee)throw Error("first-reveal current evidence missing");
          const plan=assessment.signature,after=await this.#revealOutpoints(plan,localPolicy,snapshots);await checkCurrent();if(!sameEvent(initial,after))throw Error("first-reveal mempool changed during signing");
          if((await this.#current()).revision!==current.revision)throw Error("first-reveal writer changed before approval");
          await checkCurrent();this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("first-reveal approval writer not current");
          let stop!:()=>void;
          const cancelled=new Promise<never>((_resolve,reject)=>{stop=()=>reject(Error("first-reveal approval cancelled or expired"));scopeSignal.addEventListener('abort',stop,{once:true});if(scopeSignal.aborted)stop();});
          let accepted;
          try{accepted=await Promise.race([Promise.resolve().then(()=>approve(freezeRecord({operation:"REVEAL_SECRET",trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,writer_epoch:this.#writer.epoch,revision:current.revision,preparation:assessment,policy:localPolicy,initial_outpoints:initial!,final_outpoints:after,first_fee_hint:firstFee!}))),cancelled]);}finally{scopeSignal.removeEventListener('abort',stop);}
          if(accepted!==true)throw Error("first-reveal approval declined");
          const approvedAt=this.#now();
          await checkCurrent();this.#check();this.#writer.check();if(!this.active||!this.#inCallback||(await this.#current()).revision!==current.revision)throw Error("first-reveal approval writer changed");
          const final=await this.#revealOutpoints(plan,localPolicy,snapshots);await checkCurrent();if(!sameEvent(initial,final))throw Error("first-reveal mempool changed after approval");
          firstFee=await this.#readers.first.getFundingSigningFeeHint(snapshots.first,localPolicy.first_fee.target_blocks,this.#signal);await checkCurrent();this.#revealFee(firstFee,localPolicy.first_fee,plan.first_max_vsize,plan.risk.first.declared_fee_budget,true);
          const secondFee=await this.#readers.second.getFundingSigningFeeHint(snapshots.second,localPolicy.second_fee.target_blocks,this.#signal);await checkCurrent();this.#revealFee(secondFee,localPolicy.second_fee,plan.max_vsize,plan.fee_sat,true);
          this.#check();this.#writer.check();if((await this.#current()).revision!==current.revision)throw Error("first-reveal writer changed before exposure");
          const markedAt=this.#now(),record=JSON.parse(this.#control.mark_reveal_exposure(review,frozen.request_json as string,frozen.frozen_at_utc as string,plan.signature_hex,markedAt)),checkpoint=JSON.parse(this.#control.snapshot());
          prepared=true;
          current.snapshot.state=checkpoint.state;current.snapshot.runtime.control=checkpoint;
          current.snapshot.private_material.first_reveal_exposure=JSON.parse(JSON.stringify({format:"purity-browser-first-reveal-exposure-journal-v1",context_json:contextJson,record,writer_epoch:this.#writer.epoch,base_revision:current.revision,policy:localPolicy,preparation:assessment,first_fee_hint:firstFee,second_fee_hint:secondFee,initial_outpoints:initial,final_outpoints:final,approved_at_utc:approvedAt}));
          this.#validateFirstReveal(current.snapshot);const revision=await this.#writer.commit(current.revision,current.snapshot);
          this.#check();this.#writer.check();await checkCurrent();const saved=await this.#current();if(saved.revision!==revision||!sameEvent(saved.snapshot.private_material.first_reveal_exposure,current.snapshot.private_material.first_reveal_exposure))throw Error("durable exposure changed before assembly");
          this.#validateFirstReveal(saved.snapshot);
          const assemblyOutpoints=await this.#revealOutpoints(plan,localPolicy,snapshots);await checkCurrent();
          if(!sameEvent(initial,assemblyOutpoints))throw Error("first-reveal mempool changed before assembly");
          this.#check();this.#writer.check();if((await this.#current()).revision!==saved.revision)throw Error("first-reveal writer changed before assembly");
          const redeem=JSON.parse(review.assemble_exposed(plan.signature_hex,privateSecret.secret_hex as string,JSON.stringify(record),this.#now()));actionId='redeem:'+redeem.txid;
          saved.snapshot.private_material.queued_first_redeem=JSON.parse(JSON.stringify({format:"purity-browser-first-redeem-queue-v1",writer_epoch:this.#writer.epoch,queued_at_utc:this.#now(),record:redeem}));
          saved.snapshot.outbox.push({action_id:actionId,kind:'BROADCAST_REDEEM',payload:{type:'BROADCAST_REDEEM',txid:redeem.txid,raw_hex:redeem.signed_tx_hex},acknowledged:false});
          this.#validateFirstReveal(saved.snapshot);await checkCurrent();this.#writer.check();await this.#writer.commit(saved.revision,saved.snapshot);this.#check();
        },this.#signal);
      }catch(error){if(prepared)this.#failed=true;throw error;}
    });
    return actionId;
  }

  #validateRefundQueue(snapshot:BrowserSwapSnapshot):{record:RefundRecord;action:BrowserSwapSnapshot["outbox"][number];attempts:number}{
    const frozen=this.#validateFrozen(snapshot),queue=fields(snapshot.private_material.queued_refund,["format","writer_epoch","queued_at_utc","record"]),record=object(queue.record);
    const observation=this.#validateFundingObservation(snapshot,record.funding_observation);
    const validated=JSON.parse(this.#wasm.validate_browser_refund_record(this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(record)));
    if(queue.format!=="purity-browser-refund-queue-v1"||uint(queue.writer_epoch)===0n||!sameEvent(validated,record)||uint(queue.queued_at_utc)<uint(record.prepared_at_utc)||uint(queue.queued_at_utc)>uint(observation.expires_at_utc))throw Error("invalid refund queue");
    const id="refund:"+record.txid,actions=snapshot.outbox.filter(a=>a.kind==="BROADCAST_REFUND"&&(snapshot.private_material.managed_refunds===undefined||a.action_id===id));
    if(actions.length!==1||!sameEvent(actions[0],{action_id:id,kind:"BROADCAST_REFUND",payload:{type:"BROADCAST_REFUND",txid:record.txid,raw_hex:record.signed_tx_hex},acknowledged:false}))throw Error("refund action mismatch");
    const confirmations=Object.entries(snapshot.private_material).filter(([key])=>key.startsWith("funding_confirmation_"))
      .map(([,entry])=>object(object(object(entry).observation).funding));
    const matchesConfirmation=(value:FundingObservation)=>confirmations.some(funding=>
      funding.creation_block_hash===value.funding?.creation_block_hash&&
      (funding.confirmed_wtxid===undefined||value.funding?.confirmed_wtxid===undefined||funding.confirmed_wtxid===value.funding.confirmed_wtxid));
    if(!matchesConfirmation(observation))throw Error("refund funding history missing or changed");
    const keys=Object.keys(snapshot.private_material).filter(k=>k.startsWith("refund_attempt_"));if(keys.length>64)throw Error("refund attempt quota exceeded");
    for(let i=1;i<=keys.length;i++){
      const attempt=fields(snapshot.private_material["refund_attempt_"+i],["format","index","action_id","writer_epoch","attempted_at_utc","assessment"]),assessment=fields(attempt.assessment,["record","node_hint","fee_policy","effective_sat_per_kvb","required_fee_sat","checked_at_utc","expires_at_utc","funds_authorized","broadcast_authorized"]),fresh=object(assessment.record);
      if(!matchesConfirmation(this.#validateFundingObservation(snapshot,fresh.funding_observation)))throw Error("refund attempt funding history missing or changed");
      const valid=JSON.parse(this.#wasm.validate_browser_refund_record(this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,JSON.stringify(fresh)));
      const obs=object(fresh.funding_observation);
      if(!sameEvent(valid,fresh)||fresh.request_json!==record.request_json||fresh.signed_tx_hex!==record.signed_tx_hex||uint(fresh.prepared_at_utc)<uint(queue.queued_at_utc))throw Error("invalid historical refund assessment");
      validateRefundFeeAssessment(assessment);
      const checked=uint(assessment.checked_at_utc),attempted=uint(attempt.attempted_at_utc);
      if(attempt.format!=="purity-browser-refund-attempt-v1"||attempt.index!==String(i)||attempt.action_id!==id||uint(attempt.writer_epoch)===0n||attempted<checked||attempted>uint(assessment.expires_at_utc)||assessment.expires_at_utc!==obs.expires_at_utc)throw Error("refund attempt lineage mismatch");
    }
    const deliveries=snapshot.runtime.refund_deliveries??[];
    if(!Array.isArray(deliveries)||deliveries.length>keys.length)throw Error("invalid refund deliveries");
    for(const [i,value] of deliveries.entries()){
      const delivery=fields(value,["index","observed_at_utc","result"]),result=object(delivery.result),attempt=object(snapshot.private_material["refund_attempt_"+(i+1)]);
      if(delivery.index!==String(i+1)||uint(delivery.observed_at_utc)<uint(attempt.attempted_at_utc)||result.txid!==record.txid||!["accepted","rejected","unknown"].includes(result.state as string)||Object.keys(result).sort().join(",")!==(result.state==="rejected"?"code,state,txid":"state,txid")||result.state==="rejected"&&(typeof result.code!=="number"||!Number.isSafeInteger(result.code)))throw Error("refund delivery lineage mismatch");
    }
    return {record:record as unknown as RefundRecord,action:actions[0],attempts:keys.length};
  }

  async queueRefund(requestJson:string,approve:RefundApproval):Promise<string>{
    if(typeof requestJson!=="string"||new TextEncoder().encode(requestJson).length>32768||typeof approve!=="function")throw Error("explicit refund request and approval required");
    let id="";
    await this.#mutation(async()=>{
      const current=await this.#current(),frozen=this.#validateFrozen(current.snapshot);
      const managed=latestManagedRefund(current.snapshot,this.#wasm as unknown as EmergencyRefundVerifier,current.revision,this.#writer.epoch);
      if(managed?.reference.source==="emergency"){if(managed.record.request_json!==requestJson)throw Error("managed refund requires replacement staging");id=managed.reference.action_id;return;}
      if(current.snapshot.private_material.queued_refund!==undefined){const existing=this.#validateRefundQueue(current.snapshot);if(existing.record.request_json!==requestJson)throw Error("refund already queued differently");id=existing.action.action_id;return;}
      if(this.#watch.paused||current.snapshot.state.recovery_only||current.snapshot.state.settled||!current.snapshot.state.watch_installed)throw Error("refund runtime requires fresh authority");
      if(fundingWatchRiskUnresolved(current.snapshot))throw Error("refund watch not current");
      const name=frozen.leg as LegName,reader=this.#readers[name];
      const reviewed=async <T>(consume:(review:RefundReview,record:RefundRecord)=>T|Promise<T>)=>{
        const snapshot=await this.#currentWatchSnapshot(name,this.#now());
        return reader.withReviewedRefund(snapshot,this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,requestJson,consume,this.#signal);
      };
      const preview=await reviewed((_review,record)=>record);this.#check();this.#writer.check();
      if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
      if(await approve(Object.freeze({operation:"QUEUE_REFUND",action_id:"refund:"+preview.txid,trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,writer_epoch:this.#writer.epoch,revision:current.revision,record:preview}))!==true)throw Error("refund approval declined");
      this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
      const latest=await this.#current();if(latest.revision!==current.revision){this.#failed=true;throw Error("refund approval revision changed");}
      let prepared=false;
      try{await reviewed(async(review,record)=>{
        this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
        if(record.txid!==preview.txid||record.wtxid!==preview.wtxid||record.signed_tx_hex!==preview.signed_tx_hex||uint(record.prepared_at_utc)<uint(preview.prepared_at_utc))throw Error("refund approved candidate changed");
        const action=JSON.parse(this.#control.refund_action(review,frozen.request_json as string,frozen.frozen_at_utc as string,this.#now()));id=action.action_id;
        current.snapshot.outbox.push(action);current.snapshot.private_material.queued_refund=JSON.parse(JSON.stringify({format:"purity-browser-refund-queue-v1",writer_epoch:this.#writer.epoch,queued_at_utc:this.#now(),record}));
        this.#validateRefundQueue(current.snapshot);prepared=true;await this.#writer.commit(current.revision,current.snapshot);this.#check();
      });}catch(error){if(prepared)this.#failed=true;throw error;}
    });
    return id;
  }

  async #checkedRefund<T>(snapshot:BrowserSwapSnapshot,policy:FundingFeePolicy,consume:(review:RefundReview,assessment:CheckedRefundAssessment,send:FundingSender)=>T|Promise<T>):Promise<T>{
    if(this.#watch.paused||snapshot.state.recovery_only||snapshot.state.settled||!snapshot.state.watch_installed)throw Error("refund runtime requires fresh authority");
    const frozen=this.#validateFrozen(snapshot),queue=this.#validateRefundQueue(snapshot),name=frozen.leg as LegName;
    if(fundingWatchRiskUnresolved(snapshot))throw Error("refund watch not current");
    const chain=await this.#currentWatchSnapshot(name,this.#now());
    return this.#readers[name].withCheckedRefund(chain,this.#context,frozen.request_json as string,this.#actor,frozen.frozen_at_utc as string,queue.record.request_json,policy,consume,this.#signal);
  }

  async dispatchRefund(policy:FundingFeePolicy,approve:RefundBroadcastApproval):Promise<EmergencyRefundDispatchResult>{
    if(typeof approve!=="function")throw Error("explicit refund broadcast approval required");const localPolicy=structuredClone(policy);let result:EmergencyRefundDispatchResult|undefined;
    await this.#mutation(async()=>{
      const current=await this.#current(),managed=latestManagedRefund(current.snapshot,this.#wasm as unknown as EmergencyRefundVerifier,current.revision,this.#writer.epoch);
      if(managed?.reference.source==='emergency'){
        if(this.#watch.paused||current.snapshot.state.recovery_only||current.snapshot.state.settled||!current.snapshot.state.watch_installed)throw Error('refund runtime requires fresh authority');
        const frozen=this.#validateFrozen(current.snapshot),name=frozen.leg as LegName,watch=this.#watch.legs[name];
        if(watch.last?.source!=="electrum"||watch.error||watch.reorg_seen||fundingWatchRiskUnresolved(current.snapshot))throw Error('refund watch not current');
        result=await this.#writer.dispatchEmergencyRefund({backend:this.#readers[name],fee_policy:localPolicy,max_fee_sat:managed.record.fee_sat,clock:()=>this.#now(),signal:this.#signal,approve:async request=>{
          this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error('watch callback writer required');
          const latest=await this.#current();if(latest.revision!==current.revision||request.review.candidate_context!==managed.reference.candidate_context)throw Error('managed refund approval revision changed');
          return await approve(Object.freeze({operation:'BROADCAST_REFUND',action_id:managed.reference.action_id,trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,writer_epoch:this.#writer.epoch,revision:current.revision,assessment:request.review.assessment as CheckedRefundAssessment,managed_candidate_context:managed.reference.candidate_context!,admission:request.review.admission as 'replacement'|'unspent',review:request.review}));
        }});return;
      }
      const queued=this.#validateRefundQueue(current.snapshot);
      if(queued.attempts>0)throw Error("Electrum refund already attempted; observe the original transaction");
      const preview=await this.#checkedRefund(current.snapshot,localPolicy,(_review,assessment)=>assessment);this.#check();this.#writer.check();
      if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
      if(await approve(Object.freeze({operation:"BROADCAST_REFUND",action_id:queued.action.action_id,trade_id:current.snapshot.trade_id,agreement_id:current.snapshot.agreement_id,writer_epoch:this.#writer.epoch,revision:current.revision,assessment:preview}))!==true)throw Error("refund broadcast approval declined");
      this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
      if((await this.#current()).revision!==current.revision){this.#failed=true;throw Error("refund approval revision changed");}
      let prepared=false;
      try{await this.#checkedRefund(current.snapshot,localPolicy,async(review,assessment,send)=>{
        this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("watch callback writer required");
        const frozen=this.#validateFrozen(current.snapshot),native=JSON.parse(this.#control.refund_action(review,frozen.request_json as string,frozen.frozen_at_utc as string,this.#now()));
        if(!sameEvent(native,queued.action)||assessment.record.txid!==preview.record.txid||assessment.record.wtxid!==preview.record.wtxid||assessment.record.signed_tx_hex!==preview.record.signed_tx_hex||uint(assessment.checked_at_utc)<uint(preview.checked_at_utc))throw Error("refund approved action changed");
        const index=String(queued.attempts+1);current.snapshot.private_material["refund_attempt_"+index]=JSON.parse(JSON.stringify({format:"purity-browser-refund-attempt-v1",index,action_id:queued.action.action_id,writer_epoch:this.#writer.epoch,attempted_at_utc:this.#now(),assessment}));
        this.#validateRefundQueue(current.snapshot);prepared=true;const revision=await this.#writer.commit(current.revision,current.snapshot);this.#check();
        result=await send(async()=>{const latest=await this.#current(),verified=this.#validateRefundQueue(latest.snapshot);if(latest.revision!==revision||verified.attempts!==queued.attempts+1||!sameEvent(verified.action,native))throw Error("refund writer or outbox changed before send");},()=>{this.#check();this.#writer.check();if(!this.active||!this.#inCallback)throw Error("watch callback writer required");this.#control.refund_action(review,frozen.request_json as string,frozen.frozen_at_utc as string,this.#now());});
        this.#check();const latest=await this.#current();if(latest.revision!==revision)throw Error("refund writer changed after delivery");
        const deliveries=latest.snapshot.runtime.refund_deliveries??[];if(!Array.isArray(deliveries)||deliveries.length!==queued.attempts)throw Error("refund delivery prefix changed");
        deliveries.push(JSON.parse(JSON.stringify({index,observed_at_utc:this.#now(),result})));latest.snapshot.runtime.refund_deliveries=deliveries;
        this.#validateRefundQueue(latest.snapshot);await this.#writer.commit(latest.revision,latest.snapshot);this.#check();
      });}catch(error){if(prepared)this.#failed=true;throw error;}
    });
    if(!result)throw Error("refund delivery absent");return result;
  }
}
