use crate::{Error as JournalError, Journal, MakerInventoryResolution, StageFundingError};
use bitcoin::{
    consensus::{deserialize, serialize},
    BlockHash, Transaction,
};
use purity_chain_backends::{ElectrumBackend, TransactionLocation, TransactionPollState};
use purity_order_protocol::{Inventory, MarketLimits, Price, Resolution};
use purity_swap::{CancellationEvidence, CancellationPolicy, CancellationReview, SignedAgreement};
use purity_wire::VerifiedEvent;
use serde_json::{json, Value};
use std::{
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};

pub struct RegtestMakerCancellationRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub order: &'a VerifiedEvent,
    pub limits: &'a MarketLimits,
    pub backend: &'a ElectrumBackend,
    pub policy: &'a CancellationPolicy,
    pub recent_reorg_depth: u32,
    pub clock_uncertainty_seconds: u64,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalMakerCancellationPolicy {
    pub cancellation: CancellationPolicy,
    pub recent_reorg_depth: u32,
    pub clock_uncertainty_seconds: u64,
}

impl LocalMakerCancellationPolicy {
    pub fn is_valid(&self) -> bool {
        self.cancellation.chain.min_confirmations > 0
            && (1..=30).contains(&self.cancellation.chain.max_age)
            && self
                .clock_uncertainty_seconds
                .checked_mul(2)
                .is_some_and(|width| width <= self.cancellation.max_clock_uncertainty)
    }
}

pub fn poll_durable_regtest_cancelled_maker_inventories<F>(
    journal: &mut Journal,
    assets: &purity_swap::ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    policies: &std::collections::BTreeMap<String, LocalMakerCancellationPolicy>,
    mut authorize: F,
) -> Result<Vec<crate::RecoveryMakerInventoryOutcome>, JournalError>
where
    F: FnMut(&str, &CancellationReview) -> bool,
{
    if policies.iter().any(|(trade, policy)| {
        !policy.is_valid()
            || trade.len() != 64
            || !trade
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) {
        return Err(JournalError::Conflict);
    }
    journal.current_writer()?;
    let mut outcomes = Vec::new();
    for (trade, policy) in policies {
        let result = (|| {
            let (_, source) = journal.load(trade)?.ok_or(StageFundingError::State)?;
            let events = crate::validate_transcript_against_state(trade, &source)?
                .ok_or(StageFundingError::State)?;
            if source["recovery_only"] == true
                || source["ready_sent"] != true
                || source["ready_event"]["author_pubkey"] != events[0].author()
            {
                return Err(StageFundingError::State);
            }
            let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
            let profile = match source["ready_event"]["payload"]["sender_role"].as_str() {
                Some("Initiator") => &agreement.validated().first().chain_profile,
                Some("Participant") => &agreement.validated().second().chain_profile,
                _ => return Err(StageFundingError::State),
            };
            let backend = if profile == assets.base_chain_profile {
                backends[0]
            } else if profile == assets.quote_chain_profile {
                backends[1]
            } else {
                return Err(StageFundingError::State);
            };
            let limits = MarketLimits::new(
                assets.base_asset_profile,
                8,
                assets.base_max_money,
                assets.quote_asset_profile,
                8,
                assets.quote_max_money,
            )
            .map_err(|_| StageFundingError::State)?;
            resolve_cancelled_regtest_maker_inventory(
                &RegtestMakerCancellationRequest {
                    agreement: &agreement,
                    order: &events[0],
                    limits: &limits,
                    backend,
                    policy: &policy.cancellation,
                    recent_reorg_depth: policy.recent_reorg_depth,
                    clock_uncertainty_seconds: policy.clock_uncertainty_seconds,
                },
                journal,
                |review| authorize(trade, review),
            )
        })();
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcomes.push(crate::RecoveryMakerInventoryOutcome {
            trade_id: trade.clone(),
            result,
        });
    }
    Ok(outcomes)
}

pub(super) fn validate_cancelled_maker_source(
    trade: &str,
    state: &Value,
    review: Option<&CancellationReview>,
) -> Result<(), JournalError> {
    let e =
        crate::validate_transcript_against_state(trade, state)?.ok_or(JournalError::Conflict)?;
    let role = if e[2].value()["payload"]["settlement"]["initiator_party"] == "maker" {
        "Initiator"
    } else {
        "Participant"
    };
    if state["ready_sent"] != true
        || state["ready_event"]["author_pubkey"] != e[0].author()
        || state["ready_event"]["payload"]["sender_role"] != role
        || state["funding_cancel_requested"] != true
        || state["recovery_only"] == true
        || state["secret_exposure_possible"] == true
        || [
            "funding_confirmation",
            "funding_cancel_original_confirmed",
            "observed_secret",
            "queued_first_redeem",
            "queued_second_redeem",
            "exposure_record",
            "htlc_spend_history",
            "refund_attempts",
        ]
        .iter()
        .any(|f| state.get(*f).is_some())
        || ["first", "second"].iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
        || !state["funding_cancel"].is_object()
    {
        return Err(JournalError::Conflict);
    }
    let original: Transaction = deserialize(
        &hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(JournalError::Conflict)?,
        )
        .map_err(|_| JournalError::Conflict)?,
    )
    .map_err(|_| JournalError::Conflict)?;
    if original.input.is_empty()
        || state["frozen_funding"]["txid"] != original.compute_txid().to_string()
        || state["funding_cancel_record"]["funding_txid"] != original.compute_txid().to_string()
        || state["funding_cancel_record"]["agreement_id"] != e[2].value()["payload"]["agreement_id"]
    {
        return Err(JournalError::Conflict);
    }
    if let Some(review) = review {
        let evidence = &review.evidence;
        let leg = if role == "Initiator" {
            "first"
        } else {
            "second"
        };
        let profile = e[2].value()["payload"]["settlement"][leg]["chain_profile"]
            .as_str()
            .ok_or(JournalError::Conflict)?;
        let txid = hex::encode(evidence.cancel_txid);
        let candidate = std::iter::once(&state["funding_cancel"])
            .chain(
                state["funding_cancel_replacements"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(&[]),
            )
            .find(|candidate| candidate["txid"] == txid)
            .ok_or(JournalError::Conflict)?;
        let raw = hex::decode(
            candidate["raw_hex"]
                .as_str()
                .ok_or(JournalError::Conflict)?,
        )
        .map_err(|_| JournalError::Conflict)?;
        let cancelled: Transaction = deserialize(&raw).map_err(|_| JournalError::Conflict)?;
        let inputs: Vec<_> = original.input.iter().map(|i| i.previous_output).collect();
        if evidence.original_txid
            != hex::decode(original.compute_txid().to_string())
                .map_err(|_| JournalError::Conflict)?
                .as_slice()
            || hex::encode(evidence.profile) != profile
            || cancelled.compute_txid().to_string() != txid
            || serialize(&cancelled) != raw
            || candidate["original_txid"] != original.compute_txid().to_string()
            || candidate["agreement_id"] != e[2].value()["payload"]["agreement_id"]
            || evidence.conflicting_inputs != inputs
            || cancelled
                .input
                .iter()
                .map(|i| i.previous_output)
                .collect::<Vec<_>>()
                != inputs
            || state["funding_cancel_confirmed_blocks"][&txid] != hex::encode(evidence.cancel_block)
        {
            return Err(JournalError::Conflict);
        }
    }
    Ok(())
}

fn cancellation_snapshot(
    request: &RegtestMakerCancellationRequest<'_>,
    journal: &mut Journal,
) -> Result<(u64, CancellationReview), StageFundingError> {
    let backend = request.backend;
    let trade = request.agreement.validated().trade_id();
    let status = crate::dispatch_queued_regtest_funding_cancel_with_electrum(
        journal,
        request.agreement,
        backend,
        |_| false,
    )?;
    if status != crate::FundingCancelDispatchStatus::CancelConfirmed {
        return Err(StageFundingError::State);
    }
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    validate_cancelled_maker_source(trade, &state, None).map_err(|_| StageFundingError::State)?;
    let terms = request.agreement.validated();
    let profile = if state["ready_event"]["payload"]["sender_role"] == "Initiator" {
        &terms.first().chain_profile
    } else {
        &terms.second().chain_profile
    };
    let blocks = state["funding_cancel_confirmed_blocks"]
        .as_object()
        .ok_or(StageFundingError::State)?;
    if blocks.len() != 1 {
        return Err(StageFundingError::State);
    }
    let (txid, block) = blocks.iter().next().ok_or(StageFundingError::State)?;
    let cancel_txid = bitcoin::Txid::from_str(txid).map_err(|_| StageFundingError::State)?;
    let expected_block = BlockHash::from_str(block.as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let candidate = std::iter::once(&state["funding_cancel"])
        .chain(
            state["funding_cancel_replacements"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[]),
        )
        .find(|candidate| candidate["txid"] == *txid)
        .ok_or(StageFundingError::State)?;
    let raw = candidate["raw_hex"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let script = &signed
        .output
        .first()
        .ok_or(StageFundingError::State)?
        .script_pubkey;
    let poll = backend
        .observe_script_transaction(cancel_txid, script)
        .map_err(|_| StageFundingError::Backend)?;
    let TransactionPollState::Confirmed { observation, .. } = poll.state else {
        return Err(StageFundingError::State);
    };
    let TransactionLocation::Confirmed {
        block,
        confirmations,
    } = observation.location
    else {
        return Err(StageFundingError::State);
    };
    if block != expected_block
        || observation.tip.profile != *profile
        || hex::encode(serialize(&observation.transaction)) != candidate["raw_hex"]
    {
        return Err(StageFundingError::Backend);
    }
    let decode32 = |s: &str| -> Result<[u8; 32], StageFundingError> {
        hex::decode(s)
            .map_err(|_| StageFundingError::State)?
            .try_into()
            .map_err(|_| StageFundingError::State)
    };
    let height = poll
        .path
        .height_of_block(block)
        .ok_or(StageFundingError::State)?;
    let tip = poll.path.tip_observation();
    let evidence = CancellationEvidence {
        profile: decode32(profile)?,
        tip: decode32(&tip.tip_hash)?,
        original_txid: decode32(
            state["frozen_funding"]["txid"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )?,
        cancel_txid: decode32(txid)?,
        cancel_block: decode32(&block.to_string())?,
        conflicting_inputs: observation
            .transaction
            .input
            .iter()
            .map(|i| i.previous_output)
            .collect(),
        confirmations: u32::try_from(confirmations).map_err(|_| StageFundingError::State)?,
        chainwork_delta: poll
            .path
            .accumulated_work_from(height)
            .ok_or(StageFundingError::State)?
            .to_be_bytes(),
        recent_reorg_depth: request.recent_reorg_depth,
        observed_utc: tip.observed_at_utc,
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    let review = purity_swap::evaluate_cancellation(
        request.policy,
        &evidence,
        now.checked_sub(request.clock_uncertainty_seconds)
            .ok_or(StageFundingError::LocalPolicy)?,
        now.checked_add(request.clock_uncertainty_seconds)
            .ok_or(StageFundingError::LocalPolicy)?,
    )
    .map_err(StageFundingError::Binding)?;
    validate_cancelled_maker_source(trade, &state, Some(&review))
        .map_err(|_| StageFundingError::State)?;
    Ok((revision, review))
}

pub fn resolve_cancelled_regtest_maker_inventory<F>(
    request: &RegtestMakerCancellationRequest<'_>,
    journal: &mut Journal,
    authorize: F,
) -> Result<Option<MakerInventoryResolution>, StageFundingError>
where
    F: FnOnce(&CancellationReview) -> bool,
{
    journal.current_writer()?;
    if journal.checkpoint.is_none() {
        return Err(StageFundingError::State);
    }
    let trade = request.agreement.validated().trade_id();
    let (_, source) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let e = crate::validate_transcript_against_state(trade, &source)?
        .ok_or(StageFundingError::State)?;
    let (revision, mut order) = journal
        .load(request.order.id())?
        .ok_or(StageFundingError::State)?;
    let take = e[1].id();
    if e[0].value() != request.order.value()
        || e[2].id() != request.agreement.accept_event_id()
        || e[2].value()["payload"]["settlement"] != *request.agreement.validated().terms()
        || order["kind"] != "maker_order_v1"
        || order["order_id"] != request.order.id()
        || order["accepted"][take] != *e[2].value()
        || order["takes"][take] != *e[1].value()
        || order["recovery_only"] == true
        || source["recovery_only"] == true
    {
        return Err(StageFundingError::State);
    }
    purity_order_protocol::validate_take(request.order, &e[1], request.limits)
        .map_err(|_| StageFundingError::State)?;
    if let Some(record) = order["maker_inventory_resolutions"].get(trade) {
        return Ok(Some(MakerInventoryResolution {
            order_id: request.order.id().into(),
            trade_id: trade.into(),
            resolution: serde_json::from_value(record["resolution"].clone())
                .map_err(|_| StageFundingError::State)?,
            already_recorded: true,
            evidence: record.clone(),
        }));
    }
    validate_cancelled_maker_source(trade, &source, None).map_err(|_| StageFundingError::State)?;
    if request.policy.chain.min_confirmations == 0
        || !(1..=30).contains(&request.policy.chain.max_age)
        || request
            .clock_uncertainty_seconds
            .checked_mul(2)
            .is_none_or(|width| width > request.policy.max_clock_uncertainty)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let profile = if source["ready_event"]["payload"]["sender_role"] == "Initiator" {
        &request.agreement.validated().first().chain_profile
    } else {
        &request.agreement.validated().second().chain_profile
    };
    crate::settlement::signed_settlement_floor(request.agreement, profile, &request.policy.chain)?;
    if request.backend.bound_runtime_profile_id() != profile {
        return Err(StageFundingError::Backend);
    }
    let outcome = (|| {
        let (swap_revision, first) = cancellation_snapshot(request, journal)?;
        if !authorize(&first) {
            return Ok(None);
        }
        let (second_revision, second) = cancellation_snapshot(request, journal)?;
        let mut left = first.evidence.clone();
        left.observed_utc = 0;
        let mut right = second.evidence.clone();
        right.observed_utc = 0;
        if swap_revision != second_revision || left != right {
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
            &order["inventory"],
            purity_wire::uint(&payload["amount"]).map_err(|_| StageFundingError::State)?,
            purity_wire::uint(&payload["min_fill"]).map_err(|_| StageFundingError::State)?,
            u64::try_from(price.step()).map_err(|_| StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        inventory
            .resolve(trade, Resolution::CancelConfirmed)
            .map_err(|_| StageFundingError::State)?;
        let record = json!({"kind":"regtest-maker-cancellation-resolution-v1","order_id":request.order.id(),"trade_id":trade,"take_id":take,
            "agreement_id":request.agreement.validated().agreement_id(),"accept_event_id":e[2].id(),"swap_revision":swap_revision.to_string(),"resolution":"CancelConfirmed","review":second});
        order["inventory"] =
            serde_json::to_value(inventory).map_err(|_| StageFundingError::State)?;
        if !order["maker_inventory_resolutions"].is_object() {
            order["maker_inventory_resolutions"] = json!({});
        }
        order["maker_inventory_resolutions"][trade] = record.clone();
        journal.commit_inner(
            request.order.id(),
            revision,
            &order,
            &[],
            crate::CommitAuthority::MakerCancellationInventoryResolution,
        )?;
        Ok(Some(MakerInventoryResolution {
            order_id: request.order.id().into(),
            trade_id: trade.into(),
            resolution: Resolution::CancelConfirmed,
            already_recorded: false,
            evidence: record,
        }))
    })();
    if matches!(outcome, Err(StageFundingError::Backend)) {
        journal.pause_both_watch_legs(trade)?;
    }
    outcome
}
