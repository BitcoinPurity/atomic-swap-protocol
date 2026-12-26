use crate::{
    funding::{
        funding_confirmation_baseline, load_peer_first_funding_outpoint,
        load_peer_second_funding_outpoint, owned_frozen_regtest_htlc_outpoint,
        peer_first_funding_confirmation_baseline, peer_second_funding_confirmation_baseline,
        StageFundingError,
    },
    watch::same_tip,
    Error as JournalError, Journal, RegtestRecoverySource,
};
use bitcoin::{consensus::deserialize, BlockHash, OutPoint, Transaction, TxOut, Txid, Wtxid};
use purity_chain_backends::{
    ElectrumBackend, RegtestHeaderPath, RegtestScriptSource, TipObservation, TransactionLocation,
};
use purity_swap::{
    evaluate_settlement, ApprovedAssetLimits, Error as SwapError, Htlc, SettlementChainEvidence,
    SettlementChainRisk, SettlementPolicy, SettlementReview, SignedAgreement,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::str::FromStr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RegtestHtlcStatus {
    FundingNotConfirmed,
    Unspent,
    UnknownSpend,
    MempoolSpend {
        txid: Txid,
        refund: bool,
    },
    ConfirmedSpend {
        txid: Txid,
        block_hash: BlockHash,
        confirmations: u64,
        refund: bool,
    },
}

#[derive(Debug, Clone)]
pub struct RegtestHtlcObservation {
    pub tip: TipObservation,
    pub funding_block: Option<BlockHash>,
    pub funding_confirmations: u64,
    pub status: RegtestHtlcStatus,
}

pub struct RegtestSettlementReviewRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub first_outpoint: OutPoint,
    pub second_outpoint: OutPoint,
    pub first_backend: &'a ElectrumBackend,
    pub second_backend: &'a ElectrumBackend,
    pub policy: &'a SettlementPolicy,
    pub recent_reorg_depth: [u32; 2],
    pub clock_uncertainty_seconds: u64,
}

pub struct RegtestMakerSettlementRequest<'a> {
    pub settlement: RegtestSettlementReviewRequest<'a>,
    pub order: &'a purity_wire::VerifiedEvent,
    pub limits: &'a purity_order_protocol::MarketLimits,
}

#[derive(Debug, Clone, Serialize)]
pub struct MakerInventoryResolution {
    pub order_id: String,
    pub trade_id: String,
    pub resolution: purity_order_protocol::Resolution,
    pub already_recorded: bool,
    pub evidence: Value,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalMakerInventoryPolicy {
    pub settlement: SettlementPolicy,
    pub recent_reorg_depth: [u32; 2],
    pub clock_uncertainty_seconds: u64,
}

impl LocalMakerInventoryPolicy {
    pub fn is_valid(&self) -> bool {
        [&self.settlement.first, &self.settlement.second]
            .iter()
            .all(|risk| risk.min_confirmations > 0 && (1..=30).contains(&risk.max_age))
            && self
                .clock_uncertainty_seconds
                .checked_mul(2)
                .is_some_and(|width| width <= self.settlement.max_clock_uncertainty)
    }
}

#[derive(Debug)]
pub struct RecoveryMakerInventoryOutcome {
    pub trade_id: String,
    pub result: Result<Option<MakerInventoryResolution>, StageFundingError>,
}

pub fn poll_durable_regtest_maker_inventories<F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    policies: &std::collections::BTreeMap<String, LocalMakerInventoryPolicy>,
    mut authorize: F,
) -> Result<Vec<RecoveryMakerInventoryOutcome>, JournalError>
where
    F: FnMut(&str, &SettlementReview) -> bool,
{
    if policies.iter().any(|(trade, policy)| {
        !policy.is_valid()
            || trade.len() != 64
            || !trade
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    }) {
        return Err(JournalError::Conflict);
    }
    let mut outcomes = Vec::new();
    for (trade_id, policy) in policies {
        let result = (|| {
            let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
            let transcript = crate::validate_transcript_against_state(trade_id, &state)?
                .ok_or(StageFundingError::State)?;
            if state["recovery_only"] == true
                || state["ready_sent"] != true
                || state["ready_event"]["author_pubkey"] != transcript[0].author()
            {
                return Err(StageFundingError::State);
            }
            let agreement = crate::recover_signed_agreement_transcript(journal, trade_id, assets)?;
            let (first_outpoint, second_outpoint) =
                match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => (
                        owned_frozen_regtest_htlc_outpoint(journal, &agreement)?,
                        load_peer_second_funding_outpoint(journal, &agreement)?
                            .ok_or(StageFundingError::State)?,
                    ),
                    Some("Participant") => (
                        load_peer_first_funding_outpoint(journal, &agreement)?,
                        owned_frozen_regtest_htlc_outpoint(journal, &agreement)?,
                    ),
                    _ => return Err(StageFundingError::State),
                };
            let select = |profile: &str| {
                if profile == assets.base_chain_profile {
                    Ok(backends[0])
                } else if profile == assets.quote_chain_profile {
                    Ok(backends[1])
                } else {
                    Err(StageFundingError::State)
                }
            };
            let limits = purity_order_protocol::MarketLimits::new(
                assets.base_asset_profile,
                8,
                assets.base_max_money,
                assets.quote_asset_profile,
                8,
                assets.quote_max_money,
            )
            .map_err(|_| StageFundingError::State)?;
            resolve_regtest_maker_inventory(
                &RegtestMakerSettlementRequest {
                    order: &transcript[0],
                    limits: &limits,
                    settlement: RegtestSettlementReviewRequest {
                        agreement: &agreement,
                        first_outpoint,
                        second_outpoint,
                        first_backend: select(&agreement.validated().first().chain_profile)?,
                        second_backend: select(&agreement.validated().second().chain_profile)?,
                        policy: &policy.settlement,
                        recent_reorg_depth: policy.recent_reorg_depth,
                        clock_uncertainty_seconds: policy.clock_uncertainty_seconds,
                    },
                },
                journal,
                |review| authorize(trade_id, review),
            )
        })();
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcomes.push(RecoveryMakerInventoryOutcome {
            trade_id: trade_id.clone(),
            result,
        });
    }
    Ok(outcomes)
}

pub(super) fn settlement_electrum_backends<'a>(
    request: &RegtestSettlementReviewRequest<'a>,
) -> Result<[&'a ElectrumBackend; 2], StageFundingError> {
    let terms = request.agreement.validated();
    if request.first_backend.bound_runtime_profile_id() != terms.first().chain_profile
        || request.second_backend.bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    Ok([request.first_backend, request.second_backend])
}

/// Accepts local settlement risk for inventory only; monitoring must continue.
pub fn resolve_regtest_maker_inventory<F>(
    request: &RegtestMakerSettlementRequest<'_>,
    journal: &mut Journal,
    authorize: F,
) -> Result<Option<MakerInventoryResolution>, StageFundingError>
where
    F: FnOnce(&SettlementReview) -> bool,
{
    use purity_order_protocol::{Inventory, Price, Resolution};
    let settlement = &request.settlement;
    let [first_backend, second_backend] = settlement_electrum_backends(settlement)?;
    let terms = settlement.agreement.validated();
    let trade_id = terms.trade_id();
    journal.current_writer()?;
    if journal.checkpoint.is_none() {
        return Err(StageFundingError::State);
    }
    let (order_revision, mut order_state) = journal
        .load(request.order.id())?
        .ok_or(StageFundingError::State)?;
    let (_, trade_state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let transcript = crate::validate_transcript_against_state(trade_id, &trade_state)?
        .ok_or(StageFundingError::State)?;
    purity_order_protocol::validate_take(request.order, &transcript[1], request.limits)
        .map_err(|_| StageFundingError::State)?;
    let take_id = terms.terms()["take_id"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let accept = &order_state["accepted"][take_id];
    if request.order.kind() != "ORDER"
        || terms.terms()["order_id"] != request.order.id()
        || terms.terms()["maker_pubkey"] != request.order.author()
        || order_state["kind"] != "maker_order_v1"
        || order_state["order_id"] != request.order.id()
        || order_state["recovery_only"] == true
        || trade_state["recovery_only"] == true
        || trade_state["ready_sent"] != true
        || trade_state["ready_event"]["author_pubkey"] != request.order.author()
        || accept["event_id"] != settlement.agreement.accept_event_id()
        || accept["payload"]["settlement"] != *terms.terms()
        || transcript[0].value() != request.order.value()
        || trade_state["signed_agreement_transcript"]["accept"] != *accept
    {
        return Err(StageFundingError::State);
    }
    let payload = &request.order.value()["payload"];
    let price = Price::new(
        purity_wire::uint(&payload["price"]["N"]).map_err(|_| StageFundingError::State)?,
        purity_wire::uint(&payload["price"]["D"]).map_err(|_| StageFundingError::State)?,
        request.limits.base_decimals(),
    )
    .map_err(|_| StageFundingError::State)?;
    let mut inventory = Inventory::restore(
        &order_state["inventory"],
        purity_wire::uint(&payload["amount"]).map_err(|_| StageFundingError::State)?,
        purity_wire::uint(&payload["min_fill"]).map_err(|_| StageFundingError::State)?,
        u64::try_from(price.step()).map_err(|_| StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?;
    if let Some(record) = order_state["maker_inventory_resolutions"].get(trade_id) {
        return Ok(Some(MakerInventoryResolution {
            order_id: request.order.id().into(),
            trade_id: trade_id.into(),
            resolution: serde_json::from_value(record["resolution"].clone())
                .map_err(|_| StageFundingError::State)?,
            already_recorded: true,
            evidence: record.clone(),
        }));
    }
    let first_cycle = poll_both_regtest_htlc_resolutions(
        settlement.agreement,
        settlement.first_outpoint,
        settlement.second_outpoint,
        first_backend,
        second_backend,
        journal,
    );
    let (trade_revision, first_state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let first = review_snapshot(settlement, &first_cycle, &first_state, false)?;
    if !authorize(&first) {
        return Ok(None);
    }
    let second_cycle = poll_both_regtest_htlc_resolutions(
        settlement.agreement,
        settlement.first_outpoint,
        settlement.second_outpoint,
        first_backend,
        second_backend,
        journal,
    );
    let (latest_revision, second_state) =
        journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let second = review_snapshot(settlement, &second_cycle, &second_state, false)?;
    if trade_revision != latest_revision
        || !same_settlement_leg(&first.first, &second.first)
        || !same_settlement_leg(&first.second, &second.second)
    {
        return Err(StageFundingError::State);
    }
    let resolution = match second.outcome {
        purity_swap::SettlementOutcome::Redeemed => Resolution::Settled,
        purity_swap::SettlementOutcome::Refunded => Resolution::RefundConfirmed,
    };
    inventory
        .resolve(trade_id, resolution)
        .map_err(|_| StageFundingError::State)?;
    let record = json!({"kind":"regtest-maker-inventory-resolution-v1",
        "order_id":request.order.id(), "trade_id":trade_id, "take_id":take_id,
        "agreement_id":terms.agreement_id(), "accept_event_id":settlement.agreement.accept_event_id(),
        "swap_revision":latest_revision.to_string(), "resolution":resolution, "review":second});
    order_state["inventory"] =
        serde_json::to_value(inventory).map_err(|_| StageFundingError::State)?;
    if order_state.get("maker_inventory_resolutions").is_none() {
        order_state["maker_inventory_resolutions"] = json!({});
    }
    order_state["maker_inventory_resolutions"][trade_id] = record.clone();
    journal.record_maker_inventory_resolution(request.order.id(), order_revision, &order_state)?;
    Ok(Some(MakerInventoryResolution {
        order_id: request.order.id().into(),
        trade_id: trade_id.into(),
        resolution,
        already_recorded: false,
        evidence: record,
    }))
}

#[derive(Debug)]
pub struct RegtestResolutionCycle {
    pub first: Result<RegtestHtlcObservation, StageFundingError>,
    pub second: Result<RegtestHtlcObservation, StageFundingError>,
    pub view: Result<RegtestSettlementView, StageFundingError>,
}

#[derive(Debug)]
pub enum RecoveryResolutionStatus {
    NotReady,
    AwaitingFunding,
    NeedsAgreement,
    NeedsFundingReview,
    ObservedFirst(Box<Result<RegtestHtlcObservation, StageFundingError>>),
    Observed(Box<RegtestResolutionCycle>),
}

#[derive(Debug)]
pub struct RecoveryResolutionOutcome {
    pub trade_id: String,
    pub status: RecoveryResolutionStatus,
}

/// Observes known HTLC outpoints for every durable trade without broadcasting.
/// Outpoints are reconstructed from frozen local funding and signed peer notices.
pub fn poll_durable_regtest_resolutions<'a>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [impl Into<RegtestRecoverySource<'a>>; 2],
) -> Result<Vec<RecoveryResolutionOutcome>, JournalError> {
    let backends = backends.map(Into::into);
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(JournalError::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryResolutionStatus::NotReady
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryResolutionStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(JournalError::Storage) => return Err(JournalError::Storage),
                    Err(JournalError::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                if state["funding_released"] != true {
                    RecoveryResolutionStatus::AwaitingFunding
                } else if state["peer_ready_event"].is_null()
                    || state["frozen_funding"].as_object().is_none()
                {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryResolutionStatus::NeedsFundingReview
                } else {
                    let outpoints = match state["ready_event"]["payload"]["sender_role"].as_str() {
                        Some("Initiator") => owned_frozen_regtest_htlc_outpoint(
                            journal, &agreement,
                        )
                        .and_then(|first| {
                            load_peer_second_funding_outpoint(journal, &agreement)
                                .map(|second| (first, second))
                        }),
                        Some("Participant") => load_peer_first_funding_outpoint(
                            journal, &agreement,
                        )
                        .and_then(|first| {
                            owned_frozen_regtest_htlc_outpoint(journal, &agreement)
                                .map(|second| (first, Some(second)))
                        }),
                        _ => Err(StageFundingError::State),
                    };
                    match outpoints {
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryResolutionStatus::NeedsFundingReview
                        }
                        Ok((first_outpoint, None)) => {
                            let profile = &agreement.validated().first().chain_profile;
                            let backend = if profile == assets.base_chain_profile {
                                Some(backends[0])
                            } else if profile == assets.quote_chain_profile {
                                Some(backends[1])
                            } else {
                                None
                            };
                            if let Some(backend) = backend {
                                let observed = observe_and_record_regtest_htlc_resolution(
                                    &agreement,
                                    true,
                                    first_outpoint,
                                    backend,
                                    journal,
                                );
                                match observed {
                                    Err(StageFundingError::Journal(error)) => return Err(error),
                                    Err(StageFundingError::Backend) | Ok(_) => {
                                        RecoveryResolutionStatus::ObservedFirst(Box::new(observed))
                                    }
                                    Err(_) => {
                                        journal.pause_both_watch_legs(&trade_id)?;
                                        RecoveryResolutionStatus::NeedsFundingReview
                                    }
                                }
                            } else {
                                journal.pause_both_watch_legs(&trade_id)?;
                                RecoveryResolutionStatus::NeedsAgreement
                            }
                        }
                        Ok((first_outpoint, Some(second_outpoint))) => {
                            let first_profile = &agreement.validated().first().chain_profile;
                            let second_profile = &agreement.validated().second().chain_profile;
                            let select_backend = |profile: &str| {
                                if profile == assets.base_chain_profile {
                                    Some(backends[0])
                                } else if profile == assets.quote_chain_profile {
                                    Some(backends[1])
                                } else {
                                    None
                                }
                            };
                            match (
                                select_backend(first_profile),
                                select_backend(second_profile),
                            ) {
                                (Some(first_backend), Some(second_backend)) => {
                                    let cycle = poll_both_regtest_htlc_resolutions(
                                        &agreement,
                                        first_outpoint,
                                        second_outpoint,
                                        first_backend,
                                        second_backend,
                                        journal,
                                    );
                                    let errors = [
                                        cycle.first.as_ref().err(),
                                        cycle.second.as_ref().err(),
                                        cycle.view.as_ref().err(),
                                    ];
                                    let mut needs_review = false;
                                    for error in errors.into_iter().flatten() {
                                        match error {
                                            StageFundingError::Journal(JournalError::Storage) => {
                                                return Err(JournalError::Storage)
                                            }
                                            StageFundingError::Journal(JournalError::Conflict) => {
                                                return Err(JournalError::Conflict)
                                            }
                                            StageFundingError::Backend => {}
                                            _ => needs_review = true,
                                        }
                                    }
                                    if needs_review {
                                        journal.pause_both_watch_legs(&trade_id)?;
                                        RecoveryResolutionStatus::NeedsFundingReview
                                    } else {
                                        RecoveryResolutionStatus::Observed(Box::new(cycle))
                                    }
                                }
                                _ => {
                                    journal.pause_both_watch_legs(&trade_id)?;
                                    RecoveryResolutionStatus::NeedsAgreement
                                }
                            }
                        }
                    }
                }
            } else {
                RecoveryResolutionStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryResolutionOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Current diagnostic view only. Confirmations in this view never authorize
/// inventory release or establish irreversible settlement finality.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RegtestSettlementView {
    FundingIncomplete,
    FundedUnspent,
    MempoolActivity,
    OneConfirmed,
    SnapshotChanged,
    ProvisionalRedeems {
        first_confirmations: u64,
        second_confirmations: u64,
    },
    ProvisionalRefunds {
        first_confirmations: u64,
        second_confirmations: u64,
    },
    ReviewRequired,
}

fn observed_refund_branch(status: &RegtestHtlcStatus) -> Option<bool> {
    match status {
        RegtestHtlcStatus::MempoolSpend { refund, .. }
        | RegtestHtlcStatus::ConfirmedSpend { refund, .. } => Some(*refund),
        _ => None,
    }
}

fn cross_chain_conflict(first: &RegtestHtlcStatus, second: &RegtestHtlcStatus) -> bool {
    if let (Some(first_refund), Some(second_refund)) = (
        observed_refund_branch(first),
        observed_refund_branch(second),
    ) {
        return first_refund != second_refund;
    }
    matches!(
        (first, second),
        (
            RegtestHtlcStatus::ConfirmedSpend { .. },
            RegtestHtlcStatus::FundingNotConfirmed
        ) | (
            RegtestHtlcStatus::FundingNotConfirmed,
            RegtestHtlcStatus::ConfirmedSpend { .. }
        )
    )
}

fn derive_regtest_settlement_view(
    state: &Value,
    first: &Result<RegtestHtlcObservation, StageFundingError>,
    second: &Result<RegtestHtlcObservation, StageFundingError>,
) -> RegtestSettlementView {
    if state["recovery_only"] == true
        || ["first", "second"].into_iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
    {
        return RegtestSettlementView::ReviewRequired;
    }
    let (Ok(first), Ok(second)) = (first, second) else {
        return RegtestSettlementView::ReviewRequired;
    };
    if cross_chain_conflict(&first.status, &second.status) {
        return RegtestSettlementView::ReviewRequired;
    }
    match (&first.status, &second.status) {
        (
            RegtestHtlcStatus::ConfirmedSpend {
                confirmations: first_confirmations,
                refund: first_refund,
                ..
            },
            RegtestHtlcStatus::ConfirmedSpend {
                confirmations: second_confirmations,
                refund: second_refund,
                ..
            },
        ) => match (first_refund, second_refund) {
            (false, false) => RegtestSettlementView::ProvisionalRedeems {
                first_confirmations: *first_confirmations,
                second_confirmations: *second_confirmations,
            },
            (true, true) => RegtestSettlementView::ProvisionalRefunds {
                first_confirmations: *first_confirmations,
                second_confirmations: *second_confirmations,
            },
            _ => RegtestSettlementView::ReviewRequired,
        },
        (RegtestHtlcStatus::UnknownSpend, _) | (_, RegtestHtlcStatus::UnknownSpend) => {
            RegtestSettlementView::ReviewRequired
        }
        (RegtestHtlcStatus::FundingNotConfirmed, other)
        | (other, RegtestHtlcStatus::FundingNotConfirmed) => {
            if matches!(
                other,
                RegtestHtlcStatus::FundingNotConfirmed | RegtestHtlcStatus::Unspent
            ) {
                RegtestSettlementView::FundingIncomplete
            } else {
                RegtestSettlementView::ReviewRequired
            }
        }
        (RegtestHtlcStatus::MempoolSpend { .. }, _)
        | (_, RegtestHtlcStatus::MempoolSpend { .. }) => RegtestSettlementView::MempoolActivity,
        (RegtestHtlcStatus::ConfirmedSpend { .. }, _)
        | (_, RegtestHtlcStatus::ConfirmedSpend { .. }) => RegtestSettlementView::OneConfirmed,
        (RegtestHtlcStatus::Unspent, RegtestHtlcStatus::Unspent) => {
            RegtestSettlementView::FundedUnspent
        }
    }
}

fn hex32(value: &str) -> Result<[u8; 32], StageFundingError> {
    hex::decode(value)
        .map_err(|_| StageFundingError::State)?
        .try_into()
        .map_err(|_| StageFundingError::State)
}

pub(super) fn signed_settlement_floor(
    agreement: &SignedAgreement,
    profile: &str,
    policy: &SettlementChainRisk,
) -> Result<(), StageFundingError> {
    let chains = agreement.validated().terms()["risk"]["chains"]
        .as_array()
        .ok_or(StageFundingError::State)?;
    let signed = chains
        .iter()
        .find(|chain| chain["chain_profile"] == profile)
        .ok_or(StageFundingError::State)?;
    let confirmations =
        purity_wire::uint(&signed["min_confirmations"]).map_err(|_| StageFundingError::State)?;
    let work =
        purity_wire::uint(&signed["min_chainwork_delta"]).map_err(|_| StageFundingError::State)?;
    if u64::from(policy.min_confirmations) < confirmations
        || policy.min_chainwork_delta < work.into()
    {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(())
}

pub(super) fn electrum_settlement_position(
    term: &purity_swap::ValidatedLeg,
    outpoint: OutPoint,
    observation: &RegtestHtlcObservation,
    backend: &ElectrumBackend,
    expected_witness: Option<Wtxid>,
) -> Result<(RegtestHeaderPath, u64), StageFundingError> {
    let RegtestHtlcStatus::ConfirmedSpend {
        txid,
        block_hash,
        confirmations,
        refund,
    } = observation.status
    else {
        return Err(StageFundingError::State);
    };
    let script = term.htlc.script_pubkey();
    let expected_tip = observation
        .tip
        .tip_hash
        .parse()
        .map_err(|_| StageFundingError::State)?;
    let indexed = backend
        .observe_script_outpoint_at(outpoint, &script, Some(expected_tip))
        .map_err(|_| StageFundingError::Backend)?;
    let path = indexed.path;
    if !path.tip_observation().same_chain_state(&observation.tip)
        || observation.tip.profile != term.chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    let funding = indexed.funding.ok_or(StageFundingError::State)?;
    let spent = indexed.spender.ok_or(StageFundingError::State)?.transaction;
    let output = funding
        .transaction
        .output
        .get(outpoint.vout as usize)
        .ok_or(StageFundingError::State)?;
    let funding_block = observation.funding_block.ok_or(StageFundingError::State)?;
    if funding.transaction.compute_txid() != outpoint.txid
        || expected_witness.is_some_and(|witness| funding.transaction.compute_wtxid() != witness)
        || funding.location
            != (TransactionLocation::Confirmed {
                block: funding_block,
                confirmations: observation.funding_confirmations,
            })
        || funding.transaction.is_coinbase()
        || output.script_pubkey != script
        || output.value.to_sat() != term.amount
        || spent.transaction.compute_txid() != txid
        || spent.location
            != (TransactionLocation::Confirmed {
                block: block_hash,
                confirmations,
            })
        || confirmations > observation.funding_confirmations
    {
        return Err(StageFundingError::State);
    }
    term.htlc
        .verify_signed_spend(&spent.transaction, outpoint, output, refund)
        .map_err(StageFundingError::Binding)?;
    let height = path
        .height_of_block(block_hash)
        .ok_or(StageFundingError::State)?;
    let paid = spent
        .transaction
        .output
        .first()
        .ok_or(StageFundingError::State)?;
    let destination = if refund {
        &term.refund_script
    } else {
        &term.payout_script
    };
    if &paid.script_pubkey != destination
        || paid.value.to_sat() < term.min_net_amount
        || term
            .amount
            .checked_sub(paid.value.to_sat())
            .is_none_or(|fee| fee == 0 || fee > term.fee_cap)
        || refund
            && !height
                .checked_sub(1)
                .and_then(|parent| path.median_time_past_at(parent))
                .is_some_and(|mtp| term.htlc.refund_available(mtp))
    {
        return Err(StageFundingError::State);
    }
    Ok((path, height))
}

pub(super) fn electrum_settlement_witnesses(
    state: &Value,
) -> Result<[Option<Wtxid>; 2], StageFundingError> {
    let own = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => 0,
        Some("Participant") => 1,
        _ => return Err(StageFundingError::State),
    };
    let raw = state["frozen_funding"]["raw_hex"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let mut witnesses = [None, None];
    witnesses[own] = Some(signed.compute_wtxid());
    Ok(witnesses)
}

fn settlement_chain_evidence(
    term: &purity_swap::ValidatedLeg,
    outpoint: OutPoint,
    observation: &RegtestHtlcObservation,
    backend: &ElectrumBackend,
    recent_reorg_depth: u32,
    expected_witness: Option<Wtxid>,
) -> Result<SettlementChainEvidence, StageFundingError> {
    let RegtestHtlcStatus::ConfirmedSpend {
        txid,
        block_hash,
        confirmations,
        refund,
    } = observation.status
    else {
        return Err(StageFundingError::State);
    };
    if observation.funding_block.is_none() || observation.funding_confirmations == 0 {
        return Err(StageFundingError::State);
    }
    let (path, height) =
        electrum_settlement_position(term, outpoint, observation, backend, expected_witness)?;
    let work = path
        .accumulated_work_from(height)
        .ok_or(StageFundingError::State)?;
    Ok(SettlementChainEvidence {
        profile: hex32(&term.chain_profile)?,
        tip: hex32(&observation.tip.tip_hash)?,
        funding_txid: hex32(&outpoint.txid.to_string())?,
        funding_vout: outpoint.vout,
        spending_txid: hex32(&txid.to_string())?,
        spending_block: hex32(&block_hash.to_string())?,
        refund,
        confirmations: u32::try_from(confirmations).map_err(|_| StageFundingError::State)?,
        chainwork_delta: work.to_be_bytes(),
        recent_reorg_depth,
        observed_utc: observation.tip.observed_at_utc,
    })
}

fn same_settlement_leg(left: &SettlementChainEvidence, right: &SettlementChainEvidence) -> bool {
    let mut left = left.clone();
    let mut right = right.clone();
    left.observed_utc = 0;
    right.observed_utc = 0;
    left == right
}

fn settlement_histories_match(
    state: &Value,
    outpoints: [OutPoint; 2],
    observations: [&RegtestHtlcObservation; 2],
) -> bool {
    let mut branches = [false; 2];
    for (index, leg) in ["first", "second"].into_iter().enumerate() {
        let observation = observations[index];
        let RegtestHtlcStatus::ConfirmedSpend {
            txid,
            block_hash,
            confirmations,
            refund,
        } = observation.status
        else {
            return false;
        };
        let Some(funding_block) = observation.funding_block else {
            return false;
        };
        let Some(funding_height) = observation
            .tip
            .height
            .checked_sub(observation.funding_confirmations.saturating_sub(1))
        else {
            return false;
        };
        if observation.funding_confirmations == 0 || confirmations == 0 {
            return false;
        }
        let expected_funding = json!({
            "outpoint":outpoints[index].to_string(),
            "block_hash":funding_block.to_string(),
            "height":funding_height.to_string(),
        });
        let expected_spend = json!({
            "outpoint":outpoints[index].to_string(),
            "txid":txid.to_string(),
            "block_hash":block_hash.to_string(),
            "refund":refund,
        });
        if state["htlc_funding_history"][leg]
            .as_array()
            .and_then(|records| records.last())
            != Some(&expected_funding)
            || state["htlc_spend_history"][leg]
                .as_array()
                .and_then(|records| records.last())
                != Some(&expected_spend)
        {
            return false;
        }
        branches[index] = refund;
    }
    branches[0] == branches[1]
}

fn paused_review_eligible(
    state: &Value,
    outpoints: [OutPoint; 2],
    observations: [&RegtestHtlcObservation; 2],
) -> bool {
    state["recovery_only"] != true
        && ["first", "second"]
            .into_iter()
            .any(|leg| state["settlement_observation_fault"][leg] == true)
        && ["first", "second"].into_iter().all(|leg| {
            state["settlement_observation_fault"][leg] != true
                || state["watch_reorg_pending"][leg] == true
        })
        && settlement_histories_match(state, outpoints, observations)
}

fn reported_reorg_depth_satisfies_history(
    state: &Value,
    reported: [u32; 2],
) -> Result<(), StageFundingError> {
    for (index, leg) in ["first", "second"].into_iter().enumerate() {
        let known_uncertainty = state["settlement_observation_fault"][leg] == true
            || ["htlc_funding_history", "htlc_spend_history"]
                .into_iter()
                .any(|field| {
                    state[field][leg]
                        .as_array()
                        .is_some_and(|records| records.len() > 1)
                });
        if known_uncertainty && reported[index] == 0 {
            return Err(StageFundingError::LocalPolicy);
        }
    }
    Ok(())
}

fn verified_prior_review_reorg_floor(
    request: &RegtestSettlementReviewRequest<'_>,
    state: &Value,
    observations: [&RegtestHtlcObservation; 2],
) -> Result<[u32; 2], StageFundingError> {
    let profiles = [
        &request.agreement.validated().first().chain_profile,
        &request.agreement.validated().second().chain_profile,
    ];
    let mut floor = [0, 0];
    let mut latest = None;
    for record in state["settlement_risk_reviews"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if record["trade_id"] != request.agreement.validated().trade_id()
            || record["agreement_id"] != request.agreement.validated().agreement_id()
        {
            return Err(StageFundingError::State);
        }
        let evidence = match record["kind"].as_str() {
            Some("regtest-settlement-risk-v1") => &record["evidence"],
            Some("regtest-paused-settlement-risk-v1") => &record["evidence"]["review"],
            _ => return Err(StageFundingError::State),
        };
        let prior: SettlementReview =
            serde_json::from_value(evidence.clone()).map_err(|_| StageFundingError::State)?;
        for (index, leg) in [&prior.first, &prior.second].into_iter().enumerate() {
            if leg.profile != hex32(profiles[index])? {
                return Err(StageFundingError::State);
            }
            floor[index] = floor[index].max(leg.recent_reorg_depth);
        }
        latest = Some(prior);
    }
    let backends = settlement_electrum_backends(request)?;
    for (index, (leg, backend)) in ["first", "second"].into_iter().zip(backends).enumerate() {
        let mut positions = Vec::new();
        if let Some(anchor) = state["settlement_spend_tip_anchor"][leg].as_object() {
            let tip_hash = BlockHash::from_str(
                anchor["tip_hash"]
                    .as_str()
                    .ok_or(StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?;
            let height =
                purity_wire::uint(&anchor["tip_height"]).map_err(|_| StageFundingError::State)?;
            positions.push((height, tip_hash));
        }
        if let Some(prior) = latest
            .as_ref()
            .map(|prior| [&prior.first, &prior.second][index])
        {
            let prior_tip = BlockHash::from_str(&hex::encode(prior.tip))
                .map_err(|_| StageFundingError::State)?;
            if !positions.iter().any(|(_, hash)| *hash == prior_tip) {
                let RegtestHtlcStatus::ConfirmedSpend {
                    txid,
                    block_hash,
                    confirmations,
                    ..
                } = observations[index].status
                else {
                    return Err(StageFundingError::State);
                };
                if prior.spending_block != hex32(&block_hash.to_string())?
                    || prior.spending_txid != hex32(&txid.to_string())?
                    || prior.confirmations == 0
                {
                    return Err(StageFundingError::State);
                }
                let height = observations[index]
                    .tip
                    .height
                    .checked_sub(confirmations)
                    .and_then(|height| height.checked_add(u64::from(prior.confirmations)))
                    .ok_or(StageFundingError::State)?;
                positions.push((height, prior_tip));
            }
        }
        if positions.is_empty() {
            continue;
        }
        let heights: Vec<_> = positions.iter().map(|(height, _)| *height).collect();
        let current = backend
            .observe_regtest_headers_at(profiles[index], &heights)
            .map_err(|_| StageFundingError::Backend)?;
        if !same_tip(current.tip_observation(), &observations[index].tip)
            || positions
                .into_iter()
                .any(|(height, hash)| height == 0 || current.block_hash_at(height) != Some(hash))
        {
            return Err(StageFundingError::Backend);
        }
    }
    Ok(floor)
}

pub(super) fn review_snapshot(
    request: &RegtestSettlementReviewRequest<'_>,
    cycle: &RegtestResolutionCycle,
    state: &Value,
    paused: bool,
) -> Result<SettlementReview, StageFundingError> {
    if paused {
        if !matches!(cycle.view, Ok(RegtestSettlementView::ReviewRequired)) {
            return Err(StageFundingError::State);
        }
    } else if !matches!(
        cycle.view,
        Ok(RegtestSettlementView::ProvisionalRedeems { .. })
            | Ok(RegtestSettlementView::ProvisionalRefunds { .. })
    ) {
        return Err(StageFundingError::State);
    }
    let first = cycle.first.as_ref().map_err(|_| StageFundingError::State)?;
    let second = cycle
        .second
        .as_ref()
        .map_err(|_| StageFundingError::State)?;
    if paused
        && !paused_review_eligible(
            state,
            [request.first_outpoint, request.second_outpoint],
            [first, second],
        )
    {
        return Err(StageFundingError::State);
    }
    reported_reorg_depth_satisfies_history(state, request.recent_reorg_depth)?;
    let verified_floor = verified_prior_review_reorg_floor(request, state, [first, second])?;
    if request
        .recent_reorg_depth
        .iter()
        .zip(verified_floor)
        .any(|(reported, minimum)| *reported < minimum)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let first_profile = &request.agreement.validated().first().chain_profile;
    let second_profile = &request.agreement.validated().second().chain_profile;
    signed_settlement_floor(request.agreement, first_profile, &request.policy.first)?;
    signed_settlement_floor(request.agreement, second_profile, &request.policy.second)?;
    let [first_backend, second_backend] = settlement_electrum_backends(request)?;
    let witnesses = electrum_settlement_witnesses(state)?;
    let first = settlement_chain_evidence(
        request.agreement.validated().first(),
        request.first_outpoint,
        first,
        first_backend,
        request.recent_reorg_depth[0],
        witnesses[0],
    )?;
    let second = settlement_chain_evidence(
        request.agreement.validated().second(),
        request.second_outpoint,
        second,
        second_backend,
        request.recent_reorg_depth[1],
        witnesses[1],
    )?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    let lower = now
        .checked_sub(request.clock_uncertainty_seconds)
        .ok_or(StageFundingError::LocalPolicy)?;
    let upper = now
        .checked_add(request.clock_uncertainty_seconds)
        .ok_or(StageFundingError::LocalPolicy)?;
    evaluate_settlement(request.policy, &first, &second, lower, upper)
        .map_err(StageFundingError::Binding)
}

/// Records an application-approved, current two-chain risk review. The record
/// is historical evidence, not irreversible finality or inventory authority.
pub fn review_regtest_settlement<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    journal: &mut Journal,
    authorize: F,
) -> Result<Option<SettlementReview>, StageFundingError>
where
    F: FnOnce(&SettlementReview) -> bool,
{
    review_regtest_settlement_inner(request, journal, false, authorize)
}

/// Reviews a previously paused local view only after both exact spends have
/// been reobserved. Approval appends evidence but never clears risk flags.
pub fn review_paused_regtest_settlement<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    journal: &mut Journal,
    authorize: F,
) -> Result<Option<SettlementReview>, StageFundingError>
where
    F: FnOnce(&SettlementReview) -> bool,
{
    review_regtest_settlement_inner(request, journal, true, authorize)
}

fn review_regtest_settlement_inner<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    journal: &mut Journal,
    paused: bool,
    authorize: F,
) -> Result<Option<SettlementReview>, StageFundingError>
where
    F: FnOnce(&SettlementReview) -> bool,
{
    let [first_backend, second_backend] = settlement_electrum_backends(request)?;
    let trade_id = request.agreement.validated().trade_id();
    let _ = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let first_cycle = poll_both_regtest_htlc_resolutions(
        request.agreement,
        request.first_outpoint,
        request.second_outpoint,
        first_backend,
        second_backend,
        journal,
    );
    let (revision, first_state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let first_review = review_snapshot(request, &first_cycle, &first_state, paused)?;
    if !authorize(&first_review) {
        return Ok(None);
    }
    let second_cycle = poll_both_regtest_htlc_resolutions(
        request.agreement,
        request.first_outpoint,
        request.second_outpoint,
        first_backend,
        second_backend,
        journal,
    );
    let (latest_revision, second_state) =
        journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let second_review = review_snapshot(request, &second_cycle, &second_state, paused)?;
    if latest_revision != revision
        || !same_settlement_leg(&first_review.first, &second_review.first)
        || !same_settlement_leg(&first_review.second, &second_review.second)
    {
        return Err(StageFundingError::State);
    }
    let reviewed_at_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    let record = json!({
        "kind":if paused {"regtest-paused-settlement-risk-v1"} else {"regtest-settlement-risk-v1"},
        "trade_id":trade_id,
        "agreement_id":request.agreement.validated().agreement_id(),
        "reviewed_at_utc":reviewed_at_utc.to_string(),
        "evidence":if paused {
            json!({
                "review":serde_json::to_value(&second_review).map_err(|_| StageFundingError::State)?,
                "reviewed_revision":latest_revision.to_string(),
                "watch_reorg_pending":second_state["watch_reorg_pending"],
                "settlement_observation_fault":second_state["settlement_observation_fault"],
                "first_funding_history_count":second_state["htlc_funding_history"]["first"].as_array().map_or(0, Vec::len),
                "second_funding_history_count":second_state["htlc_funding_history"]["second"].as_array().map_or(0, Vec::len),
                "first_spend_history_count":second_state["htlc_spend_history"]["first"].as_array().map_or(0, Vec::len),
                "second_spend_history_count":second_state["htlc_spend_history"]["second"].as_array().map_or(0, Vec::len),
            })
        } else {
            serde_json::to_value(&second_review).map_err(|_| StageFundingError::State)?
        },
    });
    journal.append_settlement_risk_review(trade_id, latest_revision, &record)?;
    Ok(Some(second_review))
}

fn checked_contract_spend_branch(
    contract: &Htlc,
    transaction: &Transaction,
    outpoint: OutPoint,
    output: &TxOut,
) -> Result<bool, StageFundingError> {
    contract
        .spend_branch(transaction, outpoint, output)
        .map_err(|_| StageFundingError::Binding(SwapError::Risk))
}

/// Reports the current Electrum view of one signed HTLC. Callers must keep
/// prior observations to detect reorgs.
pub fn observe_regtest_htlc_resolution<'a>(
    agreement: &SignedAgreement,
    first_leg: bool,
    outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<RegtestHtlcObservation, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let leg = if first_leg {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let script = leg.htlc.script_pubkey();
    let observed = backend
        .observe_script_outpoint(outpoint, &script)
        .map_err(|_| StageFundingError::Backend)?;
    let tip = observed.path.tip_observation().clone();
    if tip.profile != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let pending = || RegtestHtlcObservation {
        tip: tip.clone(),
        funding_block: None,
        funding_confirmations: 0,
        status: RegtestHtlcStatus::FundingNotConfirmed,
    };
    let Some(funding) = observed.funding else {
        return Ok(pending());
    };
    let output = funding
        .transaction
        .output
        .get(outpoint.vout as usize)
        .ok_or(StageFundingError::State)?;
    if output.value.to_sat() != leg.amount || output.script_pubkey != script {
        return Err(StageFundingError::State);
    }
    let TransactionLocation::Confirmed {
        block,
        confirmations,
    } = funding.location
    else {
        return Ok(pending());
    };
    let status = if let Some(spend) = observed.spender {
        let transaction = &spend.transaction.transaction;
        let refund = checked_contract_spend_branch(&leg.htlc, transaction, outpoint, output)?;
        let txid = transaction.compute_txid();
        match spend.transaction.location {
            TransactionLocation::Mempool => RegtestHtlcStatus::MempoolSpend { txid, refund },
            TransactionLocation::Confirmed {
                block,
                confirmations: depth,
            } if depth <= confirmations => {
                if refund
                    && !observed
                        .path
                        .height_of_block(block)
                        .and_then(|height| height.checked_sub(1))
                        .and_then(|parent| observed.path.median_time_past_at(parent))
                        .is_some_and(|mtp| leg.htlc.refund_available(mtp))
                {
                    return Err(StageFundingError::Binding(SwapError::Risk));
                }
                RegtestHtlcStatus::ConfirmedSpend {
                    txid,
                    block_hash: block,
                    confirmations: depth,
                    refund,
                }
            }
            _ => return Err(StageFundingError::Backend),
        }
    } else if observed.available {
        RegtestHtlcStatus::Unspent
    } else {
        RegtestHtlcStatus::UnknownSpend
    };
    Ok(RegtestHtlcObservation {
        tip,
        funding_block: Some(block),
        funding_confirmations: confirmations,
        status,
    })
}

fn pause_settlement_leg(state: &mut Value, leg: &str) -> bool {
    let changed = state["watch_reorg_pending"][leg] != true
        || state["settlement_observation_fault"][leg] != true;
    if !state["watch_reorg_pending"].is_object() {
        state["watch_reorg_pending"] = json!({});
    }
    if !state["settlement_observation_fault"].is_object() {
        state["settlement_observation_fault"] = json!({});
    }
    state["watch_reorg_pending"][leg] = true.into();
    state["settlement_observation_fault"][leg] = true.into();
    changed
}

fn commit_settlement_observation<F>(
    journal: &mut Journal,
    trade_id: &str,
    revision: &mut u64,
    state: &mut Value,
    leg: &str,
    update: F,
) -> Result<(), StageFundingError>
where
    F: FnOnce(&mut Value) -> Result<bool, StageFundingError>,
{
    let before = state.clone();
    match update(state) {
        Ok(true) => {
            *revision = journal.commit(trade_id, *revision, state, &[])?;
            Ok(())
        }
        Ok(false) => Ok(()),
        Err(error) => {
            *state = before;
            if pause_settlement_leg(state, leg) {
                *revision = journal.commit(trade_id, *revision, state, &[])?;
            }
            Err(error)
        }
    }
}

fn update_resolution_history(
    state: &mut Value,
    first_leg: bool,
    outpoint: OutPoint,
    status: &RegtestHtlcStatus,
) -> Result<bool, StageFundingError> {
    let leg = if first_leg { "first" } else { "second" };
    let history = &state["htlc_spend_history"][leg];
    let records = if history.is_null() {
        &[][..]
    } else {
        history.as_array().ok_or(StageFundingError::State)?
    };
    if records
        .iter()
        .any(|record| record["outpoint"] != outpoint.to_string())
    {
        return Err(StageFundingError::State);
    }
    let mut changed = false;
    let mut pause = false;
    let other_leg = if first_leg { "second" } else { "first" };
    let other_refund = state["htlc_spend_history"][other_leg]
        .as_array()
        .and_then(|records| records.last())
        .and_then(|record| record["refund"].as_bool());
    if let RegtestHtlcStatus::ConfirmedSpend {
        txid,
        block_hash,
        refund,
        ..
    } = status
    {
        let record = json!({
            "outpoint":outpoint.to_string(),
            "txid":txid.to_string(),
            "block_hash":block_hash.to_string(),
            "refund":refund,
        });
        if let Some(previous) = records.last() {
            pause = *previous != record;
        }
        if records
            .iter()
            .any(|previous| previous["block_hash"] == block_hash.to_string() && *previous != record)
        {
            return Err(StageFundingError::State);
        }
        if !records.contains(&record) {
            if records.len() >= 1024 {
                return Err(StageFundingError::State);
            }
            if !state["htlc_spend_history"].is_object() {
                state["htlc_spend_history"] = json!({});
            }
            if !state["htlc_spend_history"][leg].is_array() {
                state["htlc_spend_history"][leg] = json!([]);
            }
            state["htlc_spend_history"][leg]
                .as_array_mut()
                .ok_or(StageFundingError::State)?
                .push(record);
            changed = true;
        }
        if other_refund.is_some_and(|other| other != *refund) {
            changed |= pause_settlement_leg(state, other_leg);
            pause = true;
        }
    } else if matches!(status, RegtestHtlcStatus::UnknownSpend) || !records.is_empty() {
        pause = true;
    }
    if pause {
        changed |= pause_settlement_leg(state, leg);
    }
    Ok(changed)
}

fn record_settlement_spend_tip_anchor(
    state: &mut Value,
    first_leg: bool,
    outpoint: OutPoint,
    observation: &RegtestHtlcObservation,
) -> Result<bool, StageFundingError> {
    let leg = if first_leg { "first" } else { "second" };
    let RegtestHtlcStatus::ConfirmedSpend {
        txid,
        block_hash,
        confirmations,
        ..
    } = observation.status
    else {
        return Ok(false);
    };
    if !state["settlement_spend_tip_anchor"][leg].is_null() {
        return Ok(false);
    }
    let spend_height = observation
        .tip
        .height
        .checked_sub(
            confirmations
                .checked_sub(1)
                .ok_or(StageFundingError::State)?,
        )
        .filter(|height| *height > 0)
        .ok_or(StageFundingError::State)?;
    let latest = state["htlc_spend_history"][leg]
        .as_array()
        .and_then(|records| records.last())
        .ok_or(StageFundingError::State)?;
    if latest["outpoint"] != outpoint.to_string()
        || latest["txid"] != txid.to_string()
        || latest["block_hash"] != block_hash.to_string()
    {
        return Err(StageFundingError::State);
    }
    if !state["settlement_spend_tip_anchor"].is_object() {
        state["settlement_spend_tip_anchor"] = json!({});
    }
    state["settlement_spend_tip_anchor"][leg] = json!({
        "outpoint":outpoint.to_string(),
        "txid":txid.to_string(),
        "block_hash":block_hash.to_string(),
        "tip_hash":observation.tip.tip_hash,
        "tip_height":observation.tip.height.to_string(),
        "spend_height":spend_height.to_string(),
    });
    Ok(true)
}

fn update_funding_history(
    state: &mut Value,
    first_leg: bool,
    outpoint: OutPoint,
    tip: &TipObservation,
    funding_block: Option<BlockHash>,
    funding_confirmations: u64,
) -> Result<bool, StageFundingError> {
    let leg = if first_leg { "first" } else { "second" };
    let expected = outpoint.to_string();
    let records = state["htlc_funding_history"][leg].as_array();
    if !state["htlc_funding_history"][leg].is_null() && records.is_none() {
        return Err(StageFundingError::State);
    }
    let previous = records.and_then(|entries| entries.last()).cloned();
    if records.is_some_and(|entries| entries.iter().any(|entry| entry["outpoint"] != expected)) {
        return Err(StageFundingError::State);
    }
    let baseline = match (
        state["ready_event"]["payload"]["sender_role"].as_str(),
        first_leg,
    ) {
        (Some("Initiator"), true) | (Some("Participant"), false) => {
            funding_confirmation_baseline(state)
        }
        (Some("Initiator"), false) => peer_second_funding_confirmation_baseline(state),
        (Some("Participant"), true) => peer_first_funding_confirmation_baseline(state),
        _ => return Err(StageFundingError::State),
    }
    .map(str::to_owned);
    let mut changed = false;
    let mut pause = false;
    if let Some(block) = funding_block {
        if funding_confirmations == 0 || funding_confirmations > tip.height.saturating_add(1) {
            return Err(StageFundingError::State);
        }
        let height = tip.height - funding_confirmations + 1;
        let record = json!({
            "outpoint":expected,
            "block_hash":block.to_string(),
            "height":height.to_string(),
        });
        pause = previous.as_ref().is_some_and(|old| old != &record)
            || baseline.is_some_and(|old| old != block.to_string());
        if records.is_some_and(|entries| {
            entries
                .iter()
                .any(|old| old["block_hash"] == block.to_string() && old != &record)
        }) {
            return Err(StageFundingError::State);
        }
        if !records.is_some_and(|entries| entries.contains(&record)) {
            if records.is_some_and(|entries| entries.len() >= 1024) {
                return Err(StageFundingError::State);
            }
            if !state["htlc_funding_history"].is_object() {
                state["htlc_funding_history"] = json!({});
            }
            if !state["htlc_funding_history"][leg].is_array() {
                state["htlc_funding_history"][leg] = json!([]);
            }
            state["htlc_funding_history"][leg]
                .as_array_mut()
                .ok_or(StageFundingError::State)?
                .push(record);
            changed = true;
        }
    } else if previous.is_some() || baseline.is_some() {
        pause = true;
    }
    if pause {
        changed |= pause_settlement_leg(state, leg);
    }
    Ok(changed)
}

/// Persists verified confirmed-spend history and pauses the affected leg if
/// its last confirmed spend no longer matches the current chain view.
pub fn observe_and_record_regtest_htlc_resolution<'a>(
    agreement: &SignedAgreement,
    first_leg: bool,
    outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
    journal: &mut Journal,
) -> Result<RegtestHtlcObservation, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let trade_id = agreement.validated().trade_id();
    journal.protect_mixed_spend_history(trade_id)?;
    let (mut revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let agreement_id = agreement.validated().agreement_id();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["ready_event"]["payload"]["agreement_id"] != agreement_id
        || state["peer_ready_event"]["payload"]["agreement_id"] != agreement_id
        || state["watch_plan"]["agreement_id"] != agreement_id
    {
        return Err(StageFundingError::State);
    }
    let expected_outpoint = match (
        state["ready_event"]["payload"]["sender_role"].as_str(),
        first_leg,
    ) {
        (Some("Initiator"), true) | (Some("Participant"), false) => {
            owned_frozen_regtest_htlc_outpoint(journal, agreement)?
        }
        (Some("Initiator"), false) => load_peer_second_funding_outpoint(journal, agreement)?
            .ok_or(StageFundingError::State)?,
        (Some("Participant"), true) => load_peer_first_funding_outpoint(journal, agreement)?,
        _ => return Err(StageFundingError::State),
    };
    if outpoint != expected_outpoint {
        return Err(StageFundingError::State);
    }
    let observed = match observe_regtest_htlc_resolution(agreement, first_leg, outpoint, backend) {
        Ok(observed) => observed,
        Err(error) => {
            let leg = if first_leg { "first" } else { "second" };
            let paused = pause_settlement_leg(&mut state, leg);
            if paused {
                journal.commit(trade_id, revision, &state, &[])?;
            }
            return Err(error);
        }
    };
    let leg = if first_leg { "first" } else { "second" };
    commit_settlement_observation(journal, trade_id, &mut revision, &mut state, leg, |state| {
        update_funding_history(
            state,
            first_leg,
            outpoint,
            &observed.tip,
            observed.funding_block,
            observed.funding_confirmations,
        )
    })?;
    commit_settlement_observation(journal, trade_id, &mut revision, &mut state, leg, |state| {
        let changed = update_resolution_history(state, first_leg, outpoint, &observed.status)?;
        let anchored = record_settlement_spend_tip_anchor(state, first_leg, outpoint, &observed)?;
        Ok(changed || anchored)
    })?;
    Ok(observed)
}

/// Reconciles both legs independently so one Electrum outage does not
/// suppress evidence or risk recording from the other chain.
pub fn poll_both_regtest_htlc_resolutions<'a>(
    agreement: &SignedAgreement,
    first_outpoint: OutPoint,
    second_outpoint: OutPoint,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    journal: &mut Journal,
) -> RegtestResolutionCycle {
    let (first_backend, second_backend) = (first_backend.into(), second_backend.into());
    let first = observe_and_record_regtest_htlc_resolution(
        agreement,
        true,
        first_outpoint,
        first_backend,
        journal,
    );
    let second = observe_and_record_regtest_htlc_resolution(
        agreement,
        false,
        second_outpoint,
        second_backend,
        journal,
    );
    let view = journal
        .load(agreement.validated().trade_id())
        .map_err(StageFundingError::Journal)
        .and_then(|stored| {
            let (revision, mut state) = stored.ok_or(StageFundingError::State)?;
            let conflict = matches!(
                (&first, &second),
                (Ok(first), Ok(second)) if cross_chain_conflict(&first.status, &second.status)
            );
            if conflict {
                let first_changed = pause_settlement_leg(&mut state, "first");
                let second_changed = pause_settlement_leg(&mut state, "second");
                if first_changed || second_changed {
                    journal.commit(agreement.validated().trade_id(), revision, &state, &[])?;
                }
                return Ok(RegtestSettlementView::ReviewRequired);
            }
            let initial = derive_regtest_settlement_view(&state, &first, &second);
            if !matches!(
                initial,
                RegtestSettlementView::ProvisionalRedeems { .. }
                    | RegtestSettlementView::ProvisionalRefunds { .. }
            ) {
                return Ok(initial);
            }
            let (Ok(first_observation), Ok(second_observation)) = (&first, &second) else {
                return Ok(RegtestSettlementView::ReviewRequired);
            };
            let first_final = first_backend.observe_tip(&first_observation.tip.profile);
            let second_final = second_backend.observe_tip(&second_observation.tip.profile);
            let mut paused = false;
            let mut review_required = false;
            let mut snapshot_changed = false;
            for (leg, backend, observed, final_tip) in [
                ("first", first_backend, &first_observation.tip, &first_final),
                (
                    "second",
                    second_backend,
                    &second_observation.tip,
                    &second_final,
                ),
            ] {
                match final_tip {
                    Err(_) => {
                        review_required = true;
                        paused |= pause_settlement_leg(&mut state, leg);
                    }
                    Ok(final_tip) if same_tip(observed, final_tip) => {}
                    Ok(final_tip) => {
                        let verified_extension = backend
                            .observe_regtest_headers_at(&observed.profile, &[observed.height])
                            .ok()
                            .is_some_and(|path| {
                                same_tip(path.tip_observation(), final_tip)
                                    && path
                                        .block_hash_at(observed.height)
                                        .is_some_and(|hash| hash.to_string() == observed.tip_hash)
                            });
                        if final_tip.tip_hash == observed.tip_hash || !verified_extension {
                            review_required = true;
                            paused |= pause_settlement_leg(&mut state, leg);
                        } else {
                            snapshot_changed = true;
                        }
                    }
                }
            }
            if paused {
                journal.commit(agreement.validated().trade_id(), revision, &state, &[])?;
            }
            if review_required {
                return Ok(RegtestSettlementView::ReviewRequired);
            }
            let (latest_revision, latest_state) = journal
                .load(agreement.validated().trade_id())?
                .ok_or(StageFundingError::State)?;
            let latest_view = derive_regtest_settlement_view(&latest_state, &first, &second);
            if latest_view == RegtestSettlementView::ReviewRequired {
                return Ok(latest_view);
            }
            // An ordinary tip extension needs a fresh scan, not a permanent risk pause.
            if latest_revision != revision || snapshot_changed {
                return Ok(RegtestSettlementView::SnapshotChanged);
            }
            Ok(initial)
        });
    RegtestResolutionCycle {
        first,
        second,
        view,
    }
}

/// Repeats the two-leg reconciliation until the caller stops it. Transient
/// backend failures remain visible to the callback and preserve risk pauses.
pub fn run_regtest_htlc_resolution_loop<'a, F>(
    agreement: &SignedAgreement,
    first_outpoint: OutPoint,
    second_outpoint: OutPoint,
    backends: [impl Into<RegtestRecoverySource<'a>>; 2],
    journal: &mut Journal,
    interval: Duration,
    mut on_cycle: F,
) -> Result<(), StageFundingError>
where
    F: FnMut(&RegtestResolutionCycle) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backends = backends.map(Into::into);
    loop {
        let cycle = poll_both_regtest_htlc_resolutions(
            agreement,
            first_outpoint,
            second_outpoint,
            backends[0],
            backends[1],
            journal,
        );
        let stop = on_cycle(&cycle);
        match (cycle.first, cycle.second, cycle.view) {
            (Err(error), _, _) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            (_, Err(error), _) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            (_, _, Err(error)) => return Err(error),
            (Ok(_), Ok(_), Ok(_)) if stop => return Ok(()),
            _ => std::thread::sleep(interval),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use purity_chain_backends::ObservationSource;
    use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, SettlementChainRisk};
    use purity_wire::VerifyTime;
    use serde_json::json;
    use std::str::FromStr;

    #[test]
    fn spend_classification_accepts_a_non_template_redeem_by_its_witness() {
        use bitcoin::hashes::Hash;
        use bitcoin::secp256k1::{Message, Secp256k1, SecretKey};
        let secp = Secp256k1::new();
        let redeem_key = SecretKey::from_slice(&[0x11; 32]).unwrap();
        let refund_key = SecretKey::from_slice(&[0x22; 32]).unwrap();
        let preimage = [0x33; 32];
        let htlc = Htlc::new(
            bitcoin::hashes::sha256::Hash::hash(&preimage).to_byte_array(),
            bitcoin::PublicKey::new(redeem_key.public_key(&secp)),
            bitcoin::PublicKey::new(refund_key.public_key(&secp)),
            1_800_003_600,
        )
        .unwrap();
        let outpoint = OutPoint::new(bitcoin::Txid::from_byte_array([0x44; 32]), 0);
        let output = TxOut {
            value: bitcoin::Amount::from_sat(100_000),
            script_pubkey: htlc.script_pubkey(),
        };
        let mut spend = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![bitcoin::TxIn {
                previous_output: outpoint,
                script_sig: bitcoin::ScriptBuf::new(),
                sequence: bitcoin::Sequence::MAX,
                witness: bitcoin::Witness::new(),
            }],
            output: vec![
                TxOut {
                    value: bitcoin::Amount::from_sat(50_000),
                    script_pubkey: bitcoin::ScriptBuf::new_op_return([1]),
                },
                TxOut {
                    value: bitcoin::Amount::from_sat(40_000),
                    script_pubkey: bitcoin::ScriptBuf::new(),
                },
            ],
        };
        let digest = bitcoin::sighash::SighashCache::new(&spend)
            .p2wsh_signature_hash(
                0,
                &htlc.script(),
                output.value,
                bitcoin::EcdsaSighashType::All,
            )
            .unwrap();
        let mut signature = secp
            .sign_ecdsa(&Message::from_digest(digest.to_byte_array()), &redeem_key)
            .serialize_der()
            .to_vec();
        signature.push(1);
        spend.input[0].witness = bitcoin::Witness::from_slice(&[
            signature,
            preimage.to_vec(),
            vec![1],
            htlc.script().to_bytes(),
        ]);
        assert!(htlc
            .verify_signed_spend(&spend, outpoint, &output, false)
            .is_err());
        assert!(!checked_contract_spend_branch(&htlc, &spend, outpoint, &output).unwrap());
    }

    #[test]
    fn settlement_review_rejects_wrong_electrum_profiles_before_approval() {
        let events: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let verify = |index: usize| {
            purity_wire::verify(
                serde_json::to_string(&events[index]["event"])
                    .unwrap()
                    .as_bytes(),
                VerifyTime {
                    now: 1_800_000_001,
                    future_tolerance: 0,
                },
            )
            .unwrap()
        };
        let order = verify(0);
        let context = &order.value()["payload"]["context"];
        let limits = ApprovedAssetLimits {
            base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
            quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
            base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
            quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
            base_max_money: 2_100_000_000_000_000,
            quote_max_money: 2_100_000_000_000_000,
            base_dust: 546,
            quote_dust: 546,
        };
        let agreement = validate_signed_agreement(&order, &verify(1), &verify(2), &limits).unwrap();
        let backend = crate::fixture_electrum::unavailable_electrum("purity", 1);
        let chain = SettlementChainRisk {
            min_confirmations: 1,
            min_chainwork_delta: 0,
            max_recent_reorg_depth: 0,
            max_age: 30,
        };
        let policy = SettlementPolicy {
            first: chain.clone(),
            second: chain,
            max_clock_uncertainty: 0,
        };
        let mut weaker = policy.first.clone();
        weaker.min_confirmations = 0;
        assert!(matches!(
            signed_settlement_floor(
                &agreement,
                &agreement.validated().first().chain_profile,
                &weaker
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        let request = RegtestSettlementReviewRequest {
            agreement: &agreement,
            first_outpoint: OutPoint::null(),
            second_outpoint: OutPoint::null(),
            first_backend: &backend,
            second_backend: &backend,
            policy: &policy,
            recent_reorg_depth: [0, 0],
            clock_uncertainty_seconds: 0,
        };
        let mut journal = Journal::memory().unwrap();
        assert!(matches!(
            observe_regtest_htlc_resolution(&agreement, true, request.first_outpoint, &backend,),
            Err(StageFundingError::Backend)
        ));
        assert!(journal
            .load(agreement.validated().trade_id())
            .unwrap()
            .is_none());
        assert!(matches!(
            review_regtest_settlement(&request, &mut journal, |_| panic!(
                "approval callback must not run"
            )),
            Err(StageFundingError::Backend)
        ));
        let observation = diagnostic_observation(RegtestHtlcStatus::Unspent);
        assert!(matches!(
            verified_prior_review_reorg_floor(
                &request,
                &json!({"settlement_spend_tip_anchor":{"first":{"tip_hash":"11".repeat(32)}}}),
                [&observation, &observation],
            ),
            Err(StageFundingError::Backend)
        ));
    }

    fn diagnostic_observation(status: RegtestHtlcStatus) -> RegtestHtlcObservation {
        RegtestHtlcObservation {
            tip: TipObservation {
                profile: "pur-regtest".into(),
                tip_hash: "11".repeat(32),
                height: 101,
                mtp: 1_000,
                block_time: 1_000,
                chainwork: "22".repeat(32),
                observed_at_utc: 1_000,
                source: ObservationSource::LocalCoreRpc,
            },
            funding_block: Some(BlockHash::from_str(&"33".repeat(32)).unwrap()),
            funding_confirmations: 1,
            status,
        }
    }

    #[test]
    fn paused_settlement_review_requires_current_exact_histories_and_same_branch() {
        let first_outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let second_outpoint = OutPoint::from_str(&format!("{}:0", "22".repeat(32))).unwrap();
        let first = diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"44".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"55".repeat(32)).unwrap(),
            confirmations: 1,
            refund: false,
        });
        let second = diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"66".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"77".repeat(32)).unwrap(),
            confirmations: 1,
            refund: false,
        });
        let mut state = json!({
            "watch_reorg_pending":{"first":true},
            "settlement_observation_fault":{"first":true},
            "htlc_funding_history":{
                "first":[{"outpoint":first_outpoint.to_string(),"block_hash":"33".repeat(32),"height":"101"}],
                "second":[{"outpoint":second_outpoint.to_string(),"block_hash":"33".repeat(32),"height":"101"}],
            },
            "htlc_spend_history":{
                "first":[{"outpoint":first_outpoint.to_string(),"txid":"44".repeat(32),"block_hash":"55".repeat(32),"refund":false}],
                "second":[{"outpoint":second_outpoint.to_string(),"txid":"66".repeat(32),"block_hash":"77".repeat(32),"refund":false}],
            },
        });
        assert!(paused_review_eligible(
            &state,
            [first_outpoint, second_outpoint],
            [&first, &second]
        ));
        state["htlc_spend_history"]["first"][0]["txid"] = "88".repeat(32).into();
        assert!(!paused_review_eligible(
            &state,
            [first_outpoint, second_outpoint],
            [&first, &second]
        ));
        state["htlc_spend_history"]["first"][0]["txid"] = "44".repeat(32).into();
        let mut conflicting = second.clone();
        if let RegtestHtlcStatus::ConfirmedSpend { refund, .. } = &mut conflicting.status {
            *refund = true;
        }
        assert!(!paused_review_eligible(
            &state,
            [first_outpoint, second_outpoint],
            [&first, &conflicting]
        ));
        state["recovery_only"] = true.into();
        assert!(!paused_review_eligible(
            &state,
            [first_outpoint, second_outpoint],
            [&first, &second]
        ));
    }

    #[test]
    fn settlement_fault_requires_nonzero_reported_reorg_depth() {
        let state = json!({
            "settlement_observation_fault":{"first":true,"second":false},
            "htlc_funding_history":{"first":[{"block_hash":"a"}],"second":[{"block_hash":"b"}]},
            "htlc_spend_history":{"first":[{"block_hash":"c"}],"second":[{"block_hash":"d"}]},
        });
        assert!(reported_reorg_depth_satisfies_history(&state, [0, 0]).is_err());
        assert!(reported_reorg_depth_satisfies_history(&state, [1, 0]).is_ok());
        let mut history_only = state;
        history_only["settlement_observation_fault"]["first"] = false.into();
        assert!(reported_reorg_depth_satisfies_history(&history_only, [0, 0]).is_ok());
        history_only["htlc_spend_history"]["second"]
            .as_array_mut()
            .unwrap()
            .push(json!({"block_hash":"e"}));
        assert!(reported_reorg_depth_satisfies_history(&history_only, [0, 0]).is_err());
        assert!(reported_reorg_depth_satisfies_history(&history_only, [0, 1]).is_ok());
    }

    #[test]
    fn settlement_review_snapshot_tracks_tip_and_exact_spend_but_allows_new_observation_time() {
        let original = SettlementChainEvidence {
            profile: [1; 32],
            tip: [2; 32],
            funding_txid: [3; 32],
            funding_vout: 0,
            spending_txid: [4; 32],
            spending_block: [5; 32],
            refund: false,
            confirmations: 2,
            chainwork_delta: [6; 32],
            recent_reorg_depth: 0,
            observed_utc: 100,
        };
        let mut later = original.clone();
        later.observed_utc = 101;
        assert!(same_settlement_leg(&original, &later));
        later.tip = [7; 32];
        assert!(!same_settlement_leg(&original, &later));
        later = original.clone();
        later.spending_block = [8; 32];
        assert!(!same_settlement_leg(&original, &later));
        later = original.clone();
        later.spending_txid = [9; 32];
        assert!(!same_settlement_leg(&original, &later));
    }

    #[test]
    fn two_confirmed_spends_remain_provisional_and_risk_pause_dominates() {
        let first = Ok(diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"44".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"55".repeat(32)).unwrap(),
            confirmations: 6,
            refund: false,
        }));
        let second = Ok(diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"66".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"77".repeat(32)).unwrap(),
            confirmations: 2,
            refund: false,
        }));
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &first, &second),
            RegtestSettlementView::ProvisionalRedeems {
                first_confirmations: 6,
                second_confirmations: 2,
            }
        );
        assert_eq!(
            derive_regtest_settlement_view(
                &json!({"settlement_observation_fault":{"first":true}}),
                &first,
                &second,
            ),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(
                &json!({"watch_reorg_pending":{"second":true}}),
                &first,
                &second,
            ),
            RegtestSettlementView::ReviewRequired
        );
    }

    #[test]
    fn provisional_view_distinguishes_mempool_refund_and_incomplete_funding() {
        let confirmed_refund = Ok(diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"44".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"55".repeat(32)).unwrap(),
            confirmations: 1,
            refund: true,
        }));
        let redeem = Ok(diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"66".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"77".repeat(32)).unwrap(),
            confirmations: 1,
            refund: false,
        }));
        let mempool = Ok(diagnostic_observation(RegtestHtlcStatus::MempoolSpend {
            txid: Txid::from_str(&"88".repeat(32)).unwrap(),
            refund: false,
        }));
        let mempool_refund = Ok(diagnostic_observation(RegtestHtlcStatus::MempoolSpend {
            txid: Txid::from_str(&"99".repeat(32)).unwrap(),
            refund: true,
        }));
        let unspent = Ok(diagnostic_observation(RegtestHtlcStatus::Unspent));
        let unfunded = Ok(diagnostic_observation(
            RegtestHtlcStatus::FundingNotConfirmed,
        ));
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &confirmed_refund, &confirmed_refund),
            RegtestSettlementView::ProvisionalRefunds {
                first_confirmations: 1,
                second_confirmations: 1,
            }
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &confirmed_refund, &redeem),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &redeem, &mempool),
            RegtestSettlementView::MempoolActivity
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &redeem, &mempool_refund),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &mempool, &mempool_refund),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &redeem, &unspent),
            RegtestSettlementView::OneConfirmed
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &unspent, &unspent),
            RegtestSettlementView::FundedUnspent
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &unfunded, &unspent),
            RegtestSettlementView::FundingIncomplete
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &unfunded, &redeem),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(
                &json!({}),
                &Ok(diagnostic_observation(RegtestHtlcStatus::UnknownSpend)),
                &redeem,
            ),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(
                &json!({"recovery_only":true}),
                &confirmed_refund,
                &confirmed_refund,
            ),
            RegtestSettlementView::ReviewRequired
        );
        assert_eq!(
            derive_regtest_settlement_view(&json!({}), &Err(StageFundingError::Backend), &redeem,),
            RegtestSettlementView::ReviewRequired
        );
    }

    #[test]
    fn confirmed_spend_with_missing_peer_funding_requires_joint_pause() {
        let redeem = RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"44".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"55".repeat(32)).unwrap(),
            confirmations: 1,
            refund: false,
        };
        assert!(cross_chain_conflict(
            &redeem,
            &RegtestHtlcStatus::FundingNotConfirmed
        ));
        assert!(cross_chain_conflict(
            &RegtestHtlcStatus::FundingNotConfirmed,
            &redeem
        ));
        assert!(!cross_chain_conflict(&redeem, &RegtestHtlcStatus::Unspent));
        assert!(!cross_chain_conflict(
            &RegtestHtlcStatus::FundingNotConfirmed,
            &RegtestHtlcStatus::Unspent
        ));
    }

    #[test]
    fn failed_history_update_durably_pauses_without_committing_partial_history() {
        let mut journal = Journal::memory().unwrap();
        journal
            .commit("t", 0, &json!({"sentinel":"original"}), &[])
            .unwrap();
        let (mut revision, mut state) = journal.load("t").unwrap().unwrap();
        let result = commit_settlement_observation(
            &mut journal,
            "t",
            &mut revision,
            &mut state,
            "first",
            |state| {
                state["sentinel"] = "partial".into();
                Err(StageFundingError::State)
            },
        );
        assert!(matches!(result, Err(StageFundingError::State)));
        let (saved_revision, saved) = journal.load("t").unwrap().unwrap();
        assert_eq!(saved_revision, 2);
        assert_eq!(saved["sentinel"], "original");
        assert_eq!(saved["watch_reorg_pending"]["first"], true);
        assert_eq!(saved["settlement_observation_fault"]["first"], true);
    }

    #[test]
    fn conflicting_confirmed_spend_durably_pauses_without_rewriting_history() {
        let outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let block = BlockHash::from_str(&"33".repeat(32)).unwrap();
        let mut journal = Journal::memory().unwrap();
        let original = json!({"htlc_spend_history":{"first":[{
            "outpoint":outpoint.to_string(),
            "txid":"22".repeat(32),
            "block_hash":block.to_string(),
            "refund":false,
        }]}});
        journal.commit("t", 0, &original, &[]).unwrap();
        let (mut revision, mut state) = journal.load("t").unwrap().unwrap();
        let status = RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"44".repeat(32)).unwrap(),
            block_hash: block,
            confirmations: 1,
            refund: false,
        };
        let result = commit_settlement_observation(
            &mut journal,
            "t",
            &mut revision,
            &mut state,
            "first",
            |state| update_resolution_history(state, true, outpoint, &status),
        );
        assert!(matches!(result, Err(StageFundingError::State)));
        let (_, saved) = journal.load("t").unwrap().unwrap();
        assert_eq!(saved["htlc_spend_history"], original["htlc_spend_history"]);
        assert_eq!(saved["watch_reorg_pending"]["first"], true);
        assert_eq!(saved["settlement_observation_fault"]["first"], true);
    }

    #[test]
    fn mixed_spend_history_pauses_both_legs_with_second_history_commit() {
        let first_outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let second_outpoint = OutPoint::from_str(&format!("{}:0", "22".repeat(32))).unwrap();
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                "t",
                0,
                &json!({"htlc_spend_history":{
                    "first":[{"outpoint":first_outpoint.to_string(),"txid":"33".repeat(32),"block_hash":"44".repeat(32),"refund":false}],
                    "second":[{"outpoint":second_outpoint.to_string(),"txid":"55".repeat(32),"block_hash":"66".repeat(32),"refund":false}],
                }}),
                &[],
            )
            .unwrap();
        let (mut revision, mut state) = journal.load("t").unwrap().unwrap();
        let confirmed_refund = RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"77".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"88".repeat(32)).unwrap(),
            confirmations: 1,
            refund: true,
        };
        commit_settlement_observation(
            &mut journal,
            "t",
            &mut revision,
            &mut state,
            "second",
            |state| update_resolution_history(state, false, second_outpoint, &confirmed_refund),
        )
        .unwrap();
        let (_, saved) = journal.load("t").unwrap().unwrap();
        assert_eq!(
            saved["htlc_spend_history"]["second"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        for leg in ["first", "second"] {
            assert_eq!(saved["watch_reorg_pending"][leg], true);
            assert_eq!(saved["settlement_observation_fault"][leg], true);
        }
    }

    #[test]
    fn confirmed_spend_reorg_keeps_history_and_pauses_the_leg() {
        let outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let spend = Txid::from_str(&"22".repeat(32)).unwrap();
        let original = BlockHash::from_str(&"33".repeat(32)).unwrap();
        let replacement = BlockHash::from_str(&"44".repeat(32)).unwrap();
        let mut state = json!({});
        let confirmed = RegtestHtlcStatus::ConfirmedSpend {
            txid: spend,
            block_hash: original,
            confirmations: 1,
            refund: false,
        };
        assert!(update_resolution_history(&mut state, true, outpoint, &confirmed).unwrap());
        assert_eq!(
            state["htlc_spend_history"]["first"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(!update_resolution_history(&mut state, true, outpoint, &confirmed).unwrap());
        assert!(
            update_resolution_history(&mut state, true, outpoint, &RegtestHtlcStatus::Unspent)
                .unwrap()
        );
        assert_eq!(state["watch_reorg_pending"]["first"], true);
        assert_eq!(state["settlement_observation_fault"]["first"], true);
        assert_eq!(
            state["htlc_spend_history"]["first"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let reconfirmed = RegtestHtlcStatus::ConfirmedSpend {
            txid: spend,
            block_hash: replacement,
            confirmations: 1,
            refund: false,
        };
        assert!(update_resolution_history(&mut state, true, outpoint, &reconfirmed).unwrap());
        assert_eq!(
            state["htlc_spend_history"]["first"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(state["watch_reorg_pending"]["first"], true);
        assert_eq!(state["settlement_observation_fault"]["first"], true);
        assert!(update_resolution_history(&mut state, true, outpoint, &confirmed).is_ok());
        let wrong_outpoint = OutPoint::from_str(&format!("{}:0", "55".repeat(32))).unwrap();
        assert!(update_resolution_history(&mut state, true, wrong_outpoint, &confirmed).is_err());
    }

    #[test]
    fn first_confirmed_spend_records_an_immutable_tip_anchor() {
        let outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let observation = diagnostic_observation(RegtestHtlcStatus::ConfirmedSpend {
            txid: Txid::from_str(&"22".repeat(32)).unwrap(),
            block_hash: BlockHash::from_str(&"33".repeat(32)).unwrap(),
            confirmations: 1,
            refund: false,
        });
        let mut state = json!({});
        assert!(
            update_resolution_history(&mut state, true, outpoint, &observation.status).unwrap()
        );
        assert!(
            record_settlement_spend_tip_anchor(&mut state, true, outpoint, &observation).unwrap()
        );
        assert_eq!(
            state["settlement_spend_tip_anchor"]["first"]["tip_hash"],
            observation.tip.tip_hash
        );
        assert_eq!(
            state["settlement_spend_tip_anchor"]["first"]["spend_height"],
            "101"
        );
        assert!(
            !record_settlement_spend_tip_anchor(&mut state, true, outpoint, &observation).unwrap()
        );
    }

    #[test]
    fn unknown_spend_pauses_without_prior_confirmation_and_stays_paused() {
        let outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let mut state = json!({});
        assert!(update_resolution_history(
            &mut state,
            true,
            outpoint,
            &RegtestHtlcStatus::UnknownSpend,
        )
        .unwrap());
        assert_eq!(state["watch_reorg_pending"]["first"], true);
        assert!(state.get("htlc_spend_history").is_none());
        assert!(!update_resolution_history(
            &mut state,
            true,
            outpoint,
            &RegtestHtlcStatus::Unspent,
        )
        .unwrap());
        assert_eq!(state["watch_reorg_pending"]["first"], true);
    }

    #[test]
    fn funding_confirmation_disappearance_keeps_history_and_pauses() {
        let outpoint = OutPoint::from_str(&format!("{}:0", "11".repeat(32))).unwrap();
        let block = BlockHash::from_str(&"22".repeat(32)).unwrap();
        let replacement = BlockHash::from_str(&"33".repeat(32)).unwrap();
        let tip = TipObservation {
            profile: "pur-regtest".into(),
            tip_hash: "44".repeat(32),
            height: 101,
            mtp: 1000,
            block_time: 1000,
            chainwork: "55".repeat(32),
            observed_at_utc: 1000,
            source: ObservationSource::LocalCoreRpc,
        };
        let mut state = json!({"ready_event":{"payload":{"sender_role":"Initiator"}}});
        let mut observed = RegtestHtlcObservation {
            tip,
            funding_block: Some(block),
            funding_confirmations: 1,
            status: RegtestHtlcStatus::Unspent,
        };
        assert!(update_funding_history(
            &mut state,
            true,
            outpoint,
            &observed.tip,
            observed.funding_block,
            observed.funding_confirmations,
        )
        .unwrap());
        assert_eq!(
            state["htlc_funding_history"]["first"][0]["block_hash"],
            block.to_string()
        );
        assert!(!update_funding_history(
            &mut state,
            true,
            outpoint,
            &observed.tip,
            observed.funding_block,
            observed.funding_confirmations,
        )
        .unwrap());
        observed.funding_block = None;
        observed.funding_confirmations = 0;
        observed.status = RegtestHtlcStatus::FundingNotConfirmed;
        assert!(update_funding_history(
            &mut state,
            true,
            outpoint,
            &observed.tip,
            observed.funding_block,
            observed.funding_confirmations,
        )
        .unwrap());
        assert_eq!(state["watch_reorg_pending"]["first"], true);
        assert_eq!(state["settlement_observation_fault"]["first"], true);
        observed.funding_block = Some(replacement);
        observed.funding_confirmations = 1;
        observed.status = RegtestHtlcStatus::Unspent;
        assert!(update_funding_history(
            &mut state,
            true,
            outpoint,
            &observed.tip,
            observed.funding_block,
            observed.funding_confirmations,
        )
        .unwrap());
        assert_eq!(
            state["htlc_funding_history"]["first"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            state["htlc_funding_history"]["first"][0]["block_hash"],
            block.to_string()
        );
        assert_eq!(state["watch_reorg_pending"]["first"], true);
    }
}
