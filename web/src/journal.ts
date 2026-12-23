import {recoveryRecordDigest,recoveryTextDigest,type RecoveryReferences} from './wallet-workspace-records.js';
import {preparePeerPublicReceipt,validatePeerPublicReceiptHistory,type PeerPublicReceiptOptions,type PeerPublicReceiptVerifier} from './peer-public-receipt.js';
import {reviewSavedPublicReceiptPair,type PublicReceiptPairOptions} from './public-receipt-pair.js';
import {preparePublicReceiptSendSession,type PublicReceiptTransportVerifier,type PublicReceiptDispatchOptions,type PublicReceiptAttemptOptions,type PublicReceiptOutcomeOptions} from './public-receipt-transport.js';
import {preparePublicReceiptPublicationSession,validatePublicReceiptPublicationHistory,type PublicReceiptPublicationOptions,type PublicReceiptPublicationVerifier} from './public-receipt-publication.js';
import {preparePublicReceiptSignatureSession,validatePublicReceiptSignatureHistory,type PublicReceiptSignatureOptions,type PublicReceiptSignatureVerifier} from './public-receipt-signature.js';
import {prepareReceiptTransport,type ReceiptTransportVerifier,type ReceiptAttemptOptions,type ReceiptDeliveryOptions} from './receipt-transport.js';
import {prepareLocalReceiptProposalSession,validateLocalReceiptHistory,type LocalReceiptOptions,type LocalReceiptVerifier} from './local-receipt-proposal.js';
import {preparePeerReceiptProposal,validatePeerReceiptHistory,type PeerReceiptOptions,type PeerReceiptVerifier} from './peer-receipt-proposal.js';
import {canonicalJson} from './canonical.js';
import {prepareBrowserUnreleasedInventoryApprovalSession,type UnreleasedInventoryApprovalOptions,type UnreleasedInventoryVerifier} from './unreleased-inventory.js';
import {prepareBrowserCancellationInventoryApprovalSession,type CancelledInventoryCommitOptions} from './cancelled-inventory.js';
import {preparePreReadyPeerAbort,validatePreReadyPeerAbortHistory,type PreReadyPeerAbortOptions,type PreReadyPeerAbortVerifier} from './pre-ready-peer-abort.js';
import {prepareTerminalControl,prepareTerminalAttempt,prepareTerminalDelivery,terminalAction,validateTerminalControlHistory,type TerminalAttemptOptions,type TerminalDeliveryOptions,type TerminalStageOptions,type TerminalVerifier} from './terminal-controls.js';
import {BrowserMakerOrderJournal,BrowserOrderInventoryScope,BrowserOrderRecoveryImportScope,BrowserOrderRecoveryGroupScope} from './order-journal.js';
import {prepareBrowserInventoryApprovalSession,type InventoryApprovalOptions,type InventoryApprovalVerifier} from './inventory-approval.js';
import {validateInventoryCheckpoint} from './inventory-checkpoint.js';
import {BROWSER_JOURNAL_DB,openBrowserJournalDatabase} from './browser-storage.js';
export {BROWSER_JOURNAL_DB} from './browser-storage.js';
import {preparePeerAbortAck,validatePeerAbortAckHistory,type PeerAbortAckOptions,type PeerAbortAckVerifier} from './peer-abort-ack.js';
import {prepareBrowserWatchResumeAuthorization,projectWatchResume,validateWatchResumeReference,type BrowserWatchResumeResult} from './watch-resume-authorization.js';
import type {WatchResumeApprovalOptions} from './watch-resume-approval.js';
import {validateWatchPauseCauses,validateWatchPauseTransition} from './watch-pauses.js';
import {projectManagedRefunds,validateManagedRefundProjection} from './managed-refunds.js';
import {prepareBrowserRecoveryAuthorization,validateRecoveryAuthorizationHistory,type RecoveryAuthorizationVerifier,type BrowserRecoveryAuthorizationResult} from './recovery-authorization.js';
import type {RecoveryApprovalOptions,BrowserRecoveryApprovalEvidence} from './recovery-approval.js';
import {prepareParticipantRedeem,dispatchParticipantRedeem,validateParticipantRedeemHistory,type ParticipantRedeemCandidate,type ParticipantRedeemOptions,type ParticipantRedeemDispatchOptions} from './participant-redeem.js';
import {prepareInitiatorRedeem,dispatchInitiatorRedeem,validateInitiatorRedeemHistory,type InitiatorRedeemCandidate,type InitiatorRedeemOptions,type InitiatorRedeemDispatchOptions} from './initiator-redeem.js';
import {prepareFundingFee,dispatchFundingFee,validateFundingFeeHistory,type FundingFeeVerifier,type FundingFeeCandidate,type FundingFeeOptions,type FundingFeeDispatchOptions} from './funding-fees.js';
import type {FundingBroadcastOutcome} from './chain-backend.js';
import {prepareEmergencyRefund, dispatchEmergencyRefund, validateEmergencyRefundHistory, type RefundReplacementOptions, type EmergencyRefundVerifier, type EmergencyRefundOptions, type EmergencyRefundCandidate, type EmergencyRefundDispatchOptions, type EmergencyRefundDispatchResult} from "./emergency-refund.js";
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
export type BrowserTradeState = {
  role: "Initiator" | "Participant";
  ready_sent: boolean;
  peer_ready: boolean;
  watch_installed: boolean;
  funding_released: boolean;
  secret_exposure_possible: boolean;
  settled: boolean;
  recovery_only: boolean;
};
export type BrowserAction = {
  action_id: string;
  kind: string;
  payload: JsonObject;
  acknowledged: boolean;
};
export type BrowserSwapSnapshot = {
  trade_id: string;
  agreement_id: string;
  state: BrowserTradeState;
  private_material: JsonObject;
  runtime: JsonObject;
  outbox: BrowserAction[];
};
export type BrowserWriter = {
  readonly epoch: string;
  check(): void;
  read(): Promise<{ revision: string; snapshot: BrowserSwapSnapshot }>;
  commit(expectedRevision: string, next: BrowserSwapSnapshot): Promise<string>;
  stageTerminalControl(options:TerminalStageOptions):Promise<string>;
  checkTerminalControlPermission(id:string,now:string):Promise<void>;
  stageTerminalAttempt(options:TerminalAttemptOptions):Promise<void>;
  stageTerminalDelivery(options:TerminalDeliveryOptions):Promise<void>;
  acceptPreReadyPeerAbort(options:PreReadyPeerAbortOptions):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>;
  checkReceiptSendPermission(id:string,now:string):Promise<string>;
  stageReceiptSendAttempt(options:ReceiptAttemptOptions):Promise<void>;
  stageReceiptSendDelivery(options:ReceiptDeliveryOptions):Promise<void>;
  reviewPublicReceiptDispatch(options:PublicReceiptDispatchOptions):Promise<Record<string,unknown>>;
  stagePublicReceiptSendAttempt(options:PublicReceiptAttemptOptions):Promise<Record<string,unknown>>;
  stagePublicReceiptSendOutcome(options:PublicReceiptOutcomeOptions):Promise<void>;
  stagePublicReceiptPublication(options:PublicReceiptPublicationOptions):Promise<{event_id:string;reused:boolean}|null>;
  stagePublicReceiptSignature(options:PublicReceiptSignatureOptions):Promise<{event_id:string;reused:boolean}|null>;
  stageLocalReceiptProposal(options:LocalReceiptOptions):Promise<{action_id:string;reused:boolean}|null>;
  acceptPeerPublicReceipt(options:PeerPublicReceiptOptions):Promise<{event_id:string;changed:boolean}>;
  reviewSavedPublicReceiptPair(options:PublicReceiptPairOptions):Promise<Readonly<Record<string,unknown>>>;
  acceptPeerReceiptProposal(options:PeerReceiptOptions):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>;
  acceptPeerAbortAck(options:PeerAbortAckOptions):Promise<{inner_event_id:string;outer_event_id:string;changed:boolean}>;
  authorizeWatchResume(options:WatchResumeApprovalOptions):Promise<BrowserWatchResumeResult|null>;
  authorizeRecovery(options:RecoveryApprovalOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>):Promise<BrowserRecoveryAuthorizationResult|null>;
  stageFundingFee(options:FundingFeeOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>):Promise<FundingFeeCandidate>;
  dispatchFundingFee(options:FundingFeeDispatchOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>):Promise<FundingBroadcastOutcome>;
  stageParticipantRedeem(options:ParticipantRedeemOptions):Promise<ParticipantRedeemCandidate>;
  dispatchParticipantRedeem(options:ParticipantRedeemDispatchOptions):Promise<FundingBroadcastOutcome>;
  stageInitiatorRedeem(options:InitiatorRedeemOptions):Promise<InitiatorRedeemCandidate>;
  dispatchInitiatorRedeem(options:InitiatorRedeemDispatchOptions):Promise<FundingBroadcastOutcome>;
  stageEmergencyRefund(options:EmergencyRefundOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>):Promise<EmergencyRefundCandidate>;
  stageRefundReplacement(options:RefundReplacementOptions):Promise<EmergencyRefundCandidate>;
  dispatchEmergencyRefund(options:EmergencyRefundDispatchOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>):Promise<EmergencyRefundDispatchResult>;
  commitInventoryResolution(scope:BrowserOrderInventoryScope,options:InventoryApprovalOptions|UnreleasedInventoryApprovalOptions|CancelledInventoryCommitOptions):Promise<BrowserInventoryCommitResult|null>;
};
export type BrowserInventoryCommitResult=Readonly<{format:'purity-browser-inventory-commit-v1';context:string;trade_id:string;order_revision:string;swap_revision:string;duplicate:boolean;
 inventory_release_authorized:boolean;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;receipt_authorized:false}>;
type Sealed = {
  format: "purity-browser-journal-v1" | "purity-browser-journal-v2";
  epoch: string;
  revision: string;
  iv: string;
  ciphertext: string;
};
const encoder = new TextEncoder();
const MAX_BYTES = 1048576;
const MAX_COUNTER = 1048575n;
const protectedFields = ["recovery_registrations","peer_public_receipts","public_receipt_send_attempts","public_receipt_send_outcomes","public_receipt_publications","local_public_receipts","receipt_send_attempts","receipt_send_deliveries","local_receipt_proposals","peer_receipt_proposals","pre_ready_peer_abort", "inventory_resolution", "private_peer_abort_ack", "terminal_controls", "terminal_attempts", "terminal_deliveries", "managed_refunds", "recovery_authorizations", "recovery_origin", "funding_fee_candidates", "funding_fee_termination", "funding_fee_attempts", "funding_fee_deliveries", "emergency_refunds", "emergency_refund_attempts", "emergency_refund_deliveries", "participant_redeems", "participant_redeem_attempts", "participant_redeem_deliveries", "initiator_redeems", "initiator_redeem_attempts", "initiator_redeem_deliveries"];
const stateFields = ["role", "ready_sent", "peer_ready", "watch_installed", "funding_released", "secret_exposure_possible", "settled", "recovery_only"];
const monotonic = ["ready_sent", "watch_installed", "funding_released", "secret_exposure_possible"] as const;
const conflict = () => Error("browser journal conflict");
function fundingVerifier(verifier?:EmergencyRefundVerifier):FundingFeeVerifier{
  if(typeof verifier?.build_browser_funding_fee!=='function'||typeof verifier.finalize_browser_funding_fee!=='function')throw conflict();return verifier as FundingFeeVerifier;
}
function terminalVerifier(verifier?:EmergencyRefundVerifier):TerminalVerifier{
  const value=verifier as unknown as TerminalVerifier;
  if(typeof value?.validate_browser_local_abort!=='function'||typeof value.validate_browser_local_abort_ack!=='function'||typeof value.validate_event!=='function'||typeof value.BrowserSwapState?.recover!=='function')throw conflict();return value;
}
function preReadyPeerAbortVerifier(verifier?:EmergencyRefundVerifier):PreReadyPeerAbortVerifier{
  const value=terminalVerifier(verifier) as PreReadyPeerAbortVerifier;
  if(typeof value.validate_browser_pre_ready_peer_abort!=='function'||typeof value.open_browser_pre_ready_peer_abort!=='function')throw conflict();return value;
}
function peerAckVerifier(verifier?:EmergencyRefundVerifier):PeerAbortAckVerifier{
  const value=terminalVerifier(verifier) as PeerAbortAckVerifier;
  if(typeof value.validate_browser_peer_abort_ack!=='function'||typeof value.open_browser_peer_abort_ack!=='function')throw conflict();return value;
}
function peerReceiptVerifier(verifier?:EmergencyRefundVerifier):PeerReceiptVerifier{
 const value=verifier as unknown as PeerReceiptVerifier;
 if(typeof value?.open_browser_peer_receipt_proposal!=='function'||typeof value.validate_browser_peer_receipt_proposal!=='function'||typeof value.validate_browser_peer_receipt_history!=='function')throw conflict();return value;
}
function recoveryVerifier(verifier?:EmergencyRefundVerifier):RecoveryAuthorizationVerifier{
  const candidate=verifier as unknown as RecoveryAuthorizationVerifier;
  if(typeof candidate?.validate_browser_recovery_authorization!=='function'||typeof candidate.browser_recovery_key_commitment!=='function'||typeof candidate.verify_browser_recovery_key_proof!=='function')throw conflict();return candidate;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function fields(value: unknown, names: string[]): boolean {
  return object(value) && Object.keys(value).sort().join("\0") === [...names].sort().join("\0");
}
function json(value: unknown, depth = 0): Json {
  if (depth > 64) throw conflict();
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0)) return value;
  if (Array.isArray(value)) return Array.from(value, (v) => json(v, depth + 1));
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, json(value[k], depth + 1)]));
  throw conflict();
}
function snapshot(value: unknown): BrowserSwapSnapshot {
  const copy = json(value);
  if (!fields(copy, ["trade_id", "agreement_id", "state", "private_material", "runtime", "outbox"])) throw conflict();
  const s = copy as unknown as BrowserSwapSnapshot;
  if(object(s.runtime)&&['local_receipt_proposals','receipt_send_attempts','receipt_send_deliveries','local_public_receipts','public_receipt_publications','public_receipt_send_attempts','public_receipt_send_outcomes'].some(k=>Object.hasOwn(s.runtime,k)))throw conflict();
  if(object(s.runtime)&&Object.hasOwn(s.runtime,'peer_public_receipts')||object(s.private_material)&&Object.hasOwn(s.private_material,'public_receipt_sources'))throw conflict();
  if(object(s.runtime)&&Object.hasOwn(s.runtime,'peer_receipt_proposals')||object(s.private_material)&&Object.hasOwn(s.private_material,'receipt_proposal_sources'))throw conflict();
  if (![s.trade_id, s.agreement_id].every((v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) ||
      !fields(s.state, stateFields) || !["Initiator", "Participant"].includes(s.state.role) ||
      !stateFields.filter((k) => k !== "role").every((k) => typeof (s.state as unknown as JsonObject)[k] === "boolean") ||
      !object(s.private_material) || !object(s.runtime) || !Array.isArray(s.outbox) || s.outbox.length > 1024 ||
      (s.state.ready_sent && !s.state.watch_installed) ||
      (s.state.funding_released && (!s.state.ready_sent || !s.state.peer_ready)) ||
      (s.state.secret_exposure_possible && (!s.state.funding_released || s.state.role !== "Initiator"))) throw conflict();
  validateWatchPauseCauses(s.runtime.watch_pause_causes);
  const ids = new Set<string>();
  for (const a of s.outbox) {
    if (!fields(a, ["action_id", "kind", "payload", "acknowledged"]) || typeof a.action_id !== "string" ||
        !/^[\x21-\x7e]{1,128}$/.test(a.action_id) || ids.has(a.action_id) ||
        typeof a.kind !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(a.kind) ||
        !object(a.payload) || typeof a.acknowledged !== "boolean") throw conflict();
    ids.add(a.action_id);
  }
  if (encoder.encode(JSON.stringify(s)).length > MAX_BYTES) throw conflict();
  return s;
}
function watchCounter(value:unknown):bigint{
  if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value)||BigInt(value)>0xffffffffffffffffn)throw conflict();return BigInt(value);
}
function retainRecoveryHistory(earlier:BrowserSwapSnapshot,later:BrowserSwapSnapshot):void{if(earlier.trade_id!==later.trade_id||earlier.agreement_id!==later.agreement_id||earlier.state.role!==later.state.role||monotonic.some(k=>earlier.state[k]&&!later.state[k]))throw conflict();for(const oldAction of earlier.outbox){const action=later.outbox.find(a=>a.action_id===oldAction.action_id);if(!action)throw conflict();const {acknowledged:was,...oldBody}=oldAction,{acknowledged:now,...newBody}=action;if(was&&!now||canonicalJson(oldBody)!==canonicalJson(newBody))throw conflict();}for(const field of ['observed_secret','observed_mempool_preimage']){const old=earlier.private_material[field];if(old===undefined||old===null)continue;if(!object(old)||typeof old.secret_hex!=='string'||typeof old.secret_hash!=='string'||!['observed_secret','observed_mempool_preimage'].some(name=>{const next=later.private_material[name];return object(next)&&next.secret_hex===old.secret_hex&&next.secret_hash===old.secret_hash;}))throw conflict();}if(['public_secret_observed','public_mempool_preimage_observed'].some(name=>earlier.runtime[name]===true)&&!['public_secret_observed','public_mempool_preimage_observed'].some(name=>later.runtime[name]===true))throw conflict();for(const field of [...protectedFields,'frozen_funding']){const old=earlier.private_material[field],next=later.private_material[field];if(old===undefined)continue;if(Array.isArray(old)){if(!Array.isArray(next)||old.length>next.length||old.some((r,i)=>canonicalJson(r)!==canonicalJson(next[i])))throw conflict();}else if(canonicalJson(old)!==canonicalJson(next))throw conflict();}for(const field of ['pre_ready_abort_sources','public_receipt_sources','receipt_proposal_sources','private_abort_ack_sources']){const old=earlier.runtime[field],next=later.runtime[field];if(old===undefined)continue;if(Array.isArray(old)){if(!Array.isArray(next)||old.length>next.length||old.some((r,i)=>canonicalJson(r)!==canonicalJson(next[i])))throw conflict();}else if(object(old)){if(!object(next)||Object.entries(old).some(([k,v])=>canonicalJson(v)!==canonicalJson(next[k])))throw conflict();}else if(canonicalJson(old)!==canonicalJson(next))throw conflict();}const old=earlier.runtime.watch,next=later.runtime.watch;if(object(old)&&old.format==='purity-browser-watch-v1'){if(!object(next)||next.format!==old.format||next.local_author_pubkey!==old.local_author_pubkey||!object(old.legs)||!object(next.legs)||old.paused===true&&next.paused!==true||old.round!==undefined&&(next.round===undefined||watchCounter(next.round)<watchCounter(old.round)))throw conflict();for(const leg of ['first','second']){const a=old.legs[leg],b=next.legs[leg];if(!object(a)||!object(b)||['chain_profile','script_pubkey','birthday_height'].some(k=>a[k]!==b[k])||a.birthday_block_hash!==null&&a.birthday_block_hash!==b.birthday_block_hash||a.reorg_seen===true&&b.reorg_seen!==true)throw conflict();for(const field of ['known_outputs','known_spends']){const prefix=a[field],history=b[field];if(!Array.isArray(prefix)||!Array.isArray(history)||prefix.length>history.length||prefix.some((r,i)=>canonicalJson(r)!==canonicalJson(history[i])))throw conflict();}}}validateWatchPauseTransition(earlier.runtime.watch_pause_causes,later.runtime.watch_pause_causes,object(old)&&old.paused===true);if(earlier.runtime.funding_confirmation_lost===true&&later.runtime.funding_confirmation_lost!==true)throw conflict();}
function retainSealedRecoveryHistory(before:{record:Sealed;value:BrowserSwapSnapshot},after:{record:Sealed;value:BrowserSwapSnapshot}):void{if(counter(after.record.epoch)<counter(before.record.epoch)||counter(after.record.revision)<counter(before.record.revision)||after.record.epoch===before.record.epoch&&after.record.revision===before.record.revision&&canonicalJson(before.record)!==canonicalJson(after.record))throw conflict();retainRecoveryHistory(before.value,after.value);}
function transition(previous: BrowserSwapSnapshot, next: BrowserSwapSnapshot): void {
  if(object(previous.runtime.watch)&&previous.runtime.watch.format==='purity-browser-watch-v1'){
    const old=previous.runtime.watch,after=next.runtime.watch;
    if(!object(after)||after.format!==old.format||after.local_author_pubkey!==old.local_author_pubkey||!object(old.legs)||!object(after.legs))throw conflict();
    for(const name of ['first','second']){
      const before=old.legs[name],leg=after.legs[name];if(!object(before)||!object(leg)||['chain_profile','script_pubkey','birthday_height'].some(k=>before[k]!==leg[k])||before.birthday_block_hash!==null&&before.birthday_block_hash!==leg.birthday_block_hash||before.reorg_seen===true&&leg.reorg_seen!==true)throw conflict();
      for(const field of ['known_outputs','known_spends']){const prefix=before[field],history=leg[field];if(!Array.isArray(prefix)||!Array.isArray(history)||history.length<prefix.length||prefix.some((entry,i)=>JSON.stringify(json(entry))!==JSON.stringify(json(history[i]))))throw conflict();}
    }
  }
  if(JSON.stringify(previous.runtime.pre_ready_abort_sources)!==JSON.stringify(next.runtime.pre_ready_abort_sources))throw conflict();
  if(JSON.stringify(previous.runtime.public_receipt_sources)!==JSON.stringify(next.runtime.public_receipt_sources))throw conflict();
  if(JSON.stringify(previous.runtime.receipt_proposal_sources)!==JSON.stringify(next.runtime.receipt_proposal_sources))throw conflict();
  if(JSON.stringify(previous.runtime.private_abort_ack_sources)!==JSON.stringify(next.runtime.private_abort_ack_sources))throw conflict();
  if(previous.runtime.watch_resume_context!==next.runtime.watch_resume_context ||
     (previous.runtime.funding_confirmation_lost===true&&next.runtime.funding_confirmation_lost!==true))throw conflict();
  if(object(previous.runtime.watch)&&previous.runtime.watch.round!==undefined){
    if(!object(next.runtime.watch)||watchCounter(next.runtime.watch.round)<watchCounter(previous.runtime.watch.round))throw conflict();
  }
  if(next.runtime.funding_confirmation_risk_round!==undefined){
    if(!object(next.runtime.watch)||watchCounter(next.runtime.funding_confirmation_risk_round)>watchCounter(next.runtime.watch.round))throw conflict();
  }
  if(previous.runtime.funding_confirmation_risk_round!==undefined&&
     (next.runtime.funding_confirmation_risk_round===undefined||watchCounter(next.runtime.funding_confirmation_risk_round)<watchCounter(previous.runtime.funding_confirmation_risk_round)))throw conflict();
  validateWatchPauseTransition(previous.runtime.watch_pause_causes,next.runtime.watch_pause_causes,object(previous.runtime.watch)&&previous.runtime.watch.paused===true);
  if (previous.trade_id !== next.trade_id || previous.agreement_id !== next.agreement_id || previous.state.role !== next.state.role ||
      monotonic.some((k) => previous.state[k] && !next.state[k]) ||
      (previous.state.recovery_only && !next.state.recovery_only) ||
      (previous.state.settled && !next.state.settled && !next.state.recovery_only) ||
      (object(previous.runtime.watch) && previous.runtime.watch.paused === true &&
        (!object(next.runtime.watch) || next.runtime.watch.paused !== true)) ||
      Object.entries(previous.private_material).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(next.private_material[k])) ||
      protectedFields.some((k) => JSON.stringify(previous.private_material[k]) !== JSON.stringify(next.private_material[k])) ||
      next.outbox.length < previous.outbox.length) throw conflict();
  for (let i = 0; i < next.outbox.length; i++) {
    const old = previous.outbox[i], nextAction = next.outbox[i];
    if((nextAction.kind==='ABORT'||nextAction.kind==='ABORT_ACK'||nextAction.kind==='RECEIPT_PROPOSE'||nextAction.kind==='TRADE_RECEIPT')&&(!old||old.acknowledged!==nextAction.acknowledged))throw conflict();
    if (old ? (old.action_id !== nextAction.action_id || old.kind !== nextAction.kind ||
        JSON.stringify(old.payload) !== JSON.stringify(nextAction.payload) || (old.acknowledged && !nextAction.acknowledged) ||
        (previous.state.recovery_only && old.acknowledged !== nextAction.acknowledged))
      : (nextAction.acknowledged || previous.state.recovery_only || next.state.recovery_only)) throw conflict();
  }
}
function validateNegotiation(value: BrowserSwapSnapshot, verifier?: EmergencyRefundVerifier): void {
  if (!Object.hasOwn(value.private_material, 'negotiation_binding')) return;
  if (!verifier?.validate_browser_negotiated_binding) throw conflict();
  const bound = JSON.parse(verifier.validate_browser_negotiated_binding(JSON.stringify(value)));
  if (bound.trade_id !== value.trade_id || bound.agreement_id !== value.agreement_id || bound.funds_authorized !== false || bound.secret_exposure_authorized !== false) throw conflict();
}
function counter(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,6})$/.test(value) || BigInt(value) > MAX_COUNTER) throw conflict();
  return BigInt(value);
}
function increment(value: string): string {
  const n = counter(value) + 1n;
  if (n > MAX_COUNTER) throw conflict();
  return n.toString();
}
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function unhex(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(value.match(/../g) ?? [], (b) => parseInt(b, 16));
}
function aad(id: string, record: Sealed): Uint8Array<ArrayBuffer> {
  const domain = record.format === "purity-browser-journal-v2" ? "Purity/BrowserJournal/v2" : "Purity/BrowserJournal/v1";
  return encoder.encode(JSON.stringify([domain, id, record.epoch, record.revision]));
}
function sealed(value: unknown): Sealed {
  if (!fields(value, ["format", "epoch", "revision", "iv", "ciphertext"])) throw conflict();
  const r = value as Sealed;
  if (!["purity-browser-journal-v1", "purity-browser-journal-v2"].includes(r.format) || counter(r.epoch) === 0n ||
      typeof r.iv !== "string" || !/^[0-9a-f]{24}$/.test(r.iv) || typeof r.ciphertext !== "string" ||
      !/^(?:[0-9a-f]{2})+$/.test(r.ciphertext) || r.ciphertext.length < 32 || r.ciphertext.length > (MAX_BYTES + 16) * 2) throw conflict();
  counter(r.revision);
  return r;
}
function capabilities(id: string, key: Uint8Array): void {
  if (!globalThis.isSecureContext || !navigator.locks || !crypto.subtle || !globalThis.indexedDB ||
      typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id) || !(key instanceof Uint8Array) || key.length !== 32) throw conflict();
}
async function importKey(bytes: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(bytes);
  try { return await crypto.subtle.importKey("raw", copy, "AES-GCM", false, ["encrypt", "decrypt"]); }
  finally { copy.fill(0); }
}
async function database(): Promise<IDBDatabase> {
  return openBrowserJournalDatabase();
}
async function encrypt(key: CryptoKey, id: string, epoch: string, revision: string, value: BrowserSwapSnapshot): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const record: Sealed = { format: "purity-browser-journal-v2", epoch, revision, iv: hex(iv), ciphertext: "" };
  const plain = encoder.encode(JSON.stringify(value));
  try {
    record.ciphertext = hex(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(id, record), tagLength: 128 }, key, plain)));
    return record;
  } finally { plain.fill(0); }
}
export type BrowserRecoveryRegistration=Readonly<{format:'purity-browser-recovery-registration-v1';scope:string;context:string;source_checkpoint:BrowserRecoveryCheckpoint;migrated_epoch:string;migrated_revision:string}>;
function recoveryRegistrations(value:BrowserSwapSnapshot,id:string,revision:string,epoch:string):BrowserRecoveryRegistration[]{
 const list=value.private_material.recovery_registrations;if(list===undefined)return [];if(!Array.isArray(list)||list.length>128)throw conflict();let lastEpoch=0n,lastRevision=-1n;for(const raw of list){if(!fields(raw,['format','scope','context','source_checkpoint','migrated_epoch','migrated_revision']))throw conflict();const r=raw as unknown as BrowserRecoveryRegistration,c=r.source_checkpoint;if(r.format!=='purity-browser-recovery-registration-v1'||typeof r.scope!=='string'||!/^[0-9a-f]{64}$/.test(r.scope)||typeof r.context!=='string'||encoder.encode(r.context).length>4096||canonicalJson(JSON.parse(r.context))!==r.context||!fields(c,['format','namespace','source_epoch','source_revision','state_digest','funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])||c.format!=='purity-browser-recovery-checkpoint-v1'||c.namespace!==id||typeof c.state_digest!=='string'||!/^[0-9a-f]{64}$/.test(c.state_digest)||[c.funds_authorized,c.broadcast_authorized,c.secret_exposure_authorized,c.recovery_reactivated].some(v=>v!==false)||counter(c.source_epoch)===0n||counter(r.migrated_epoch)!==counter(c.source_epoch)+1n||counter(r.migrated_revision)!==counter(c.source_revision)+1n||counter(r.migrated_epoch)<=lastEpoch||counter(r.migrated_revision)<=lastRevision||counter(r.migrated_epoch)>counter(epoch)||counter(r.migrated_revision)>counter(revision))throw conflict();lastEpoch=counter(r.migrated_epoch);lastRevision=counter(r.migrated_revision);}return list as unknown as BrowserRecoveryRegistration[];
}
async function decrypt(key: CryptoKey, id: string, record: Sealed, verifier?:EmergencyRefundVerifier): Promise<BrowserSwapSnapshot> {
  let plain: Uint8Array<ArrayBuffer> | undefined;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(record.iv), additionalData: aad(id, record), tagLength: 128 }, key, unhex(record.ciphertext)));
    const value = snapshot(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)));
    if (record.format === "purity-browser-journal-v1") {
      if (protectedFields.some((k) => Object.hasOwn(value.private_material, k))) throw conflict();
    } else {
      const origin = value.private_material.recovery_origin;
      if (value.state.recovery_only ? !fields(origin, ["format", "source_revision", "source_epoch", "state_digest"]) : origin !== undefined && !Array.isArray(value.private_material.recovery_authorizations)) throw conflict();
      if (origin !== undefined) {
        const o = origin as JsonObject;
        if (o.format !== "purity-browser-recovery-origin-v1" || typeof o.source_revision !== "string" || typeof o.source_epoch !== "string" ||
            counter(o.source_revision) > counter(record.revision) || counter(o.source_epoch) === 0n || counter(o.source_epoch) > counter(record.epoch) ||
            typeof o.state_digest !== "string" || !/^[0-9a-f]{64}$/.test(o.state_digest)) throw conflict();
      }
      if(value.private_material.recovery_authorizations!==undefined)validateRecoveryAuthorizationHistory(value,recoveryVerifier(verifier),record.revision,record.epoch);
      if(value.runtime.watch_resume_context!==undefined)validateWatchResumeReference(value,recoveryVerifier(verifier),record.revision,record.epoch);
      if (["emergency_refunds","emergency_refund_attempts","emergency_refund_deliveries"].some(k=>Object.hasOwn(value.private_material,k))) {
        if(!verifier)throw conflict();
        if(!Object.hasOwn(value.private_material,"emergency_refunds"))throw conflict();
        await validateEmergencyRefundHistory(value,verifier,record.revision,record.epoch);
      }
    }
    if(['participant_redeems','participant_redeem_attempts','participant_redeem_deliveries'].some(k=>Object.hasOwn(value.private_material,k))){if(!verifier)throw conflict();await validateParticipantRedeemHistory(value,verifier,record.revision,record.epoch);}
    if(['initiator_redeems','initiator_redeem_attempts','initiator_redeem_deliveries'].some(k=>Object.hasOwn(value.private_material,k))){if(!verifier)throw conflict();await validateInitiatorRedeemHistory(value,verifier,record.revision,record.epoch);}
    if(['funding_fee_candidates','funding_fee_termination','funding_fee_attempts','funding_fee_deliveries'].some(k=>Object.hasOwn(value.private_material,k))){
      await validateFundingFeeHistory(value,fundingVerifier(verifier),record.revision,record.epoch);
    }
    if(value.private_material.managed_refunds!==undefined){if(!verifier)throw conflict();validateManagedRefundProjection(value,verifier,record.revision,record.epoch);}
    if(['terminal_controls','terminal_attempts','terminal_deliveries'].some(k=>value.private_material[k]!==undefined)||value.outbox.some(a=>a.kind==='ABORT'||a.kind==='ABORT_ACK'))validateTerminalControlHistory(value,terminalVerifier(verifier),record.revision,record.epoch);
    if(value.private_material.pre_ready_peer_abort!==undefined||value.runtime.pre_ready_abort_sources!==undefined)validatePreReadyPeerAbortHistory(value,preReadyPeerAbortVerifier(verifier),record.revision,record.epoch);
    if(['public_receipt_publications','public_receipt_send_attempts','public_receipt_send_outcomes'].some(k=>value.private_material[k]!==undefined))validatePublicReceiptPublicationHistory(value,verifier as unknown as PublicReceiptPublicationVerifier,record.revision,record.epoch);
    else if(value.private_material.local_public_receipts!==undefined||value.outbox.some(a=>a.kind==='TRADE_RECEIPT'))validatePublicReceiptSignatureHistory(value,verifier as unknown as PublicReceiptSignatureVerifier,record.revision,record.epoch);
    if(['local_receipt_proposals','receipt_send_attempts','receipt_send_deliveries'].some(k=>value.private_material[k]!==undefined)||value.outbox.some(a=>a.kind==='RECEIPT_PROPOSE'))validateLocalReceiptHistory(value,verifier as unknown as LocalReceiptVerifier,record.revision,record.epoch);
    if(value.private_material.peer_public_receipts!==undefined||value.runtime.public_receipt_sources!==undefined)validatePeerPublicReceiptHistory(value,verifier as unknown as PeerPublicReceiptVerifier,record.revision,record.epoch);
    if(value.private_material.peer_receipt_proposals!==undefined||value.runtime.receipt_proposal_sources!==undefined)validatePeerReceiptHistory(value,peerReceiptVerifier(verifier),record.revision,record.epoch);
    if(value.private_material.private_peer_abort_ack!==undefined||value.runtime.private_abort_ack_sources!==undefined)validatePeerAbortAckHistory(value,peerAckVerifier(verifier),record.revision,record.epoch);
    if (['managed_refunds','inventory_resolution','negotiation_binding'].some(k=>Object.hasOwn(value.private_material,k))) {
      const validate=verifier?.validate_browser_preserved_metadata;
      if(typeof validate!=='function')throw conflict();
      const checked=JSON.parse(validate(JSON.stringify(value),record.revision,record.epoch));
      if(checked.format!=='purity-browser-native-preserved-metadata-v1'||checked.trade_id!==value.trade_id||checked.agreement_id!==value.agreement_id||checked.local_author_pubkey!==value.private_material.local_author_pubkey||checked.role!==value.state.role||checked.journal_revision!==record.revision||checked.writer_epoch!==record.epoch||checked.negotiation_binding_count!==(Object.hasOwn(value.private_material,'negotiation_binding')?'1':'0')||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].some(k=>checked[k]!==false))throw conflict();
      // Bind the mandatory Native result to this plaintext before using its negotiation check.
      const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('Purity/BrowserPreservedMetadata/v1'))),plain=encoder.encode(canonicalJson(json({snapshot:value,journal_revision:record.revision,writer_epoch:record.epoch}))),input=new Uint8Array(tag.length*2+plain.length);
      input.set(tag);input.set(tag,tag.length);input.set(plain,tag.length*2);
      try{if(checked.metadata_digest!==hex(new Uint8Array(await crypto.subtle.digest('SHA-256',input))))throw conflict();}
      finally{plain.fill(0);input.fill(0);}
    }
    recoveryRegistrations(value,id,record.revision,record.epoch);
    validateInventoryCheckpoint(value,verifier as unknown as InventoryApprovalVerifier,record.revision,record.epoch);
    return value;
  } catch { throw Error("browser journal authentication failed"); }
  finally { plain?.fill(0); }
}
async function recoveryOrigin(value: BrowserSwapSnapshot, revision: string, epoch: string): Promise<JsonObject> {
  const tag = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("Purity/LocalRecoveryState/v1")));
  const plain = encoder.encode(canonicalJson(json(value)));
  const input = new Uint8Array(tag.length * 2 + plain.length);
  input.set(tag); input.set(tag, tag.length); input.set(plain, tag.length * 2);
  try {
    return { format: "purity-browser-recovery-origin-v1", source_revision: revision, source_epoch: epoch,
      state_digest: hex(new Uint8Array(await crypto.subtle.digest("SHA-256", input))) };
  } finally { plain.fill(0); input.fill(0); }
}
export type BrowserRecoveryCheckpoint = Readonly<{format:"purity-browser-recovery-checkpoint-v1";namespace:string;source_epoch:string;source_revision:string;state_digest:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
async function recoveryCheckpoint(id:string,value:BrowserSwapSnapshot,revision:string,epoch:string):Promise<BrowserRecoveryCheckpoint>{
  const origin=await recoveryOrigin(value,revision,epoch);
  return Object.freeze({format:"purity-browser-recovery-checkpoint-v1",namespace:id,source_epoch:epoch,source_revision:revision,state_digest:origin.state_digest as string,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
}
async function sealedRecoverySource(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier|undefined,check?:()=>void):Promise<{record:Sealed;value:BrowserSwapSnapshot;checkpoint:BrowserRecoveryCheckpoint}>{
 check?.();capabilities(id,keyBytes);const record=sealed(structuredClone(source)),expected=snapshot(structuredClone(initial));if(record.format!=="purity-browser-journal-v2")throw conflict();increment(record.epoch);increment(record.revision);const key=await importKey(keyBytes);check?.();const value=await decrypt(key,id,record,verifier);check?.();if(value.trade_id!==expected.trade_id||value.agreement_id!==expected.agreement_id||value.state.role!==expected.state.role||Object.entries(expected.private_material).some(([name,v])=>canonicalJson(value.private_material[name])!==canonicalJson(v)))throw conflict();const checkpoint=await recoveryCheckpoint(id,value,record.revision,record.epoch);check?.();return {record,value,checkpoint};
}
type AuthenticatedRecoveryJournal=Awaited<ReturnType<typeof sealedRecoverySource>>;

function recoveryObligations({value,checkpoint}:Pick<AuthenticatedRecoveryJournal,'value'|'checkpoint'>){
  return Object.freeze({format:'purity-sealed-recovery-obligations-v1',checkpoint,outbox_total:value.outbox.length,outbox_pending:value.outbox.filter(a=>!a.acknowledged).length,funding_released:value.state.funding_released,secret_exposure_possible:value.state.secret_exposure_possible,settled:value.state.settled,source_recovery_only:value.state.recovery_only,recovery_only:true,records_validated:false,runtime_restored:false,source_latestness_verified:false,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});
}

function recoveryHistory(id:string,before:AuthenticatedRecoveryJournal,after:AuthenticatedRecoveryJournal,check:()=>void){
  retainSealedRecoveryHistory(before,after);const sourceScopes=recoveryRegistrations(before.value,id,before.record.revision,before.record.epoch).map(r=>r.scope),scopes=recoveryRegistrations(after.value,id,after.record.revision,after.record.epoch).map(r=>r.scope);check();return Object.freeze({source_checkpoint:before.checkpoint,checkpoint:after.checkpoint,source_registration_scopes:Object.freeze(sourceScopes),registration_scopes:Object.freeze(scopes),history_retained:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
}

async function projectRecoveryReferences(value:BrowserSwapSnapshot,check:()=>void):Promise<RecoveryReferences>{const m=value.private_material,refs:RecoveryReferences={authorizations:[],candidates:[],attempts:[],deliveries:[]};for(const item of (m.recovery_authorizations??[]) as JsonObject[]){const body=item.body as JsonObject,review=body.review as JsonObject;refs.authorizations.push({context:item.context as string,record_digest:await recoveryRecordDigest(item),authorization_revision:increment(review.journal_revision as string)});check();}
      for(const kind of ['refund','redeem'] as const){const prefix=value.state.role==='Initiator'?'initiator':'participant',field=kind==='refund'?'emergency_refunds':prefix+'_redeems',attemptField=kind==='refund'?'emergency_refund_attempts':prefix+'_redeem_attempts',deliveryField=kind==='refund'?'emergency_refund_deliveries':prefix+'_redeem_deliveries';for(const item of (m[field]??[]) as JsonObject[]){const body=kind==='refund'?item.body as JsonObject:item,review=body.review as JsonObject,r=body.record as JsonObject,plan=(kind==='refund'?review.plan:r.plan) as JsonObject,signature=kind==='refund'?(JSON.parse(r.request_json as string) as JsonObject).signature_hex:r.signature_hex;refs.candidates.push({kind,context:item.context as string,txid:r.txid as string,wtxid:r.wtxid as string,signature_hash:await recoveryTextDigest(signature as string),raw_digest:await recoveryTextDigest((kind==='refund'?item.raw_hex:r.signed_tx_hex) as string),request_digest:await recoveryRecordDigest(JSON.parse(plan.spend_request_json as string)),staged_revision:increment(review.journal_revision as string),record_digest:await recoveryRecordDigest(item)});check();}
        for(const item of (m[attemptField]??[]) as JsonObject[]){const b=item.body as JsonObject,a=b.assessment as JsonObject;refs.attempts.push({kind,context:item.context as string,candidate_context:b.candidate_context as string,txid:(kind==='refund'?b.txid:(b.record as JsonObject).txid) as string,max_fee_sat:b.max_fee_sat as string,fee_policy_digest:await recoveryRecordDigest(a.fee_policy),reviewed_at_utc:b.reviewed_at_utc as string,expires_at_utc:b.expires_at_utc as string,record_digest:await recoveryRecordDigest(item)});check();}for(const item of (m[deliveryField]??[]) as JsonObject[]){refs.deliveries.push({kind,attempt_context:item.attempt_context as string,observed_at_utc:item.observed_at_utc as string,result_digest:await recoveryRecordDigest(item.result),record_digest:await recoveryRecordDigest(item)});check();}}
      return refs;}

async function recoveryReferences(before:AuthenticatedRecoveryJournal,after:AuthenticatedRecoveryJournal,check:()=>void){
  const baseline=await projectRecoveryReferences(before.value,check),refs=await projectRecoveryReferences(after.value,check);for(const name of ['authorizations','candidates','attempts','deliveries'] as const)for(const kind of name==='authorizations'?[null]:['refund','redeem']){const old=baseline[name].filter(r=>kind===null||('kind' in r&&r.kind===kind)),next=refs[name].filter(r=>kind===null||('kind' in r&&r.kind===kind));if(old.length>next.length||old.some((r,i)=>canonicalJson(r)!==canonicalJson(next[i])))throw conflict();}check();return Object.freeze({...refs,source_checkpoint:before.checkpoint,checkpoint:after.checkpoint,baseline_authorizations:baseline.authorizations.map(r=>r.context),baseline_candidates:baseline.candidates.map(r=>({kind:r.kind,context:r.context})),sdk_history_authenticated:true as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
}

export class BrowserSwapJournal {
  static #writers=new WeakSet<BrowserWriter>();
  static ownsWriter(writer:BrowserWriter):boolean{return this.#writers.has(writer);}
  #closed = false;
  #key: CryptoKey | undefined;
  #lastEpoch: string | undefined;
  #knownRecord:Sealed|undefined;
  readonly #verifier:EmergencyRefundVerifier|undefined;
  private constructor(private db: IDBDatabase, private id: string, key: CryptoKey, verifier?:EmergencyRefundVerifier) {
    this.#key = key;this.#verifier=verifier;
    db.onversionchange = () => this.close();
  }
  static async create(id: string, keyBytes: Uint8Array, value: BrowserSwapSnapshot, verifier?:EmergencyRefundVerifier,
    options: { check?: () => void; before_commit?: () => Promise<void> } = {}): Promise<BrowserSwapJournal> {
    options.check?.();
    capabilities(id, keyBytes);
    const initial = snapshot(value);
    validateNegotiation(initial, verifier);
    if (stateFields.filter((k) => k !== "role").some((k) => (initial.state as unknown as JsonObject)[k] !== false) ||
        initial.outbox.length || Object.keys(initial.runtime).length ||
        protectedFields.some((k) => Object.hasOwn(initial.private_material, k)) || initial.runtime.receipt_proposal_sources!==undefined||initial.runtime.public_receipt_sources!==undefined) throw conflict();
    const key = await importKey(keyBytes), db = await database();
    const journal = new BrowserSwapJournal(db, id, key, verifier);
    try {
      await navigator.locks.request(journal.lockName(), { mode: "exclusive" }, async () => {
        const next = await encrypt(key, id, "1", "0", initial);
        await options.before_commit?.();
        await journal.compareAndSet(undefined, next, options.check);
        options.check?.();
        journal.#lastEpoch = "1";
      });
      return journal;
    } catch (e) { journal.close(); throw e; }
  }
  static async open(id: string, keyBytes: Uint8Array, verifier?:EmergencyRefundVerifier): Promise<BrowserSwapJournal> {
    capabilities(id, keyBytes);
    const key = await importKey(keyBytes);
    return new BrowserSwapJournal(await database(), id, key, verifier);
  }
  recoveryNamespace():string{this.active();return this.id;}
  async getRecoveryCheckpoint(options:{signal?:AbortSignal}={}):Promise<BrowserRecoveryCheckpoint>{
    const {signal}=options;this.active();
    return navigator.locks.request(this.lockName(),{mode:"exclusive",signal},async()=>{
      const key=this.active(),record=await this.readRecord();if(record.format!=="purity-browser-journal-v2")throw conflict();
      const value=await decrypt(key,this.id,record,this.#verifier),checkpoint=await recoveryCheckpoint(this.id,value,record.revision,record.epoch),current=await this.readRecord();
      this.active();if(signal?.aborted||JSON.stringify(json(current))!==JSON.stringify(json(record)))throw conflict();return checkpoint;
    });
  }
  async reviewEmergencyRefundHistory(options:{signal?:AbortSignal}={}):Promise<Readonly<Record<string,unknown>>>{
    const {signal}=options;this.active();return navigator.locks.request(this.lockName(),{mode:'exclusive',signal},async()=>{const key=this.active(),record=await this.readRecord(),value=await decrypt(key,this.id,record,this.#verifier);if(!this.#verifier)throw conflict();await validateEmergencyRefundHistory(value,this.#verifier,record.revision,record.epoch);const candidates=[];for(const raw of (value.private_material.emergency_refunds??[]) as JsonObject[]){const body=raw.body as JsonObject,refund=body.record as JsonObject,review=body.review as JsonObject,request=JSON.parse(refund.request_json as string),signature=request.signature_hex;if(typeof signature!=='string')throw conflict();const hash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(signature))));candidates.push({context:raw.context,txid:raw.txid,wtxid:refund.wtxid,fee_sat:refund.fee_sat,vsize:refund.vsize,leg:review.leg,refund_locktime:refund.refund_locktime,signature_hash:hash,raw_digest:hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(raw.raw_hex as string)))),spend_request_json:(review.plan as JsonObject).spend_request_json});}const attempts=((value.private_material.emergency_refund_attempts??[]) as JsonObject[]).map(a=>({context:a.context,candidate_context:(a.body as JsonObject).candidate_context,txid:(a.body as JsonObject).txid})),deliveries=structuredClone(value.private_material.emergency_refund_deliveries??[]);this.active();if(signal?.aborted||canonicalJson(await this.readRecord())!==canonicalJson(record))throw conflict();return Object.freeze({format:'purity-browser-emergency-refund-history-v1',revision:record.revision,epoch:record.epoch,candidates,attempts,deliveries,recovery_only:value.state.recovery_only,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});});
  }
  async reviewPublicRedeemHistory(options:{signal?:AbortSignal}={}):Promise<Readonly<Record<string,unknown>>>{
    const {signal}=options;this.active();return navigator.locks.request(this.lockName(),{mode:'exclusive',signal},async()=>{const key=this.active(),record=await this.readRecord(),value=await decrypt(key,this.id,record,this.#verifier);if(!this.#verifier)throw conflict();const role=value.state.role,prefix=role==='Initiator'?'initiator':'participant';await (role==='Initiator'?validateInitiatorRedeemHistory:validateParticipantRedeemHistory)(value,this.#verifier,record.revision,record.epoch);const candidates=[];for(const item of (value.private_material[prefix+'_redeems']??[]) as JsonObject[]){const r=item.record as JsonObject,plan=r.plan as JsonObject;candidates.push({context:item.context,role,txid:r.txid,wtxid:r.wtxid,fee_sat:r.fee_sat,vsize:r.vsize,leg:role==='Initiator'?'second':'first',signature_hash:hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(r.signature_hex as string)))),raw_digest:hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(r.signed_tx_hex as string)))),spend_request_json:plan.spend_request_json});}const attempts=((value.private_material[prefix+'_redeem_attempts']??[]) as JsonObject[]).map(a=>({context:a.context,candidate_context:(a.body as JsonObject).candidate_context,txid:((a.body as JsonObject).record as JsonObject).txid})),deliveries=structuredClone(value.private_material[prefix+'_redeem_deliveries']??[]);this.active();if(signal?.aborted||canonicalJson(await this.readRecord())!==canonicalJson(record))throw conflict();return Object.freeze({format:'purity-browser-public-redeem-history-v1',role,revision:record.revision,epoch:record.epoch,candidates,attempts,deliveries,recovery_only:value.state.recovery_only,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});});
  }
  async reviewRecoveryCommit(authorization:BrowserRecoveryApprovalEvidence['record'],options:{signal?:AbortSignal}={}):Promise<Readonly<{format:'purity-browser-recovery-commit-review-v1';context:string;found:boolean;authorization_revision:string|null;checkpoint:BrowserRecoveryCheckpoint;recovery_only:boolean;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>>{
    const {signal}=options,expected=json(structuredClone(authorization)) as unknown as BrowserRecoveryApprovalEvidence['record'];if(!expected||expected.body?.kind!=='browser-recovery-authorization-v1'||typeof expected.context!=='string'||!/^[0-9a-f]{64}$/.test(expected.context))throw conflict();this.active();return navigator.locks.request(this.lockName(),{mode:'exclusive',signal},async()=>{const key=this.active(),record=await this.readRecord(),value=await decrypt(key,this.id,record,this.#verifier),rows=value.private_material.recovery_authorizations,found=Array.isArray(rows)&&rows.some(r=>canonicalJson(r)===canonicalJson(expected)),checkpoint=await recoveryCheckpoint(this.id,value,record.revision,record.epoch);this.active();if(signal?.aborted||canonicalJson(await this.readRecord())!==canonicalJson(record))throw conflict();return Object.freeze({format:'purity-browser-recovery-commit-review-v1' as const,context:expected.context,found,authorization_revision:found?increment(expected.body.review.journal_revision):null,checkpoint,recovery_only:value.state.recovery_only,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,recovery_reactivated:false as const});});
  }
  async getRecoveryRegistration(scope:string,options:{signal?:AbortSignal;require_isolation?:boolean;initial?:BrowserSwapSnapshot}={}):Promise<BrowserRecoveryRegistration|null>{const {signal,require_isolation}=options,initial=options.initial===undefined?undefined:snapshot(structuredClone(options.initial));if(typeof scope!=='string'||!/^[0-9a-f]{64}$/.test(scope))throw conflict();this.active();return navigator.locks.request(this.lockName(),{mode:'exclusive',signal},async()=>{const key=this.active(),record=await this.readRecord(),value=await decrypt(key,this.id,record,this.#verifier),rows=recoveryRegistrations(value,this.id,record.revision,record.epoch);this.active();if(signal?.aborted||require_isolation&&!value.state.recovery_only||initial&&(value.trade_id!==initial.trade_id||value.agreement_id!==initial.agreement_id||value.state.role!==initial.state.role||Object.entries(initial.private_material).some(([k,v])=>canonicalJson(value.private_material[k])!==canonicalJson(v)))||canonicalJson(await this.readRecord())!==canonicalJson(record))throw conflict();return rows.filter(r=>r.scope===scope).at(-1)??null;});}
  async exportRecovery(backupKeyBytes: Uint8Array): Promise<string> {
    capabilities(this.id, backupKeyBytes);
    this.active();
    const backupKey = await importKey(backupKeyBytes);
    return navigator.locks.request(this.lockName(), { mode: "exclusive" }, async () => {
      const key = this.active(), record = await this.readRecord();
      if (record.format !== "purity-browser-journal-v2") throw conflict();
      increment(record.epoch); increment(record.revision);
      const value = await decrypt(key, this.id, record, this.#verifier);
      const isolated = structuredClone(value);
      if (!isolated.state.recovery_only) {
        if(isolated.private_material.recovery_origin===undefined)isolated.private_material.recovery_origin = await recoveryOrigin(value, record.revision, record.epoch);
        isolated.state.recovery_only = true;
      }
      snapshot(isolated);
      const plain = encoder.encode(JSON.stringify(json({ namespace: this.id, source_epoch: record.epoch, source_revision: record.revision, snapshot: value })));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      try {
        const ciphertext = hex(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv,
          additionalData: encoder.encode(JSON.stringify(["Purity/BrowserRecovery/v1", this.id])), tagLength: 128 }, backupKey, plain)));
        const current = await this.readRecord();
        this.active();
        if (JSON.stringify(json(current)) !== JSON.stringify(json(record))) throw conflict();
        return JSON.stringify(json({ format: "purity-browser-recovery-v1", iv: hex(iv), ciphertext }));
      } finally { plain.fill(0); }
    });
  }
  static async inspectSealedRecoverySource(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier?:EmergencyRefundVerifier,options:{check?:()=>void}={}):Promise<Readonly<{checkpoint:BrowserRecoveryCheckpoint;funding_released:boolean;secret_exposure_possible:boolean;settled:boolean;source_recovery_only:boolean;source_latestness_verified:false;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;inventory_release_authorized:false;receipt_authorized:false;recovery_reactivated:false}>>{
    const {check}=options,captured=verifier===undefined?undefined:Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier;const {value,checkpoint}=await sealedRecoverySource(id,keyBytes,source,initial,captured,check);return Object.freeze({checkpoint,funding_released:value.state.funding_released,secret_exposure_possible:value.state.secret_exposure_possible,settled:value.state.settled,source_recovery_only:value.state.recovery_only,source_latestness_verified:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});
  }
  static async inspectSealedRecoveryObligations(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,options:{check?:()=>void}={}){
    const original=structuredClone(source),expected=structuredClone(initial),guard=options.check,captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{
      const {value,checkpoint}=await sealedRecoverySource(id,key,original,expected,captured,check);check();
      return recoveryObligations({value,checkpoint});
    }finally{key.fill(0);}
  }
  static async inspectSealedRecoveryHistory(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,options:{original_source:unknown;check?:()=>void}){
    const guard=options.check,original=structuredClone(options.original_source),current=structuredClone(source),expected=snapshot(structuredClone(initial)),captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{check();const before=await sealedRecoverySource(id,key,original,expected,captured,check),after=canonicalJson(original)===canonicalJson(current)?before:await sealedRecoverySource(id,key,current,expected,captured,check);return recoveryHistory(id,before,after,check);}finally{key.fill(0);}
  }
  static async inspectSealedRecoveryMetadata(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,options:{original_source:unknown;check?:()=>void}){
    const original=structuredClone(options.original_source),current=structuredClone(source);
    const expected=snapshot(structuredClone(initial)),guard=options.check;
    const captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,value])=>typeof value==='function'))) as unknown as EmergencyRefundVerifier;
    const key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{
      const before=await sealedRecoverySource(id,key,original,expected,captured,check);
      const after=canonicalJson(original)===canonicalJson(current)?before:await sealedRecoverySource(id,key,current,expected,captured,check);
      const history=recoveryHistory(id,before,after,check);
      const obligations=recoveryObligations(after);
      const references=await recoveryReferences(before,after,check);
      return Object.freeze({history,obligations,references});
    }finally{key.fill(0);}
  }
  static async inspectSealedRecoveryContinuation(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier|undefined,options:{original_source:unknown;registration:{scope:string;context:string};retain_history?:boolean;check?:()=>void}){
    const {check,retain_history}=options,original=structuredClone(options.original_source),current=structuredClone(source),expected=snapshot(structuredClone(initial)),registration=structuredClone(options.registration),captured=verifier===undefined?undefined:Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier;
    check?.();if(!fields(registration,['scope','context'])||typeof registration.scope!=='string'||!/^[0-9a-f]{64}$/.test(registration.scope)||typeof registration.context!=='string'||encoder.encode(registration.context).length>4096||canonicalJson(JSON.parse(registration.context))!==registration.context)throw conflict();
    const before=await sealedRecoverySource(id,keyBytes,original,expected,captured,check),after=canonicalJson(original)===canonicalJson(current)?before:await sealedRecoverySource(id,keyBytes,current,expected,captured,check),unchanged=before===after;
    if(!unchanged){const rows=recoveryRegistrations(after.value,id,after.record.revision,after.record.epoch),saved=rows.filter(r=>r.scope===registration.scope).at(-1);if(!saved||saved.context!==registration.context||canonicalJson(saved.source_checkpoint)!==canonicalJson(before.checkpoint)||counter(after.record.epoch)<=counter(before.record.epoch)||counter(after.record.revision)<=counter(before.record.revision)||monotonic.some(k=>before.value.state[k]&&!after.value.state[k]))throw conflict();
      for(const old of before.value.outbox){const next=after.value.outbox.find(a=>a.action_id===old.action_id);if(!next)throw conflict();const {acknowledged:was,...oldBody}=old,{acknowledged:now,...nextBody}=next;if(was&&!now||canonicalJson(oldBody)!==canonicalJson(nextBody))throw conflict();}
      const origin=before.value.private_material.recovery_origin??{format:'purity-browser-recovery-origin-v1',source_revision:before.record.revision,source_epoch:before.record.epoch,state_digest:before.checkpoint.state_digest};if(canonicalJson(origin)!==canonicalJson(after.value.private_material.recovery_origin))throw conflict();
    }
    if(retain_history!==undefined&&typeof retain_history!=='boolean')throw conflict();if(retain_history)retainRecoveryHistory(before.value,after.value);
    check?.();return Object.freeze({continuation:unchanged?'unchanged' as const:'registered' as const,...(retain_history?{history_retained:true as const}:{}),source_checkpoint:before.checkpoint,checkpoint:after.checkpoint,funding_released:after.value.state.funding_released,secret_exposure_possible:after.value.state.secret_exposure_possible,settled:after.value.state.settled,source_recovery_only:after.value.state.recovery_only,source_latestness_verified:false as const,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async inspectSealedRecoveryReferences(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,options:{original_swap:unknown;check?:()=>void}){
    const guard=options.check,original=structuredClone(options.original_swap),current=structuredClone(source),expected=snapshot(structuredClone(initial)),captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{const before=await sealedRecoverySource(id,key,original,expected,captured,check),after=await sealedRecoverySource(id,key,current,expected,captured,check);return await recoveryReferences(before,after,check);}finally{key.fill(0);}
  }
  static async inspectSealedRecoveryWalletLedger(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,options:{wallet_id:string;parent_session_id:string;order_id:string;ledger_json:string;original_swap:unknown;retain_history?:boolean;clock?:()=>string;check?:()=>void}){
    const {wallet_id,parent_session_id,order_id,ledger_json,clock,retain_history}=options,guard=options.check,original=structuredClone(options.original_swap),sealed=structuredClone(source),expected=snapshot(structuredClone(initial)),captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{const before=await sealedRecoverySource(id,key,original,expected,captured,check),after=await sealedRecoverySource(id,key,sealed,expected,captured,check);if(retain_history!==undefined&&typeof retain_history!=='boolean')throw conflict();if(retain_history){retainSealedRecoveryHistory(before,after);}const ledger=await BrowserMakerOrderJournal.inspectWalletLedgerPair(wallet_id,parent_session_id,order_id,ledger_json,before.value,after.value,captured,{clock,check});check();return Object.freeze({...ledger,...(retain_history?{history_retained:true as const}:{}),source_sdk_checkpoint:before.checkpoint,sdk_checkpoint:after.checkpoint,sdk_history_authenticated:true as const});}finally{key.fill(0);}
  }
  static async inspectSealedRecoveryOrderPair(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,options:{wallet_id:string;parent_session_id:string;order_id:string;order_key:CryptoKey;original_swap:unknown;original_order:unknown;current_order:unknown;retain_history?:boolean;clock?:()=>string;check?:()=>void}){
    const {wallet_id,parent_session_id,order_id,order_key,clock,retain_history}=options,guard=options.check,original_swap=structuredClone(options.original_swap),original_order=structuredClone(options.original_order),current_order=structuredClone(options.current_order),sealed=structuredClone(source),expected=snapshot(structuredClone(initial)),captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{const before=await sealedRecoverySource(id,key,original_swap,expected,captured,check);await BrowserMakerOrderJournal.inspectWalletProjectionPair(wallet_id,parent_session_id,order_id,order_key,original_order,original_order,before.value,captured,{clock,check});const after=await sealedRecoverySource(id,key,sealed,expected,captured,check),{value,checkpoint}=after;if(retain_history!==undefined&&typeof retain_history!=='boolean')throw conflict();if(retain_history)retainSealedRecoveryHistory(before,after);const order=await BrowserMakerOrderJournal.inspectWalletProjectionPair(wallet_id,parent_session_id,order_id,order_key,original_order,current_order,value,captured,{clock,check});check();return Object.freeze({...order,...(retain_history?{history_retained:true as const}:{}),source_sdk_checkpoint:before.checkpoint,sdk_checkpoint:checkpoint,source_pair_matches:true as const,sdk_history_authenticated:true as const});}finally{key.fill(0);}
  }
  static async inspectSealedRecoveryLedgerProjection(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,options:{wallet_id:string;parent_session_id:string;order_id:string;order_key:CryptoKey;ledger_json:string;original_swap:unknown;current_order:unknown;retain_history?:boolean;clock?:()=>string;check?:()=>void}){
    const {wallet_id,parent_session_id,order_id,order_key,ledger_json,clock,retain_history}=options,guard=options.check,original=structuredClone(options.original_swap),projection=structuredClone(options.current_order),sealed=structuredClone(source),expected=snapshot(structuredClone(initial)),captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier & import('./order-journal.js').MakerOrderVerifier,key=new Uint8Array(keyBytes),check=()=>{if(guard?.()!==undefined)throw conflict();};
    try{const before=await sealedRecoverySource(id,key,original,expected,captured,check),after=await sealedRecoverySource(id,key,sealed,expected,captured,check);if(retain_history!==undefined&&typeof retain_history!=='boolean')throw conflict();if(retain_history)retainSealedRecoveryHistory(before,after);const order=await BrowserMakerOrderJournal.inspectWalletLedgerProjectionPair(wallet_id,parent_session_id,order_id,order_key,ledger_json,before.value,projection,after.value,captured,{clock,check});check();return Object.freeze({...order,format:'purity-sealed-recovery-ledger-projection-v1' as const,...(retain_history?{history_retained:true as const}:{}),source_sdk_checkpoint:before.checkpoint,sdk_checkpoint:after.checkpoint,sdk_history_authenticated:true as const});}finally{key.fill(0);}
  }
  static async inspectSealedFundsReferences(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,options:{check?:()=>void}={}):Promise<ReadonlyArray<Readonly<{kind:string;txid:string;wtxid:string}>>>{
    const {check}=options,captured=Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier,{value}=await sealedRecoverySource(id,keyBytes,source,initial,captured,check),m=value.private_material,context=m.signed_context_json,actor=m.local_author_pubkey,v=captured as unknown as Record<string,(...args:string[])=>string>,refs:{kind:string;txid:string;wtxid:string}[]=[];const add=(kind:string,raw:unknown)=>{if(!object(raw)||typeof raw.txid!=='string'||!/^[0-9a-f]{64}$/.test(raw.txid)||typeof raw.wtxid!=='string'||!/^[0-9a-f]{64}$/.test(raw.wtxid))throw conflict();if(!refs.some(r=>r.kind===kind&&r.txid===raw.txid&&r.wtxid===raw.wtxid))refs.push({kind,txid:raw.txid,wtxid:raw.wtxid});};
    if(m.frozen_funding!==undefined){const f=m.frozen_funding;if(!object(f)||typeof context!=='string'||typeof actor!=='string'||typeof f.request_json!=='string'||typeof f.frozen_at_utc!=='string'||typeof v.validate_frozen_browser_funding!=='function')throw conflict();const verified=JSON.parse(v.validate_frozen_browser_funding(context,f.request_json,actor,f.frozen_at_utc));if(Object.entries(verified).some(([k,x])=>canonicalJson(f[k])!==canonicalJson(x)))throw conflict();add('funding',f);
      if(m.queued_refund!==undefined){const r=(m.queued_refund as JsonObject).record;if(typeof v.validate_browser_refund_record!=='function')throw conflict();const checked=JSON.parse(v.validate_browser_refund_record(context,f.request_json,actor,f.frozen_at_utc,JSON.stringify(r)));if(canonicalJson(checked)!==canonicalJson(r))throw conflict();add('refund',r);}
      if(m.queued_first_redeem!==undefined){const exposure=m.first_reveal_exposure;if(!object(exposure)||typeof exposure.context_json!=='string'||typeof v.validate_browser_reveal_exposure!=='function'||typeof v.validate_browser_first_redeem!=='function')throw conflict();const marked=JSON.parse(v.validate_browser_reveal_exposure(exposure.context_json,f.request_json,actor,f.frozen_at_utc,JSON.stringify(exposure.record)));if(canonicalJson(marked)!==canonicalJson(exposure.record))throw conflict();const r=(m.queued_first_redeem as JsonObject).record,checked=JSON.parse(v.validate_browser_first_redeem(exposure.context_json,f.request_json,actor,f.frozen_at_utc,JSON.stringify(marked),JSON.stringify(r)));if(canonicalJson(checked)!==canonicalJson(r))throw conflict();add('first-redeem',r);}
    }
    for(const [field,kind] of [['funding_fee_candidates','funding-fee'],['participant_redeems','participant'],['initiator_redeems','first-redeem']] as const){const list=m[field];if(list!==undefined){if(!Array.isArray(list))throw conflict();for(const item of list){if(!object(item))throw conflict();add(kind,item.record);}}}check?.();return Object.freeze(refs.map(r=>Object.freeze(r)));
  }
  static async importSealedRecoverySource(id:string,keyBytes:Uint8Array,source:unknown,initial:BrowserSwapSnapshot,verifier?:EmergencyRefundVerifier,options:{signal?:AbortSignal;check?:()=>void;before_commit?:()=>Promise<void>;pair?:BrowserOrderRecoveryImportScope;expected_checkpoint?:BrowserRecoveryCheckpoint;registration?:{scope:string;context:string}}={}):Promise<BrowserSwapJournal>{
    const {signal,check,before_commit,pair}=options,registration=options.registration===undefined?undefined:structuredClone(options.registration),expected=options.expected_checkpoint===undefined?undefined:structuredClone(options.expected_checkpoint),captured=verifier===undefined?undefined:Object.freeze(Object.fromEntries(Object.entries(verifier).filter(([,v])=>typeof v==='function'))) as unknown as EmergencyRefundVerifier;check?.();capabilities(id,keyBytes);const sourceKey=new Uint8Array(keyBytes),backupBytes=crypto.getRandomValues(new Uint8Array(32));let plain:Uint8Array<ArrayBuffer>|undefined;
    try{const {record,value,checkpoint}=await sealedRecoverySource(id,sourceKey,source,initial,captured,check);if(expected!==undefined&&canonicalJson(expected)!==canonicalJson(checkpoint)||value.private_material.inventory_resolution!==undefined&&pair===undefined)throw conflict();const backup=await importKey(backupBytes);check?.();plain=encoder.encode(JSON.stringify(json({namespace:id,source_epoch:record.epoch,source_revision:record.revision,snapshot:value})));const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(JSON.stringify(['Purity/BrowserRecovery/v1',id])),tagLength:128},backup,plain)));check?.();const bundle=JSON.stringify(json({format:'purity-browser-recovery-v1',iv:hex(iv),ciphertext}));return await BrowserSwapJournal.importRecovery(id,sourceKey,backupBytes,bundle,captured,{signal,check,before_commit,pair,expected_checkpoint:checkpoint,registration});}finally{sourceKey.fill(0);backupBytes.fill(0);plain?.fill(0);}
  }
  static async importRecovery(id: string, keyBytes: Uint8Array, backupKeyBytes: Uint8Array, bundle: string,
    verifier?: EmergencyRefundVerifier, options: { signal?:AbortSignal;check?: () => void; before_commit?: () => Promise<void>;pair?:BrowserOrderRecoveryImportScope;expected_checkpoint?:BrowserRecoveryCheckpoint;registration?:{scope:string;context:string} } = {}): Promise<BrowserSwapJournal> {
    const signal=options.signal;
    const registration=options.registration===undefined?undefined:structuredClone(options.registration);if(registration!==undefined&&(!fields(registration,['scope','context'])||typeof registration.scope!=='string'||!/^[0-9a-f]{64}$/.test(registration.scope)||typeof registration.context!=='string'||encoder.encode(registration.context).length>4096||canonicalJson(JSON.parse(registration.context))!==registration.context))throw conflict();
    const expected=options.expected_checkpoint===undefined?undefined:structuredClone(options.expected_checkpoint);
    if(expected!==undefined&&(!fields(expected,["format","namespace","source_epoch","source_revision","state_digest","funds_authorized","broadcast_authorized","secret_exposure_authorized","recovery_reactivated"])||expected.format!=="purity-browser-recovery-checkpoint-v1"||expected.namespace!==id||counter(expected.source_epoch)===0n||typeof expected.state_digest!=="string"||!/^[0-9a-f]{64}$/.test(expected.state_digest)||[expected.funds_authorized,expected.broadcast_authorized,expected.secret_exposure_authorized,expected.recovery_reactivated].some(v=>v!==false)))throw conflict();
    if(expected!==undefined)counter(expected.source_revision);
    options.check?.();
    capabilities(id, keyBytes);
    capabilities(id, backupKeyBytes);
    if (typeof bundle !== "string" || encoder.encode(bundle).length > (MAX_BYTES + 4096 + 16) * 2 + 256) throw conflict();
    const envelope = JSON.parse(bundle);
    if (!fields(envelope, ["format", "iv", "ciphertext"]) || JSON.stringify(json(envelope)) !== bundle ||
        envelope.format !== "purity-browser-recovery-v1" || typeof envelope.iv !== "string" || !/^[0-9a-f]{24}$/.test(envelope.iv) ||
        typeof envelope.ciphertext !== "string" || !/^(?:[0-9a-f]{2})+$/.test(envelope.ciphertext) ||
        envelope.ciphertext.length < 32 || envelope.ciphertext.length > (MAX_BYTES + 4096 + 16) * 2) throw conflict();
    const key = await importKey(keyBytes), backupKey = await importKey(backupKeyBytes);
    let plain: Uint8Array<ArrayBuffer> | undefined;
    let restored: Sealed;
    try {
      plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(envelope.iv),
        additionalData: encoder.encode(JSON.stringify(["Purity/BrowserRecovery/v1", id])), tagLength: 128 }, backupKey, unhex(envelope.ciphertext)));
      const text = new TextDecoder("utf-8", { fatal: true }).decode(plain), payload = JSON.parse(text);
      if (!fields(payload, ["namespace", "source_epoch", "source_revision", "snapshot"]) || JSON.stringify(json(payload)) !== text ||
          payload.namespace !== id || counter(payload.source_epoch) === 0n) throw conflict();
      counter(payload.source_revision);
      const source = snapshot(payload.snapshot);
      const original = await encrypt(key, id, payload.source_epoch, payload.source_revision, source);
      await decrypt(key, id, original, verifier);
      if(expected!==undefined&&canonicalJson(expected)!==canonicalJson(await recoveryCheckpoint(id,source,payload.source_revision,payload.source_epoch)))throw conflict();
      if(options.pair!==undefined){if(!(options.pair instanceof BrowserOrderRecoveryImportScope))throw conflict();options.pair.validateSource(id,source,payload.source_revision,payload.source_epoch);}
      const registrationCheckpoint=registration===undefined?undefined:await recoveryCheckpoint(id,source,payload.source_revision,payload.source_epoch),registrationHistory=recoveryRegistrations(source,id,payload.source_revision,payload.source_epoch);
      if (!source.state.recovery_only) {
        if(source.private_material.recovery_origin===undefined)source.private_material.recovery_origin = await recoveryOrigin(source, payload.source_revision, payload.source_epoch);
        source.state.recovery_only = true;
      }
      if(registration!==undefined){if(registrationHistory.length>=128)throw conflict();source.private_material.recovery_registrations=[...registrationHistory,{format:'purity-browser-recovery-registration-v1',scope:registration.scope,context:registration.context,source_checkpoint:registrationCheckpoint!,migrated_epoch:increment(payload.source_epoch),migrated_revision:increment(payload.source_revision)}] as unknown as Json[];}
      restored = await encrypt(key, id, increment(payload.source_epoch), increment(payload.source_revision), snapshot(source));
      await decrypt(key, id, restored, verifier);
      options.check?.();
    } finally { plain?.fill(0); }
    const journal = new BrowserSwapJournal(await database(), id, key, verifier);
    try {
      await navigator.locks.request(journal.lockName(), { mode: "exclusive",signal:options.pair?.signal??signal }, async () => {
        await options.before_commit?.();
        if(options.pair instanceof BrowserOrderRecoveryGroupScope){options.pair.stageRecord(id,restored);}else if(options.pair){await options.pair.beforeCommit();await journal.compareAndSetRecoveryPair(options.pair,restored,options.check);}else await journal.compareAndSet(undefined, restored, options.check);
        options.check?.();
        journal.#lastEpoch = restored.epoch;
      });
      return journal;
    } catch (e) { journal.close(); throw e; }
  }
  close(): void {
    this.#closed = true;
    this.#key = undefined;
    this.db.close();
  }
  private lockName(): string { return `${BROWSER_JOURNAL_DB}:${this.id}`; }
  private active(): CryptoKey {
    if (this.#closed || !this.#key) throw conflict();
    return this.#key;
  }
  private async readRecord(): Promise<Sealed> {
    this.active();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction("journals", "readonly"), request = tx.objectStore("journals").get(this.id);
      tx.oncomplete = () => {
        try { resolve(sealed(request.result)); } catch { reject(conflict()); }
      };
      tx.onabort = () => reject(Error("browser journal read aborted"));
    });
  }
  private async compareAndSet(previous: Sealed | undefined, next: Sealed, check?: () => void): Promise<void> {
    this.active();
    // WebCrypto awaits must finish before the IndexedDB transaction starts.
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction("journals", "readwrite", { durability: "strict" });
      if (tx.durability !== "strict") { tx.abort(); reject(Error("strict journal durability unavailable")); return; }
      const store = tx.objectStore("journals"), present = store.getKey(this.id), read = store.get(this.id);
      read.onsuccess = () => {
        try {
          this.active();
          check?.();
          const matches = previous === undefined ? present.result === undefined :
            JSON.stringify(json(read.result)) === JSON.stringify(json(previous));
          if (!matches) { tx.abort(); return; }
          const write = store.put(next, this.id);
          write.onsuccess = () => {
            try { this.active(); check?.(); } catch { tx.abort(); }
          };
        } catch { tx.abort(); }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(conflict());
    });
    this.#knownRecord=next;
  }
  static async commitRecoveryGroup(scope:BrowserOrderRecoveryGroupScope,journals:readonly BrowserSwapJournal[]):Promise<void>{
    if(!(scope instanceof BrowserOrderRecoveryGroupScope)||!Array.isArray(journals))throw conflict();scope.check();const rows=scope.stagedRecords(),handles=[...journals];if(rows.length!==handles.length||rows.some((r,i)=>!(handles[i] instanceof BrowserSwapJournal)||handles[i].id!==r.namespace||handles[i].db.name!==BROWSER_JOURNAL_DB))throw conflict();const prepared=rows.map((r,i)=>({namespace:r.namespace,record:sealed(r.record),journal:handles[i]}));
    const locked=async(index:number):Promise<void>=>{scope.check();if(index<prepared.length){const h=prepared[index].journal;h.active();return await navigator.locks.request(h.lockName(),{mode:'exclusive',signal:scope.signal},()=>locked(index+1));}for(const p of prepared){const value=await decrypt(p.journal.active(),p.namespace,p.record,p.journal.#verifier);if(!value.state.recovery_only)throw conflict();scope.validateSource(p.namespace,value,p.record.revision,p.record.epoch);}await scope.beforeCommit();scope.check();const order=scope.record(),first=prepared[0].journal;
      await new Promise<void>((resolve,reject)=>{const tx=first.db.transaction('journals','readwrite',{durability:'strict'});if(tx.durability!=='strict'){tx.abort();reject(conflict());return;}const store=tx.objectStore('journals'),keys=[scope.storage_key,...prepared.map(r=>r.namespace)],reads=keys.map(k=>store.getKey(k));reads.at(-1)!.onsuccess=()=>{try{scope.check();for(const p of prepared)p.journal.active();if(reads.some(r=>r.result!==undefined)){tx.abort();return;}for(const [key,value]of [[scope.storage_key,order],...prepared.map(r=>[r.namespace,r.record])] as const){const q=store.put(value,key);q.onsuccess=()=>{try{scope.check();for(const p of prepared)p.journal.active();}catch{tx.abort();}};}}catch{tx.abort();}};tx.oncomplete=()=>resolve();tx.onabort=()=>reject(conflict());});scope.check();for(const p of prepared){p.journal.active();p.journal.#knownRecord=p.record;}
    };await locked(0);
  }
  private async compareAndSetRecoveryPair(scope:BrowserOrderRecoveryImportScope,next:Sealed,check?:()=>void):Promise<void>{
    this.active();scope.check();const order=scope.record();
    await new Promise<void>((resolve,reject)=>{
      const t=this.db.transaction('journals','readwrite',{durability:'strict'});if(t.durability!=='strict'){t.abort();reject(conflict());return;}
      const abort=()=>{try{t.abort();}catch(e){if(!(e instanceof DOMException&&e.name==='InvalidStateError'))throw e;}},s=t.objectStore('journals'),o=s.getKey(scope.storage_key),r=s.getKey(this.id);
      r.onsuccess=()=>{try{this.active();scope.check();check?.();if(o.result!==undefined||r.result!==undefined){abort();return;}for(const [id,value] of [[scope.storage_key,order],[this.id,next]] as const){const p=s.put(value,id);p.onsuccess=()=>{try{this.active();scope.check();check?.();}catch{abort();}};}}catch{abort();}};
      t.oncomplete=()=>resolve();t.onabort=()=>reject(conflict());
    });this.active();scope.check();check?.();
  }
  async resolveInventoryResolution(scope:BrowserOrderInventoryScope,options:InventoryApprovalOptions){
    if(!(scope instanceof BrowserOrderInventoryScope)||scope.database_name!==BROWSER_JOURNAL_DB)throw conflict();scope.check();
    return this.withWriter(writer=>writer.commitInventoryResolution(scope,options));
  }
  async withWriter<T>(run: (writer: BrowserWriter) => Promise<T> | T,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>;signal?:AbortSignal}>): Promise<T> {
    if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const signal=sourceGuard?.signal,guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh}),refreshSource=async()=>{if(signal?.aborted)throw conflict();guard?.check();await guard?.refresh();if(signal?.aborted)throw conflict();guard?.check();};
    const commitRecord=async(previous:Sealed|undefined,next:Sealed,check?:()=>void)=>{await refreshSource();await this.compareAndSet(previous,next,()=>{if(signal?.aborted)throw conflict();guard?.check();check?.();});};
    this.active();await refreshSource();
    return navigator.locks.request(this.lockName(), { mode: "exclusive",signal }, async () => {
      const key = this.active(), previous = await this.readRecord();
      if(this.#lastEpoch===previous.epoch&&this.#knownRecord!==undefined&&JSON.stringify(json(previous))!==JSON.stringify(json(this.#knownRecord)))throw conflict();
      let current = await decrypt(key, this.id, previous, this.#verifier);
      const takeover = this.#lastEpoch !== previous.epoch || previous.format === "purity-browser-journal-v1";
      let revision = previous.revision;
      if (takeover && (!current.state.recovery_only || current.private_material.recovery_origin === undefined)) {
        if(current.private_material.recovery_origin===undefined)current.private_material.recovery_origin = await recoveryOrigin(current, previous.revision, previous.epoch);
        current.state.recovery_only = true;
        current = snapshot(current);
        revision = increment(revision);
      }
      const terminalSession=!takeover&&!current.state.recovery_only&&current.private_material.recovery_origin===undefined;
      let record = await encrypt(key, this.id, increment(previous.epoch), revision, current);
      await commitRecord(previous, record);
      this.#lastEpoch = record.epoch;
      let held = true;
      const pending = new Set<Promise<unknown>>();
      const assertHeld = () => { this.active();guard?.check(); if (signal?.aborted||!held) throw conflict(); };
      const checkCurrent = async (action:boolean|"refund"|"participant-redeem"|"initiator-redeem"=false) => {
        assertHeld();await refreshSource();
        if(action&&current.private_material.inventory_resolution!==undefined){
          if((action!=="refund"&&action!=="participant-redeem"&&action!=="initiator-redeem")||!this.#verifier)throw conflict();
          validateInventoryCheckpoint(current,this.#verifier as unknown as InventoryApprovalVerifier,record.revision,record.epoch);
        }
        const actual = await this.readRecord();
        assertHeld();
        if (JSON.stringify(json(actual)) !== JSON.stringify(json(record))) throw conflict();
      };
      const commitTerminal=async(old:Sealed,next:BrowserSwapSnapshot,check:()=>void)=>{
        await checkCurrent();check();if(!terminalSession||record!==old)throw conflict();
        let copy=snapshot(next);
        if(copy.private_material.recovery_origin===undefined)copy.private_material.recovery_origin=await recoveryOrigin(current,old.revision,old.epoch);
        copy=snapshot(copy);const nextRevision=increment(old.revision);
        validateTerminalControlHistory(copy,terminalVerifier(this.#verifier),nextRevision,old.epoch);
        if(copy.private_material.pre_ready_peer_abort!==undefined)validatePreReadyPeerAbortHistory(copy,preReadyPeerAbortVerifier(this.#verifier),nextRevision,old.epoch);
        const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
        await checkCurrent();check();if(record!==old)throw conflict();
        await commitRecord(old,nextRecord,()=>{assertHeld();check();if(record!==old)throw conflict();});
        record=nextRecord;current=copy;
        assertHeld();check();
      };
      const stageRefund=(options:EmergencyRefundOptions|RefundReplacementOptions,replacing:boolean,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>{
          if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh});
          const operation=(async()=>{
            guard?.check();await guard?.refresh();await checkCurrent("refund");if(!this.#verifier)throw conflict();
            const old=record,original=structuredClone(current);
            const check=async()=>{guard?.check();await guard?.refresh();await checkCurrent("refund");if(record!==old)throw conflict();guard?.check();};
            const prepared=await prepareEmergencyRefund(original,old.revision,old.epoch,this.#verifier,options,check,replacing);
            await check();const copy=snapshot(original),existing=copy.private_material.emergency_refunds;
            copy.private_material.emergency_refunds=[...(Array.isArray(existing)?existing:[]),json(prepared.candidate)];
            const nextRevision=increment(old.revision);
            await validateEmergencyRefundHistory(copy,this.#verifier,nextRevision,old.epoch);
            if(!copy.state.recovery_only){const history=copy.private_material.recovery_authorizations;if(!Array.isArray(history)||!history.length)throw conflict();projectManagedRefunds(copy,this.#verifier,nextRevision,old.epoch,(history.at(-1) as JsonObject).context as string);}
            const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
            await prepared.revalidate();await check();
            await commitRecord(old,nextRecord,()=>{assertHeld();guard?.check();prepared.check();if(record!==old)throw conflict();});
            record=nextRecord;current=copy;return structuredClone(prepared.candidate);
          })();
          pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        };
      const receiptTransport=async(options:ReceiptAttemptOptions|ReceiptDeliveryOptions,kind:'attempt'|'delivery')=>{
        options.check?.();await options.sourceGuard?.();await checkCurrent(true);options.check?.();const old=record,copy=snapshot(prepareReceiptTransport(current,this.#verifier as unknown as ReceiptTransportVerifier,old.revision,old.epoch,options,kind));
        if(canonicalJson(copy)!==canonicalJson(current)){
          const revision=increment(old.revision);validateLocalReceiptHistory(copy,this.#verifier as unknown as LocalReceiptVerifier,revision,old.epoch);
          const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);await options.sourceGuard?.();await checkCurrent(true);options.check?.();if(record!==old)throw conflict();
          await commitRecord(old,nextRecord,()=>{assertHeld();options.check?.();if(record!==old)throw conflict();});record=nextRecord;current=copy;
        }
        await options.sourceGuard?.();assertHeld();options.check?.();
      };
      const publicTransport=async(options:PublicReceiptDispatchOptions|PublicReceiptAttemptOptions|PublicReceiptOutcomeOptions,kind:'review'|'attempt'|'outcome')=>{
        const captured={...options,parameters:structuredClone(options.parameters),...('relay_urls' in options?{relay_urls:Object.freeze([...options.relay_urls])}:{}),...('results' in options?{results:structuredClone(options.results)}:{}),...options.expected===undefined?{}:{expected:structuredClone(options.expected)}};
        await checkCurrent(true);captured.check?.();const old=record;let expected=old;const verifier=this.#verifier as unknown as PublicReceiptTransportVerifier;
        if(kind==='outcome'&&(captured as PublicReceiptOutcomeOptions).completed===false){
          const o=captured as PublicReceiptOutcomeOptions,copy=snapshot(JSON.parse(verifier.prepare_browser_public_receipt_interrupted_outcome(JSON.stringify(current),old.revision,old.epoch,JSON.stringify({action_id:o.action_id,request_id:o.request_id,results:o.results,completed:false,dispatch:null}),o.clock?.()??String(Math.floor(Date.now()/1000))))),revision=increment(old.revision);
          validatePublicReceiptPublicationHistory(copy,verifier,revision,old.epoch);const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);await checkCurrent(true);captured.check?.();if(record!==old)throw conflict();await commitRecord(old,nextRecord,()=>{assertHeld();captured.check?.();if(record!==old)throw conflict();});record=nextRecord;current=copy;assertHeld();captured.check?.();return {};
        }
        const session=await preparePublicReceiptSendSession(writer,verifier,{...captured,check:()=>{assertHeld();captured.check?.();if(record!==expected)throw conflict();}},kind);
        try{
          if(session.original.revision!==old.revision||canonicalJson(session.original.snapshot)!==canonicalJson(current))throw conflict();
          if(session.next!==null){const copy=snapshot(session.next),revision=increment(old.revision);validatePublicReceiptPublicationHistory(copy,verifier,revision,old.epoch);const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);await session.revalidate();await checkCurrent(true);session.check();if(record!==old)throw conflict();await commitRecord(old,nextRecord,()=>{assertHeld();session.check();if(record!==old)throw conflict();});expected=nextRecord;record=nextRecord;current=copy;}
          assertHeld();session.check();return structuredClone(session.dispatch);
        }finally{session.close();}
      };
      const writer: BrowserWriter = Object.freeze({
        epoch: record.epoch,
        check: assertHeld,
        read: async () => {
          await checkCurrent();
          return { revision: record.revision, snapshot: structuredClone(current) };
        },
        commitInventoryResolution:(scope:BrowserOrderInventoryScope,options:InventoryApprovalOptions|UnreleasedInventoryApprovalOptions|CancelledInventoryCommitOptions)=>{
          const operation=(async()=>{
            if(!(scope instanceof BrowserOrderInventoryScope)||scope.database_name!==BROWSER_JOURNAL_DB)throw conflict();scope.check();await checkCurrent();
            const verifier=this.#verifier as unknown as InventoryApprovalVerifier;if(typeof verifier?.validate_browser_order_ledger!=='function')throw conflict();
            const existing=validateInventoryCheckpoint(current,verifier,record.revision,record.epoch);
            const result=(context:string,orderRevision:string,duplicate:boolean):BrowserInventoryCommitResult=>Object.freeze({format:'purity-browser-inventory-commit-v1',context,trade_id:current.trade_id,order_revision:orderRevision,swap_revision:record.revision,duplicate,inventory_release_authorized:!duplicate,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,receipt_authorized:false});
            if(existing){
              const order=await scope.read(),checkpoint=JSON.parse((current.private_material.inventory_resolution as JsonObject).ledger_json as string),ledger=JSON.parse(order.ledger_json);
              if(ledger.order_id!==existing.body.order_id||counter(order.revision)<counter(existing.body.binding.order_revision)+1n||
                JSON.stringify(json(checkpoint.entries))!==JSON.stringify(json(ledger.entries.slice(0,checkpoint.entries.length))))throw conflict();
              scope.check();await checkCurrent();return result(existing.context,order.revision,true);
            }
            if('mode' in options&&(!terminalSession||!['UnreleasedAborted','CancelConfirmed'].includes(options.mode)))throw conflict();
            const old=record,prepared='mode' in options?(options.mode==='UnreleasedAborted'?await prepareBrowserUnreleasedInventoryApprovalSession(writer,scope,verifier as UnreleasedInventoryVerifier,options):await prepareBrowserCancellationInventoryApprovalSession(writer,scope,verifier,options)):await prepareBrowserInventoryApprovalSession(writer,scope,verifier,options);if(prepared===null)return null;
            try{
              await checkCurrent();scope.check();prepared.check();if(record!==old)throw conflict();
              const orderRecord=await scope.prepare(prepared.ledger_json,prepared.check),copy=snapshot(current);
              copy.private_material.inventory_resolution=json({format:'purity-browser-inventory-checkpoint-v1',ledger_json:prepared.ledger_json});
              if(copy.private_material.recovery_origin===undefined)copy.private_material.recovery_origin=json(await recoveryOrigin(current,old.revision,old.epoch));
              copy.state.recovery_only=true;if(object(copy.runtime.control)&&object(copy.runtime.control.state))copy.runtime.control.state.recovery_only=true;
              const revision=increment(old.revision);validateInventoryCheckpoint(copy,verifier,revision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);await decrypt(key,this.id,nextRecord,this.#verifier);
              if(await prepared.revalidate()!==prepared.ledger_json)throw conflict();await checkCurrent();scope.check();prepared.check();if(record!==old)throw conflict();
              await new Promise<void>((resolve,reject)=>{
                const t=this.db.transaction('journals','readwrite',{durability:'strict'});if(t.durability!=='strict'){t.abort();reject(conflict());return;}
                const store=t.objectStore('journals'),a=store.get(this.id),b=store.get(scope.storage_key);let reads=0;
                const abort=()=>{try{t.abort();}catch(e){if(!(e instanceof DOMException)||e.name!=='InvalidStateError')throw e;}};
                const gate=()=>{assertHeld();scope.check();prepared.check();if(record!==old)throw conflict();};
                const ready=()=>{if(++reads!==2)return;try{
                  gate();if(JSON.stringify(json(a.result))!==JSON.stringify(json(old))||JSON.stringify(json(b.result))!==JSON.stringify(json(orderRecord.previous))){abort();return;}
                  const first=store.put(nextRecord,this.id),second=store.put(orderRecord.next,scope.storage_key);
                  for(const r of [first,second])r.onsuccess=()=>{try{gate();}catch{abort();}};
                }catch{abort();}};
                a.onsuccess=ready;b.onsuccess=ready;t.oncomplete=()=>resolve();t.onabort=()=>reject(conflict());
              });
              this.#knownRecord=nextRecord;record=nextRecord;current=copy;assertHeld();scope.check();prepared.check();scope.complete(orderRecord.next);return result(prepared.evidence.record.context,String(counter(prepared.original_order.revision)+1n),false);
            }finally{prepared.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        acceptPreReadyPeerAbort:(options:PreReadyPeerAbortOptions)=>{
          const captured=Object.freeze({...options,source:Object.freeze({...options.source})});
          const operation=(async()=>{
            await checkCurrent(true);captured.check?.();const old=record,verifier=preReadyPeerAbortVerifier(this.#verifier),prepared=preparePreReadyPeerAbort(current,verifier,old.revision,old.epoch,captured);
            if(prepared.next!==null){
              let copy=snapshot(prepared.next);
              if(copy.private_material.recovery_origin===undefined)copy.private_material.recovery_origin=await recoveryOrigin(current,old.revision,old.epoch);
              copy=snapshot(copy);const nextRevision=increment(old.revision);validatePreReadyPeerAbortHistory(copy,verifier,nextRevision,old.epoch);
              if(copy.private_material.terminal_controls!==undefined)validateTerminalControlHistory(copy,verifier,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await checkCurrent(true);captured.check?.();if(record!==old)throw conflict();
              await commitRecord(old,nextRecord,()=>{assertHeld();captured.check?.();if(record!==old)throw conflict();});
              record=nextRecord;current=copy;
            }
            assertHeld();captured.check?.();return {inner_event_id:prepared.inner_event_id,outer_event_id:prepared.outer_event_id,changed:prepared.changed};
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        checkReceiptSendPermission:async(id:string,now:string)=>{
          await checkCurrent(true);const verifier=this.#verifier as unknown as ReceiptTransportVerifier;return verifier.validate_browser_receipt_send_permission(JSON.stringify(current),record.revision,record.epoch,id,now);
        },
        stageReceiptSendAttempt:(options:ReceiptAttemptOptions)=>{
          const operation=receiptTransport(Object.freeze({...options,relay_urls:Object.freeze([...options.relay_urls])}),'attempt');pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageReceiptSendDelivery:(options:ReceiptDeliveryOptions)=>{
          const operation=receiptTransport(Object.freeze({...options}),'delivery');pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        reviewPublicReceiptDispatch:(options:PublicReceiptDispatchOptions)=>{const operation=publicTransport(options,'review');pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;},
        stagePublicReceiptSendAttempt:(options:PublicReceiptAttemptOptions)=>{const operation=publicTransport(options,'attempt');pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;},
        stagePublicReceiptSendOutcome:(options:PublicReceiptOutcomeOptions)=>{const operation=publicTransport(options,'outcome').then(()=>{});pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;},
        stagePublicReceiptPublication:(options:PublicReceiptPublicationOptions)=>{
          const captured={...options,parameters:structuredClone(options.parameters)};
          const operation=(async()=>{
            await checkCurrent(true);const old=record;let expected=old;
            const session=await preparePublicReceiptPublicationSession(writer,this.#verifier as unknown as PublicReceiptPublicationVerifier,{...captured,check:()=>{assertHeld();captured.check?.();if(record!==expected)throw conflict();}});
            if(session===null)return null;
            try{
              if(session.original.revision!==old.revision||canonicalJson(session.original.snapshot)!==canonicalJson(current))throw conflict();
              if(session.next!==null){
                const copy=snapshot(session.next),revision=increment(old.revision);validatePublicReceiptPublicationHistory(copy,this.#verifier as unknown as PublicReceiptPublicationVerifier,revision,old.epoch);
                const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);
                await session.revalidate();await checkCurrent(true);session.check();if(record!==old)throw conflict();
                await commitRecord(old,nextRecord,()=>{assertHeld();session.check();if(record!==old)throw conflict();});expected=nextRecord;record=nextRecord;current=copy;
              }
              assertHeld();session.check();return {event_id:session.record.event_id as string,reused:session.reused};
            }finally{session.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stagePublicReceiptSignature:(options:PublicReceiptSignatureOptions)=>{
          const captured={...options,parameters:structuredClone(options.parameters)};
          const operation=(async()=>{
            await checkCurrent(true);const old=record;let expected=old;
            const session=await preparePublicReceiptSignatureSession(writer,this.#verifier as unknown as PublicReceiptSignatureVerifier,{...captured,check:()=>{assertHeld();captured.check?.();if(record!==expected)throw conflict();}});
            if(session===null)return null;
            try{
              if(session.original.revision!==old.revision||canonicalJson(session.original.snapshot)!==canonicalJson(current))throw conflict();
              if(session.next!==null){
                const copy=snapshot(session.next),revision=increment(old.revision);validatePublicReceiptSignatureHistory(copy,this.#verifier as unknown as PublicReceiptSignatureVerifier,revision,old.epoch);
                const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);
                await session.revalidate();await checkCurrent(true);session.check();if(record!==old)throw conflict();
                await commitRecord(old,nextRecord,()=>{assertHeld();session.check();if(record!==old)throw conflict();});expected=nextRecord;record=nextRecord;current=copy;
              }
              assertHeld();session.check();return {event_id:JSON.parse(session.record.event_json as string).event_id,reused:session.reused};
            }finally{session.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageLocalReceiptProposal:(options:LocalReceiptOptions)=>{
          const captured={...options,parameters:structuredClone(options.parameters)};
          const operation=(async()=>{
            await checkCurrent(true);const old=record;let expected=old;
            const session=await prepareLocalReceiptProposalSession(writer,this.#verifier as unknown as LocalReceiptVerifier,{...captured,check:()=>{assertHeld();captured.check?.();if(record!==expected)throw conflict();}});
            if(session===null)return null;
            try{
              if(session.original.revision!==old.revision||canonicalJson(session.original.snapshot)!==canonicalJson(current))throw conflict();
              if(session.next!==null){
                const copy=snapshot(session.next),revision=increment(old.revision);validateLocalReceiptHistory(copy,this.#verifier as unknown as LocalReceiptVerifier,revision,old.epoch);
                const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);
                await session.revalidate();await checkCurrent(true);session.check();if(record!==old)throw conflict();
                await commitRecord(old,nextRecord,()=>{assertHeld();session.check();if(record!==old)throw conflict();});expected=nextRecord;record=nextRecord;current=copy;
              }
              assertHeld();session.check();const event=JSON.parse(session.record.event_json as string);return {action_id:event.event_id+':RECEIPT_PROPOSE',reused:session.reused};
            }finally{session.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        reviewSavedPublicReceiptPair:(options:PublicReceiptPairOptions)=>{
          const captured={...options,parameters:structuredClone(options.parameters)},operation=(async()=>{await checkCurrent(true);const old=record;return reviewSavedPublicReceiptPair(writer,this.#verifier as unknown as import('./watcher.js').WatchVerifier,{...captured,check:()=>{assertHeld();captured.check?.();if(record!==old)throw conflict();}});})();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        acceptPeerPublicReceipt:(options:PeerPublicReceiptOptions)=>{
          const captured={...options,source:structuredClone(options.source)},operation=(async()=>{
            await captured.sourceGuard?.();await checkCurrent(true);const old=record,verifier=this.#verifier as unknown as PeerPublicReceiptVerifier,clock=captured.clock??(()=>String(Math.floor(Date.now()/1000))),started=performance.now(),at=watchCounter(captured.now_utc);if(at>0xffffffffffffffffn-30n)throw conflict();let last=at;
            const live=()=>{assertHeld();captured.check?.();const now=clock(),n=watchCounter(now);if(captured.receive_public_receipts?.()!==true||record!==old||n<last||n>at+30n||performance.now()-started>=30000)throw conflict();last=n;verifier.validate_browser_peer_public_receipt(current.private_material.signed_context_json as string,current.private_material.local_author_pubkey as string,current.runtime.local_ready_json as string,captured.event_json,now);};
            live();const prepared=preparePeerPublicReceipt(current,verifier,old.revision,old.epoch,{...captured,check:live});
            if(prepared.next!==null){const copy=snapshot(prepared.next),revision=increment(old.revision);validatePeerPublicReceiptHistory(copy,verifier,revision,old.epoch);const nextRecord=await encrypt(key,this.id,old.epoch,revision,copy);await captured.sourceGuard?.();await checkCurrent(true);live();await commitRecord(old,nextRecord,live);record=nextRecord;current=copy;}
            await captured.sourceGuard?.();assertHeld();captured.check?.();if(captured.receive_public_receipts?.()!==true)throw conflict();return {event_id:prepared.event_id,changed:prepared.changed};
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        acceptPeerReceiptProposal:(options:PeerReceiptOptions)=>{
          const captured=Object.freeze({...options,source:Object.freeze({...options.source})});
          const operation=(async()=>{
            await checkCurrent(true);captured.check?.();const old=record,verifier=peerReceiptVerifier(this.#verifier),prepared=preparePeerReceiptProposal(current,verifier,old.revision,old.epoch,captured);
            if(prepared.next!==null){
              const copy=snapshot(prepared.next),nextRevision=increment(old.revision);validatePeerReceiptHistory(copy,verifier,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await checkCurrent(true);captured.check?.();if(record!==old)throw conflict();
              await commitRecord(old,nextRecord,()=>{assertHeld();captured.check?.();if(record!==old)throw conflict();});
              record=nextRecord;current=copy;
            }
            assertHeld();captured.check?.();return {inner_event_id:prepared.inner_event_id,outer_event_id:prepared.outer_event_id,changed:prepared.changed};
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        acceptPeerAbortAck:(options:PeerAbortAckOptions)=>{
          const captured=Object.freeze({...options,source:Object.freeze({...options.source})});
          const operation=(async()=>{
            await checkCurrent(true);captured.check?.();const old=record,verifier=peerAckVerifier(this.#verifier),prepared=preparePeerAbortAck(current,verifier,old.revision,old.epoch,captured);
            if(prepared.next!==null){
              const copy=snapshot(prepared.next),nextRevision=increment(old.revision);validatePeerAbortAckHistory(copy,verifier,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await checkCurrent(true);captured.check?.();if(record!==old)throw conflict();
              await commitRecord(old,nextRecord,()=>{assertHeld();captured.check?.();if(record!==old)throw conflict();});
              record=nextRecord;current=copy;
            }
            assertHeld();captured.check?.();
            return {inner_event_id:prepared.inner_event_id,outer_event_id:prepared.outer_event_id,changed:prepared.changed};
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageTerminalControl:(options:TerminalStageOptions)=>{
          const captured=Object.freeze({inner_event_json:options.inner_event_json,now_utc:options.now_utc,check:options.check});
          const operation=(async()=>{
            await checkCurrent(true);captured.check?.();if(!terminalSession)throw conflict();const old=record,verifier=terminalVerifier(this.#verifier);
            const prepared=prepareTerminalControl(current,verifier,old.revision,old.epoch,captured);
            if(prepared.next===null)return prepared.id;
            await commitTerminal(old,prepared.next,()=>captured.check?.());return prepared.id;
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        checkTerminalControlPermission:async(id:string,now:string)=>{
          await checkCurrent(true);if(!terminalSession)throw conflict();
          validateTerminalControlHistory(current,terminalVerifier(this.#verifier),record.revision,record.epoch);
          terminalAction(current,terminalVerifier(this.#verifier),id,now);
        },
        stageTerminalAttempt:(options:TerminalAttemptOptions)=>{
          const captured=Object.freeze({...options});const operation=(async()=>{
            await checkCurrent(true);captured.check?.();if(!terminalSession)throw conflict();const old=record;
            const copy=prepareTerminalAttempt(current,terminalVerifier(this.#verifier),old.revision,old.epoch,captured);
            await commitTerminal(old,copy,()=>captured.check?.());
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageTerminalDelivery:(options:TerminalDeliveryOptions)=>{
          const captured=Object.freeze({...options});const operation=(async()=>{
            await checkCurrent(true);captured.check?.();if(!terminalSession)throw conflict();const old=record;
            const copy=prepareTerminalDelivery(current,terminalVerifier(this.#verifier),old.revision,old.epoch,captured);
            if(copy!==null)await commitTerminal(old,copy,()=>captured.check?.());
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        authorizeWatchResume:(options:WatchResumeApprovalOptions)=>{
          const operation=(async()=>{
            await checkCurrent(true);const verifier=recoveryVerifier(this.#verifier),old=record;
            const prepared=await prepareBrowserWatchResumeAuthorization(writer,verifier,options);
            if(prepared===null)return null;
            try{
              await checkCurrent(true);if(record!==old)throw conflict();prepared.check();
              const copy=snapshot(current),existing=copy.private_material.recovery_authorizations;
              copy.private_material.recovery_authorizations=[...(Array.isArray(existing)?existing:[]),json(prepared.record)];
              projectWatchResume(copy,prepared.record);copy.state.recovery_only=false;
              if(!object(copy.runtime.control)||!object(copy.runtime.control.state))throw conflict();
              copy.runtime.control.state.recovery_only=false;
              const nextRevision=increment(old.revision);
              validateRecoveryAuthorizationHistory(copy,verifier,nextRevision,old.epoch);
              validateWatchResumeReference(copy,verifier,nextRevision,old.epoch);
              if(!verifier.BrowserSwapState.recover_watch_authorized)throw conflict();
              const control=verifier.BrowserSwapState.recover_watch_authorized(copy.private_material.signed_context_json as string,copy.private_material.local_author_pubkey as string,JSON.stringify(copy.runtime.control),JSON.stringify(prepared.record));
              try{if(JSON.stringify(json(JSON.parse(control.snapshot()).state))!==JSON.stringify(json(copy.state)))throw conflict();}finally{control.free();}
              if(prepared.record.body.watch_review.scope==='funded')projectManagedRefunds(copy,verifier,nextRevision,old.epoch,prepared.record.context);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await decrypt(key,this.id,nextRecord,this.#verifier);
              await prepared.revalidate();await checkCurrent(true);prepared.check();if(record!==old)throw conflict();
              await commitRecord(old,nextRecord,()=>{assertHeld();prepared.check();if(record!==old)throw conflict();});
              record=nextRecord;current=snapshot(copy);
              return Object.freeze({format:'purity-browser-watch-resume-result-v1' as const,context:prepared.record.context,revision:nextRevision,watch_reactivated:true as const,new_trades_allowed:false as const,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const});
            }finally{prepared.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        authorizeRecovery:(options:RecoveryApprovalOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>{
          if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh}),refresh=async()=>{guard?.check();await guard?.refresh();guard?.check();};
          const operation=(async()=>{
            await refresh();await checkCurrent(true);const verifier=recoveryVerifier(this.#verifier),old=record;
            const prepared=await prepareBrowserRecoveryAuthorization(writer,verifier,options);
            if(prepared===null)return null;
            try{
              await refresh();await checkCurrent(true);if(record!==old)throw conflict();prepared.check();
              const copy=snapshot(current),existing=copy.private_material.recovery_authorizations;
              copy.private_material.recovery_authorizations=[...(Array.isArray(existing)?existing:[]),json(prepared.record)];
              copy.state.recovery_only=false;
              if(copy.runtime.control===undefined&&prepared.record.body.review.format==='purity-browser-unfunded-recovery-review-v1'){
                const control=new verifier.BrowserSwapState(copy.private_material.signed_context_json as string,copy.private_material.local_author_pubkey as string);
                try{copy.runtime.control=json(JSON.parse(control.snapshot()));}finally{control.free();}
              }
              if(!object(copy.runtime.control)||!object(copy.runtime.control.state))throw conflict();
              copy.runtime.control.state.recovery_only=false;
              const nextRevision=increment(old.revision);
              validateRecoveryAuthorizationHistory(copy,verifier,nextRevision,old.epoch);
              if(!verifier.BrowserSwapState.recover_authorized)throw conflict();
              const control=verifier.BrowserSwapState.recover_authorized(copy.private_material.signed_context_json as string,copy.private_material.local_author_pubkey as string,JSON.stringify(copy.runtime.control),JSON.stringify(prepared.record));
              try{if(JSON.stringify(json(JSON.parse(control.snapshot()).state))!==JSON.stringify(json(copy.state)))throw conflict();}finally{control.free();}
              if(prepared.record.body.review.format==='purity-browser-recovery-review-v1')projectManagedRefunds(copy,verifier,nextRevision,old.epoch,prepared.record.context);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await decrypt(key,this.id,nextRecord,this.#verifier);
              await prepared.revalidate();await refresh();await checkCurrent(true);prepared.check();if(record!==old)throw conflict();
              await commitRecord(old,nextRecord,()=>{assertHeld();guard?.check();prepared.check();if(record!==old)throw conflict();});
              record=nextRecord;current=copy;
              return Object.freeze({format:'purity-browser-recovery-authorization-result-v1' as const,context:prepared.record.context,revision:nextRevision,recovery_reactivated:true as const,new_trades_allowed:false as const,funds_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const});
            }finally{prepared.close();}
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageFundingFee:(options:FundingFeeOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>{
          if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh});
          const operation=(async()=>{
            await checkCurrent(true);const verifier=fundingVerifier(this.#verifier),old=record,original=structuredClone(current);
            const check=async()=>{guard?.check();await guard?.refresh();await checkCurrent(true);if(record!==old)throw conflict();guard?.check();};
            const prepared=await prepareFundingFee(original,old.revision,old.epoch,verifier,options,check);
            await check();const copy=snapshot(original),existing=copy.private_material.funding_fee_candidates;
            copy.private_material.funding_fee_candidates=[...(Array.isArray(existing)?existing:[]),json(prepared.candidate)];
            if(prepared.candidate.review.kind==='CANCEL'){
              if(copy.private_material.funding_fee_termination===undefined)copy.private_material.funding_fee_termination=json({format:'purity-browser-funding-fee-termination-v1',candidate_context:prepared.candidate.context,reason:prepared.candidate.review.termination,terminated_at_utc:prepared.candidate.review.reviewed_at_utc});
              if(!copy.state.recovery_only&&copy.private_material.recovery_origin===undefined)copy.private_material.recovery_origin=json(await recoveryOrigin(original,old.revision,old.epoch));
              const control=verifier.BrowserSwapState.recover(original.private_material.signed_context_json as string,original.private_material.local_author_pubkey as string,JSON.stringify(original.runtime.control));
              try{copy.runtime.control=json(JSON.parse(control.snapshot()));copy.state=(copy.runtime.control as JsonObject).state as unknown as BrowserTradeState;}finally{control.free();}
              if(!object(copy.runtime.watch))throw conflict();
              const causes=validateWatchPauseCauses(copy.runtime.watch_pause_causes);
              if(copy.runtime.watch.paused===true&&causes.length===0)causes.push({reason:'LEGACY_UNKNOWN',leg:null,round:copy.runtime.watch.round as string,observed_at_utc:prepared.candidate.review.reviewed_at_utc as string,tip_hash:null});
              if(!causes.some(c=>c.reason==='FUNDING_TERMINATED'))causes.push({reason:'FUNDING_TERMINATED',leg:null,round:copy.runtime.watch.round as string,observed_at_utc:prepared.candidate.review.reviewed_at_utc as string,tip_hash:null});
              copy.runtime.watch.paused=true;copy.runtime.watch_pause_causes=json(validateWatchPauseCauses(causes));
            }
            const nextRevision=increment(old.revision);await validateFundingFeeHistory(copy,verifier,nextRevision,old.epoch);
            const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await prepared.revalidate();await check();
            await commitRecord(old,nextRecord,()=>{assertHeld();guard?.check();prepared.check();if(record!==old)throw conflict();});
            record=nextRecord;current=copy;await guard?.refresh();guard?.check();return structuredClone(prepared.candidate);
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        dispatchFundingFee:(options:FundingFeeDispatchOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>{
          if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh});
          const operation=(async()=>{
            await checkCurrent(true);const verifier=fundingVerifier(this.#verifier);let expected=record;
            const original=structuredClone(current),check=async()=>{guard?.check();await guard?.refresh();await checkCurrent(true);if(record!==expected)throw conflict();guard?.check();};
            return dispatchFundingFee(original,record.revision,record.epoch,verifier,options,check,async(field,value,gate,revalidate)=>{
              gate();await check();const old=record,copy=snapshot(current),existing=copy.private_material[field];
              copy.private_material[field]=[...(Array.isArray(existing)?existing:[]),json(value)];
              const nextRevision=increment(old.revision);await validateFundingFeeHistory(copy,verifier,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await revalidate();gate();await check();
              await commitRecord(old,nextRecord,()=>{assertHeld();guard?.check();gate();if(record!==old)throw conflict();});record=nextRecord;expected=nextRecord;current=copy;await guard?.refresh();guard?.check();
            });
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageParticipantRedeem:(options:ParticipantRedeemOptions)=>{
          const operation=(async()=>{
            await checkCurrent("participant-redeem");if(!this.#verifier)throw conflict();const old=record,original=structuredClone(current);
            const check=async()=>{await checkCurrent("participant-redeem");if(record!==old)throw conflict();};
            const prepared=await prepareParticipantRedeem(original,old.revision,old.epoch,this.#verifier,options,check);
            await check();const copy=snapshot(original),existing=copy.private_material.participant_redeems;
            copy.private_material.participant_redeems=[...(Array.isArray(existing)?existing:[]),json(prepared.candidate)];
            const nextRevision=increment(old.revision);await validateParticipantRedeemHistory(copy,this.#verifier,nextRevision,old.epoch);
            const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await prepared.revalidate();await check();
            await commitRecord(old,nextRecord,()=>{assertHeld();prepared.check();if(record!==old)throw conflict();});
            record=nextRecord;current=copy;return structuredClone(prepared.candidate);
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        dispatchParticipantRedeem:(options:ParticipantRedeemDispatchOptions)=>{
          const operation=(async()=>{
            await checkCurrent("participant-redeem");if(!this.#verifier)throw conflict();let expected=record;
            const original=structuredClone(current),check=async()=>{await checkCurrent("participant-redeem");if(record!==expected)throw conflict();};
            return dispatchParticipantRedeem(original,record.revision,record.epoch,this.#verifier,options,check,async(field,value,gate,revalidate)=>{
              gate();await check();const old=record,copy=snapshot(current),existing=copy.private_material[field];copy.private_material[field]=[...(Array.isArray(existing)?existing:[]),json(value)];
              const nextRevision=increment(old.revision);await validateParticipantRedeemHistory(copy,this.#verifier!,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await revalidate();gate();await check();
              await commitRecord(old,nextRecord,()=>{assertHeld();gate();if(record!==old)throw conflict();});record=nextRecord;expected=nextRecord;current=copy;
            });
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageInitiatorRedeem:(options:InitiatorRedeemOptions)=>{
          const operation=(async()=>{
            await checkCurrent("initiator-redeem");if(!this.#verifier)throw conflict();const old=record,original=structuredClone(current);
            const check=async()=>{await checkCurrent("initiator-redeem");if(record!==old)throw conflict();};
            const prepared=await prepareInitiatorRedeem(original,old.revision,old.epoch,this.#verifier,options,check);
            await check();const copy=snapshot(original),existing=copy.private_material.initiator_redeems;
            copy.private_material.initiator_redeems=[...(Array.isArray(existing)?existing:[]),json(prepared.candidate)];
            const nextRevision=increment(old.revision);await validateInitiatorRedeemHistory(copy,this.#verifier,nextRevision,old.epoch);
            const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await prepared.revalidate();await check();
            await commitRecord(old,nextRecord,()=>{assertHeld();prepared.check();if(record!==old)throw conflict();});
            record=nextRecord;current=copy;return structuredClone(prepared.candidate);
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        dispatchInitiatorRedeem:(options:InitiatorRedeemDispatchOptions)=>{
          const operation=(async()=>{
            await checkCurrent("initiator-redeem");if(!this.#verifier)throw conflict();let expected=record;
            const original=structuredClone(current),check=async()=>{await checkCurrent("initiator-redeem");if(record!==expected)throw conflict();};
            return dispatchInitiatorRedeem(original,record.revision,record.epoch,this.#verifier,options,check,async(field,value,gate,revalidate)=>{
              gate();await check();const old=record,copy=snapshot(current),existing=copy.private_material[field];copy.private_material[field]=[...(Array.isArray(existing)?existing:[]),json(value)];
              const nextRevision=increment(old.revision);await validateInitiatorRedeemHistory(copy,this.#verifier!,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);await revalidate();gate();await check();
              await commitRecord(old,nextRecord,()=>{assertHeld();gate();if(record!==old)throw conflict();});record=nextRecord;expected=nextRecord;current=copy;
            });
          })();pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        stageEmergencyRefund:(options:EmergencyRefundOptions,guard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>stageRefund(options,false,guard),
        stageRefundReplacement:(options:RefundReplacementOptions)=>stageRefund(options,true),
        dispatchEmergencyRefund:(options:EmergencyRefundDispatchOptions,sourceGuard?:Readonly<{check:()=>void;refresh:()=>Promise<void>}>)=>{
          if(sourceGuard!==undefined&&(typeof sourceGuard.check!=='function'||typeof sourceGuard.refresh!=='function'))throw conflict();const guard=sourceGuard===undefined?undefined:Object.freeze({check:sourceGuard.check,refresh:sourceGuard.refresh});
          const operation=(async()=>{
            guard?.check();await guard?.refresh();await checkCurrent("refund");if(!this.#verifier)throw conflict();
            let expected=record;
            const original=structuredClone(current),check=async()=>{guard?.check();await guard?.refresh();await checkCurrent("refund");if(record!==expected)throw conflict();guard?.check();};
            return dispatchEmergencyRefund(original,record.revision,record.epoch,this.#verifier,options,check,async(field,value,gate,revalidate)=>{
              gate();await check();const old=record,copy=snapshot(current),existing=copy.private_material[field];
              copy.private_material[field]=[...(Array.isArray(existing)?existing:[]),json(value)];
              const nextRevision=increment(old.revision);await validateEmergencyRefundHistory(copy,this.#verifier!,nextRevision,old.epoch);
              const nextRecord=await encrypt(key,this.id,old.epoch,nextRevision,copy);
              await revalidate();gate();await check();
              await commitRecord(old,nextRecord,()=>{assertHeld();guard?.check();gate();if(record!==old)throw conflict();});
              record=nextRecord;expected=nextRecord;current=copy;
            });
          })();
          pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;
        },
        commit: (expected: string, next: BrowserSwapSnapshot) => {
          const operation = (async () => {
            assertHeld();
            counter(expected);
            if (expected !== record.revision) throw conflict();
            let copy = snapshot(next);
            const old = record;
            transition(current, copy);
            if (!current.state.recovery_only && copy.state.recovery_only) {
              if(copy.private_material.recovery_origin===undefined)copy.private_material.recovery_origin = await recoveryOrigin(current, old.revision, old.epoch);
              copy = snapshot(copy);
            }
            if(copy.private_material.emergency_refunds!==undefined){if(!this.#verifier)throw conflict();await validateEmergencyRefundHistory(copy,this.#verifier,increment(expected),old.epoch);}
            if(copy.private_material.participant_redeems!==undefined){if(!this.#verifier)throw conflict();await validateParticipantRedeemHistory(copy,this.#verifier,increment(expected),old.epoch);}
            if(copy.private_material.initiator_redeems!==undefined){if(!this.#verifier)throw conflict();await validateInitiatorRedeemHistory(copy,this.#verifier,increment(expected),old.epoch);}
            if(copy.private_material.funding_fee_candidates!==undefined)await validateFundingFeeHistory(copy,fundingVerifier(this.#verifier),increment(expected),old.epoch);
            if(copy.private_material.managed_refunds!==undefined){if(!this.#verifier)throw conflict();validateManagedRefundProjection(copy,this.#verifier,increment(expected),old.epoch);}
            const nextRecord = await encrypt(key, this.id, old.epoch, increment(expected), copy);
            assertHeld();
            if (record !== old) throw conflict();
            await commitRecord(old, nextRecord, assertHeld);
            record = nextRecord; current = copy;
            return record.revision;
          })();
          pending.add(operation);
          operation.then(() => pending.delete(operation), () => pending.delete(operation));
          return operation;
        },
      });
      BrowserSwapJournal.#writers.add(writer);
      try { return await run(writer); }
      finally {
        BrowserSwapJournal.#writers.delete(writer);
        held = false;
        await Promise.allSettled([...pending]);
      }
    });
  }
}
