import {validateRefundFeeAssessment} from './refund-policy.js';
import {canonicalJson} from './canonical.js';
export type ChainTip = Readonly<{
  profile: string; chain: string; network: "regtest"; source: "browser_header_proof" | "electrum";
  tip_hash: string; height: string; mtp: string; block_time: string;
  chainwork: string; observed_at_utc: string; funds_authorized: false;
}>;
export type BrowserChainSnapshot = Readonly<{
  tip: ChainTip;
  evidence: Readonly<{ headers: readonly string[]; observed_at_utc: string;
    electrum?: Readonly<{tip: Readonly<Record<string, unknown>>; positions: readonly Readonly<{height: string; block_hash: string}>[]}> }>;
}>;
export type ChainTransactionProof = Readonly<{
  profile: string; txid: string; block_hash: string; height: string; confirmations: string;
  tip_hash: string; chainwork_delta: string;
  outputs: readonly Readonly<{ vout: string; amount_sat: string; script_pubkey: string }>[];
  utxo_status: "unknown"; funds_authorized: false;
}>;
export type ChainOutpointProof = Readonly<{
  profile: string; network: "regtest"; source: "browser_header_proof" | "electrum";
  txid: string; vout: string; amount_sat: string; script_pubkey: string; is_coinbase: boolean;
  creation_height: string; creation_block_hash: string; confirmations: string;
  tip_hash: string; tip_height: string; tip_chainwork: string;
  observed_at_utc: string; checked_at_utc: string; expires_at_utc: string;
  chain_status: "spent" | "no_confirmed_spend"; mempool_status: "unknown";
  spend: Readonly<{ txid: string; block_hash: string; height: string; confirmations: string }> | null;
  funds_authorized: false;
}>;
export type OutpointStatusHint = Readonly<{
  source: "core_outpoint_hint"; txid: string; vout: string;
  tip_hash: string; tip_height: string; tip_mtp: string; tip_chainwork: string;
  node_version: string; mempool_sequence: string; rbf: "always" | "unknown";
  chain_utxo: Readonly<{ amount_sat: string; script_pubkey: string; confirmations: string; coinbase: boolean }> | null;
  mempool_utxo: OutpointStatusHint["chain_utxo"];
  spend: Readonly<{ txid: string; wtxid: string; raw_hex: string }> | null;
  funds_authorized: false; broadcast_authorized: false;
}>;
export type ElectrumOutpointHint = Readonly<Pick<OutpointStatusHint,"txid"|"vout"|"tip_hash"|"tip_height"|"tip_mtp"|"tip_chainwork"|"funds_authorized"|"broadcast_authorized"> & {
  source:"electrum_outpoint_hint";node_version:null;chain_utxo:NonNullable<OutpointStatusHint["chain_utxo"]>;
}>;
type ElectrumPreimageHint=Readonly<{source:"electrum_outpoint_mempool_hint";profile_json:string;evidence:BrowserChainSnapshot["evidence"];max_age:string;outpoint:unknown}>;
export type MempoolPreimage=Readonly<{format:"purity-browser-mempool-preimage-v1";trade_id:string;agreement_id:string;accept_event_id:string;local_author_pubkey:string;leg:"first"|"second";chain_profile:string;funding_txid:string;funding_wtxid:string;funding_vout:string;secret_hash:string;secret_hex:string;spending_txid:string;spending_wtxid:string;node_hint:OutpointStatusHint|ElectrumPreimageHint;observed_at_utc:string;mempool_admission:"unverified_node_hint";funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type MempoolSnapshotHint = Readonly<{source:"core_mempool_snapshot_hint";tip_hash:string;tip_height:string;tip_mtp:string;tip_chainwork:string;
  node_version:string;mempool_sequence:string;rbf:"always"|"unknown";txids:readonly string[];funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
type ElectrumRecoveryMempool = Readonly<{
  pool:Readonly<Omit<MempoolSnapshotHint,"source"|"node_version"|"mempool_sequence"|"rbf"> & {
    source:"electrum_script_mempool";script_pubkey:string;wtxids:readonly string[];node_version:null;mempool_sequence:null;rbf:"unknown"
  }>;
  transactions:readonly Readonly<{source:"decoded_electrum_mempool_transaction";txid:string;wtxid:string;raw_hex:string;
    inputs:readonly Readonly<{txid:string;vout:string}>[];outputs:readonly Readonly<{vout:string;amount_sat:string;script_pubkey:string}>[];
    consensus_validated:false;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>[];
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;
}>;
export type RecoveryScriptObservation = Readonly<{format:"purity-browser-recovery-script-observation-v1";
  confirmed:ChainScriptDiscovery;mempool:ElectrumRecoveryMempool;
  mempool_matches:readonly Readonly<{txid:string;wtxid:string;vout:string;amount_sat:string;script_pubkey:string}>[];
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type RecoveryCandidate = Readonly<{action_id:string;kind:string;txid:string;raw_hex:string}>;
export type RecoveryCandidateScan = Readonly<{format:"purity-browser-recovery-candidates-v1";profile:string;start_height:string;
  tip_hash:string;tip_height:string;tip_mtp:string;tip_chainwork:string;observed_at_utc:string;checked_at_utc:string;expires_at_utc:string;
  candidates:readonly Readonly<{action_id:string;kind:string;txid:string;wtxid:string;candidate_digest:string;
    status:Readonly<{state:"confirmed";block_hash:string;height:string;confirmations:string}>|Readonly<{state:"local_mempool_hint"|"not_observed"}>}>[];
  pool_transactions_supplied:string;pool_completeness:"caller_must_verify";utxo_status:"unknown";
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type RecoveryCandidateObservation = Readonly<{format:"purity-browser-recovery-candidate-observation-v1";script:RecoveryScriptObservation;
  candidate_scan:RecoveryCandidateScan;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type RecoveryContractProof=Readonly<Omit<ChainScriptDiscovery,"matches"> & {
  format:"purity-browser-recovery-contract-v1";trade_id:string;agreement_id:string;accept_event_id:string;local_author_pubkey:string;
  leg:"first"|"second";outpoint_txid:string;outpoint_vout:string;binding_type:"frozen"|"notice";notice_event_id:string|null;
  status:"not_observed"|"confirmed_no_confirmed_spend"|"confirmed_spend_unchecked"|"confirmed_spent";
  funding:(Omit<ChainScriptMatch,"spend"> & {wtxid:string})|null;
  spend:Readonly<{txid:string;wtxid:string;block_hash:string;height:string;confirmations:string;parent_mtp:string;
    branch:"redeem"|"refund"|"unknown"|null;agreed_payment:boolean;secret_publicly_observed:boolean|null}>|null;
  broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type RecoveryPoolProof=Readonly<Omit<RecoveryContractProof,"format"|"status"|"funding"|"spend"> & {
  format:"purity-browser-recovery-pool-v1";tip_mtp:string;pool_transactions_supplied:string;
  pool_completeness:"caller_must_verify";mempool_admission:"unverified_node_hint";
  funding:Readonly<{txid:string;wtxid:string}>|null;
  spend:Readonly<{txid:string;wtxid:string;branch:"redeem"|"refund"|"unknown";agreed_payment:boolean;secret_publicly_observed:boolean;refund_mature:boolean}>|null}>;
export type RecoveryContractObservation=Readonly<{format:"purity-browser-recovery-contract-observation-v1";script:RecoveryScriptObservation;
  candidate_scan:RecoveryCandidateScan;contract:RecoveryContractProof;pool_contract:RecoveryPoolProof;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false}>;
export type SettlementChainPolicy=Readonly<{min_confirmations:string;min_chainwork_delta:string;max_recent_reorg_depth:string;max_age:string}>;
export type CancellationParameters=Readonly<{chain:SettlementChainPolicy;max_clock_uncertainty:string;clock_uncertainty_seconds:string;recent_reorg_depth:string}>;
export type CancellationLocation=Readonly<{height:string;block_hash:string}>;
export type CancellationReview={summary(now:string):string;verify_recorded_history(history:string,proofs:string,now:string):string;verify_journal_source(snapshot:string,source:string,now:string):string;inventory_resolution_request(ledger:string,binding:string,now:string):string;prepare_inventory_resolution(ledger:string,record:string,now:string):string;free():void};
export type CancellationAssessment=Readonly<{format:"purity-browser-cancellation-review-v1";context_id:string;source_digest:string;
  trade_id:string;agreement_id:string;accept_event_id:string;local_author_pubkey:string;leg:"first"|"second";profile:string;
  original_txid:string;cancel_txid:string;cancel_wtxid:string;cancel_block:string;cancel_height:string;tip_hash:string;tip_height:string;tip_chainwork:string;
  conflicting_inputs:readonly Readonly<{txid:string;vout:string}>[];confirmations:string;chainwork_delta:string;policy:CancellationParameters;
  checked_at_utc:string;expires_at_utc:string;utc_lower:string;utc_upper:string;observed_at_utc:string;decision:"passes_declared_cancellation_assumptions";
  reorg_history:"caller_must_verify"|"verified_supplied_recorded_paths";recorded_history_digest?:string;verified_reorg_floor?:string;unanchored_spend_count?:string;history_scope?:"supplied_records_only";
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;inventory_release_authorized:false;receipt_authorized:false}>;
export type SettlementParameters=Readonly<{policy:Readonly<{first:SettlementChainPolicy;second:SettlementChainPolicy;max_clock_uncertainty:string;max_first_amount:string;max_second_amount:string}>;
  first_recent_reorg_depth:string;second_recent_reorg_depth:string}>;
export type SettlementHistoryTip=Readonly<{tip_hash:string;tip_height:string;tip_chainwork:string;observed_at_utc:string}>;
export type SettlementLegHistory=Readonly<{anchors:readonly Readonly<{spending_txid:string;spending_block:string;spending_height:string;tip:SettlementHistoryTip}>[];
  prior_tip:SettlementHistoryTip|null;prior_tips?:readonly SettlementHistoryTip[];prior_reorg_depth:string;observation_fault:boolean;unanchored_spend_count:string}>;
export type SettlementRecordedHistory=Readonly<{first:SettlementLegHistory;second:SettlementLegHistory}>;
export type SettlementAssessment=Readonly<{format:"purity-browser-settlement-review-v1";context_id:string;trade_id:string;agreement_id:string;accept_event_id:string;local_author_pubkey:string;
  outcome:"redeemed"|"refunded";first:RecoveryContractProof;second:RecoveryContractProof;policy:SettlementParameters['policy'];first_recent_reorg_depth:string;second_recent_reorg_depth:string;
  decision:"passes_declared_fixed_path_settlement_assumptions";reorg_history:"caller_must_verify"|"verified_supplied_recorded_paths";
  recorded_history_digest?:string;first_verified_reorg_floor?:string;second_verified_reorg_floor?:string;first_unanchored_spend_count?:string;second_unanchored_spend_count?:string;history_scope?:"supplied_records_only";
  utc_lower:string;utc_upper:string;checked_at_utc:string;expires_at_utc:string;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;recovery_reactivated:false;inventory_release_authorized:false;receipt_authorized:false}>;
type SettlementLeg={free():void};
export type SettlementReview={prepare_wallet_receipt_event(seed:string,nonce:string,material:string,profiles:string,snapshot:string,request:string,now:string):string;sign_wallet_receipt_event(seed:string,nonce:string,material:string,profiles:string,snapshot:string,request:string,now:string,aux:string):string;public_receipt_publication_request(snapshot:string,now:string):string;prepare_public_receipt_publication(snapshot:string,request:string,now:string):string;public_receipt_dispatch_request(snapshot:string,id:string,now:string):string;prepare_public_receipt_send_attempt(snapshot:string,request:string,now:string):string;prepare_public_receipt_send_outcome(snapshot:string,request:string,now:string):string;public_receipt_signature_request(snapshot:string,nonce:string,lifetime:string,now:string):string;verify_public_receipt_signature(snapshot:string,request:string,event:string,now:string):string;local_receipt_proposal_request(snapshot:string,nonce:string,lifetime:string,now:string):string;verify_local_receipt_proposal(snapshot:string,request:string,event:string,now:string):string;prepare_receipt_body(now:string):string;verify_receipt_pair(first:string,second:string,now:string):string;review_saved_public_receipt_pair(snapshot:string,now:string):string;verify_journal_source(snapshot:string,source:string,now:string):string;finish(now:string):string;verify_recorded_history(history:string,proofs:string,now:string):string;inventory_resolution_request(ledger:string,binding:string,now:string):string;prepare_inventory_resolution(ledger:string,record:string,now:string):string;free():void};
export type MempoolPackageHint = Readonly<{source:"core_mempool_package_hint";txid:string;tip_hash:string;tip_height:string;tip_mtp:string;tip_chainwork:string;
  node_version:string;mempool_sequence:string;rbf:"always"|"unknown";base_fee_sat:string;package_fee_sat:string;package_count:string;funds_authorized:false;broadcast_authorized:false}>;
export type MempoolAncestorHint = Readonly<{source:"core_mempool_ancestors_hint";txid:string;tip_hash:string;tip_height:string;tip_mtp:string;tip_chainwork:string;
  node_version:string;mempool_sequence:string;rbf:"always"|"unknown";base_fee_sat:string;base_vsize:string;ancestor_fee_sat:string;ancestor_vsize:string;ancestor_count:string;funds_authorized:false;broadcast_authorized:false}>;
export type ChainScriptMatch = Readonly<{
  txid: string; vout: string; amount_sat: string; script_pubkey: string;
  creation_height: string; creation_block_hash: string; is_coinbase: boolean; confirmations: string;
  chain_status: "spent" | "no_confirmed_spend"; spend: ChainOutpointProof["spend"];
}>;
export type ChainScriptDiscovery = Readonly<{
  profile: string; network: "regtest"; source: "browser_header_proof" | "electrum";
  start_height: string; tip_hash: string; tip_height: string; tip_chainwork: string;
  observed_at_utc: string; checked_at_utc: string; expires_at_utc: string;
  matches: readonly ChainScriptMatch[];
  mempool_status: "unknown"; utxo_status: "unknown"; funds_authorized: false;
}>;
export type ElectrumScriptDiscovery = Readonly<Omit<ChainScriptDiscovery, "source"> & {source: "electrum"}>;
export type ElectrumTip = Readonly<{profile: string; chain: "bitcoin" | "purity"; hash: string; height: string}>;
export type ElectrumConfirmedOutput = Readonly<{txid:string; wtxid:string; height:string; block_hash:string;
  confirmations:string; amount_sat:string; script_pubkey:string}>;
export type FundingObservation = Readonly<Omit<ChainScriptDiscovery,"matches" | "source"> & {
  source: "browser_header_proof" | "electrum";
  format: "purity-browser-funding-observation-v1"; trade_id: string; agreement_id: string; accept_event_id: string; local_author_pubkey: string;
  leg: "first" | "second"; txid: string; wtxid: string; vout: string; amount_sat: string; script_pubkey: string;
  status: "not_observed" | "confirmed_no_confirmed_spend" | "confirmed_spent"; funding: (ChainScriptMatch & {confirmed_wtxid?:string}) | null;
  broadcast_authorized: false; secret_exposure_authorized: false;
}>;
export type FundingSpendObservation = Readonly<{format: "purity-browser-funding-spend-v1"; funding_observation: FundingObservation;
  spending_txid: string; spending_wtxid: string; spending_tx_hex: string; branch: "redeem" | "refund" | "unknown";
  agreed_payment: boolean; spend_parent_mtp: string; secret_hash: string; secret_hex: string | null; funds_authorized: false; secret_exposure_authorized: false}>;
export type FundingLifecycle = Readonly<{observation: FundingObservation; spend: FundingSpendObservation | null;
  pending_spend?: Readonly<{txid: string; wtxid: string; tx_hex: string}>}>;
export type RefundRecord = Readonly<{format:"purity-browser-refund-v1"; frozen_funding_txid:string; frozen_funding_wtxid:string;
  frozen_at_utc:string; request_json:string; funding_observation:FundingObservation; tip_mtp:string; refund_locktime:string;
  unsigned_tx_hex:string; signed_tx_hex:string; txid:string; wtxid:string; fee_sat:string; vsize:string; prepared_at_utc:string;
  funds_authorized:false; broadcast_authorized:false; secret_exposure_authorized:false}>;
export type RefundReview = {finish(now:string):string;free():void};
export type RefundPlan = Readonly<{format:"purity-browser-refund-plan-v1";frozen_funding_txid:string;frozen_funding_wtxid:string;
  frozen_at_utc:string;parameters_json:string;funding_observation:FundingObservation;tip_mtp:string;refund_locktime:string;
  spend_request_json:string;template:Readonly<Record<string,string>>;prepared_at_utc:string;expires_at_utc:string;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type IsolatedInputLocator = Readonly<{
  root_height: string; root_vout: string; outpoint_txid: string; outpoint_vout: string;
  steps: readonly Readonly<{ txid: string; height: string; next_output_vout: string }>[];
}>;
export type IsolationPolicy = Readonly<{ min_root_height: string; min_root_depth: string }>;
export type ChainIsolationProof = Readonly<{
  network: "regtest"; source: "browser_header_proof" | "electrum";
  outpoint_txid: string; outpoint_vout: string; amount_sat: string; script_pubkey: string;
  intended_profile: string; opposite_profile: string; intended_tip: string; opposite_tip: string;
  root_txid: string; root_height: string; intended_root_block: string; opposite_root_block: string;
  intended_root_depth: string; opposite_root_depth: string;
  checked_at_utc: string; expires_at_utc: string; utxo_status: "unknown"; funds_authorized: false;
}>;
export type IsolatedInputEvidence = Readonly<{
  ancestry: ChainIsolationProof; consumption: ChainOutpointProof;
  pending_spender?: Readonly<{txid:string;wtxid:string}>;
  checked_at_utc: string; expires_at_utc: string; mempool_status: "unknown"; funds_authorized: false;
}>;
export type SwapRevealAssessment = Readonly<{
  trade_id: string; agreement_id: string; accept_event_id: string;
  decision: "passes_declared_fixed_path_assumptions";
  first: Readonly<Record<string, string>>; second: Readonly<Record<string, string>>;
  policy: Readonly<Record<string, unknown>>;
  checked_at_utc: string; expires_at_utc: string; utc_lower: string; utc_upper: string;
  mempool_status: "unknown"; utxo_status: "unknown"; fee_assumption: "declared-budget-only";
  funds_authorized: false; secret_exposure_authorized: false;
}>;
export type RevealPlan = Readonly<{
  format: "purity-browser-reveal-plan-v1"; local_author_pubkey: string; risk: SwapRevealAssessment;
  signed_context_json: string;
  risk_request_json: string; spend_request_json: string; template: Readonly<Record<string,string>>;
  max_vsize: string; first_max_vsize: string; prepared_at_utc: string;
  funds_authorized: false; broadcast_authorized: false; secret_exposure_authorized: false;
}>;
export type RevealSignature = Readonly<Omit<RevealPlan,"format"> & {
  format: "purity-browser-reveal-signature-v1"; signature_hex: string; fee_sat: string; vsize: string; signature_checked_at_utc: string;
}>;
export type RevealReview={finish(now:string):string;verify_signature(signature:string,now:string):string;assemble_exposed(signature:string,secret:string,marker:string,now:string):string;free():void};
export type SwapFundingAssessment = Readonly<{
  decision: "passes_declared_fixed_path_funding_assumptions"; trade_id: string; agreement_id: string;
  leg: "first" | "second"; chain_profile: string; txid: string; wtxid: string; fee_sat: string; vsize: string;
  first: Readonly<Record<string, string>>; second: Readonly<Record<string, string>>;
  inputs: readonly ChainIsolationProof[]; first_funding: Readonly<Record<string, string>> | null;
  policy: Readonly<Record<string, string>>; checked_at_utc: string; expires_at_utc: string;
  mempool_status: "unknown"; utxo_status: "unknown"; funds_authorized: false; broadcast_authorized: false;
}>;
export type FundingFeePolicy = Readonly<{ target_blocks: string; min_sat_per_kvb: string; max_sat_per_kvb: string; require_estimate: boolean }>;
export type FeePolicyHint = Readonly<{
  source:"core_fee_policy_hint";requested_blocks:string;tip_hash:string;tip_height:string;tip_mtp:string;tip_chainwork:string;
  mempool_min_sat_per_kvb:string;relay_min_sat_per_kvb:string;estimate:Readonly<{blocks:string;sat_per_kvb:string}>|null;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;
}>;
export type ElectrumFeeQuote = Readonly<Pick<FeePolicyHint,"requested_blocks"|"tip_hash"|"tip_height"|"tip_mtp"|"tip_chainwork"|"estimate"|"funds_authorized"|"broadcast_authorized"|"secret_exposure_authorized"> & {source:"electrum_fee_quote"}>;
export type RevealFeeAssessment=Readonly<{
  plan:RevealPlan;node_hint:FeePolicyHint|ElectrumFeeQuote;fee_policy:FundingFeePolicy;fee_vsize_limit:string;
  effective_sat_per_kvb:string;required_fee_sat:string;
  funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;
}>;
export type CheckedRevealPreparation=Readonly<Omit<RevealFeeAssessment,"plan"|"node_hint">&{
  format:"purity-browser-checked-reveal-preparation-v1";signature:RevealSignature;
  initial_node_hint:FeePolicyHint|ElectrumFeeQuote;final_node_hint:FeePolicyHint|ElectrumFeeQuote;checked_at_utc:string;
}>;
export type FundingPolicyHint = Readonly<{
  source: "core_policy_hint" | "electrum_fee_policy"; txid: string; wtxid: string; vsize: string; fee_sat: string;
  tip_hash: string; tip_height: string; tip_chainwork: string; requested_blocks: string;
  estimate: Readonly<{ blocks: string; sat_per_kvb: string }> | null;
  mempool_acceptance: "allowed" | "not_requested"; funds_authorized: false; broadcast_authorized: false;
}>;
export type CheckedFundingAssessment = Readonly<{
  review: SwapFundingAssessment; node_hint: FundingPolicyHint; fee_policy: FundingFeePolicy;
  effective_sat_per_kvb: string; required_fee_sat: string; checked_at_utc: string; expires_at_utc: string;
  funds_authorized: false; broadcast_authorized: false;
}>;
export type CheckedRefundAssessment = Readonly<{record:RefundRecord;node_hint:FundingPolicyHint|FeePolicyHint;fee_policy:FundingFeePolicy;
  effective_sat_per_kvb:string;required_fee_sat:string;checked_at_utc:string;expires_at_utc:string;
  funds_authorized:false;broadcast_authorized:false}>;
export type FirstRedeemRecord=Readonly<{format:"purity-browser-first-redeem-v1";exposure_id:string;signed_tx_hex:string;txid:string;wtxid:string;fee_sat:string;vsize:string;assembled_at_utc:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type ParticipantRedeemPlan=Readonly<{format:"purity-browser-participant-redeem-plan-v1";trade_id:string;agreement_id:string;local_author_pubkey:string;frozen_funding_txid:string;frozen_funding_wtxid:string;frozen_at_utc:string;knowledge_id:string;secret_hash:string;first_notice_event_id:string;parameters:Readonly<{policy:Readonly<{require_mempool:boolean;require_replacement:boolean}>}>;target:Readonly<Record<string,string>>;spend_request_json:string;template:Readonly<Record<string,string>>;required_headroom_seconds:string;refund_race:boolean;max_vsize:string;prepared_at_utc:string;expires_at_utc:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type ParticipantRedeemRecord=Readonly<{format:"purity-browser-participant-redeem-v1";plan:ParticipantRedeemPlan;signature_hex:string;signed_tx_hex:string;txid:string;wtxid:string;secret_hash:string;fee_sat:string;vsize:string;assembled_at_utc:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type ParticipantRedeemReview={finish(now:string):string;verify_signature(signature:string,now:string):string;assemble(signature:string,now:string):string;free():void};
export type CheckedParticipantRedeem=Readonly<{plan:ParticipantRedeemPlan;node_hint:OutpointStatusHint|ElectrumOutpointHint;fee_hint:FeePolicyHint|ElectrumFeeQuote;fee_policy:FundingFeePolicy;effective_sat_per_kvb:string;required_fee_sat:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;
export type InitiatorRedeemPlan=Readonly<Omit<ParticipantRedeemPlan,"format"|"first_notice_event_id">&{format:"purity-browser-initiator-redeem-plan-v1";second_notice_event_id:string}>;
export type InitiatorRedeemRecord=Readonly<Omit<ParticipantRedeemRecord,"format"|"plan">&{format:"purity-browser-initiator-redeem-v1";plan:InitiatorRedeemPlan}>;
export type CheckedInitiatorRedeem=Readonly<Omit<CheckedParticipantRedeem,"plan">&{plan:InitiatorRedeemPlan}>;
export type FundingBroadcastOutcome = Readonly<{ state: "accepted" | "rejected" | "unknown"; txid: string; code?: number }>;
export type FundingSender = (beforeSend: () => Promise<void>, check: () => void) => Promise<FundingBroadcastOutcome>;
type OutpointScan = { finish(now: string): string; free(): void };
type PoolScan = {observe_mempool(txid:string,wtxid:string,raw:string):void;confirmed_observation():string;finish(now:string):string;free():void};
type CandidateScan = { observe_mempool(txid:string,wtxid:string,raw:string):void;
  indexed_requests():string;observe_indexed(observation:string):void;finish(now:string):string;free():void };
export type FundingReview = {
  add_electrum_input(evidence: string, now: string): void; add_electrum_first_funding(evidence: string, height: string, now: string): void;
  recheck_electrum_funding(evidence: string, now: string): void;
  finish(now: string): string; free(): void };
export type ChainVerifier = {
  validate_browser_funding_notice?(context:string,actor:string,event:string,at:string):string;
  BrowserCancellationReview?:new(request:string,profile:string,evidence:string,inclusion:string,policy:string,now:string)=>CancellationReview;
  validate_browser_recovery_binding?(context:string,actor:string,binding:string,now:string):string;
  create_browser_electrum_settlement_leg?(context:string,actor:string,binding:string,proof:string,now:string):SettlementLeg;
  BrowserSettlementReview?:new(context:string,actor:string,request:string,first:SettlementLeg,second:SettlementLeg)=>SettlementReview;
  build_browser_funding_fee?(context:string,request:string,actor:string,at:string,parameters:string):string;
  finalize_browser_funding_fee?(context:string,request:string,actor:string,at:string,parameters:string,unsigned:string,signatures:string):string;
  BrowserRecoveryPoolScan?:{
    from_electrum(context:string,actor:string,binding:string,proof:string,now:string):PoolScan;
  };
  BrowserRecoveryCandidateScan?:new(profile:string,evidence:string,now:string,age:string,request:string)=>CandidateScan;
  BrowserParticipantRedeemPlan?:new(context:string,request:string,owner:string,knowledge:string,parameters:string,scan:OutpointScan,now:string)=>ParticipantRedeemReview;
  BrowserInitiatorRedeemPlan?:new(context:string,request:string,owner:string,knowledge:string,notice:string,parameters:string,scan:OutpointScan,now:string)=>ParticipantRedeemReview;
  validate_browser_initiator_redeem?(context:string,request:string,actor:string,at:string,knowledge:string,notice:string,record:string):string;
  validate_browser_participant_redeem?(context:string,request:string,actor:string,at:string,knowledge:string,record:string):string;
  validate_browser_mempool_response(raw:string):string;
  decode_electrum_mempool_transaction(raw:string,txid:string,wtxid:string):string;
  observe_browser_mempool_preimage(context:string,request:string,actor:string,frozenAt:string,hint:string,now:string):string;
  verify_browser_spender(raw: string, txid: string, wtxid: string, fundingTxid: string, vout: string): boolean;
  validate_swap_agreement(order:string,take:string,accept:string,limits:string,now:string):string;
  validate_frozen_browser_funding(context:string,request:string,actor:string,frozenAt:string):string;
  BrowserRefundReview: {
    from_electrum(context:string,frozenRequest:string,actor:string,frozenAt:string,request:string,source:string,now:string):RefundReview;
  };
  BrowserRefundPlan: {
    from_electrum(context:string,frozenRequest:string,actor:string,frozenAt:string,parameters:string,source:string,now:string):RefundReview;
  };
  inspect_electrum_script_history?(script: string, start: string, tip: string, observations: string): string;
  inspect_electrum_coinbase?(raw: string, height: string, vout: string): string;
  inspect_electrum_spend_output?(raw: string, vout: string, previousTxid: string, previousVout: string): string;
  verify_browser_chain(profile: string, evidence: string, now: string, age: string): string;
  verify_browser_electrum_isolated_input(profile: string, evidence: string, oppositeProfile: string, oppositeEvidence: string, now: string, age: string, request: string): string;
  verify_browser_electrum_cpfp_change(profile:string,evidence:string,now:string,age:string,parent:string,outpoint:string):string;
  verify_browser_electrum_unspent_output(profile:string,evidence:string,now:string,age:string,request:string):string;
  verify_browser_electrum_transaction(profile:string,evidence:string,reported:string,txid:string,height:string,now:string,age:string):string;
  verify_browser_electrum_outpoint(profile:string,evidence:string,now:string,age:string,request:string):string;
  BrowserOutpointScan: {
    from_electrum_unspent(profile:string,evidence:string,now:string,age:string,request:string):OutpointScan;
  };
  observe_electrum_browser_funding(context: string, request: string, actor: string, frozenAt: string, profile: string, proof: string, now: string): string;
  assess_swap_reveal(context: string, request: string, first: OutpointScan, second: OutpointScan): string;
  BrowserRevealPlan: new(context:string,actor:string,risk:string,spend:string,first:OutpointScan,second:OutpointScan)=>RevealReview;
  BrowserFundingReview: new (context: string, request: string, firstProfile: string, firstEvidence: string, secondProfile: string, secondEvidence: string, actor: string) => FundingReview;
};
export type BrowserChainConfig = {
  endpoint: string; profile_json: string; expected_profile_id: string;
  max_age_seconds: string; timeout_ms?: number; max_headers?: number;
  required_chain_source?: 'electrum';
};
type Request = {op: "tip"}
  | {op: "electrum_script_history"; script_pubkey: string; from_height: string; expected_tip_hash: string}
  | {op: "electrum_script_mempool"; script_pubkey: string; expected_tip_hash: string}
  | {op: "electrum_script_transaction"; script_pubkey: string; txid: string; expected_tip_hash: string}
  | {op: "electrum_positions"; heights: readonly string[]; expected_tip_hash: string}
  | {op: "electrum_coinbase"; height: string; expected_tip_hash: string}
  | {op: "electrum_transaction"; txid: string; height: string; expected_tip_hash: string}
  | {op: "electrum_fee"; blocks: string; expected_tip_hash: string}
  | {op: "electrum_funding_broadcast"; raw: string; txid: string; wtxid: string; expected_tip_hash: string}
  | {op: "electrum_refund_broadcast" | "electrum_redeem_broadcast" | "electrum_cancel_broadcast"; raw: string; txid: string; wtxid: string; fee_sat: string; expected_tip_hash: string}
  | {op: "electrum_cpfp_broadcast"; raw: string; txid: string; wtxid: string; parent_wtxid: string; fee_sat: string; expected_tip_hash: string}
  | {op: "electrum_outpoint"; script_pubkey: string; txid: string; vout: string; expected_tip_hash: string};
type ReadGate = { signal: AbortSignal; remainingBytes?:number; check(): void };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalid chain object");
  return value as Record<string, unknown>;
}
function freezeReveal<T>(value:T):T {
  if(value&&typeof value==="object") {for(const nested of Object.values(value))freezeReveal(nested);Object.freeze(value);}
  return value;
}
function uint(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value) || value.length > 20) throw Error("noncanonical chain integer");
  const n = BigInt(value);
  if (n > 0xffffffffffffffffn) throw Error("chain integer overflow");
  return n;
}
function hex(value: unknown, digits: number): string {
  if (typeof value !== "string" || value.length !== digits || !/^[0-9a-f]+$/.test(value)) throw Error("invalid chain hash or header field");
  return value;
}
function number(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw Error("invalid header numeric field");
  return value;
}

export class BrowserChainBackend {
  readonly #endpoint: string;
  readonly #profile: string;
  readonly #id: string;
  readonly #age: string;
  readonly #timeout: number;
  readonly #wasm: ChainVerifier;
  readonly #fetch: typeof fetch;
  readonly #clock: () => string;
  readonly #owned = new WeakSet<BrowserChainSnapshot>();
  readonly #indexTips = new WeakMap<ElectrumTip, bigint>();

  constructor(config: BrowserChainConfig, verifier: ChainVerifier, fetcher: typeof fetch = globalThis.fetch.bind(globalThis), clock = () => String(Math.floor(Date.now() / 1000))) {
    const url = new URL(config.endpoint);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:" || (local && url.protocol === "http:"))) throw Error("invalid chain endpoint");
    this.#id = hex(config.expected_profile_id, 64);
    if (typeof config.profile_json !== "string" || new TextEncoder().encode(config.profile_json).length > 32768) throw Error("invalid local chain profile");
    const profile = object(JSON.parse(config.profile_json));
    if (profile.network !== "regtest" || profile.runtime_enabled !== true) throw Error("regtest profile required");
    const anchor = uint(object(profile.identity).anchor_height as string);
    if (anchor === 0n || anchor > 0xffffffffn) throw Error("invalid regtest anchor height");
    if (uint(config.max_age_seconds) === 0n) throw Error("positive observation age required");
    this.#timeout = number(config.timeout_ms ?? 30000, 1, 120000);
    this.#endpoint = url.href; this.#profile = config.profile_json; this.#age = config.max_age_seconds;
    this.#wasm = verifier; this.#fetch = fetcher; this.#clock = clock;
  }

  async #read<T>(action: (gate: ReadGate) => Promise<T>, parent?: AbortSignal, budget = this.#timeout): Promise<T> {
    const controller = new AbortController();
    const deadline = performance.now() + budget;
    const abort = () => controller.abort();
    parent?.addEventListener("abort", abort, { once: true });
    if (parent?.aborted) abort();
    const timer = setTimeout(abort, budget);
    const gate = { signal: controller.signal, check() {
      if (controller.signal.aborted || performance.now() >= deadline) throw Error("chain read cancelled or timed out");
    } };
    try { gate.check(); const result = await action(gate); gate.check(); return result; }
    finally { clearTimeout(timer); parent?.removeEventListener("abort", abort); controller.abort(); }
  }

  async #query(request: Request, gate: ReadGate, decode: (raw:string)=>unknown = JSON.parse): Promise<unknown> {
    gate.check();
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", mode: "cors", credentials: "omit", redirect: "error", cache: "no-store",
      referrerPolicy: "no-referrer", headers: { "content-type": "application/json" },
      body: JSON.stringify(request), signal: gate.signal,
    });
    gate.check();
    if (!response.ok || response.redirected || (response.url && response.url !== this.#endpoint) || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !response.body) throw Error("chain response rejected");
    const limit = request.op === "electrum_outpoint" || request.op === "electrum_script_mempool" ? 16_002_048 :
      request.op === "electrum_script_history" || request.op === "electrum_coinbase" || request.op === "electrum_transaction" ? 8_001_024 : request.op === "electrum_script_transaction" ? 1_048_576 : 32768;
    const declared = response.headers.get("content-length");
    if (declared !== null && uint(declared) > BigInt(limit)) {
      void response.body.cancel().catch(() => {}); throw Error("oversized chain response");
    }
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) {
        const part = await reader.read(); gate.check();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) throw Error("oversized chain response");
        if(gate.remainingBytes!==undefined){
          if(part.value.byteLength>gate.remainingBytes)throw Error("cumulative recovery read budget exceeded");
          gate.remainingBytes-=part.value.byteLength;
        }
        chunks.push(part.value);
      }
    } catch (error) { void reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const value = object(decode(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (Object.keys(value).sort().join(",") !== "network,profile,result,version" || value.version !== "experimental-1" || value.profile !== this.#id || value.network !== "regtest") throw Error("chain response identity mismatch");
    gate.check(); return value.result;
  }

  async #tip(gate: ReadGate): Promise<{ hash: string; height: number }> {
    const value = object(await this.#query({ op: "tip" }, gate));
    if (value.chain !== "regtest") throw Error("wrong chain network");
    if (value.source !== "electrum") throw Error("regtest chain state requires Electrum");
    const anchor = uint(object(object(JSON.parse(this.#profile)).identity).anchor_height as string);
    return { hash: hex(value.bestblockhash, 64), height: number(value.blocks, Number(anchor), 0xffffffff) };
  }

  async getElectrumTip(signal?: AbortSignal, _requiredSource?: 'electrum'): Promise<ElectrumTip> {
    return this.#read(async gate => {
      const observed = uint(this.#clock());
      const {hash, height} = await this.#tip(gate);
      const chain = object(JSON.parse(this.#profile)).chain;
      if (chain !== "bitcoin" && chain !== "purity") throw Error("invalid Electrum chain");
      const tip = Object.freeze({profile: this.#id, chain, hash, height: String(height)});
      this.#indexTips.set(tip, observed);
      return tip;
    }, signal);
  }

  async getElectrumPositions(tip: ElectrumTip, heights: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, string>> {
    const observed = this.#indexTips.get(tip);
    if (observed === undefined) throw Error("Electrum snapshot does not belong to this reader");
    const expires = observed + uint(this.#age), requested = [...heights];
    if (!requested.length || requested.length > 128 || new Set(requested).size !== requested.length ||
        requested.some(height => uint(height) > uint(tip.height)))
      throw Error("invalid Electrum position request");
    return this.#read(async gate => {
      const before = uint(this.#clock());
      if (before < observed || before > expires) throw Error("Electrum snapshot expired");
      const result = object(await this.#query({op: "electrum_positions", heights: requested, expected_tip_hash: tip.hash}, gate));
      if (result.tip_hash !== tip.hash || result.tip_height !== tip.height ||
          !Array.isArray(result.positions) || result.positions.length !== requested.length)
        throw Error("Electrum position tip mismatch");
      const positions = new Map<string, string>();
      for (const [i, value] of result.positions.entries()) {
        const position = object(value), height = requested[i];
        if (position.height !== height) throw Error("Electrum height mismatch");
        positions.set(height, hex(position.block_hash, 64));
      }
      const now = uint(this.#clock());
      if (now < before || now > expires) throw Error("Electrum snapshot expired");
      return positions;
    }, signal);
  }

  async getElectrumCoinbase(tip: ElectrumTip, height: string, vout: string, signal?: AbortSignal): Promise<ElectrumConfirmedOutput> {
    const observed = this.#indexTips.get(tip);
    if (observed === undefined) throw Error("Electrum snapshot does not belong to this reader");
    const expires = observed + uint(this.#age), at = uint(height), tipHeight = uint(tip.height);
    const inspect = this.#wasm.inspect_electrum_coinbase;
    if (!inspect || at === 0n || at > tipHeight || uint(vout) > 0xffffffffn)
      throw Error("invalid Electrum coinbase request");
    return this.#read(async gate => {
      const before = uint(this.#clock());
      if (before < observed || before > expires) throw Error("Electrum snapshot expired");
      const result = object(await this.#query({op:"electrum_coinbase",height,expected_tip_hash:tip.hash}, gate));
      const reported = object(result.tip), transaction = object(result.transaction), location = object(transaction.location);
      const confirmations = String(tipHeight - at + 1n);
      if (result.format !== "regtest-electrum-coinbase-v1" || reported.hash !== tip.hash || reported.height !== tip.height ||
          location.status !== "confirmed" || location.height !== height || location.confirmations !== confirmations ||
          typeof transaction.tx_hex !== "string")
        throw Error("Electrum coinbase position mismatch");
      const block_hash = hex(location.block_hash, 64);
      if (height === tip.height && block_hash !== tip.hash) throw Error("Electrum coinbase position mismatch");
      const decoded = object(JSON.parse(inspect(transaction.tx_hex, height, vout)));
      if (decoded.txid !== transaction.txid || decoded.wtxid !== transaction.wtxid)
        throw Error("Electrum coinbase identity mismatch");
      const now = uint(this.#clock());
      if (now < before || now > expires) throw Error("Electrum snapshot expired");
      return Object.freeze({...decoded, block_hash, height, confirmations}) as ElectrumConfirmedOutput;
    }, signal);
  }

  async getElectrumSpendOutput(tip: ElectrumTip, previous: ElectrumConfirmedOutput, previousVout: string,
      step: IsolatedInputLocator["steps"][number], signal?: AbortSignal): Promise<ElectrumConfirmedOutput> {
    const observed = this.#indexTips.get(tip);
    if (observed === undefined) throw Error("Electrum snapshot does not belong to this reader");
    const expires = observed + uint(this.#age), expected = {...step}, parent = {...previous};
    const at = uint(expected.height), tipHeight = uint(tip.height), inspect = this.#wasm.inspect_electrum_spend_output;
    hex(expected.txid, 64); hex(parent.txid, 64);
    if (!inspect || at < uint(parent.height) || at > tipHeight || uint(previousVout) > 0xffffffffn ||
        uint(expected.next_output_vout) > 0xffffffffn || !/^(?:[0-9a-f]{2}){1,10000}$/.test(parent.script_pubkey))
      throw Error("invalid Electrum spend request");
    return this.#read(async gate => {
      const before = uint(this.#clock());
      if (before < observed || before > expires) throw Error("Electrum snapshot expired");
      const result = object(await this.#query({op:"electrum_outpoint",script_pubkey:parent.script_pubkey,
        txid:parent.txid,vout:previousVout,expected_tip_hash:tip.hash}, gate));
      const reported = object(result.tip), funding = object(result.funding), parentLocation = object(funding.location);
      const spender = object(result.spender), location = object(spender.location);
      const confirmations = String(tipHeight - at + 1n);
      if (result.format !== "regtest-electrum-outpoint-v1" || reported.hash !== tip.hash || reported.height !== tip.height ||
          result.txid !== parent.txid || result.vout !== previousVout || result.script_pubkey !== parent.script_pubkey ||
          funding.txid !== parent.txid || funding.wtxid !== parent.wtxid || parentLocation.status !== "confirmed" ||
          parentLocation.block_hash !== parent.block_hash || parentLocation.height !== parent.height ||
          parentLocation.confirmations !== parent.confirmations ||
          spender.txid !== expected.txid || location.status !== "confirmed" || location.height !== expected.height ||
          location.confirmations !== confirmations || typeof spender.tx_hex !== "string")
        throw Error("Electrum spend position mismatch");
      const block_hash = hex(location.block_hash, 64);
      if (expected.height === tip.height && block_hash !== tip.hash ||
          expected.height === parent.height && block_hash !== parent.block_hash)
        throw Error("Electrum spend position mismatch");
      const decoded = object(JSON.parse(inspect(spender.tx_hex, expected.next_output_vout, parent.txid, previousVout)));
      if (decoded.txid !== spender.txid || decoded.wtxid !== spender.wtxid) throw Error("Electrum spend identity mismatch");
      const now = uint(this.#clock());
      if (now < before || now > expires) throw Error("Electrum snapshot expired");
      return Object.freeze({...decoded, block_hash, height:expected.height, confirmations}) as ElectrumConfirmedOutput;
    }, signal);
  }

  async discoverElectrumScript(tip: ElectrumTip, script: string, start: string, signal?: AbortSignal): Promise<ElectrumScriptDiscovery> {
    const observed = this.#indexTips.get(tip);
    if (observed === undefined) throw Error("Electrum snapshot does not belong to this reader");
    return this.#read(gate=>this.#readCurrentElectrumScript(tip,observed,script,start,gate),signal);
  }

  async #readCurrentElectrumScript(tip:Pick<ElectrumTip,"hash"|"height">,observed:bigint,script:string,start:string,gate:ReadGate):Promise<ElectrumScriptDiscovery>{
    const result=await this.#discoverElectrumScript(tip,observed,script,start,gate);
    const current=await this.#tip(gate),now=uint(this.#clock());
    if(current.hash!==tip.hash||String(current.height)!==tip.height)throw Error("Electrum script tip changed");
    if(now<uint(result.checked_at_utc)||now>uint(result.expires_at_utc))throw Error("Electrum snapshot expired");
    return Object.freeze({...result,checked_at_utc:String(now)});
  }

  async #discoverElectrumScript(tip:Pick<ElectrumTip,"hash"|"height">,observed:bigint,script:string,start:string,gate:ReadGate):Promise<ElectrumScriptDiscovery>{
    const height = uint(tip.height), from = uint(start), expires = observed + uint(this.#age);
    const inspect = this.#wasm.inspect_electrum_script_history;
    if (!inspect || !/^(?:[0-9a-f]{2}){1,10000}$/.test(script) || from === 0n || from > height)
      throw Error("invalid Electrum script request");
    const before = uint(this.#clock());
    if (before < observed || before > expires) throw Error("Electrum snapshot expired");
    const response = object(await this.#query({op: "electrum_script_history", script_pubkey: script,
      from_height: start, expected_tip_hash: tip.hash}, gate));
    const reported = object(response.tip);
    if (reported.hash !== tip.hash || reported.height !== tip.height) throw Error("Electrum tip changed during script discovery");
    if (response.format !== "regtest-electrum-script-history-v1" || response.script_pubkey !== script ||
        response.from_height !== start || response.next_height !== String(height + 1n) ||
        !Array.isArray(response.transactions))
      throw Error("Electrum script history binding mismatch");
    if (response.transactions.length > 16384) throw Error("Electrum script history is too large");
    const indexed = JSON.parse(inspect(script, start, tip.height, JSON.stringify(response.transactions))) as
      (Omit<ChainScriptMatch, "spend"> & {wtxid: string; spend: (NonNullable<ChainScriptMatch["spend"]> & {wtxid: string}) | null})[];
    const matches: ChainScriptMatch[] = indexed.map(({wtxid: _wtxid, spend, ...match}) => ({
      ...match, spend: spend && {txid: spend.txid, block_hash: spend.block_hash, height: spend.height, confirmations: spend.confirmations},
    }));
    const now = uint(this.#clock());
    if (now < before || now > expires) throw Error("Electrum snapshot expired");
    gate.check();
    return freezeReveal({profile: this.#id, network: "regtest", source: "electrum", start_height: start,
      tip_hash: tip.hash, tip_height: tip.height, tip_chainwork: hex(reported.chainwork, 64),
      observed_at_utc: String(observed), checked_at_utc: String(now), expires_at_utc: String(expires), matches,
      mempool_status: "unknown", utxo_status: "unknown", funds_authorized: false});
  }

  #verified(snapshot: BrowserChainSnapshot, now: string): ChainTip {
    const result = object(JSON.parse(this.#wasm.verify_browser_chain(this.#profile, JSON.stringify(snapshot.evidence), now, this.#age)));
    if (result.profile !== this.#id || result.tip_hash !== snapshot.tip.tip_hash || result.height !== snapshot.tip.height ||
        result.network !== "regtest" || result.source !== snapshot.tip.source || result.funds_authorized !== false) throw Error("verified snapshot binding mismatch");
    return result as ChainTip;
  }

  async #indexedSnapshot(hash: string, height: string, observed: string, heights: readonly string[], gate: ReadGate): Promise<BrowserChainSnapshot> {
    const anchor = object(object(JSON.parse(this.#profile)).identity).anchor_height as string;
    const requested = [...new Set([anchor, height, ...heights])];
    if (requested.length > 128 || requested.some(at => uint(at) > uint(height)))
      throw Error("Electrum snapshot positions exceed limit");
    const result = object(await this.#query({op: "electrum_positions", heights: requested, expected_tip_hash: hash}, gate));
    const reported = object(result.tip);
    if (result.tip_hash !== hash || result.tip_height !== height || reported.hash !== hash ||
        reported.height !== height || !Array.isArray(result.positions) || result.positions.length !== requested.length)
      throw Error("Electrum snapshot tip mismatch");
    const positions = result.positions.map((value, i) => {
      const position = object(value);
      if (position.height !== requested[i]) throw Error("Electrum snapshot position mismatch");
      return {height: requested[i], block_hash: hex(position.block_hash, 64)};
    });
    const evidence = freezeReveal({headers: [], observed_at_utc: observed, electrum: {tip: reported, positions}});
    const tip = object(JSON.parse(this.#wasm.verify_browser_chain(this.#profile, JSON.stringify(evidence), this.#clock(), this.#age)));
    if (tip.profile !== this.#id || tip.tip_hash !== hash || tip.height !== height ||
        tip.network !== "regtest" || tip.source !== "electrum" || tip.funds_authorized !== false) throw Error("Electrum snapshot identity mismatch");
    gate.check();
    const snapshot = Object.freeze({tip: Object.freeze(tip) as ChainTip, evidence});
    this.#owned.add(snapshot);
    return snapshot;
  }

  async getVerifiedSnapshot(signal?: AbortSignal, heights: readonly string[] = [], _requiredSource?: 'electrum'): Promise<BrowserChainSnapshot> {
    const requested = [...heights];
    return this.#read(async gate => {
      const observed = this.#clock();
      uint(observed);
      const tip = await this.#tip(gate);
      return this.#indexedSnapshot(tip.hash, String(tip.height), observed, requested, gate);
    }, signal);
  }

  async getConfirmedTransaction(snapshot: BrowserChainSnapshot, txid: string, height: string, signal?: AbortSignal, expectedWtxid?: string): Promise<ChainTransactionProof> {
    if (!this.#owned.has(snapshot)) throw Error("snapshot does not belong to this chain reader");
    if (snapshot.tip.source !== "electrum") throw Error("regtest transaction confirmation requires Electrum");
    hex(txid, 64);
    if (expectedWtxid !== undefined) hex(expectedWtxid, 64);
    const at = uint(height);
    if (at === 0n || at > uint(snapshot.tip.height)) throw Error("transaction height exceeds Electrum snapshot");
    return this.#read(async gate => {
      const started = uint(this.#clock());
      this.#verified(snapshot, String(started)); gate.check();
      const indexed = await this.#indexedSnapshot(snapshot.tip.tip_hash, snapshot.tip.height, snapshot.evidence.observed_at_utc, [height], gate);
      if (indexed.tip.mtp !== snapshot.tip.mtp || indexed.tip.block_time !== snapshot.tip.block_time || indexed.tip.chainwork !== snapshot.tip.chainwork)
        throw Error("Electrum transaction snapshot changed");
      const reported = await this.#query({op: "electrum_transaction", txid, height, expected_tip_hash: snapshot.tip.tip_hash}, gate);
      if (expectedWtxid !== undefined && object(object(reported).transaction).wtxid !== expectedWtxid)
        throw Error("Electrum transaction witness changed");
      const after = await this.#tip(gate), now = uint(this.#clock());
      if (after.hash !== snapshot.tip.tip_hash || String(after.height) !== snapshot.tip.height || now < started)
        throw Error("Electrum transaction tip changed");
      const proof = JSON.parse(this.#wasm.verify_browser_electrum_transaction(this.#profile, JSON.stringify(indexed.evidence), JSON.stringify(reported),
        txid, height, String(now), this.#age)) as ChainTransactionProof;
      gate.check();
      return freezeReveal(proof);
    }, signal);
  }

  async getReviewedFirstFunding(snapshot: BrowserChainSnapshot, txid: string, vout: string, height: string, script: string, signal?: AbortSignal):
    Promise<Readonly<{transaction: ChainTransactionProof; outpoint: ChainOutpointProof}>> {
    return this.getElectrumUnspentOutput(snapshot, txid, vout, height, script, signal);
  }

  getSnapshotBlock(snapshot: BrowserChainSnapshot, height: string): Readonly<{ profile: string; height: string; block_hash: string }> {
    if (!this.#owned.has(snapshot)) throw Error("snapshot does not belong to this chain reader");
    this.#verified(snapshot, this.#clock());
    const position = snapshot.evidence.electrum?.positions.find(position => position.height === height);
    if (!position) throw Error("block height was not requested from Electrum");
    return Object.freeze({profile: this.#id, height, block_hash: position.block_hash});
  }

  async scanConfirmedOutpoint(snapshot: BrowserChainSnapshot, txid: string, vout: string, creationHeight: string, signal?: AbortSignal): Promise<ChainOutpointProof> {
    if (!this.#owned.has(snapshot)) throw Error("snapshot does not belong to this chain reader");
    if (snapshot.tip.source !== "electrum") throw Error("regtest outpoint observation requires Electrum");
    hex(txid, 64); const at = uint(creationHeight);
    const index=uint(vout);
    if (index > 0xffffffffn || at === 0n || at > uint(snapshot.tip.height)) throw Error("outpoint locator exceeds snapshot");
    return this.#read(async gate=>{
      gate.remainingBytes=32_004_096;
      const started=uint(this.#clock());
      this.#verified(snapshot,String(started));gate.check();
      const indexed=await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,[creationHeight],gate);
      if(indexed.tip.mtp!==snapshot.tip.mtp||indexed.tip.block_time!==snapshot.tip.block_time||indexed.tip.chainwork!==snapshot.tip.chainwork)
        throw Error("Electrum outpoint snapshot changed");
      const creation=await this.#query({op:"electrum_transaction",txid,height:creationHeight,expected_tip_hash:snapshot.tip.tip_hash},gate);
      const transaction=JSON.parse(this.#wasm.verify_browser_electrum_transaction(this.#profile,JSON.stringify(indexed.evidence),JSON.stringify(creation),
        txid,creationHeight,this.#clock(),this.#age)) as ChainTransactionProof;
      const script=transaction.outputs[Number(index)]?.script_pubkey;
      if(script===undefined)throw Error("Electrum outpoint output index exceeds transaction");
      const outpoint=object(await this.#electrumOutpoint(indexed.tip,txid,vout,script,gate));
      const spender=outpoint.spender===null?null:object(object(outpoint.spender).location);
      const resolved=spender?.status==="confirmed"&&spender.height!==creationHeight
        ?await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,[creationHeight,spender.height as string],gate)
        :indexed;
      if(resolved.tip.mtp!==indexed.tip.mtp||resolved.tip.block_time!==indexed.tip.block_time||resolved.tip.chainwork!==indexed.tip.chainwork)
        throw Error("Electrum outpoint chain state changed");
      const after=await this.#tip(gate),now=uint(this.#clock());
      if(after.hash!==snapshot.tip.tip_hash||String(after.height)!==snapshot.tip.height||now<started)
        throw Error("Electrum outpoint tip changed");
      gate.check();
      return freezeReveal(JSON.parse(this.#wasm.verify_browser_electrum_outpoint(this.#profile,JSON.stringify(resolved.evidence),String(now),this.#age,
        JSON.stringify({txid,vout,height:creationHeight,creation,outpoint}))) as ChainOutpointProof);
    },signal);
  }

  async getElectrumUnspentOutput(snapshot:BrowserChainSnapshot,txid:string,vout:string,height:string,script:string,signal?:AbortSignal,expectedWtxid?:string):
    Promise<Readonly<{transaction:ChainTransactionProof;outpoint:ChainOutpointProof}>>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||uint(height)===0n||uint(height)>uint(snapshot.tip.height))
      throw Error("owned Electrum output position required");
    return this.#read(async gate=>{
      const args=await this.#electrumUnspentRequest(snapshot,txid,vout,height,script,gate,expectedWtxid);
      const result=JSON.parse(this.#wasm.verify_browser_electrum_unspent_output(...args)) as {transaction:ChainTransactionProof;outpoint:ChainOutpointProof};
      gate.check();return freezeReveal(result);
    },signal);
  }

  async #electrumUnspentRequest(snapshot:BrowserChainSnapshot,txid:string,vout:string,height:string,script:string,gate:ReadGate,expectedWtxid?:string){
    const started=uint(this.#clock());
    const current=await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,[height],gate);
    if(current.tip.mtp!==snapshot.tip.mtp||current.tip.block_time!==snapshot.tip.block_time||current.tip.chainwork!==snapshot.tip.chainwork)
      throw Error("Electrum output snapshot changed");
    const outpoint=await this.#electrumOutpoint(current.tip,txid,vout,script,gate),after=await this.#tip(gate),now=uint(this.#clock());
    if(after.hash!==current.tip.tip_hash||String(after.height)!==current.tip.height||now<started)
      throw Error("Electrum output tip changed");
    if(expectedWtxid!==undefined&&object(object(outpoint).funding).wtxid!==hex(expectedWtxid,64))
      throw Error("Electrum funding witness changed");
    gate.check();
    return [this.#profile,JSON.stringify(current.evidence),String(now),this.#age,
      JSON.stringify({txid,vout,creation_height:height,script_pubkey:script,outpoint})] as const;
  }

  async #withTargetOutpointScan<T>(snapshot:BrowserChainSnapshot,
    target:Readonly<{txid:string;vout:string;height:string;script:string}>,gate:ReadGate,consume:(scan:OutpointScan)=>T|Promise<T>):Promise<T>{
    const args=await this.#electrumUnspentRequest(snapshot,target.txid,target.vout,target.height,target.script,gate);
    const scan=this.#wasm.BrowserOutpointScan.from_electrum_unspent(...args);
    try{return await consume(scan);}finally{scan.free();}
  }

  async getOutpointStatusHint(_snapshot: BrowserChainSnapshot, _txid: string, _vout: string, _signal?: AbortSignal): Promise<OutpointStatusHint> {
    throw Error("Node-wide outpoint status is unavailable through Electrum");
  }

  async getMempoolPreimage(snapshot:BrowserChainSnapshot,context:string,request:string,actor:string,frozenAt:string,consume:(record:MempoolPreimage)=>Promise<void>,signal?:AbortSignal):Promise<MempoolPreimage|null>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum")throw Error("owned Electrum mempool snapshot required");
    const frozen=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,request,actor,frozenAt)));
    if(frozen.chain_profile!==this.#id)throw Error("mempool funding profile mismatch");
    return this.#read(async gate=>{
      const started=uint(this.#clock());this.#verified(snapshot,String(started));
      const before=await this.#tip(gate);
      if(before.hash!==snapshot.tip.tip_hash||String(before.height)!==snapshot.tip.height)throw Error("mempool snapshot is no longer current");
      const bind=this.#wasm.validate_browser_recovery_binding;
      if(!bind)throw Error("native Electrum contract binding is unavailable");
      const binding=object(JSON.parse(bind(context,actor,JSON.stringify({type:"frozen",request_json:request,frozen_at_utc:frozenAt}),String(started))));
      const outpoint=await this.#electrumOutpoint(snapshot.tip,frozen.txid as string,"0",binding.script_pubkey as string,gate,
        raw=>JSON.parse(this.#wasm.validate_browser_mempool_response(raw)));
      const hint:ElectrumPreimageHint={source:"electrum_outpoint_mempool_hint",profile_json:this.#profile,evidence:snapshot.evidence,max_age:this.#age,outpoint};
      const observed=uint(this.#clock());
      const record=JSON.parse(this.#wasm.observe_browser_mempool_preimage(context,request,actor,frozenAt,JSON.stringify(hint),String(observed<started?started:observed))) as MempoolPreimage|null;
      if(record&&(record.chain_profile!==this.#id||record.local_author_pubkey!==actor||record.funding_txid!==frozen.txid||record.funding_wtxid!==frozen.wtxid||record.mempool_admission!=="unverified_node_hint"||record.funds_authorized!==false||record.broadcast_authorized!==false||record.secret_exposure_authorized!==false))throw Error("mempool preimage binding mismatch");
      // Public preimage knowledge survives a later freshness failure; it grants no chain authority.
      if(record)await consume(freezeReveal(record));
      const tip=await this.#tip(gate),finished=uint(this.#clock());
      if(observed<started||finished<observed||tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("mempool observation scope changed");
      this.#verified(snapshot,String(finished));gate.check();
      return freezeReveal(record);
    },signal);
  }

  async getFeePolicyHint(_snapshot: BrowserChainSnapshot, _blocks: string, _signal?: AbortSignal): Promise<FeePolicyHint> {
    throw Error("Node-wide fee policy is unavailable through Electrum");
  }

  async getFundingSigningFeeHint(snapshot:BrowserChainSnapshot,blocks:string,signal?:AbortSignal):Promise<ElectrumFeeQuote>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||uint(blocks)===0n||uint(blocks)>1008n)throw Error("owned Electrum fee scope required");
    return this.#read(async gate=>{
      const now=uint(this.#clock());this.#verified(snapshot,String(now));
      const quote=await this.#electrumFeeQuote(snapshot,blocks,gate),after=await this.#tip(gate),finished=uint(this.#clock());
      if(after.hash!==snapshot.tip.tip_hash||String(after.height)!==snapshot.tip.height||finished<now)
        throw Error("Electrum signing fee estimate changed scope");
      this.#verified(snapshot,String(finished));gate.check();return quote;
    },signal);
  }

  async #electrumFeeQuote(snapshot:BrowserChainSnapshot,blocks:string,gate:ReadGate):Promise<ElectrumFeeQuote>{
    const quote=object(await this.#query({op:"electrum_fee",blocks,expected_tip_hash:snapshot.tip.tip_hash},gate)),tip=object(quote.tip);
    if(quote.format!=="regtest-electrum-fee-v1"||quote.requested_blocks!==blocks||tip.hash!==snapshot.tip.tip_hash||
      tip.height!==snapshot.tip.height||tip.chainwork!==snapshot.tip.chainwork||tip.mtp!==snapshot.tip.mtp||tip.block_time!==snapshot.tip.block_time)
      throw Error("Electrum fee estimate changed chain state");
    const estimate=quote.estimate===null?null:object(quote.estimate);
    if(estimate!==null&&(Object.keys(estimate).sort().join(",")!=="blocks,sat_per_kvb"||uint(estimate.blocks as string)===0n||
      uint(estimate.blocks as string)>uint(blocks)||uint(estimate.sat_per_kvb as string)===0n||
      uint(estimate.sat_per_kvb as string)>2_100_000_000_000_000n))throw Error("invalid Electrum fee estimate");
    return Object.freeze({source:"electrum_fee_quote",tip_hash:snapshot.tip.tip_hash,tip_height:snapshot.tip.height,tip_mtp:snapshot.tip.mtp,
      tip_chainwork:snapshot.tip.chainwork,requested_blocks:blocks,
      estimate:estimate===null?null:Object.freeze({blocks:estimate.blocks as string,sat_per_kvb:estimate.sat_per_kvb as string}),
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
  }

  async #electrumFeeHint(snapshot:BrowserChainSnapshot,blocks:string,
    candidate:Pick<FundingPolicyHint,"txid"|"wtxid"|"vsize"|"fee_sat">,gate:ReadGate):Promise<FundingPolicyHint>{
    const {estimate}=await this.#electrumFeeQuote(snapshot,blocks,gate);
    return Object.freeze({source:"electrum_fee_policy",txid:candidate.txid,wtxid:candidate.wtxid,vsize:candidate.vsize,fee_sat:candidate.fee_sat,
      tip_hash:snapshot.tip.tip_hash,tip_height:snapshot.tip.height,tip_chainwork:snapshot.tip.chainwork,requested_blocks:blocks,
      estimate,mempool_acceptance:"not_requested",funds_authorized:false,broadcast_authorized:false});
  }

  async getMempoolSnapshotHint(_snapshot: BrowserChainSnapshot, _signal?: AbortSignal): Promise<MempoolSnapshotHint> {
    throw Error("A node-wide mempool snapshot is unavailable through Electrum");
  }

  async getRecoveryScriptObservation(snapshot:BrowserChainSnapshot,scriptPubkey:string,startHeight:string,signal?:AbortSignal):Promise<RecoveryScriptObservation>{
    return this.#readRecoveryScope(snapshot,scriptPubkey,startHeight,gate=>this.#electrumRecoveryScript(snapshot,scriptPubkey,startHeight,gate),signal);
  }

  #readRecoveryScope<T>(snapshot:BrowserChainSnapshot,script:string,startHeight:string,consume:(gate:ReadGate)=>Promise<T>,signal?:AbortSignal):Promise<T>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||!/^(?:[0-9a-f]{2}){1,10000}$/.test(script)||
      uint(startHeight)===0n||uint(startHeight)>uint(snapshot.tip.height))throw Error("owned Electrum recovery scope required");
    return this.#read(async base=>{
      let last=uint(this.#clock());
      this.#verified(snapshot,String(last));
      const gate:ReadGate={signal:base.signal,remainingBytes:32_004_096,check:()=>{
        base.check();const now=uint(this.#clock());if(now<last)throw Error("Electrum recovery clock rewound");last=now;
      }};
      const result=await consume(gate);
      const tip=await this.#tip(gate);
      if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)
        throw Error("Electrum recovery tip changed");
      this.#verified(snapshot,this.#clock());gate.check();
      return result;
    },signal);
  }

  async #electrumRecoveryScript(snapshot:BrowserChainSnapshot,script:string,startHeight:string,gate:ReadGate):Promise<RecoveryScriptObservation>{
    const mempool=await this.#electrumRecoveryMempool(snapshot,script,gate);
    const confirmed=await this.#discoverElectrumScript({hash:snapshot.tip.tip_hash,height:snapshot.tip.height},uint(snapshot.evidence.observed_at_utc),script,startHeight,gate);
    const after=await this.#electrumRecoveryMempool(snapshot,script,gate);
    if(confirmed.tip_chainwork!==snapshot.tip.chainwork||JSON.stringify(mempool)!==JSON.stringify(after))
      throw Error("Electrum recovery observation changed");
    const mempool_matches=mempool.transactions.flatMap(t=>t.outputs.filter(o=>o.script_pubkey===script).map(o=>({txid:t.txid,wtxid:t.wtxid,...o})));
    return freezeReveal({format:"purity-browser-recovery-script-observation-v1",confirmed,mempool,mempool_matches,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
  }

  async #electrumRecoveryMempool(snapshot:BrowserChainSnapshot,script:string,gate:ReadGate):Promise<ElectrumRecoveryMempool>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||!/^(?:[0-9a-f]{2}){1,10000}$/.test(script))
      throw Error("owned Electrum recovery scope required");
    this.#verified(snapshot,this.#clock());gate.check();
    const response=object(await this.#query({op:"electrum_script_mempool",script_pubkey:script,expected_tip_hash:snapshot.tip.tip_hash},gate));
    const tip=object(response.tip);
    if(response.format!=="regtest-electrum-script-mempool-v1"||response.script_pubkey!==script||
      tip.hash!==snapshot.tip.tip_hash||tip.height!==snapshot.tip.height||tip.chainwork!==snapshot.tip.chainwork||
      tip.mtp!==snapshot.tip.mtp||tip.block_time!==snapshot.tip.block_time||!Array.isArray(response.transactions)||response.transactions.length>10_000)
      throw Error("Electrum recovery mempool binding mismatch");
    const transactions=response.transactions.map(value=>{
      gate.check();const row=object(value),location=object(row.location);
      if(Object.keys(row).sort().join(",")!=="location,tx_hex,txid,wtxid"||location.status!=="mempool"||Object.keys(location).length!==1||
        typeof row.tx_hex!=="string")throw Error("invalid Electrum mempool transaction");
      return JSON.parse(this.#wasm.decode_electrum_mempool_transaction(row.tx_hex,hex(row.txid,64),hex(row.wtxid,64))) as ElectrumRecoveryMempool["transactions"][number];
    });
    transactions.sort((a,b)=>a.txid.localeCompare(b.txid));
    const txids=transactions.map(tx=>tx.txid);
    if(new Set(txids).size!==txids.length)throw Error("duplicate Electrum mempool transaction");
    return freezeReveal({pool:{source:"electrum_script_mempool",script_pubkey:script,tip_hash:snapshot.tip.tip_hash,tip_height:snapshot.tip.height,
      tip_mtp:snapshot.tip.mtp,tip_chainwork:snapshot.tip.chainwork,node_version:null,mempool_sequence:null,rbf:"unknown",txids,wtxids:transactions.map(tx=>tx.wtxid),
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false},transactions,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
  }

  async getElectrumRecoveryMempoolSnapshot(snapshot:BrowserChainSnapshot,script:string,signal?:AbortSignal):Promise<ElectrumRecoveryMempool["pool"]>{
    return this.#read(async gate=>(await this.#electrumRecoveryMempool(snapshot,script,gate)).pool,signal);
  }

  async getRecoveryCandidateObservation(snapshot:BrowserChainSnapshot,scriptPubkey:string,startHeight:string,candidates:readonly RecoveryCandidate[],signal?:AbortSignal):Promise<RecoveryCandidateObservation>{
    const request=JSON.stringify({start_height:startHeight,candidates});
    const result=await this.#readRecoveryScope(snapshot,scriptPubkey,startHeight,
      gate=>this.#electrumRecoveryCandidates(snapshot,scriptPubkey,startHeight,request,gate),signal);
    return freezeReveal({format:"purity-browser-recovery-candidate-observation-v1",script:result.script,candidate_scan:result.candidates,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
  }

  async #electrumRecoveryCandidates(snapshot:BrowserChainSnapshot,scriptPubkey:string,startHeight:string,request:string,gate:ReadGate){
    const Scan=this.#wasm.BrowserRecoveryCandidateScan;
    if(!Scan)throw Error("native Electrum candidate scanner required");
    const scan=new Scan(this.#profile,JSON.stringify(snapshot.evidence),this.#clock(),this.#age,request);
    try{
      const requests=JSON.parse(scan.indexed_requests()) as {txid:string;script_pubkey:string}[];
      for(const locator of requests){
        gate.check();
        const observed=object(await this.#query({op:"electrum_script_transaction",...locator,expected_tip_hash:snapshot.tip.tip_hash},gate));
        if(observed.txid!==locator.txid)throw Error("Electrum recovery candidate identity mismatch");
        scan.observe_indexed(JSON.stringify(observed));
      }
      const script=await this.#electrumRecoveryScript(snapshot,scriptPubkey,startHeight,gate);
      for(const pending of script.mempool.transactions){
        gate.check();scan.observe_mempool(pending.txid,pending.wtxid,pending.raw_hex);
      }
      gate.check();
      const candidates=object(JSON.parse(scan.finish(this.#clock())));
      if(candidates.format!=="purity-browser-recovery-candidates-v1"||candidates.profile!==this.#id||candidates.start_height!==startHeight||
        candidates.tip_hash!==snapshot.tip.tip_hash||candidates.tip_height!==snapshot.tip.height||candidates.tip_mtp!==snapshot.tip.mtp||
        candidates.tip_chainwork!==snapshot.tip.chainwork||candidates.pool_transactions_supplied!==String(script.mempool.transactions.length)||
        candidates.pool_completeness!=="caller_must_verify"||candidates.utxo_status!=="unknown"||candidates.funds_authorized!==false||
        candidates.broadcast_authorized!==false||candidates.secret_exposure_authorized!==false||candidates.recovery_reactivated!==false)
        throw Error("candidate observation binding mismatch");
      return {script,candidates:freezeReveal(candidates) as RecoveryCandidateScan};
    }finally{scan.free();}
  }

  async getRecoveryContractObservation(snapshot:BrowserChainSnapshot,scriptPubkey:string,startHeight:string,candidates:readonly RecoveryCandidate[],context:string,actor:string,binding:string,signal?:AbortSignal):Promise<RecoveryContractObservation>{
    const Pool=this.#wasm.BrowserRecoveryPoolScan;
    if(snapshot.tip.source!=='electrum'||!this.#owned.has(snapshot)||!this.#wasm.validate_browser_recovery_binding||!Pool?.from_electrum)
      throw Error('owned Electrum snapshot and native recovery contract verifier required');
    const expected=object(JSON.parse(this.#wasm.validate_browser_recovery_binding(context,actor,binding,this.#clock())));
    if(expected.format!=='purity-browser-recovery-binding-v1'||expected.chain_profile!==this.#id||expected.script_pubkey!==scriptPubkey||expected.local_author_pubkey!==actor||!['first','second'].includes(expected.leg as string)||expected.funds_authorized!==false||expected.broadcast_authorized!==false||expected.secret_exposure_authorized!==false||expected.recovery_reactivated!==false)throw Error('recovery binding reader mismatch');
    const request=JSON.stringify({start_height:startHeight,candidates});
    const result=await this.#readRecoveryScope(snapshot,scriptPubkey,startHeight,async gate=>{
      const result=await this.#electrumRecoveryCandidates(snapshot,scriptPubkey,startHeight,request,gate);
      const {proof,outpoint}=await this.#electrumRecoveryProof(snapshot,startHeight,expected,gate);
      const pending=result.script.mempool.transactions;
      for(const value of [outpoint.funding,outpoint.spender]){
        if(value===null)continue;
        const row=object(value);
        if(object(row.location).status==='mempool'&&!pending.some(tx=>tx.txid===row.txid&&tx.wtxid===row.wtxid&&tx.raw_hex===row.tx_hex))
          throw Error('Electrum recovery pending contract identity changed');
      }
      const scan=Pool.from_electrum(context,actor,binding,proof,this.#clock());
      try{
        for(const tx of pending){
          gate.check();scan.observe_mempool(tx.txid,tx.wtxid,tx.raw_hex);
        }
        const after=await this.#electrumRecoveryMempool(snapshot,scriptPubkey,gate);
        const now=this.#clock();
        if(JSON.stringify(after)!==JSON.stringify(result.script.mempool))throw Error('Electrum recovery contract observation changed');
        this.#verified(snapshot,now);gate.check();
        const contract=object(JSON.parse(scan.confirmed_observation())),poolContract=object(JSON.parse(scan.finish(now)));
        for(const value of [contract,poolContract]){
          if(value.profile!==this.#id||value.network!=='regtest'||value.source!=='electrum'||value.start_height!==startHeight||
            value.tip_hash!==snapshot.tip.tip_hash||value.tip_height!==snapshot.tip.height||value.tip_chainwork!==snapshot.tip.chainwork||
            value.utxo_status!=='unknown'||value.mempool_status!=='unknown'||value.funds_authorized!==false||
            value.broadcast_authorized!==false||value.secret_exposure_authorized!==false||value.recovery_reactivated!==false||
            ['trade_id','agreement_id','local_author_pubkey','leg','outpoint_txid','outpoint_vout','binding_type','notice_event_id'].some(k=>value[k]!==expected[k]))
            throw Error('native Electrum recovery contract binding mismatch');
        }
        if(contract.format!=='purity-browser-recovery-contract-v1'||!['not_observed','confirmed_no_confirmed_spend','confirmed_spent'].includes(contract.status as string)||
          poolContract.format!=='purity-browser-recovery-pool-v1'||poolContract.tip_mtp!==snapshot.tip.mtp||poolContract.accept_event_id!==contract.accept_event_id||
          poolContract.pool_transactions_supplied!==String(pending.length)||poolContract.pool_completeness!=='caller_must_verify'||
          poolContract.mempool_admission!=='unverified_node_hint')throw Error('native Electrum recovery proof scope mismatch');
        return {...result,contract:contract as RecoveryContractProof,poolContract:poolContract as RecoveryPoolProof};
      }finally{scan.free();}
    },signal);
    return freezeReveal({format:'purity-browser-recovery-contract-observation-v1',script:result.script,candidate_scan:result.candidates,contract:result.contract,pool_contract:result.poolContract,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
  }

  async withCancellationReview<T>(snapshot:BrowserChainSnapshot,requestJson:string,location:CancellationLocation,parameters:CancellationParameters,
    consume:(review:CancellationReview,assessment:CancellationAssessment)=>T|Promise<T>,signal?:AbortSignal,recordedHistory?:SettlementLegHistory):Promise<T>{
    const Constructor=this.#wasm.BrowserCancellationReview;
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=='electrum'||!Constructor||typeof consume!=='function')throw Error('owned Electrum snapshot and native cancellation verifier required');
    if(typeof requestJson!=='string'||new TextEncoder().encode(requestJson).length>32768)throw Error('invalid cancellation request size');
    const request=object(JSON.parse(requestJson)),locator=structuredClone(location),policy=structuredClone(parameters),history=recordedHistory===undefined?undefined:structuredClone(recordedHistory);
    if(Object.keys(request).sort().join(',')!=='candidate,context_json,frozen_at_utc,frozen_request_json,local_author_pubkey,signatures'||
      ['context_json','frozen_request_json','local_author_pubkey','frozen_at_utc'].some(k=>typeof request[k]!=='string')||
      Object.keys(object(locator)).sort().join(',')!=='block_hash,height')throw Error('invalid cancellation request or locator');
    const height=uint(locator.height),blockHash=hex(locator.block_hash,64),candidate=object(request.candidate);
    if(height===0n||height>uint(snapshot.tip.height))throw Error('cancellation position outside Electrum snapshot');
    const binding=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(request.context_json as string,request.frozen_request_json as string,
      request.local_author_pubkey as string,request.frozen_at_utc as string)));
    if(binding.chain_profile!==this.#id||candidate.chain_profile!==this.#id||candidate.leg!==binding.leg||candidate.frozen_funding_txid!==binding.txid||
      object(candidate.parameters).kind!=='CANCEL')throw Error('cancellation funding binding mismatch');
    let last=uint(this.#clock());
    return this.#read(async base=>{
      const now=()=>{const at=uint(this.#clock());if(at<last)throw Error('cancellation clock rewind');last=at;return String(at);};
      const gate:ReadGate={signal:base.signal,remainingBytes:history===undefined?16_002_048:32_004_096,check:()=>{base.check();now();}};
      const current=async()=>{gate.check();this.#verified(snapshot,now());const tip=await this.#tip(gate);
        if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error('cancellation tip changed');gate.check();};
      let review:CancellationReview|undefined;
      let abort!:()=>void;
      const stopped=new Promise<never>((_,reject)=>{abort=()=>reject(Error('cancellation review cancelled or timed out'));});
      base.signal.addEventListener('abort',abort,{once:true});
      const action=(async()=>{
        await current();
        const indexed=await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,[locator.height],gate);
        if(indexed.tip.mtp!==snapshot.tip.mtp||indexed.tip.block_time!==snapshot.tip.block_time||indexed.tip.chainwork!==snapshot.tip.chainwork||
          this.getSnapshotBlock(indexed,locator.height).block_hash!==blockHash)throw Error('Electrum cancellation position changed');
        const report=await this.#query({op:'electrum_transaction',txid:hex(candidate.txid,64),height:locator.height,expected_tip_hash:snapshot.tip.tip_hash},gate);
        const inclusion={height:locator.height,report};
        await current();gate.check();
        review=new Constructor(requestJson,this.#profile,JSON.stringify(indexed.evidence),JSON.stringify(inclusion),JSON.stringify(policy),now());
        if(history!==undefined){
          const proofs=await this.#indexedSettlementHistory(snapshot,history,gate);gate.check();
          review.verify_recorded_history(JSON.stringify(history),JSON.stringify(proofs),now());await current();
        }
        const read=()=>{
          gate.check();const value=object(JSON.parse(review!.summary(now()))),declared=object(value.policy),chain=object(declared.chain);
          if(value.format!=='purity-browser-cancellation-review-v1'||value.decision!=='passes_declared_cancellation_assumptions'||
            value.reorg_history!==(history===undefined?'caller_must_verify':'verified_supplied_recorded_paths')||
            history!==undefined&&(typeof value.recorded_history_digest!=='string'||value.history_scope!=='supplied_records_only'||value.unanchored_spend_count!==history.unanchored_spend_count||uint(value.verified_reorg_floor as string)>uint(policy.recent_reorg_depth))||
            value.profile!==this.#id||value.local_author_pubkey!==request.local_author_pubkey||value.leg!==binding.leg||
            value.trade_id!==binding.trade_id||value.agreement_id!==binding.agreement_id||value.accept_event_id!==binding.accept_event_id||
            value.original_txid!==binding.txid||value.cancel_txid!==candidate.txid||value.cancel_wtxid!==candidate.wtxid||
            value.cancel_block!==blockHash||value.cancel_height!==locator.height||value.tip_hash!==snapshot.tip.tip_hash||
            value.tip_height!==snapshot.tip.height||value.tip_chainwork!==snapshot.tip.chainwork||
            ['max_clock_uncertainty','clock_uncertainty_seconds','recent_reorg_depth'].some(k=>declared[k]!==policy[k as keyof CancellationParameters])||
            ['min_confirmations','min_chainwork_delta','max_recent_reorg_depth','max_age'].some(k=>chain[k]!==policy.chain[k as keyof SettlementChainPolicy])||
            ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].some(k=>value[k]!==false))throw Error('native cancellation summary mismatch');
          return freezeReveal(value) as CancellationAssessment;
        };
        await current();const assessment=read();const result=await consume(review,assessment);await current();read();gate.check();return result;
      })();
      try{return await Promise.race([action,stopped]);}
      finally{base.signal.removeEventListener('abort',abort);review?.free();review=undefined;}
    },signal,Math.min(this.#timeout,30000));
  }

  async withSettlementReview<T>(snapshot:BrowserChainSnapshot,other:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    context:string,actor:string,bindings:Readonly<{first:string;second:string}>,startHeights:Readonly<{first:string;second:string}>,parameters:SettlementParameters,
    consume:(review:SettlementReview,assessment:SettlementAssessment)=>T|Promise<T>,signal?:AbortSignal,recordedHistory?:SettlementRecordedHistory):Promise<T>{
    if(snapshot.tip.source!=='electrum'||secondSnapshot.tip.source!=='electrum'||other===this||other.#wasm!==this.#wasm||
      typeof consume!=='function'||!this.#wasm.BrowserSettlementReview||!this.#wasm.validate_browser_recovery_binding||
      !this.#wasm.create_browser_electrum_settlement_leg)
      throw Error('paired Electrum snapshots and native settlement verifier required');
    const local=structuredClone(parameters),bound=structuredClone(bindings),starts=structuredClone(startHeights),history=recordedHistory===undefined?undefined:structuredClone(recordedHistory),uncertainty=uint(local.policy.max_clock_uncertainty);
    if(Object.keys(local).sort().join(',')!=='first_recent_reorg_depth,policy,second_recent_reorg_depth'||Object.keys(bound).sort().join(',')!=='first,second'||Object.keys(starts).sort().join(',')!=='first,second')throw Error('invalid settlement parameters');
    let lastFirst=uint(this.#clock()),lastSecond=uint(other.#clock());
    const now=()=>{const a=uint(this.#clock()),b=uint(other.#clock());if(a<lastFirst||b<lastSecond||(a>b?a-b:b-a)>uncertainty)throw Error('settlement clock disagreement or rewind');lastFirst=a;lastSecond=b;return a>b?a:b;};
    const expected=['first','second'].map((name,i)=>{
      const reader=i===0?this:other,s=i===0?snapshot:secondSnapshot,key=name as 'first'|'second';
      const v=object(JSON.parse(reader.#wasm.validate_browser_recovery_binding!(context,actor,bound[key],String(now()))));
      if(!reader.#owned.has(s)||uint(starts[key])===0n||uint(starts[key])>uint(s.tip.height))throw Error('owned Electrum settlement snapshot required');
      if(v.format!=='purity-browser-recovery-binding-v1'||v.chain_profile!==reader.#id||v.local_author_pubkey!==actor||v.leg!==name||v.funds_authorized!==false||v.broadcast_authorized!==false||v.secret_exposure_authorized!==false||v.recovery_reactivated!==false)throw Error('settlement reader binding mismatch');return v;
    });
    return this.#read(async base=>{
      const scans=new AbortController();
      const scope=AbortSignal.any([base.signal,scans.signal]);
      const gate:ReadGate={signal:scope,remainingBytes:32_004_096,check:()=>{base.check();scope.throwIfAborted();now();}};
      const current=async()=>{gate.check();this.#verified(snapshot,this.#clock());other.#verified(secondSnapshot,other.#clock());const a=await this.#tip(gate),b=await other.#tip(gate);if(a.hash!==snapshot.tip.tip_hash||String(a.height)!==snapshot.tip.height||b.hash!==secondSnapshot.tip.tip_hash||String(b.height)!==secondSnapshot.tip.height)throw Error('settlement tip changed');gate.check();};
      let first:SettlementLeg|undefined,second:SettlementLeg|undefined,review:SettlementReview|undefined;
      try{
        await current();
        const firstScan=this.#settlementLeg(snapshot,context,actor,bound.first,starts.first,expected[0],gate);
        const secondScan=other.#settlementLeg(secondSnapshot,context,actor,bound.second,starts.second,expected[1],gate);
        try{[first,second]=await Promise.all([firstScan,secondScan]);}
        catch(error){
          scans.abort();
          const [a,b]=await Promise.allSettled([firstScan,secondScan]);
          if(a.status==='fulfilled')first=a.value;
          if(b.status==='fulfilled')second=b.value;
          throw error;
        }
        await current();const upper=now();if(upper<uncertainty)throw Error('settlement UTC underflow');
        review=new this.#wasm.BrowserSettlementReview!(context,actor,JSON.stringify({...local,utc_lower:String(upper-uncertainty),utc_upper:String(upper)}),first,second);
        if(history!==undefined){
          const proofs={first:await this.#indexedSettlementHistory(snapshot,history.first,gate),
            second:await other.#indexedSettlementHistory(secondSnapshot,history.second,gate)};
          gate.check();review.verify_recorded_history(JSON.stringify(history),JSON.stringify(proofs),String(now()));await current();
        }
        const read=()=>{const value=object(JSON.parse(review!.finish(String(now()))));if(value.format!=='purity-browser-settlement-review-v1'||value.decision!=='passes_declared_fixed_path_settlement_assumptions'||value.local_author_pubkey!==actor||value.reorg_history!==(history===undefined?'caller_must_verify':'verified_supplied_recorded_paths')||!['redeemed','refunded'].includes(value.outcome as string)||['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].some(k=>value[k]!==false)||object(value.first).tip_hash!==snapshot.tip.tip_hash||object(value.second).tip_hash!==secondSnapshot.tip.tip_hash)throw Error('native settlement summary mismatch');return freezeReveal(value) as SettlementAssessment;};
        gate.check();const result=await consume(review,read());await current();read();gate.check();return result;
      }finally{scans.abort();review?.free();second?.free();first?.free();}
    },signal,Math.min(this.#timeout,other.#timeout));
  }

  async #indexedSettlementHistory(snapshot:BrowserChainSnapshot,history:SettlementLegHistory,gate:ReadGate){
    const prior=history.prior_tips??[];
    if(!Array.isArray(history.anchors)||history.anchors.length>256||!Array.isArray(prior)||prior.length>256)
      throw Error('invalid settlement history count');
    const heights=[...new Set([
      ...history.anchors.map(anchor=>anchor.tip.tip_height),
      ...prior.map(tip=>tip.tip_height),
      ...(history.prior_tip===null?[]:[history.prior_tip.tip_height]),
    ])].filter(height=>height!==snapshot.tip.height);
    if(heights.length===0)return [snapshot.evidence];
    const proofs=[];
    for(let start=0;start<heights.length;start+=126){
      const indexed=await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,heights.slice(start,start+126),gate);
      proofs.push(indexed.evidence);
    }
    return proofs;
  }

  async #electrumRecoveryProof(snapshot:BrowserChainSnapshot,start:string,expected:Record<string,unknown>,gate:ReadGate){
    const script=expected.script_pubkey as string;
    const [history,outpoint]=await Promise.all([
      this.#query({op:'electrum_script_history',script_pubkey:script,from_height:start,expected_tip_hash:snapshot.tip.tip_hash},gate),
      this.#electrumOutpoint(snapshot.tip,expected.outpoint_txid as string,expected.outpoint_vout as string,script,gate),
    ]);
    const indexed=object(outpoint),heights=[indexed.funding,indexed.spender].flatMap(value=>{
      if(value===null)return [];
      const location=object(object(value).location);
      return location.status==='confirmed'?[location.height as string]:[];
    });
    const current=heights.length===0?snapshot:await this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,heights,gate);
    if(current.tip.mtp!==snapshot.tip.mtp||current.tip.block_time!==snapshot.tip.block_time||current.tip.chainwork!==snapshot.tip.chainwork)
      throw Error('Electrum contract chain state changed');
    gate.check();
    return {outpoint:indexed,proof:JSON.stringify({profile:this.#profile,evidence:current.evidence,max_age:this.#age,start_height:start,history,outpoint})};
  }

  async #settlementLeg(snapshot:BrowserChainSnapshot,context:string,actor:string,binding:string,start:string,expected:Record<string,unknown>,gate:ReadGate):Promise<SettlementLeg>{
    const {proof}=await this.#electrumRecoveryProof(snapshot,start,expected,gate);
    return this.#wasm.create_browser_electrum_settlement_leg!(context,actor,binding,proof,this.#clock());
  }

  async getMempoolPackageHint(_snapshot: BrowserChainSnapshot, _txid: string, _signal?: AbortSignal): Promise<MempoolPackageHint> {
    throw Error("Node-wide descendant package evidence is unavailable through Electrum");
  }

  async getMempoolAncestorHint(_snapshot: BrowserChainSnapshot, _txid: string, _signal?: AbortSignal): Promise<MempoolAncestorHint> {
    throw Error("Node-wide ancestor package evidence is unavailable through Electrum");
  }

  async discoverConfirmedScript(snapshot: BrowserChainSnapshot, scriptPubkey: string, startHeight: string, signal?: AbortSignal): Promise<ChainScriptDiscovery> {
    if (!this.#owned.has(snapshot) || snapshot.tip.source !== "electrum") throw Error("owned Electrum script snapshot required");
    return this.#read(async gate => {
      this.#verified(snapshot,this.#clock());
      const tip={hash:snapshot.tip.tip_hash,height:snapshot.tip.height};
      const result=await this.#readCurrentElectrumScript(tip,uint(snapshot.evidence.observed_at_utc),scriptPubkey,startHeight,gate);
      if (result.tip_chainwork !== snapshot.tip.chainwork) throw Error("Electrum script snapshot changed");
      this.#verified(snapshot,this.#clock());
      return result;
    },signal);
  }

  async getFundingObservation(snapshot: BrowserChainSnapshot, context: string, request: string, actor: string, frozenAt: string, scriptPubkey: string, startHeight: string, signal?: AbortSignal): Promise<FundingObservation> {
    return (await this.getFundingLifecycle(snapshot,context,request,actor,frozenAt,scriptPubkey,startHeight,signal)).observation;
  }

  async getFundingLifecycle(snapshot: BrowserChainSnapshot,context: string,request: string,actor: string,frozenAt: string,scriptPubkey: string,startHeight: string,signal?: AbortSignal): Promise<FundingLifecycle> {
    if (!this.#owned.has(snapshot) || snapshot.tip.source !== "electrum" || !/^(?:[0-9a-f]{2}){1,10000}$/.test(scriptPubkey))
      throw Error("invalid Electrum funding snapshot");
    if (uint(startHeight) === 0n || uint(startHeight) > uint(snapshot.tip.height)) throw Error("invalid Electrum funding birthday");
    const frozen = object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,request,actor,frozenAt)));
    if (frozen.chain_profile !== this.#id) throw Error("funding belongs to another reader");
    return this.#read(async gate => {
      const observationTime = uint(this.#clock());
      this.#verified(snapshot,String(observationTime));
      const outpoint = object(await this.#electrumOutpoint(snapshot.tip,hex(frozen.txid,64),"0",scriptPubkey,gate));
      const after = await this.#tip(gate), now = uint(this.#clock());
      if (after.hash !== snapshot.tip.tip_hash || String(after.height) !== snapshot.tip.height ||
          now < observationTime) throw Error("Electrum funding observation changed");
      const value = object(JSON.parse(this.#wasm.observe_electrum_browser_funding(context,request,actor,frozenAt,this.#profile,
        JSON.stringify({evidence:snapshot.evidence,outpoint,max_age:this.#age,start_height:startHeight}),String(now))));
      const observation = object(value.observation);
      if (observation.source !== "electrum" || observation.profile !== this.#id || observation.tip_hash !== snapshot.tip.tip_hash ||
          observation.tip_height !== snapshot.tip.height || observation.script_pubkey !== scriptPubkey ||
          observation.start_height !== startHeight || observation.txid !== frozen.txid || observation.wtxid !== frozen.wtxid)
        throw Error("Electrum funding observation identity mismatch");
      if (observation.status === "confirmed_no_confirmed_spend" && outpoint.spender !== null) {
        const spender = object(outpoint.spender);
        if (object(spender.location).status === "mempool") {
          // The native observation has checked both identifiers and the funding input.
          value.pending_spend = { txid: spender.txid, wtxid: spender.wtxid, tx_hex: spender.tx_hex };
        }
      }
      gate.check();
      return freezeReveal(value) as FundingLifecycle;
    },signal);
  }

  currentUtc():string{const now=this.#clock();uint(now);return now;}

  usesVerifier(verifier:unknown,profile?:string):boolean{return this.#wasm===verifier&&(profile===undefined||profile===this.#id);}

  async #withRefundSource<T>(snapshot:BrowserChainSnapshot,script:string,txid:string,create:(source:string,now:string)=>RefundReview,
    consume:(review:RefundReview,gate:ReadGate,beginPublication:()=>Promise<void>)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum")throw Error("owned Electrum refund snapshot required");
    return this.#read(async gate=>{
      let last=uint(this.#clock());
      const read=async()=>{
        this.#verified(snapshot,String(last));
        const outpoint=object(await this.#electrumOutpoint(snapshot.tip,txid,"0",script,gate));
        const now=this.#clock();
        if(uint(now)<last)throw Error("Electrum refund clock rewind");
        last=uint(now);
        this.#verified(snapshot,now);gate.check();
        const proof={evidence:snapshot.evidence,outpoint,max_age:this.#age,start_height:"1"};
        return {now,review:create(JSON.stringify({profile:this.#profile,proof}),now),funding:JSON.stringify(outpoint.funding)};
      };
      const current=await read();
      const recheck=async()=>{
        const latest=await read();
        try{
          if(latest.funding!==current.funding)throw Error("Electrum refund source changed");
          current.review.finish(latest.now);
        }finally{latest.review.free();}
      };
      let publishing=false;
      try{
        const result=await consume(current.review,gate,async()=>{await recheck();publishing=true;});
        if(!publishing)await recheck();
        return result;
      }finally{current.review.free();}
    },signal);
  }

  async withReviewedRefundPlan<T>(snapshot:BrowserChainSnapshot,context:string,frozenRequest:string,actor:string,frozenAt:string,parameters:string,
    consume:(review:RefundReview,plan:RefundPlan)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(typeof parameters!=="string"||new TextEncoder().encode(parameters).length>32768||typeof consume!=="function")throw Error("explicit unsigned refund parameters required");
    const frozen=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,frozenRequest,actor,frozenAt)));
    if(frozen.chain_profile!==this.#id)throw Error("unsigned refund reader identity mismatch");
    const data=object(JSON.parse(context)),agreement=object(JSON.parse(this.#wasm.validate_swap_agreement(JSON.stringify(data.order),JSON.stringify(data.take),JSON.stringify(data.accept),JSON.stringify(data.asset_limits),data.now_utc as string)));
    const script=object(agreement[frozen.leg as string]).script_pubkey as string;
    return this.#withRefundSource(snapshot,script,hex(frozen.txid,64),
      (source,now)=>this.#wasm.BrowserRefundPlan.from_electrum(context,frozenRequest,actor,frozenAt,parameters,source,now),async(review,gate)=>{
      let lastNow=uint(this.#clock());
      const verifyCurrent=async()=>{
        const tip=await this.#tip(gate);if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("unsigned refund snapshot tip changed");
        const now=uint(this.#clock());if(now<lastNow)throw Error("unsigned refund clock rewind");lastNow=now;this.#verified(snapshot,String(now));gate.check();return JSON.parse(review.finish(String(now))) as RefundPlan;
      };
      const plan=await verifyCurrent(),observation=plan.funding_observation;
      if(plan.format!=="purity-browser-refund-plan-v1"||plan.parameters_json!==parameters||plan.frozen_funding_txid!==frozen.txid||plan.frozen_funding_wtxid!==frozen.wtxid||plan.frozen_at_utc!==frozenAt||
        observation.profile!==this.#id||observation.tip_hash!==snapshot.tip.tip_hash||observation.local_author_pubkey!==actor||observation.txid!==frozen.txid||observation.wtxid!==frozen.wtxid||
        plan.template.branch!=="refund"||plan.template.trade_id!==observation.trade_id||plan.template.agreement_id!==observation.agreement_id||plan.template.leg!==frozen.leg||plan.template.chain_profile!==this.#id||
        plan.funds_authorized!==false||plan.broadcast_authorized!==false||plan.secret_exposure_authorized!==false)throw Error("unsigned refund plan binding mismatch");
      if(observation.funding)Object.freeze(observation.funding);Object.freeze(observation);Object.freeze(plan.template);Object.freeze(plan);
      const result=await consume(review,plan);await verifyCurrent();return result;
    },signal);
  }

  async withReviewedRefund<T>(snapshot:BrowserChainSnapshot,context:string,frozenRequest:string,actor:string,frozenAt:string,request:string,
    consume:(review:RefundReview,record:RefundRecord)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(typeof consume!=="function")throw Error("refund consumer required");
    return this.#withReviewedRefund(snapshot,context,frozenRequest,actor,frozenAt,request,(review,record)=>consume(review,record),signal);
  }

  async #withReviewedRefund<T>(snapshot:BrowserChainSnapshot,context:string,frozenRequest:string,actor:string,frozenAt:string,request:string,
    consume:(review:RefundReview,record:RefundRecord,beginPublication:()=>Promise<void>)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    const frozen=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,frozenRequest,actor,frozenAt)));
    if(frozen.chain_profile!==this.#id||typeof consume!=="function")throw Error("refund reader identity mismatch");
    const data=object(JSON.parse(context)),agreement=object(JSON.parse(this.#wasm.validate_swap_agreement(JSON.stringify(data.order),JSON.stringify(data.take),JSON.stringify(data.accept),JSON.stringify(data.asset_limits),data.now_utc as string)));
    const script=object(agreement[frozen.leg as string]).script_pubkey as string;
    return this.#withRefundSource(snapshot,script,hex(frozen.txid,64),
      (source,now)=>this.#wasm.BrowserRefundReview.from_electrum(context,frozenRequest,actor,frozenAt,request,source,now),async(review,gate,beginPublication)=>{
      let lastNow=uint(this.#clock());
      const verifyCurrent=async()=>{
        const tip=await this.#tip(gate);if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("refund snapshot tip changed");
        const now=uint(this.#clock());if(now<lastNow)throw Error("refund clock rewind");lastNow=now;this.#verified(snapshot,String(now));gate.check();return JSON.parse(review.finish(String(now))) as RefundRecord;
      };
      const record=await verifyCurrent(),observation=record.funding_observation;
      if(record.format!=="purity-browser-refund-v1"||observation.profile!==this.#id||observation.tip_hash!==snapshot.tip.tip_hash||observation.local_author_pubkey!==actor||observation.txid!==frozen.txid||observation.wtxid!==frozen.wtxid||record.request_json!==request||record.funds_authorized!==false||record.broadcast_authorized!==false||record.secret_exposure_authorized!==false)throw Error("refund review binding mismatch");
      if(observation.funding)Object.freeze(observation.funding);Object.freeze(observation);Object.freeze(record);
      const result=await consume(review,record,beginPublication);await verifyCurrent();return result;
    },signal);
  }

  async withCheckedRefund<T>(snapshot:BrowserChainSnapshot,context:string,frozenRequest:string,actor:string,frozenAt:string,request:string,feePolicy:FundingFeePolicy,
    consume:(review:RefundReview,assessment:CheckedRefundAssessment,send:FundingSender)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    const policy=object(structuredClone(feePolicy));
    if(Object.keys(policy).sort().join(",")!=="max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks"||typeof policy.require_estimate!=="boolean"||typeof consume!=="function")throw Error("explicit refund fee policy required");
    const target=uint(policy.target_blocks as string),floor=uint(policy.min_sat_per_kvb as string),ceiling=uint(policy.max_sat_per_kvb as string);
    if(target===0n||target>1008n||floor===0n||floor>ceiling||ceiling>2_100_000_000_000_000n)throw Error("invalid refund fee limits");
    return this.#withReviewedRefund(snapshot,context,frozenRequest,actor,frozenAt,request,async(review,record,beginPublication)=>{
      const size=uint(record.vsize),fee=uint(record.fee_sat);
      if(size===0n||size>400000n||fee===0n||fee>2_100_000_000_000_000n)throw Error("invalid native refund summary");
      return this.#read(async gate=>{
        const readPolicy=async()=>{
          const hint=await this.#electrumFeeHint(snapshot,String(target),record,gate);
          gate.check();let rate=floor;
          if(hint.estimate===null&&policy.require_estimate)throw Error("refund estimate unavailable");
          if(hint.estimate){const n=uint(hint.estimate.sat_per_kvb);if(n>ceiling)throw Error("refund fee policy outside limits");if(n>rate)rate=n;}
          const required=(rate*size+999n)/1000n;if(fee<required)throw Error("refund fee below current local requirement");
          return {hint,rate,required};
        };
        let lastNow=uint(record.prepared_at_utc);
        const checkTime=()=>{const now=uint(this.#clock());if(now<lastNow)throw Error("refund clock rewind");lastNow=now;this.#verified(snapshot,String(now));review.finish(String(now));gate.check();return String(now);};
        const verifyCurrent=async()=>{const tip=await this.#tip(gate);if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("refund tip changed");return checkTime();};
        const current=await readPolicy(),checked=await verifyCurrent();
        const assessment=Object.freeze({record,node_hint:current.hint,fee_policy:Object.freeze(policy) as FundingFeePolicy,effective_sat_per_kvb:String(current.rate),required_fee_sat:String(current.required),checked_at_utc:checked,expires_at_utc:record.funding_observation.expires_at_utc,funds_authorized:false as const,broadcast_authorized:false as const});
        validateRefundFeeAssessment(assessment);
        let held=true,used=false,pending:Promise<FundingBroadcastOutcome>|undefined;
        const send:FundingSender=(beforeSend,check)=>{
          if(!held||used||typeof beforeSend!=="function"||typeof check!=="function")return Promise.reject(Error("single active refund sender required"));used=true;
          pending=(async()=>{
            await readPolicy();await verifyCurrent();if(!held)throw Error("refund sender scope ended");await beforeSend();checkTime();if(!held)throw Error("refund sender scope ended");check();gate.check();
            await beginPublication();checkTime();if(!held)throw Error("refund sender scope ended");check();gate.check();
            try{
              const response=object(await this.#query({op:"electrum_refund_broadcast",raw:record.signed_tx_hex,txid:record.txid,
                wtxid:record.wtxid,fee_sat:record.fee_sat,expected_tip_hash:snapshot.tip.tip_hash},gate));
              if(response.txid!==record.txid||!["accepted","rejected","unknown"].includes(response.state as string)||Object.keys(response).sort().join(",")!==(response.state==="rejected"?"code,state,txid":"state,txid")||response.state==="rejected"&&(typeof response.code!=="number"||!Number.isSafeInteger(response.code)))throw Error("invalid refund delivery response");
              return Object.freeze(response) as FundingBroadcastOutcome;
            }catch{return Object.freeze({state:"unknown" as const,txid:record.txid});}
          })();pending.catch(()=>{});return pending;
        };
        try{const consumed=await consume(review,assessment,send);held=false;if(pending)await pending;await verifyCurrent();return consumed;}
        finally{held=false;if(pending)await pending.catch(()=>{});}
      },signal);
    },signal);
  }

  async dispatchFundingFee(snapshot: BrowserChainSnapshot, context: string, request: string, actor: string, at: string,
    recordJson: string, signaturesJson: string, _policy: FundingFeePolicy, expiry: string,
    beforeUpload: () => Promise<void>, revalidate: () => Promise<void>, checkLocal: () => void, signal?: AbortSignal): Promise<FundingBroadcastOutcome> {
    const record=object(JSON.parse(recordJson)),parameters=object(record.parameters);
    if(parameters.kind!=="CANCEL"&&parameters.kind!=="CPFP")throw Error("invalid Electrum funding fee operation");
    const build=this.#wasm.build_browser_funding_fee,finalize=this.#wasm.finalize_browser_funding_fee;
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||!build||!finalize||
      typeof beforeUpload!=="function"||typeof revalidate!=="function"||typeof checkLocal!=="function")throw Error("owned Electrum funding fee scope required");
    const frozen=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,request,actor,at))),
      params=JSON.stringify(parameters),unsigned=object(JSON.parse(build(context,request,actor,at,params))),
      verified=object(JSON.parse(finalize(context,request,actor,at,params,unsigned.unsigned_tx_hex as string,signaturesJson)));
    if(frozen.chain_profile!==this.#id||canonicalJson(verified)!==canonicalJson(record))throw Error("Electrum funding fee candidate changed");
    const txid=hex(verified.txid,64),wtxid=hex(verified.wtxid,64),
      raw=verified.signed_tx_hex as string,fee=verified.fee_sat as string,expires=uint(expiry),
      submission={raw,txid,wtxid,fee_sat:fee,expected_tip_hash:snapshot.tip.tip_hash};
    return this.#read(async gate=>{
      let last=uint(this.#clock());
      const live=()=>{
        checkLocal();gate.check();
        const now=uint(this.#clock());
        if(now<last||now>expires)throw Error("Electrum funding fee scope expired");
        last=now;this.#verified(snapshot,String(now));
      };
      const checkTip=async()=>{
        const tip=await this.#tip(gate);live();
        if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("Electrum funding fee tip changed");
      };
      live();await revalidate();await checkTip();await beforeUpload();
      await revalidate();await checkTip();
      try{
        const reply=object(await this.#query(parameters.kind==="CPFP"?
          {op:"electrum_cpfp_broadcast",...submission,parent_wtxid:hex(frozen.wtxid,64)}:{op:"electrum_cancel_broadcast",...submission},gate));
        if(reply.txid!==txid||!["accepted","rejected","unknown"].includes(reply.state as string)||
          Object.keys(reply).sort().join(",")!==(reply.state==="rejected"?"code,state,txid":"state,txid")||
          reply.state==="rejected"&&(typeof reply.code!=="number"||!Number.isSafeInteger(reply.code)))throw Error("invalid Electrum funding fee delivery");
        return Object.freeze(reply) as FundingBroadcastOutcome;
      }catch{return Object.freeze({state:"unknown" as const,txid});}
    },signal);
  }

  async withCheckedParticipantRedeem<T>(snapshot:BrowserChainSnapshot,context:string,request:string,actor:string,at:string,knowledge:string,parameters:string,creationHeight:string,policy:FundingFeePolicy,
    consume:(handle:ParticipantRedeemReview,assessment:CheckedParticipantRedeem,revalidate:()=>Promise<void>)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(typeof consume!=="function")throw Error("owned participant target scope required");
    return this.#withCheckedPublicRedeem(snapshot,context,request,actor,at,knowledge,parameters,creationHeight,policy,"participant",undefined,(h,a,c)=>consume(h,a as CheckedParticipantRedeem,c),signal);
  }
  async withCheckedInitiatorRedeem<T>(snapshot:BrowserChainSnapshot,context:string,request:string,actor:string,at:string,knowledge:string,notice:string,parameters:string,creationHeight:string,policy:FundingFeePolicy,
    consume:(handle:ParticipantRedeemReview,assessment:CheckedInitiatorRedeem,revalidate:()=>Promise<void>)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(typeof consume!=="function")throw Error("owned initiator target scope required");
    return this.#withCheckedPublicRedeem(snapshot,context,request,actor,at,knowledge,parameters,creationHeight,policy,"initiator",notice,(h,a,c)=>consume(h,a as CheckedInitiatorRedeem,c),signal);
  }
  async #withCheckedPublicRedeem<T>(snapshot:BrowserChainSnapshot,context:string,request:string,actor:string,at:string,knowledge:string,parameters:string,creationHeight:string,policy:FundingFeePolicy,role:"participant"|"initiator",secondNotice:string|undefined,
    consume:(handle:ParticipantRedeemReview,assessment:Readonly<Omit<CheckedParticipantRedeem,"plan">&{plan:ParticipantRedeemPlan|InitiatorRedeemPlan}>,revalidate:()=>Promise<void>)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    const Participant=this.#wasm.BrowserParticipantRedeemPlan,Initiator=this.#wasm.BrowserInitiatorRedeemPlan;
    const own=role==="participant"?"second":"first",targetLeg=role==="participant"?"first":"second";
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||(role==="participant"?!Participant:!Initiator||typeof this.#wasm.validate_browser_funding_notice!=="function")||typeof consume!=="function")throw Error(`owned Electrum ${role} target scope required`);
    const frozen=object(JSON.parse(this.#wasm.validate_frozen_browser_funding(context,request,actor,at))),notice=object(role==="participant"?object(JSON.parse(request)).first_notice:JSON.parse(secondNotice as string)),payload=object(notice.payload),terms=object(object(object(object(JSON.parse(context)).accept).payload).settlement);
    if(frozen.leg!==own||object(terms[targetLeg]).chain_profile!==this.#id)throw Error(`${role} ${targetLeg}-leg target required`);
    if(role==="initiator"){
      const ready=payload.ready_events,original=object(object(JSON.parse(request)).funding);
      if(!Array.isArray(ready)||ready.length!==2||object(ready[0]).event_id!==object(original.initiator_ready).event_id||object(ready[1]).event_id!==object(original.participant_ready).event_id||uint(notice.created_at as string)>uint(this.#clock()))throw Error("original Initiator notice and READY pair required");
      const binding=object(JSON.parse(this.#wasm.validate_browser_funding_notice!(context,actor,secondNotice as string,notice.created_at as string)));
      if(binding.format!=="purity-browser-funding-notice-v1"||binding.trade_id!==frozen.trade_id||binding.agreement_id!==frozen.agreement_id||binding.local_author_pubkey!==actor||binding.leg!=="second"||binding.inner_event_id!==notice.event_id||binding.funds_authorized!==false||binding.secret_exposure_authorized!==false)throw Error("verified second funding notice required");
    }
    const feePolicy=freezeReveal(structuredClone(policy));
    if(Object.keys(feePolicy).sort().join(",")!=="max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks"||typeof feePolicy.require_estimate!=="boolean")throw Error(`explicit ${role} fee policy required`);
    const target=uint(feePolicy.target_blocks),floor=uint(feePolicy.min_sat_per_kvb),cap=uint(feePolicy.max_sat_per_kvb),height=uint(creationHeight);
    if(target===0n||target>1008n||floor===0n||floor>cap||cap>2_100_000_000_000_000n||height===0n||height>uint(snapshot.tip.height))throw Error(`invalid ${role} policy or height`);
    const txid=hex(payload.txid,64),vout=String(payload.vout),script="0020"+hex(payload.script_hash,64);
    if(object(object(JSON.parse(parameters)).policy).require_replacement!==false)
      throw Error("Electrum does not report replacement policy");
    const reviewWithScan=async(gate:ReadGate,scan:OutpointScan)=>{
      const owner=JSON.stringify({local_author_pubkey:actor,frozen_at_utc:at});
      const native=role==="participant"?new Participant!(context,request,owner,knowledge,parameters,scan,this.#clock()):new Initiator!(context,request,owner,knowledge,secondNotice as string,parameters,scan,this.#clock());let held=true,last=uint(this.#clock());
      const live=()=>{if(!held)throw Error(`${role} preparation scope ended`);gate.check();const now=uint(this.#clock());if(now<last)throw Error(`${role} clock rollback`);last=now;this.#verified(snapshot,String(now));native.finish(String(now));};
      const current=async()=>{live();const tip=await this.#tip(gate);if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error(`${role} target tip changed`);live();};
      try{
        const plan=freezeReveal(object(JSON.parse(native.finish(this.#clock()))) as ParticipantRedeemPlan|InitiatorRedeemPlan),leg=plan.target,size=uint(plan.max_vsize),fee=uint(object(plan.parameters).fee_sat as string);
        if(plan.format!==(role==='participant'?'purity-browser-participant-redeem-plan-v1':'purity-browser-initiator-redeem-plan-v1')||['funds_authorized','broadcast_authorized','secret_exposure_authorized'].some(k=>object(plan)[k]!==false))throw Error('public redeem role or authority format mismatch');
        const assess=async():Promise<Readonly<Omit<CheckedParticipantRedeem,"plan">&{plan:ParticipantRedeemPlan|InitiatorRedeemPlan}>>=>{
          await current();
          const hint=await this.getElectrumRedeemHint(snapshot,leg,gate.signal),feeHint=await this.#electrumFeeQuote(snapshot,String(target),gate);
          let rate=floor;
          if(feeHint.estimate===null&&feePolicy.require_estimate)throw Error(`${role} estimate unavailable`);
          if(feeHint.estimate){const n=uint(feeHint.estimate.sat_per_kvb);if(n>cap)throw Error(`${role} current fee exceeds policy`);if(n>rate)rate=n;}
          if(size===0n||size>400000n||(rate*size+999n)/1000n>fee)throw Error(`${role} fee reserve insufficient`);await current();
          return freezeReveal({plan,node_hint:hint,fee_hint:feeHint,fee_policy:feePolicy,effective_sat_per_kvb:String(rate),required_fee_sat:String((rate*size+999n)/1000n),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
        };
        const initial=await assess(),handle:ParticipantRedeemReview=Object.freeze({finish:(now:string)=>{live();return native.finish(now);},verify_signature:(sig:string,now:string)=>{live();return native.verify_signature(sig,now);},assemble:(sig:string,now:string)=>{live();return native.assemble(sig,now);},free:()=>{held=false;}});
        let stop=()=>{};
        const cancelled=new Promise<never>((_resolve,reject)=>{stop=()=>reject(Error(`${role} preparation cancelled`));gate.signal.addEventListener('abort',stop,{once:true});if(gate.signal.aborted)stop();});
        try{const result=await Promise.race([Promise.resolve().then(()=>{live();return consume(handle,initial,async()=>{await assess();});}),cancelled]);await current();return result;}
        finally{gate.signal.removeEventListener('abort',stop);}
      }finally{held=false;native.free();}
    };
    return this.#read(gate=>this.#withTargetOutpointScan(snapshot,{txid,vout,height:creationHeight,script},gate,scan=>reviewWithScan(gate,scan)),signal);
  }

  async getElectrumRedeemHint(snapshot:BrowserChainSnapshot,leg:Readonly<Record<string,string>>,signal?:AbortSignal):Promise<ElectrumOutpointHint>{
    if(leg.tip_hash!==snapshot.tip.tip_hash||leg.tip_height!==snapshot.tip.height||leg.mtp!==snapshot.tip.mtp||
      leg.tip_chainwork!==snapshot.tip.chainwork||leg.chain_profile!==snapshot.tip.profile)throw Error("Electrum redeem snapshot changed");
    const {outpoint}=await this.getElectrumUnspentOutput(snapshot,leg.funding_txid,leg.funding_vout,leg.funding_height,leg.script_pubkey,signal);
    if(outpoint.amount_sat!==leg.amount_sat||outpoint.creation_block_hash!==leg.funding_block||outpoint.is_coinbase||outpoint.confirmations!==leg.confirmations)
      throw Error("Electrum redeem target changed");
    return freezeReveal({source:"electrum_outpoint_hint",txid:outpoint.txid,vout:outpoint.vout,tip_hash:leg.tip_hash,tip_height:leg.tip_height,
      tip_mtp:leg.mtp,tip_chainwork:leg.tip_chainwork,node_version:null,chain_utxo:{amount_sat:leg.amount_sat,script_pubkey:leg.script_pubkey,
        confirmations:leg.confirmations,coinbase:false},funds_authorized:false,broadcast_authorized:false});
  }

  async dispatchPrivateRedeem(snapshot:BrowserChainSnapshot,risk:SwapRevealAssessment,record:FirstRedeemRecord,policy:FundingFeePolicy,nodeVersion:string|null,requireFullRbf:boolean,
    beforeUpload:(signal:AbortSignal)=>Promise<void>,beforeBroadcast:()=>Promise<void>,checkLocal:()=>void,signal?:AbortSignal):Promise<FundingBroadcastOutcome>{
    return this.#dispatchRedeemTarget(snapshot,risk.second,risk.utc_lower,risk.utc_upper,risk.expires_at_utc,record,policy,nodeVersion,requireFullRbf,beforeUpload,beforeBroadcast,checkLocal,signal);
  }

  async dispatchParticipantRedeem(snapshot:BrowserChainSnapshot,record:ParticipantRedeemRecord,policy:FundingFeePolicy,nodeVersion:string|null,requireFullRbf:boolean,
    beforeUpload:(signal:AbortSignal)=>Promise<void>,beforeBroadcast:()=>Promise<void>,checkLocal:()=>void,signal?:AbortSignal):Promise<FundingBroadcastOutcome>{
    return this.#dispatchRedeemTarget(snapshot,record.plan.target,record.plan.prepared_at_utc,record.plan.expires_at_utc,record.plan.expires_at_utc,record,policy,nodeVersion,requireFullRbf,beforeUpload,beforeBroadcast,checkLocal,signal);
  }

  async dispatchInitiatorRedeem(snapshot:BrowserChainSnapshot,record:InitiatorRedeemRecord,policy:FundingFeePolicy,nodeVersion:string|null,requireFullRbf:boolean,
    beforeUpload:(signal:AbortSignal)=>Promise<void>,beforeBroadcast:()=>Promise<void>,checkLocal:()=>void,signal?:AbortSignal):Promise<FundingBroadcastOutcome>{
    if(record.format!=="purity-browser-initiator-redeem-v1"||record.plan.format!=="purity-browser-initiator-redeem-plan-v1"||["funds_authorized","broadcast_authorized","secret_exposure_authorized"].some(k=>object(record)[k]!==false||object(record.plan)[k]!==false))throw Error("Initiator public-secret record required");
    return this.#dispatchRedeemTarget(snapshot,record.plan.target,record.plan.prepared_at_utc,record.plan.expires_at_utc,record.plan.expires_at_utc,record,policy,nodeVersion,requireFullRbf,beforeUpload,beforeBroadcast,checkLocal,signal);
  }

  async #dispatchRedeemTarget(snapshot:BrowserChainSnapshot,leg:Readonly<Record<string,string>>,lower:string,upper:string,expiry:string,record:FirstRedeemRecord|ParticipantRedeemRecord|InitiatorRedeemRecord,policy:FundingFeePolicy,nodeVersion:string|null,requireFullRbf:boolean,
    beforeUpload:(signal:AbortSignal)=>Promise<void>,beforeBroadcast:()=>Promise<void>,checkLocal:()=>void,signal?:AbortSignal):Promise<FundingBroadcastOutcome>{
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum"||leg.chain_profile!==this.#id||leg.tip_hash!==snapshot.tip.tip_hash||leg.tip_height!==snapshot.tip.height||leg.tip_chainwork!==snapshot.tip.chainwork||typeof beforeUpload!=="function"||typeof beforeBroadcast!=="function"||typeof checkLocal!=="function")throw Error("owned redeem target scope required");
    const feePolicy=freezeReveal(structuredClone(policy));
    if(Object.keys(feePolicy).sort().join(",")!=="max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks"||typeof feePolicy.require_estimate!=="boolean"||requireFullRbf!==false||nodeVersion!==null)throw Error("explicit supported redeem policy required");
    const target=uint(feePolicy.target_blocks),floor=uint(feePolicy.min_sat_per_kvb),ceiling=uint(feePolicy.max_sat_per_kvb),size=uint(record.vsize),fee=uint(record.fee_sat);
    if(target===0n||target>1008n||floor===0n||floor>ceiling||ceiling>2_100_000_000_000_000n||size===0n||size>400000n||fee===0n||fee>2_100_000_000_000_000n)throw Error("invalid redeem fee limits");
    return this.#read(async gate=>{
      let lastNow=uint(record.assembled_at_utc);
      const live=()=>{
        const now=uint(this.#clock());
        if(now<lastNow||now<uint(lower)||now>uint(upper)||now>uint(expiry))throw Error("redeem clock outside approved scope");
        lastNow=now;this.#verified(snapshot,String(now));gate.check();checkLocal();
      };
      const check=async()=>{
        live();await this.getElectrumRedeemHint(snapshot,leg,gate.signal);
        const hint=await this.#electrumFeeQuote(snapshot,String(target),gate),estimate=hint.estimate===null?null:uint(hint.estimate.sat_per_kvb);
        if(estimate===null&&feePolicy.require_estimate||estimate!==null&&estimate>ceiling)throw Error("Electrum redeem estimate outside limits");
        const rate=estimate!==null&&estimate>floor?estimate:floor;
        if((rate*size+999n)/1000n>fee)throw Error("redeem fee insufficient");
        const tip=await this.#tip(gate);
        if(tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("Electrum redeem tip changed");
        live();
      };
      await check();await beforeUpload(gate.signal);await check();await beforeBroadcast();live();
      try{
        const response=object(await this.#query({op:"electrum_redeem_broadcast",raw:record.signed_tx_hex,txid:record.txid,wtxid:record.wtxid,
          fee_sat:record.fee_sat,expected_tip_hash:snapshot.tip.tip_hash},gate));
        if(response.txid!==record.txid||!(["accepted","unknown"] as unknown[]).includes(response.state)||Object.keys(response).sort().join(",")!=="state,txid")
          throw Error("invalid Electrum redeem response");
        return Object.freeze(response) as FundingBroadcastOutcome;
      }catch{return Object.freeze({state:"unknown" as const,txid:record.txid});}
    },signal);
  }

  async assessSwapReveal(snapshot: BrowserChainSnapshot, secondBackend: BrowserChainBackend, secondSnapshot: BrowserChainSnapshot, contextJson: string, requestJson: string, creationHeights: Readonly<{ first: string; second: string }>, signal?: AbortSignal): Promise<SwapRevealAssessment> {
    return this.#withRevealScans(snapshot,secondBackend,secondSnapshot,contextJson,requestJson,creationHeights,(_first,_second,risk)=>risk,signal);
  }

  async prepareSwapReveal(snapshot:BrowserChainSnapshot,secondBackend:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    contextJson:string,actor:string,riskRequestJson:string,spendRequestJson:string,creationHeights:Readonly<{first:string;second:string}>,
    signer:(plan:RevealPlan,checkCurrent:()=>Promise<void>)=>string|Promise<string>,signal?:AbortSignal):Promise<RevealSignature>{
    return this.#withSwapReveal(snapshot,secondBackend,secondSnapshot,contextJson,actor,riskRequestJson,spendRequestJson,creationHeights,signer,(_review,record)=>record,signal);
  }

  async #withSwapReveal<T>(snapshot:BrowserChainSnapshot,secondBackend:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    contextJson:string,actor:string,riskRequestJson:string,spendRequestJson:string,creationHeights:Readonly<{first:string;second:string}>,
    signer:(plan:RevealPlan,checkCurrent:()=>Promise<void>)=>string|Promise<string>,consume:(review:RevealReview,record:RevealSignature,checkCurrent:()=>Promise<void>,signal:AbortSignal)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if(typeof signer!=="function"||typeof spendRequestJson!=="string"||new TextEncoder().encode(spendRequestJson).length>32768)throw Error("explicit secret-free reveal signer and spend required");
    hex(actor,64);
    return this.#withRevealScans(snapshot,secondBackend,secondSnapshot,contextJson,riskRequestJson,creationHeights,async(first,second,risk,checkCurrent,gate)=>{
      const native=new this.#wasm.BrowserRevealPlan(contextJson,actor,riskRequestJson,spendRequestJson,first,second);
      try{
        await checkCurrent();
        const plan=JSON.parse(native.finish(this.#clock())) as RevealPlan;
        if(plan.format!=="purity-browser-reveal-plan-v1"||plan.local_author_pubkey!==actor||plan.signed_context_json!==contextJson||plan.risk_request_json!==riskRequestJson||plan.spend_request_json!==spendRequestJson||
          JSON.stringify(plan.risk)!==JSON.stringify(risk)||plan.template.leg!=="second"||plan.template.branch!=="redeem"||
          plan.funds_authorized!==false||plan.broadcast_authorized!==false||plan.secret_exposure_authorized!==false)throw Error("reveal plan binding mismatch");
        const checkSigning=async()=>{await checkCurrent();native.finish(this.#clock());gate.check();};
        let abortSigner!:()=>void;
        const cancelled=new Promise<never>((_resolve,reject)=>{
          abortSigner=()=>reject(Error("reveal signer cancelled or timed out"));
          gate.signal.addEventListener("abort",abortSigner,{once:true});
          if(gate.signal.aborted)abortSigner();
        });
        let signature:string;
        try{
          signature=await Promise.race([Promise.resolve().then(async()=>{await checkSigning();return signer(freezeReveal(plan),checkSigning);}),cancelled]);
        }finally{gate.signal.removeEventListener("abort",abortSigner);}
        await checkCurrent();
        const record=JSON.parse(native.verify_signature(signature,this.#clock())) as RevealSignature;
        const result=await consume(native,freezeReveal(record),checkSigning,gate.signal);await checkSigning();return result;
      }finally{native.free();}
    },signal);
  }

  async prepareCheckedSwapReveal(snapshot:BrowserChainSnapshot,secondBackend:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    context:string,actor:string,risk:string,spend:string,heights:Readonly<{first:string;second:string}>,feePolicy:FundingFeePolicy,
    signer:(plan:RevealPlan,assessment:RevealFeeAssessment)=>string|Promise<string>,signal?:AbortSignal):Promise<CheckedRevealPreparation>{
    return this.withCheckedSwapReveal(snapshot,secondBackend,secondSnapshot,context,actor,risk,spend,heights,feePolicy,signer,(_review,result)=>result,signal);
  }

  async withCheckedSwapReveal<T>(snapshot:BrowserChainSnapshot,secondBackend:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    context:string,actor:string,risk:string,spend:string,heights:Readonly<{first:string;second:string}>,feePolicy:FundingFeePolicy,
    signer:(plan:RevealPlan,assessment:RevealFeeAssessment,checkCurrent:()=>Promise<void>)=>string|Promise<string>,
    consume:(review:RevealReview,assessment:CheckedRevealPreparation,checkCurrent:()=>Promise<void>,signal:AbortSignal)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    const policy=object(structuredClone(feePolicy));
    if(Object.keys(policy).sort().join(",")!=="max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks"||typeof policy.require_estimate!=="boolean"||typeof signer!=="function"||typeof consume!=="function")throw Error("explicit local reveal fee policy and signer required");
    const target=uint(policy.target_blocks as string),floor=uint(policy.min_sat_per_kvb as string),ceiling=uint(policy.max_sat_per_kvb as string);
    if(target===0n||target>1008n||floor===0n||floor>ceiling||ceiling>2_100_000_000_000_000n)throw Error("invalid local reveal fee limits");
    const request=object(JSON.parse(spend)),fee=uint(request.fee_sat as string);
    let initial:FeePolicyHint|ElectrumFeeQuote|undefined,last:RevealFeeAssessment|undefined;
    return this.#withSwapReveal(snapshot,secondBackend,secondSnapshot,context,actor,risk,spend,heights,async(plan,checkCurrent)=>{
      const size=uint(plan.max_vsize);if(size===0n||size>400000n)throw Error("invalid native reveal vsize limit");
      const checkFee=async():Promise<RevealFeeAssessment>=>{
        await checkCurrent();const hint=await secondBackend.getFundingSigningFeeHint(secondSnapshot,String(target),signal);await checkCurrent();let rate=floor;
        if(hint.estimate===null){if(policy.require_estimate)throw Error("reveal estimate unavailable");}
        else{const value=uint(hint.estimate.sat_per_kvb);if(value>ceiling)throw Error("reveal fee rate exceeds local ceiling");if(value>rate)rate=value;}
        const required=(size*rate+999n)/1000n;if(fee<required)throw Error("reveal fee below current requirement");
        return freezeReveal({plan,node_hint:hint,fee_policy:policy as FundingFeePolicy,fee_vsize_limit:String(size),effective_sat_per_kvb:String(rate),required_fee_sat:String(required),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
      };
      const before=await checkFee();initial=before.node_hint;
      const signed=await signer(plan,before,checkCurrent);last=await checkFee();return signed;
    },async(review,signature,checkCurrent,scopeSignal)=>{
      if(!initial||!last)throw Error("missing checked reveal fee evidence");
      const result:CheckedRevealPreparation=freezeReveal({format:"purity-browser-checked-reveal-preparation-v1",signature,
      initial_node_hint:initial,final_node_hint:last.node_hint,fee_policy:last.fee_policy,fee_vsize_limit:last.fee_vsize_limit,
      effective_sat_per_kvb:last.effective_sat_per_kvb,required_fee_sat:last.required_fee_sat,checked_at_utc:signature.signature_checked_at_utc,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
      return consume(review,result,checkCurrent,scopeSignal);
    },signal);
  }

  async #withRevealScans<T>(snapshot:BrowserChainSnapshot,secondBackend:BrowserChainBackend,secondSnapshot:BrowserChainSnapshot,
    contextJson:string,requestJson:string,creationHeights:Readonly<{first:string;second:string}>,
    consume:(first:OutpointScan,second:OutpointScan,risk:SwapRevealAssessment,checkCurrent:()=>Promise<void>,gate:ReadGate)=>T|Promise<T>,signal?:AbortSignal):Promise<T>{
    if (!(secondBackend instanceof BrowserChainBackend)) throw Error("second chain reader required");
    const other = secondBackend;
    if (!this.#owned.has(snapshot) || !other.#owned.has(secondSnapshot)) throw Error("snapshot does not belong to its chain reader");
    if (this.#id === other.#id || snapshot.tip.chain === secondSnapshot.tip.chain || this.#wasm !== other.#wasm) throw Error("distinct chains and common WASM verifier required");
    if(snapshot.tip.source!=="electrum"||secondSnapshot.tip.source!=="electrum")throw Error("dual Electrum reveal snapshots required");
    if (typeof contextJson !== "string" || typeof requestJson !== "string" || [contextJson, requestJson].some(raw => new TextEncoder().encode(raw).length > 32768)) throw Error("oversized risk input");
    const request = object(JSON.parse(requestJson)), heights = object(creationHeights);
    if (Object.keys(heights).sort().join(",") !== "first,second") throw Error("invalid funding heights");
    const locators = ["first", "second"].map((name, i) => {
      const payload = object(object(request[`${name}_notice`]).payload), height = heights[name] as string;
      const txid = hex(payload.txid, 64), vout = payload.vout as string, at = uint(height);
      if (uint(vout) > 0xffffffffn || at === 0n || at > uint((i ? secondSnapshot : snapshot).tip.height)) throw Error("funding locator exceeds snapshot");
      return { txid, vout, height, script:"0020"+hex(payload.script_hash,64) };
    });
    const lower = uint(request.utc_lower as string), upper = uint(request.utc_upper as string);
    const lastClock=[0n,0n];
    const checkClock = () => {
      for (const [i,clock] of [this.#clock, other.#clock].entries()) {
        const now = uint(clock());
        if (now < lastClock[i]) throw Error("reveal preparation clock rewind");
        if (now < lower || now > upper) throw Error("local clock outside risk UTC window");
        lastClock[i]=now;
      }
    };
    return this.#read(async gate => {
      checkClock(); this.#verified(snapshot, this.#clock()); other.#verified(secondSnapshot, other.#clock());
      return this.#withTargetOutpointScan(snapshot,locators[0],gate,firstScan =>
        other.#withTargetOutpointScan(secondSnapshot,locators[1],gate,async secondScan => {
          let risk:SwapRevealAssessment|undefined;
          const checkCurrent=async()=>{
            checkClock();gate.check();
            if(risk)await Promise.all([
              this.getElectrumRedeemHint(snapshot,risk.first,gate.signal),
              other.getElectrumRedeemHint(secondSnapshot,risk.second,gate.signal),
            ]);
            const [firstTip,secondTip] = await Promise.all([this.#tip(gate),other.#tip(gate)]);
            if (firstTip.hash !== snapshot.tip.tip_hash || String(firstTip.height) !== snapshot.tip.height || secondTip.hash !== secondSnapshot.tip.tip_hash || String(secondTip.height) !== secondSnapshot.tip.height) throw Error("chain tip changed during dual risk read");
            checkClock(); this.#verified(snapshot, this.#clock()); other.#verified(secondSnapshot, other.#clock()); gate.check();
          };
          await checkCurrent();
          const result = object(JSON.parse(this.#wasm.assess_swap_reveal(contextJson, requestJson, firstScan, secondScan)));
          if (result.decision !== "passes_declared_fixed_path_assumptions" || result.funds_authorized !== false || result.secret_exposure_authorized !== false || result.utxo_status !== "unknown" || result.mempool_status !== "unknown" || result.fee_assumption !== "declared-budget-only") throw Error("unexpected risk authority");
          for (const [i, name] of ["first", "second"].entries()) {
            const leg = object(result[name]), snap = i ? secondSnapshot : snapshot;
            if (leg.chain_profile !== snap.tip.profile || leg.tip_hash !== snap.tip.tip_hash || leg.funding_txid !== locators[i].txid || leg.funding_vout !== locators[i].vout || leg.funding_height !== locators[i].height) throw Error("risk scan binding mismatch");
            result[name] = Object.freeze(leg);
          }
          const policy = object(result.policy); policy.first = Object.freeze(object(policy.first)); policy.second = Object.freeze(object(policy.second)); result.policy = Object.freeze(policy);
          checkClock(); gate.check();
          risk=Object.freeze(result) as SwapRevealAssessment;
          const consumed=await consume(firstScan,secondScan,risk,checkCurrent,gate);
          await checkCurrent();return consumed;
        }));
    }, signal, Math.min(this.#timeout, other.#timeout));
  }

  async getIsolatedInputEvidence(snapshot: BrowserChainSnapshot, oppositeBackend: BrowserChainBackend, oppositeSnapshot: BrowserChainSnapshot, locator: IsolatedInputLocator, localPolicy: IsolationPolicy, signal?: AbortSignal, expectedPendingSpender?:string): Promise<IsolatedInputEvidence> {
    if(!this.#owned.has(snapshot)||!(oppositeBackend instanceof BrowserChainBackend)||!oppositeBackend.#owned.has(oppositeSnapshot)||
      snapshot.tip.source!=="electrum"||oppositeSnapshot.tip.source!=="electrum"||this.#wasm!==oppositeBackend.#wasm||snapshot.tip.chain===oppositeSnapshot.tip.chain)
      throw Error("owned dual Electrum isolation snapshots required");
    const hint=structuredClone(locator),policy=structuredClone(localPolicy),other=oppositeBackend;
    if(Object.keys(policy).sort().join(",")!=="min_root_depth,min_root_height"||uint(policy.min_root_depth)===0n||
      uint(hint.root_height)<=uint(policy.min_root_height))throw Error("invalid Electrum isolation policy");
    const age=uint(this.#age)<uint(other.#age)?this.#age:other.#age;
    return this.#read(async gate=>{
      this.#verified(snapshot,this.#clock());other.#verified(oppositeSnapshot,other.#clock());
      const proof=await this.#readElectrumFundingInput(snapshot,other,oppositeSnapshot,hint,gate);
      const [intended,opposite]=await Promise.all([
        this.#indexedSnapshot(snapshot.tip.tip_hash,snapshot.tip.height,snapshot.evidence.observed_at_utc,[hint.root_height],gate),
        other.#indexedSnapshot(oppositeSnapshot.tip.tip_hash,oppositeSnapshot.tip.height,oppositeSnapshot.evidence.observed_at_utc,[hint.root_height],gate),
      ]);
      for(const [current,original] of [[intended,snapshot],[opposite,oppositeSnapshot]]){
        if(current.tip.mtp!==original.tip.mtp||current.tip.block_time!==original.tip.block_time||current.tip.chainwork!==original.tip.chainwork)
          throw Error("Electrum isolation chain state changed");
      }
      const [tip,otherTip]=await Promise.all([this.#tip(gate),other.#tip(gate)]);
      if(tip.hash!==intended.tip.tip_hash||otherTip.hash!==opposite.tip.tip_hash||
        String(tip.height)!==intended.tip.height||String(otherTip.height)!==opposite.tip.height)throw Error("Electrum isolation tip changed");
      const local=uint(this.#clock()),remote=uint(other.#clock()),now=String(local>remote?local:remote);
      const result=JSON.parse(this.#wasm.verify_browser_electrum_isolated_input(this.#profile,JSON.stringify(intended.evidence),
        other.#profile,JSON.stringify(opposite.evidence),now,age,JSON.stringify({txid:hint.outpoint_txid,vout:hint.outpoint_vout,...policy,proof,expected_pending_spender:expectedPendingSpender}))) as IsolatedInputEvidence;
      gate.check();return freezeReveal(result);
    },signal,Math.min(this.#timeout,other.#timeout));
  }

  #electrumOutpoint(tip:ChainTip,txid:string,vout:string,script:string,gate:ReadGate,decode?: (raw:string)=>unknown):Promise<unknown>{
    if(!/^(?:[0-9a-f]{2}){1,10000}$/.test(script)||uint(vout)>0xffffffffn)throw Error("invalid Electrum outpoint");
    return this.#query({op:"electrum_outpoint",txid:hex(txid,64),vout,script_pubkey:script,expected_tip_hash:tip.tip_hash},gate,decode);
  }

  async getAvailableCpfpChange(snapshot:BrowserChainSnapshot,parent:Readonly<{txid:string;raw:string;script:string}>,signal?:AbortSignal){
    if(!this.#owned.has(snapshot)||snapshot.tip.source!=="electrum")throw Error("owned Electrum CPFP snapshot required");
    const {txid,raw,script}=parent;
    return this.#read(async gate=>{
      const started=uint(this.#clock());this.#verified(snapshot,String(started));
      const indexed=await this.#electrumOutpoint(snapshot.tip,txid,"1",script,gate);
      const tip=await this.#tip(gate),now=uint(this.#clock());
      if(now<started||tip.hash!==snapshot.tip.tip_hash||String(tip.height)!==snapshot.tip.height)throw Error("Electrum CPFP tip changed");
      const change=JSON.parse(this.#wasm.verify_browser_electrum_cpfp_change(this.#profile,JSON.stringify(snapshot.evidence),String(now),this.#age,raw,JSON.stringify(indexed)));
      gate.check();return freezeReveal(object(change));
    },signal);
  }

  async #readElectrumFundingInput(snapshot:BrowserChainSnapshot,other:BrowserChainBackend,opposite:BrowserChainSnapshot,locator:IsolatedInputLocator,gate:ReadGate){
    const inspectCoinbase=this.#wasm.inspect_electrum_coinbase,inspectSpend=this.#wasm.inspect_electrum_spend_output;
    const root=uint(locator.root_height);
    if(!inspectCoinbase||!inspectSpend||Object.keys(locator).sort().join(",")!=="outpoint_txid,outpoint_vout,root_height,root_vout,steps"||
      !Array.isArray(locator.steps)||locator.steps.length>128||root===0n||root>uint(snapshot.tip.height)||root>uint(opposite.tip.height)||
      uint(locator.root_vout)>0xffffffffn||uint(locator.outpoint_vout)>0xffffffffn)throw Error("invalid Electrum funding locator");
    for(const step of locator.steps){
      if(Object.keys(step).sort().join(",")!=="height,next_output_vout,txid"||uint(step.height)<root||
        uint(step.height)>uint(snapshot.tip.height)||uint(step.next_output_vout)>0xffffffffn)throw Error("invalid Electrum ancestry locator");
      hex(step.txid,64);
    }
    hex(locator.outpoint_txid,64);
    const [intended_coinbase,opposite_coinbase]=await Promise.all([
      this.#query({op:"electrum_coinbase",height:locator.root_height,expected_tip_hash:snapshot.tip.tip_hash},gate),
      other.#query({op:"electrum_coinbase",height:locator.root_height,expected_tip_hash:opposite.tip.tip_hash},gate),
    ]);
    let output=object(JSON.parse(inspectCoinbase(object(object(intended_coinbase).transaction).tx_hex as string,locator.root_height,locator.root_vout)));
    let point={txid:hex(output.txid,64),vout:locator.root_vout},evidenceBytes=JSON.stringify([intended_coinbase,opposite_coinbase]).length;
    const steps=[];
    for(const step of locator.steps){
      const previous=await this.#electrumOutpoint(snapshot.tip,point.txid,point.vout,output.script_pubkey as string,gate);
      evidenceBytes+=JSON.stringify(previous).length;
      if(evidenceBytes>16_000_000)throw Error("funding ancestry exceeds evidence limit");
      output=object(JSON.parse(inspectSpend(object(object(previous).spender).tx_hex as string,step.next_output_vout,point.txid,point.vout)));
      point={txid:hex(step.txid,64),vout:step.next_output_vout};
      if(output.txid!==point.txid)throw Error("funding ancestry transaction changed");
      steps.push({txid:step.txid,height:step.height,next_output_vout:step.next_output_vout,previous});
    }
    if(point.txid!==locator.outpoint_txid||point.vout!==locator.outpoint_vout)throw Error("Electrum funding locator does not match ancestry");
    const terminal=await this.#electrumOutpoint(snapshot.tip,point.txid,point.vout,output.script_pubkey as string,gate);
    if(evidenceBytes+JSON.stringify(terminal).length>16_000_000)throw Error("funding ancestry exceeds evidence limit");
    gate.check();return {root_height:locator.root_height,root_vout:locator.root_vout,intended_coinbase,opposite_coinbase,steps,terminal};
  }

  async assessSwapFunding(snapshot: BrowserChainSnapshot, secondBackend: BrowserChainBackend, secondSnapshot: BrowserChainSnapshot,
    contextJson: string, requestJson: string, localAuthor: string, inputLocators: readonly IsolatedInputLocator[], firstFundingHeight?: string, signal?: AbortSignal): Promise<SwapFundingAssessment> {
    return this.withReviewedFunding(snapshot,secondBackend,secondSnapshot,contextJson,requestJson,localAuthor,inputLocators,(_review,result)=>result,firstFundingHeight,signal);
  }

  async withCheckedFunding<T>(snapshot: BrowserChainSnapshot, secondBackend: BrowserChainBackend, secondSnapshot: BrowserChainSnapshot,
    contextJson: string, requestJson: string, localAuthor: string, inputLocators: readonly IsolatedInputLocator[], feePolicy: FundingFeePolicy,
    consume: (review: FundingReview, result: CheckedFundingAssessment, send: FundingSender) => T | Promise<T>, firstFundingHeight?: string, signal?: AbortSignal): Promise<T> {
    const policy = object(structuredClone(feePolicy));
    if (Object.keys(policy).sort().join(",") !== "max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks" || typeof policy.require_estimate !== "boolean" || typeof consume !== "function") throw Error("explicit local funding fee policy required");
    const target = uint(policy.target_blocks as string), floor = uint(policy.min_sat_per_kvb as string), ceiling = uint(policy.max_sat_per_kvb as string);
    if (target === 0n || target > 1008n || floor === 0n || floor > ceiling || ceiling > 2_100_000_000_000_000n) throw Error("invalid local funding fee limits");
    return this.withReviewedFunding(snapshot,secondBackend,secondSnapshot,contextJson,requestJson,localAuthor,inputLocators,async (review,result) => {
      const own = result.leg === "first" ? this : secondBackend, ownSnapshot = result.leg === "first" ? snapshot : secondSnapshot;
      const request = object(JSON.parse(requestJson)), raw = object(request.candidate).signed_tx_hex;
      if (typeof raw !== "string" || !/^[0-9a-f]+$/.test(raw) || raw.length % 2) throw Error("invalid exact funding candidate");
      const size = uint(result.vsize), fee = uint(result.fee_sat);
      if (size === 0n || size > 400000n || fee === 0n || fee > 2_100_000_000_000_000n || result.fee_sat !== object(request.funding).fee_sat) throw Error("invalid native funding fee summary");
      return own.#read(async gate => {
        const readPolicy = async () => {
        const hint = {...await own.#electrumFeeHint(ownSnapshot,String(target),result,gate)} as Record<string,unknown>;
        if (Object.keys(hint).sort().join(",") !== "broadcast_authorized,estimate,fee_sat,funds_authorized,mempool_acceptance,requested_blocks,source,tip_chainwork,tip_hash,tip_height,txid,vsize,wtxid" ||
            hint.source !== "electrum_fee_policy" || hint.funds_authorized !== false || hint.broadcast_authorized !== false || hint.mempool_acceptance !== "not_requested" ||
            hint.txid !== result.txid || hint.wtxid !== result.wtxid || hint.vsize !== result.vsize || hint.fee_sat !== result.fee_sat || hint.requested_blocks !== String(target) ||
            hint.tip_hash !== ownSnapshot.tip.tip_hash || hint.tip_height !== ownSnapshot.tip.height || hint.tip_chainwork !== ownSnapshot.tip.chainwork) throw Error("funding node policy hint rejected");
        let rate = floor;
        if (hint.estimate === null) { if (policy.require_estimate) throw Error("current funding fee estimate unavailable"); }
        else {
          const estimate = object(hint.estimate);
          if (Object.keys(estimate).sort().join(",") !== "blocks,sat_per_kvb") throw Error("invalid funding fee estimate");
          const blocks = uint(estimate.blocks as string), estimated = uint(estimate.sat_per_kvb as string);
          if (blocks === 0n || blocks > target || estimated === 0n || estimated > ceiling) throw Error("funding fee estimate outside local limits");
          if (estimated > rate) rate = estimated;
          hint.estimate = Object.freeze(estimate);
        }
        const required = (rate * size + 999n) / 1000n;
        if (fee < required) throw Error("frozen funding fee below current local requirement");
        return {hint:Object.freeze(hint) as FundingPolicyHint,rate,required};
        };
        const terms = object(object(object(JSON.parse(contextJson)).accept).payload);
        const uncertainty = uint(object(object(terms.settlement).risk).clock_uncertainty_seconds as string);
        let lastNow = uint(result.checked_at_utc);
        const verifyCurrent = async () => {
          const [first,second] = await Promise.all([this.#tip(gate),secondBackend.#tip(gate)]);
          if (first.hash !== snapshot.tip.tip_hash || String(first.height) !== snapshot.tip.height || second.hash !== secondSnapshot.tip.tip_hash || String(second.height) !== secondSnapshot.tip.height) throw Error("chain tip changed during funding policy check");
          this.#verified(snapshot,this.#clock());secondBackend.#verified(secondSnapshot,secondBackend.#clock());
          const firstNow = uint(this.#clock()), secondNow = uint(secondBackend.#clock());
          if ((firstNow > secondNow ? firstNow - secondNow : secondNow - firstNow) > uncertainty) throw Error("funding policy clock disagreement");
          const now = firstNow > secondNow ? firstNow : secondNow;
          if (now < lastNow) throw Error("funding policy clock rewind");
          lastNow = now;review.finish(String(now));gate.check();return String(now);
        };
        const currentPolicy = await readPolicy(), checkedAt = await verifyCurrent();
        const evidence = Object.freeze({review:result,node_hint:currentPolicy.hint,fee_policy:Object.freeze(policy) as FundingFeePolicy,
          effective_sat_per_kvb:String(currentPolicy.rate),required_fee_sat:String(currentPolicy.required),checked_at_utc:checkedAt,expires_at_utc:result.expires_at_utc,funds_authorized:false as const,broadcast_authorized:false as const});
        let held = true, used = false, pending: Promise<FundingBroadcastOutcome> | undefined;
        const send: FundingSender = (beforeSend, check) => {
          if (!held || used || typeof beforeSend !== "function" || typeof check !== "function") return Promise.reject(Error("single active funding sender required"));
          used = true;
          pending = (async () => {
            await readPolicy();await beforeSend();
            const inputs = [];
            let evidenceBytes = 0;
            for (const input of result.inputs) {
              const current = await own.#electrumOutpoint(ownSnapshot.tip,input.outpoint_txid,input.outpoint_vout,input.script_pubkey,gate);
              evidenceBytes += JSON.stringify(current).length;
              if (evidenceBytes > 16_000_000) throw Error("funding input recheck exceeds evidence limit");
              inputs.push(current);
            }
            let first_funding: unknown = null;
            if (result.first_funding) {
              const notice = object(object(request.first_notice).payload);
              first_funding = await this.#electrumOutpoint(snapshot.tip,result.first_funding.txid,result.first_funding.vout,
                "0020"+hex(notice.script_hash,64),gate);
            }
            const at = await verifyCurrent();
            review.recheck_electrum_funding(JSON.stringify({inputs,first_funding}),at);
            check();gate.check();
            const firstNow = uint(this.#clock()), secondNow = uint(secondBackend.#clock()), now = firstNow > secondNow ? firstNow : secondNow;
            if (now < lastNow || (firstNow > secondNow ? firstNow - secondNow : secondNow - firstNow) > uncertainty) throw Error("funding sender clock changed");
            lastNow = now;review.finish(String(now));gate.check();
            try {
              const response = object(await own.#query({op:"electrum_funding_broadcast",raw,txid:result.txid,wtxid:result.wtxid,expected_tip_hash:ownSnapshot.tip.tip_hash},gate));
              const keys = Object.keys(response).sort().join(",");
              if (response.txid !== result.txid || !["accepted","rejected","unknown"].includes(response.state as string) ||
                  keys !== (response.state === "rejected" ? "code,state,txid" : "state,txid") ||
                  response.state === "rejected" && (typeof response.code !== "number" || !Number.isSafeInteger(response.code))) throw Error("invalid funding delivery response");
              return Object.freeze(response) as FundingBroadcastOutcome;
            } catch { return Object.freeze({state:"unknown" as const,txid:result.txid}); }
          })();
          pending.catch(()=>{});
          return pending;
        };
        try {
          const consumed = await consume(review,evidence,send);
          held = false;
          if (pending) await pending;
          await verifyCurrent();return consumed;
        } finally { held = false;if (pending) await pending.catch(()=>{}); }
      },signal,Math.min(this.#timeout,secondBackend.#timeout));
    },firstFundingHeight,signal);
  }

  async withReviewedFunding<T>(snapshot: BrowserChainSnapshot, secondBackend: BrowserChainBackend, secondSnapshot: BrowserChainSnapshot,
    contextJson: string, requestJson: string, localAuthor: string, inputLocators: readonly IsolatedInputLocator[],
    consume: (review: FundingReview, result: SwapFundingAssessment) => T | Promise<T>, firstFundingHeight?: string, signal?: AbortSignal): Promise<T> {
    if (typeof consume !== "function") throw Error("native funding consumer required");
    if (!(secondBackend instanceof BrowserChainBackend)) throw Error("second chain reader required");
    const other = secondBackend;
    if (!this.#owned.has(snapshot) || !other.#owned.has(secondSnapshot)) throw Error("snapshot does not belong to its chain reader");
    if (this.#id === other.#id || snapshot.tip.chain === secondSnapshot.tip.chain || this.#wasm !== other.#wasm) throw Error("distinct chains and common verifier required");
    if (snapshot.tip.source !== "electrum" || secondSnapshot.tip.source !== "electrum") throw Error("dual Electrum funding snapshots required");
    if (typeof contextJson !== "string" || typeof requestJson !== "string" || [contextJson, requestJson].some(raw => new TextEncoder().encode(raw).length > 32768)) throw Error("oversized funding review input");
    const context = object(JSON.parse(contextJson)), request = object(JSON.parse(requestJson)), funding = object(request.funding);
    const firstLeg = funding.leg === "first", inputs = funding.inputs;
    if (!Array.isArray(inputs) || !Array.isArray(inputLocators) || inputs.length !== inputLocators.length || inputLocators.length === 0 || inputLocators.length > 32 ||
        firstLeg && firstFundingHeight !== undefined || !firstLeg && firstFundingHeight === undefined) throw Error("funding locator coverage mismatch");
    const locators = structuredClone(inputLocators);
    for (const [i, locator] of locators.entries()) {
      const expected = object(inputs[i]);
      if (locator.outpoint_txid !== expected.txid || locator.outpoint_vout !== expected.vout) throw Error("funding input locator mismatch");
    }
    const terms = object(object(context.accept).payload), settlement = object(terms.settlement);
    const uncertainty = uint(object(settlement.risk).clock_uncertainty_seconds as string);
    let lastNow = uint(context.now_utc as string);
    const commonNow = () => {
      const first = uint(this.#clock()), second = uint(other.#clock());
      if ((first > second ? first - second : second - first) > uncertainty) throw Error("funding reader clock disagreement");
      const now = first > second ? first : second;
      if (now < lastNow) throw Error("funding review clock rewind");
      lastNow = now;
      return String(now);
    };
    return this.#read(async gate => {
      commonNow(); this.#verified(snapshot, this.#clock()); other.#verified(secondSnapshot, other.#clock()); gate.check();
      const readyPositions = [funding.initiator_ready, funding.participant_ready]
        .flatMap(event => {
          const positions = object(object(event).payload).observation_start;
          if (!Array.isArray(positions) || positions.length !== 2) throw Error("funding READY positions invalid");
          return positions.map(object);
        });
      const refs = (profile: string) => [
        ...locators.map(locator => locator.root_height),
        ...readyPositions.filter(point => point.chain_profile === profile).map(point => point.height as string),
      ];
      const [firstPath, secondPath] = await Promise.all([
        this.#indexedSnapshot(snapshot.tip.tip_hash, snapshot.tip.height, snapshot.evidence.observed_at_utc,
          [...refs(this.#id), ...(firstFundingHeight === undefined ? [] : [firstFundingHeight])], gate),
        other.#indexedSnapshot(secondSnapshot.tip.tip_hash, secondSnapshot.tip.height, secondSnapshot.evidence.observed_at_utc, refs(other.#id), gate),
      ]);
      if ([firstPath, secondPath].some((path, i) => {
        const prior = i === 0 ? snapshot.tip : secondSnapshot.tip;
        return path.tip.mtp !== prior.mtp || path.tip.block_time !== prior.block_time || path.tip.chainwork !== prior.chainwork;
      })) throw Error("Electrum snapshot metadata changed");
      const review = new this.#wasm.BrowserFundingReview(contextJson, requestJson, this.#profile, JSON.stringify(firstPath.evidence), other.#profile, JSON.stringify(secondPath.evidence), localAuthor);
      try {
        const own = firstLeg ? this : other, opposite = firstLeg ? other : this;
        const ownSnapshot = firstLeg ? snapshot : secondSnapshot, oppositeSnapshot = firstLeg ? secondSnapshot : snapshot;
        for (const locator of locators) {
          const proof=await own.#readElectrumFundingInput(ownSnapshot,opposite,oppositeSnapshot,locator,gate);
          review.add_electrum_input(JSON.stringify(proof),commonNow());
        }
        if (!firstLeg) {
          const notice = object(object(request.first_notice).payload), height = firstFundingHeight!;
          const output = await this.#electrumOutpoint(snapshot.tip,notice.txid as string,notice.vout as string,"0020"+hex(notice.script_hash,64),gate);
          gate.check();review.add_electrum_first_funding(JSON.stringify(output),height,commonNow());
        }
        const [firstTip,secondTip] = await Promise.all([this.#tip(gate),other.#tip(gate)]);
        if (firstTip.hash !== snapshot.tip.tip_hash || String(firstTip.height) !== snapshot.tip.height || secondTip.hash !== secondSnapshot.tip.tip_hash || String(secondTip.height) !== secondSnapshot.tip.height) throw Error("chain tip changed during funding review");
        this.#verified(snapshot, this.#clock()); other.#verified(secondSnapshot, other.#clock());
        const checkedAt = commonNow(), result = object(JSON.parse(review.finish(checkedAt)));
        if (result.decision !== "passes_declared_fixed_path_funding_assumptions" || result.funds_authorized !== false || result.broadcast_authorized !== false ||
            result.utxo_status !== "unknown" || result.mempool_status !== "unknown" || result.trade_id !== settlement.trade_id || result.agreement_id !== terms.agreement_id || result.leg !== funding.leg ||
            !Array.isArray(result.inputs) || result.inputs.length !== inputs.length || result.checked_at_utc !== checkedAt || uint(result.expires_at_utc as string) < uint(commonNow())) throw Error("unexpected funding review authority or binding");
        hex(result.txid, 64); hex(result.wtxid, 64);
        for (const [name, snap] of [["first", snapshot], ["second", secondSnapshot]] as const) {
          const leg = object(result[name]);
          if (leg.chain_profile !== snap.tip.profile || leg.tip_hash !== snap.tip.tip_hash || leg.height !== snap.tip.height || leg.mtp !== snap.tip.mtp || leg.chainwork !== snap.tip.chainwork) throw Error("funding review tip mismatch");
          result[name] = Object.freeze(leg);
        }
        result.inputs = Object.freeze(result.inputs.map((value, i) => {
          const input = object(value), expected = object(inputs[i]);
          if (input.source !== snapshot.tip.source || input.outpoint_txid !== expected.txid || input.outpoint_vout !== expected.vout || input.amount_sat !== expected.amount || input.script_pubkey !== expected.script_pubkey || input.intended_tip !== ownSnapshot.tip.tip_hash || input.opposite_tip !== oppositeSnapshot.tip.tip_hash) throw Error("funding review input mismatch");
          return Object.freeze(input);
        }));
        if (firstLeg && result.first_funding !== null || !firstLeg && object(result.first_funding).txid !== object(object(request.first_notice).payload).txid) throw Error("funding review first outpoint mismatch");
        if (result.first_funding !== null) result.first_funding = Object.freeze(object(result.first_funding));
        result.policy = Object.freeze(object(result.policy)); gate.check();
        const consumed = await consume(review,Object.freeze(result) as SwapFundingAssessment);
        gate.check();review.finish(commonNow());gate.check();
        return consumed;
      } finally { review.free(); }
    }, signal, Math.min(this.#timeout, other.#timeout));
  }
}
