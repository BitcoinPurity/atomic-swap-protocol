use bitcoin::{
    consensus::deserialize, pow::Work, Amount, BlockHash, OutPoint, ScriptBuf, Transaction, TxOut,
    Txid, Wtxid,
};
use purity_chain_backends::{
    ElectrumBackend, LookupFailure, RegtestHeaderPath, RegtestScriptSource, TipObservation,
    VerifiedRegtestHtlcOutput,
};
use purity_swap::{ApprovedAssetLimits, SignedAgreement, ValidatedLeg};
use serde_json::{json, Value};
use std::str::FromStr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::{Journal, RegtestRecoverySource};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WatchLeg {
    First,
    Second,
}

impl WatchLeg {
    fn key(self) -> &'static str {
        match self {
            Self::First => "first",
            Self::Second => "second",
        }
    }
}

#[derive(Debug)]
pub struct WatchPoll {
    pub revision: u64,
    pub next_height: u64,
    pub tip_height: u64,
    pub matched_outputs: Vec<OutPoint>,
    pub reorg_detected: bool,
    pub reorg_pending: bool,
    pub caught_up: bool,
}

#[derive(Debug)]
pub struct WatchCycle {
    pub first: WatchPoll,
    pub second: WatchPoll,
}

#[derive(Debug)]
pub enum RecoveryWatchStatus {
    NotReady,
    NeedsAgreement,
    Watch(Result<WatchCycle, WatchError>),
}

#[derive(Debug)]
pub struct RecoveryWatchOutcome {
    pub trade_id: String,
    pub status: RecoveryWatchStatus,
}

#[derive(Debug)]
pub struct UnfundedRiskReviewEvidence {
    pub trade_id: String,
    pub journal_revision: u64,
    pub first_tip: TipObservation,
    pub second_tip: TipObservation,
}

#[derive(Debug)]
pub struct FirstFundedRiskReviewEvidence {
    pub trade_id: String,
    pub journal_revision: u64,
    pub first_tip: TipObservation,
    pub second_tip: TipObservation,
    pub funding_outpoint: OutPoint,
    pub funding_block: BlockHash,
    pub funding_height: u64,
    pub funding_confirmations: u64,
}

#[derive(Debug)]
pub struct BothFundedRiskReviewEvidence {
    pub trade_id: String,
    pub journal_revision: u64,
    pub first_tip: TipObservation,
    pub second_tip: TipObservation,
    pub first_outpoint: OutPoint,
    pub first_block: BlockHash,
    pub first_height: u64,
    pub first_confirmations: u64,
    pub second_outpoint: OutPoint,
    pub second_block: BlockHash,
    pub second_height: u64,
    pub second_confirmations: u64,
}

#[derive(Clone, Copy, Debug)]
struct WatchCursor {
    next_height: u64,
    tip_height: u64,
    tip_hash: BlockHash,
}

#[derive(Debug, thiserror::Error)]
pub enum WatchError {
    #[error("watch state is invalid")]
    State,
    #[error("watch birthday is not on the current chain")]
    Stale,
    #[error("funded watch review risk requirements not met")]
    Risk,
    #[error("journal error")]
    Journal(#[from] crate::Error),
    #[error("chain backend unavailable")]
    Backend,
}

fn plan_next_scan(
    cursor: Option<&WatchCursor>,
    path: &RegtestHeaderPath,
    birthday_height: u64,
    birthday_hash: BlockHash,
) -> Result<(u64, bool), WatchError> {
    if path.block_hash_at(birthday_height) != Some(birthday_hash) {
        return Err(WatchError::Stale);
    }
    let Some(cursor) = cursor else {
        return Ok((birthday_height, false));
    };
    if cursor.next_height < birthday_height
        || cursor.next_height > cursor.tip_height.saturating_add(1)
    {
        return Err(WatchError::State);
    }
    if path.block_hash_at(cursor.tip_height) == Some(cursor.tip_hash) {
        Ok((cursor.next_height, false))
    } else {
        Ok((birthday_height, true))
    }
}

/// Reads one bounded confirmation range from a persisted READY watch plan.
/// Callers must schedule both legs repeatedly; one poll is not a live watch.
pub fn poll_confirmed_regtest_watch<'a>(
    journal: &mut Journal,
    expected_revision: u64,
    agreement: &SignedAgreement,
    leg: WatchLeg,
    backend: impl Into<RegtestRecoverySource<'a>>,
    max_blocks: u64,
) -> Result<WatchPoll, WatchError> {
    if !(1..=128).contains(&max_blocks) {
        return Err(WatchError::State);
    }
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if revision != expected_revision || state["ready_sent"] != true {
        return Err(WatchError::State);
    }
    let key = leg.key();
    let plan = &state["watch_plan"][key];
    let profile = plan["chain_profile"].as_str().ok_or(WatchError::State)?;
    let expected_leg = match leg {
        WatchLeg::First => terms.first(),
        WatchLeg::Second => terms.second(),
    };
    let script = ScriptBuf::from_bytes(
        hex::decode(plan["script_pubkey"].as_str().ok_or(WatchError::State)?)
            .map_err(|_| WatchError::State)?,
    );
    if !script.is_p2wsh()
        || profile != expected_leg.chain_profile
        || script != expected_leg.htlc.script_pubkey()
        || state["watch_plan"]["agreement_id"] != terms.agreement_id()
    {
        return Err(WatchError::State);
    }
    let birthday_height = purity_wire::uint(&plan["from_height"]).map_err(|_| WatchError::State)?;
    let birthday_hash =
        BlockHash::from_str(plan["from_block_hash"].as_str().ok_or(WatchError::State)?)
            .map_err(|_| WatchError::State)?;
    let cursor = match state["watch_cursors"].get(key) {
        None => None,
        Some(raw) => Some(WatchCursor {
            next_height: purity_wire::uint(&raw["next_height"]).map_err(|_| WatchError::State)?,
            tip_height: purity_wire::uint(&raw["tip_height"]).map_err(|_| WatchError::State)?,
            tip_hash: BlockHash::from_str(raw["tip_hash"].as_str().ok_or(WatchError::State)?)
                .map_err(|_| WatchError::State)?,
        }),
    };
    let mut anchors = vec![birthday_height];
    if let Some(cursor) = cursor {
        anchors.push(cursor.tip_height);
    }
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let current = backend
        .observe_regtest_headers_at(profile, &anchors)
        .map_err(map_backend_error)?;
    let (from_height, reorg_detected) =
        plan_next_scan(cursor.as_ref(), &current, birthday_height, birthday_hash)?;
    let scan = backend
        .scan_confirmed_script(&script, from_height, max_blocks, Some(&current), profile)
        .map_err(map_backend_error)?;
    let tip = scan.path.tip_observation();
    if scan.next_height < from_height
        || scan.next_height > tip.height.saturating_add(1)
        || scan.path.block_hash_at(birthday_height) != Some(birthday_hash)
    {
        return Err(WatchError::State);
    }
    let expected = expected_watch_funding_txid(&state, key);
    let hits = state
        .as_object_mut()
        .ok_or(WatchError::State)?
        .entry("watch_hits")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or(WatchError::State)?;
    let mut matched_outputs = Vec::with_capacity(scan.matches.len());
    for found in scan.matches {
        let outpoint = found.outpoint;
        let block_hash = found.inclusion.block_hash.to_string();
        if !hits.iter().any(|hit| {
            hit["leg"] == key
                && hit["outpoint"] == outpoint.to_string()
                && hit["block_hash"] == block_hash
        }) {
            // Anyone can pay the public script. Past the cap, keep only hits on
            // the funding transaction this leg expects so the cursor advances.
            if hits.len() >= WATCH_HIT_CAP && !expected_funding_hit(&expected, outpoint) {
                continue;
            }
            hits.push(json!({
                "leg":key,
                "outpoint":outpoint.to_string(),
                "block_hash":block_hash,
                "height":found.inclusion.height.to_string(),
                "value_sat":found.value_sat.to_string(),
            }));
        }
        matched_outputs.push(outpoint);
    }
    let caught_up = scan.next_height > tip.height;
    let previous_pending = state["watch_reorg_pending"][key] == true;
    for field in ["watch_reorg_pending", "watch_cursors"] {
        let object = state.as_object_mut().ok_or(WatchError::State)?;
        let entry = object.entry(field).or_insert_with(|| json!({}));
        if !entry.is_object() {
            return Err(WatchError::State);
        }
    }
    let reorg_pending = previous_pending || reorg_detected;
    state["watch_reorg_pending"][key] = reorg_pending.into();
    state["watch_cursors"][key] = json!({
        "next_height":scan.next_height.to_string(),
        "tip_height":tip.height.to_string(),
        "tip_hash":tip.tip_hash,
        "observed_at_utc":tip.observed_at_utc.to_string(),
    });
    let committed = journal.commit(trade_id, expected_revision, &state, &[])?;
    Ok(WatchPoll {
        revision: committed,
        next_height: scan.next_height,
        tip_height: tip.height,
        matched_outputs,
        reorg_detected,
        reorg_pending,
        caught_up,
    })
}

const WATCH_HIT_CAP: usize = 10_000;

/// The funding transaction this party expects on `key`: its own frozen funding
/// or the outpoint from the counterparty's funding notice.
fn expected_watch_funding_txid(state: &Value, key: &str) -> Option<String> {
    let own = matches!(
        (state["ready_event"]["payload"]["sender_role"].as_str(), key),
        (Some("Initiator"), "first") | (Some("Participant"), "second")
    );
    let txid = if own {
        &state["frozen_funding"]["txid"]
    } else if key == "first" {
        &state["first_funding_outpoint"]["txid"]
    } else {
        &state["peer_second_funding_outpoint"]["txid"]
    };
    txid.as_str().map(str::to_owned)
}

fn expected_funding_hit(expected: &Option<String>, outpoint: OutPoint) -> bool {
    expected
        .as_deref()
        .is_some_and(|txid| txid == outpoint.txid.to_string())
}

fn map_backend_error(error: LookupFailure) -> WatchError {
    if error == LookupFailure::Stale {
        WatchError::Stale
    } else {
        WatchError::Backend
    }
}

pub(crate) fn same_tip(left: &TipObservation, right: &TipObservation) -> bool {
    left.profile == right.profile
        && left.tip_hash == right.tip_hash
        && left.height == right.height
        && left.mtp == right.mtp
        && left.chainwork == right.chainwork
}

pub(crate) fn unfunded_review_eligible(state: &Value) -> bool {
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state
            .get("htlc_spend_history")
            .is_some_and(|value| !value.is_null())
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["recovery_only"] == true
        || (state["watch_reorg_pending"]["first"] != true
            && state["watch_reorg_pending"]["second"] != true)
        || state["funding_released"] == true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state["watch_hits"]
            .as_array()
            .is_some_and(|hits| !hits.is_empty())
    {
        return false;
    }
    for field in [
        "frozen_funding",
        "first_funding_notice_event",
        "first_funding_notice_event_id",
        "first_funding_outpoint",
        "peer_second_funding_notice",
        "peer_second_funding_notice_id",
        "peer_second_funding_outpoint",
        "funding_confirmation",
        "peer_second_funding_confirmation",
        "funding_cancel",
        "funding_cancel_record",
        "funding_cancel_confirmed_blocks",
        "funding_cancel_original_confirmed",
        "funding_cancel_replacements",
        "funding_cpfp_attempts",
        "funding_cpfp_confirmed_blocks",
        "refund_attempts",
        "refund_confirmed_blocks",
        "observed_secret",
        "secret_hex",
        "secret_scan_cursor",
        "queued_first_redeem",
        "queued_second_redeem",
        "first_redeem_confirmation",
        "first_redeem_confirmed_blocks",
        "first_redeem_replacements",
        "second_redeem_confirmation",
        "second_redeem_orphaned",
        "second_redeem_replacements",
        "exposure_record",
        "recovery_pending_actions",
    ] {
        if state.get(field).is_some_and(|value| !value.is_null()) {
            return false;
        }
    }
    true
}

pub(crate) fn first_funded_review_eligible(state: &Value) -> bool {
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state
            .get("htlc_spend_history")
            .is_some_and(|value| !value.is_null())
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["peer_ready_event"].as_object().is_none()
        || state["recovery_only"] == true
        || (state["watch_reorg_pending"]["first"] != true
            && state["watch_reorg_pending"]["second"] != true)
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state["frozen_funding"].as_object().is_none()
        || state["funding_confirmation"].as_object().is_none()
    {
        return false;
    }
    for field in [
        "first_funding_notice_event",
        "first_funding_outpoint",
        "peer_second_funding_notice",
        "peer_second_funding_notice_id",
        "peer_second_funding_outpoint",
        "peer_second_funding_confirmation",
        "funding_cancel",
        "funding_cancel_record",
        "funding_cancel_confirmed_blocks",
        "funding_cancel_original_confirmed",
        "funding_cancel_replacements",
        "funding_cpfp_attempts",
        "funding_cpfp_confirmed_blocks",
        "refund_attempts",
        "refund_confirmed_blocks",
        "observed_secret",
        "secret_hex",
        "secret_scan_cursor",
        "queued_first_redeem",
        "queued_second_redeem",
        "first_redeem_confirmation",
        "first_redeem_confirmed_blocks",
        "first_redeem_replacements",
        "second_redeem_confirmation",
        "second_redeem_orphaned",
        "second_redeem_replacements",
        "exposure_record",
        "recovery_pending_actions",
    ] {
        if state.get(field).is_some_and(|value| !value.is_null()) {
            return false;
        }
    }
    state["watch_hits"].as_array().is_none_or(|hits| {
        hits.iter().all(|hit| {
            hit["leg"] == "first"
                && hit["outpoint"].as_str().is_some_and(|outpoint| {
                    outpoint.starts_with(&format!(
                        "{}:",
                        state["frozen_funding"]["txid"].as_str().unwrap_or("")
                    ))
                })
        })
    })
}

pub(crate) fn participant_first_funded_review_eligible(state: &Value) -> bool {
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["peer_ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["recovery_only"] == true
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || (state["watch_reorg_pending"]["first"] != true
            && state["watch_reorg_pending"]["second"] != true)
        || state["funding_released"] == true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || !state["first_funding_notice_event"].is_object()
        || !state["first_funding_notice_event_id"].is_string()
        || !state["first_funding_outpoint"].is_object()
        || !state["peer_first_funding_confirmation"].is_object()
        || state["peer_first_funding_confirmation"]["agreement_id"]
            != state["watch_plan"]["agreement_id"]
        || state["peer_first_funding_confirmation"]["txid"]
            != state["first_funding_outpoint"]["txid"]
        || state["peer_first_funding_confirmation"]["vout"]
            != state["first_funding_outpoint"]["vout"]
    {
        return false;
    }
    for field in [
        "frozen_funding",
        "funding_input_locators",
        "funding_confirmation",
        "staged_at_utc",
        "peer_second_funding_notice",
        "peer_second_funding_notice_id",
        "peer_second_funding_outpoint",
        "peer_second_funding_confirmation",
        "local_abort_event",
        "peer_abort_event",
        "htlc_spend_history",
        "funding_cancel",
        "funding_cancel_record",
        "funding_cancel_confirmed_blocks",
        "funding_cancel_original_confirmed",
        "funding_cancel_replacements",
        "funding_cpfp_attempts",
        "funding_cpfp_confirmed_blocks",
        "refund_attempts",
        "refund_confirmed_blocks",
        "observed_secret",
        "secret_hex",
        "secret_scan_cursor",
        "queued_first_redeem",
        "queued_second_redeem",
        "first_redeem_confirmation",
        "first_redeem_confirmed_blocks",
        "first_redeem_replacements",
        "second_redeem_confirmation",
        "second_redeem_orphaned",
        "second_redeem_replacements",
        "exposure_record",
        "recovery_pending_actions",
    ] {
        if state.get(field).is_some_and(|v| !v.is_null()) {
            return false;
        }
    }
    let Some(txid) = state["first_funding_outpoint"]["txid"].as_str() else {
        return false;
    };
    let Some(vout) = state["first_funding_outpoint"]["vout"].as_str() else {
        return false;
    };
    state["watch_hits"].as_array().is_none_or(|hits| {
        hits.iter()
            .all(|hit| hit["leg"] == "first" && hit["outpoint"] == format!("{txid}:{vout}"))
    })
}

pub(crate) fn both_funded_review_eligible(state: &Value) -> bool {
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state
            .get("htlc_spend_history")
            .is_some_and(|value| !value.is_null())
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["peer_ready_event"].as_object().is_none()
        || state["recovery_only"] == true
        || (state["watch_reorg_pending"]["first"] != true
            && state["watch_reorg_pending"]["second"] != true)
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state["frozen_funding"].as_object().is_none()
        || state["funding_confirmation"].as_object().is_none()
        || state["peer_second_funding_notice"].as_object().is_none()
        || state["peer_second_funding_outpoint"].as_object().is_none()
        || state["peer_second_funding_confirmation"]
            .as_object()
            .is_none()
        || state["funding_confirmation"]["txid"] != state["frozen_funding"]["txid"]
        || state["peer_second_funding_confirmation"]["txid"]
            != state["peer_second_funding_outpoint"]["txid"]
        || state["peer_second_funding_confirmation"]["vout"]
            != state["peer_second_funding_outpoint"]["vout"]
    {
        return false;
    }
    for field in [
        "first_funding_notice_event",
        "first_funding_outpoint",
        "funding_cancel",
        "funding_cancel_record",
        "funding_cancel_confirmed_blocks",
        "funding_cancel_original_confirmed",
        "funding_cancel_replacements",
        "funding_cpfp_attempts",
        "funding_cpfp_confirmed_blocks",
        "refund_attempts",
        "refund_confirmed_blocks",
        "observed_secret",
        "secret_hex",
        "secret_scan_cursor",
        "queued_first_redeem",
        "queued_second_redeem",
        "first_redeem_confirmation",
        "first_redeem_confirmed_blocks",
        "first_redeem_replacements",
        "second_redeem_confirmation",
        "second_redeem_orphaned",
        "second_redeem_replacements",
        "exposure_record",
        "recovery_pending_actions",
    ] {
        if state.get(field).is_some_and(|value| !value.is_null()) {
            return false;
        }
    }
    let first = state["frozen_funding"]["txid"].as_str();
    let second = state["peer_second_funding_outpoint"]["txid"].as_str();
    let second_vout = purity_wire::uint(&state["peer_second_funding_outpoint"]["vout"]).ok();
    state["watch_hits"].as_array().is_some_and(|hits| {
        hits.iter().all(|hit| match hit["leg"].as_str() {
            Some("first") => hit["outpoint"].as_str().is_some_and(|outpoint| {
                first.is_some_and(|txid| outpoint.starts_with(&format!("{txid}:")))
            }),
            Some("second") => hit["outpoint"].as_str().is_some_and(|outpoint| {
                second
                    .zip(second_vout)
                    .is_some_and(|(txid, vout)| outpoint == format!("{txid}:{vout}"))
            }),
            _ => false,
        })
    })
}

pub(crate) fn participant_both_funded_review_eligible(state: &Value) -> bool {
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state
            .get("htlc_spend_history")
            .is_some_and(|value| !value.is_null())
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["peer_ready_event"].as_object().is_none()
        || state["recovery_only"] == true
        || (state["watch_reorg_pending"]["first"] != true
            && state["watch_reorg_pending"]["second"] != true)
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state["frozen_funding"].as_object().is_none()
        || state["funding_confirmation"].as_object().is_none()
        || state["first_funding_notice_event"].as_object().is_none()
        || state["first_funding_outpoint"].as_object().is_none()
        || state["peer_first_funding_confirmation"]
            .as_object()
            .is_none()
        || state["funding_confirmation"]["txid"] != state["frozen_funding"]["txid"]
        || state["peer_first_funding_confirmation"]["txid"]
            != state["first_funding_outpoint"]["txid"]
        || state["peer_first_funding_confirmation"]["vout"]
            != state["first_funding_outpoint"]["vout"]
    {
        return false;
    }
    for field in [
        "peer_second_funding_notice",
        "peer_second_funding_outpoint",
        "peer_second_funding_confirmation",
        "funding_cancel",
        "funding_cancel_record",
        "funding_cancel_confirmed_blocks",
        "funding_cancel_original_confirmed",
        "funding_cancel_replacements",
        "funding_cpfp_attempts",
        "funding_cpfp_confirmed_blocks",
        "refund_attempts",
        "refund_confirmed_blocks",
        "observed_secret",
        "secret_hex",
        "queued_first_redeem",
        "queued_second_redeem",
        "first_redeem_confirmation",
        "first_redeem_confirmed_blocks",
        "first_redeem_replacements",
        "second_redeem_confirmation",
        "second_redeem_orphaned",
        "second_redeem_replacements",
        "exposure_record",
        "recovery_pending_actions",
    ] {
        if state.get(field).is_some_and(|value| !value.is_null()) {
            return false;
        }
    }
    let first = state["first_funding_outpoint"]["txid"].as_str();
    let first_vout = purity_wire::uint(&state["first_funding_outpoint"]["vout"]).ok();
    let second = state["frozen_funding"]["txid"].as_str();
    state["watch_hits"].as_array().is_some_and(|hits| {
        hits.iter().all(|hit| match hit["leg"].as_str() {
            Some("first") => hit["outpoint"].as_str().is_some_and(|outpoint| {
                first
                    .zip(first_vout)
                    .is_some_and(|(txid, vout)| outpoint == format!("{txid}:{vout}"))
            }),
            Some("second") => hit["outpoint"].as_str().is_some_and(|outpoint| {
                second.is_some_and(|txid| outpoint.starts_with(&format!("{txid}:")))
            }),
            _ => false,
        })
    })
}

fn empty_watch_mempool_tips(
    agreement: &SignedAgreement,
    backends: [&ElectrumBackend; 2],
) -> Result<[TipObservation; 2], WatchError> {
    let terms = agreement.validated();
    let observe = |leg: &ValidatedLeg, backend: &ElectrumBackend| {
        if backend.bound_runtime_profile_id() != leg.chain_profile {
            return Err(WatchError::Backend);
        }
        let mempool = backend
            .observe_script_mempool(&leg.htlc.script_pubkey())
            .map_err(map_backend_error)?;
        if !mempool.transactions.is_empty() {
            return Err(WatchError::Stale);
        }
        Ok(mempool.tip)
    };
    let tips = [
        observe(terms.first(), backends[0])?,
        observe(terms.second(), backends[1])?,
    ];
    for (backend, tip) in backends.into_iter().zip(&tips) {
        let (height, header) = backend.tip_position().map_err(|_| WatchError::Backend)?;
        if height != tip.height || header.block_hash().to_string() != tip.tip_hash {
            return Err(WatchError::Stale);
        }
    }
    Ok(tips)
}

fn check_review_watch_cursors(state: &Value, tips: &[TipObservation; 2]) -> Result<(), WatchError> {
    for (key, tip) in ["first", "second"].into_iter().zip(tips) {
        let cursor = &state["watch_cursors"][key];
        if cursor["tip_hash"] != tip.tip_hash
            || purity_wire::uint(&cursor["tip_height"]).map_err(|_| WatchError::State)?
                != tip.height
            || purity_wire::uint(&cursor["next_height"]).map_err(|_| WatchError::State)?
                != tip.height.saturating_add(1)
        {
            return Err(WatchError::Stale);
        }
    }
    Ok(())
}

fn watch_confirmed_funding(
    backend: &ElectrumBackend,
    leg: &ValidatedLeg,
    outpoint: OutPoint,
    witness: Option<Wtxid>,
) -> Result<(RegtestHeaderPath, VerifiedRegtestHtlcOutput), WatchError> {
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(WatchError::Backend);
    }
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    backend
        .observe_confirmed_htlc_output(outpoint, witness, &expected, 1, 30)
        .map_err(|error| match error {
            LookupFailure::NotFound => WatchError::Risk,
            other => map_backend_error(other),
        })
}

fn review_tip(tip: &TipObservation) -> Value {
    json!({"tip_hash":tip.tip_hash,"height":tip.height.to_string(),"chainwork":tip.chainwork,
        "mtp":tip.mtp.to_string(),"electrum_script_mempool_empty":true})
}

fn observe_first_funded_review(
    journal: &Journal,
    agreement: &SignedAgreement,
    state: &Value,
    revision: u64,
    backends: [&ElectrumBackend; 2],
    local_first: bool,
) -> Result<FirstFundedRiskReviewEvidence, WatchError> {
    let first_backend = backends[0];
    let terms = agreement.validated();
    let (outpoint, frozen_witness) = if local_first {
        let txid = Txid::from_str(
            state["frozen_funding"]["txid"]
                .as_str()
                .ok_or(WatchError::State)?,
        )
        .map_err(|_| WatchError::State)?;
        let raw = hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(WatchError::State)?,
        )
        .map_err(|_| WatchError::State)?;
        let frozen: Transaction = deserialize(&raw).map_err(|_| WatchError::State)?;
        if frozen.compute_txid() != txid
            || state["funding_confirmation"]["txid"] != txid.to_string()
            || state["funding_confirmation"]["agreement_id"] != terms.agreement_id()
        {
            return Err(WatchError::State);
        }
        let matching_outputs = frozen
            .output
            .iter()
            .enumerate()
            .filter(|(_, output)| {
                output.script_pubkey == terms.first().htlc.script_pubkey()
                    && output.value.to_sat() == terms.first().amount
            })
            .map(|(vout, _)| vout)
            .collect::<Vec<_>>();
        if matching_outputs.len() != 1 {
            return Err(WatchError::State);
        }
        let vout = u32::try_from(matching_outputs[0]).map_err(|_| WatchError::State)?;
        let outpoint = OutPoint::new(txid, vout);
        (outpoint, Some(frozen.compute_wtxid()))
    } else {
        let outpoint = crate::funding::load_peer_first_funding_outpoint(journal, agreement)
            .map_err(|error| match error {
                crate::StageFundingError::Journal(error) => WatchError::Journal(error),
                _ => WatchError::State,
            })?;
        (outpoint, None)
    };
    if !state["watch_hits"].as_array().is_some_and(|hits| {
        hits.iter()
            .all(|hit| hit["leg"] == "first" && hit["outpoint"] == outpoint.to_string())
    }) {
        return Err(WatchError::State);
    }
    let (funding_path, funding) =
        watch_confirmed_funding(first_backend, terms.first(), outpoint, frozen_witness)?;
    let inclusion = funding.inclusion();
    terms
        .check_first_funding_confirmations(terms.first_min_confirmations(), inclusion.confirmations)
        .map_err(|_| WatchError::Risk)?;
    terms
        .check_first_funding_chainwork(
            funding_path
                .accumulated_work_from(inclusion.height)
                .ok_or(WatchError::State)?,
        )
        .map_err(|_| WatchError::Risk)?;
    let tips = empty_watch_mempool_tips(agreement, backends)?;
    if !same_tip(funding_path.tip_observation(), &tips[0]) {
        return Err(WatchError::Stale);
    }
    check_review_watch_cursors(state, &tips)?;
    let [first_tip, second_tip] = tips;
    if !state["watch_hits"].as_array().is_some_and(|hits| {
        hits.iter().any(|hit| {
            hit["outpoint"] == outpoint.to_string()
                && hit["block_hash"] == inclusion.block_hash.to_string()
        })
    }) {
        return Err(WatchError::Stale);
    }
    Ok(FirstFundedRiskReviewEvidence {
        trade_id: terms.trade_id().to_owned(),
        journal_revision: revision,
        first_tip,
        second_tip,
        funding_outpoint: outpoint,
        funding_block: inclusion.block_hash,
        funding_height: inclusion.height,
        funding_confirmations: inclusion.confirmations,
    })
}

fn observe_both_funded_review(
    agreement: &SignedAgreement,
    state: &Value,
    revision: u64,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
    local_first: bool,
) -> Result<BothFundedRiskReviewEvidence, WatchError> {
    let terms = agreement.validated();
    let local_txid = Txid::from_str(
        state["frozen_funding"]["txid"]
            .as_str()
            .ok_or(WatchError::State)?,
    )
    .map_err(|_| WatchError::State)?;
    let raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(WatchError::State)?,
    )
    .map_err(|_| WatchError::State)?;
    let frozen: Transaction = deserialize(&raw).map_err(|_| WatchError::State)?;
    let local_leg = if local_first {
        terms.first()
    } else {
        terms.second()
    };
    let local_vouts = frozen
        .output
        .iter()
        .enumerate()
        .filter(|(_, output)| {
            output.script_pubkey == local_leg.htlc.script_pubkey()
                && output.value.to_sat() == local_leg.amount
        })
        .map(|(vout, _)| vout)
        .collect::<Vec<_>>();
    let (peer_record, peer_notice, peer_state_outpoint) = if local_first {
        (
            &state["peer_second_funding_confirmation"],
            &state["peer_second_funding_notice"],
            &state["peer_second_funding_outpoint"],
        )
    } else {
        (
            &state["peer_first_funding_confirmation"],
            &state["first_funding_notice_event"],
            &state["first_funding_outpoint"],
        )
    };
    if frozen.compute_txid() != local_txid
        || local_vouts.len() != 1
        || state["funding_confirmation"]["agreement_id"] != terms.agreement_id()
        || peer_record["agreement_id"] != terms.agreement_id()
        || peer_notice["payload"]["agreement_id"] != terms.agreement_id()
    {
        return Err(WatchError::State);
    }
    let local_vout = u32::try_from(local_vouts[0]).map_err(|_| WatchError::State)?;
    let peer_txid = Txid::from_str(
        peer_state_outpoint["txid"]
            .as_str()
            .ok_or(WatchError::State)?,
    )
    .map_err(|_| WatchError::State)?;
    let peer_vout = u32::try_from(
        purity_wire::uint(&peer_state_outpoint["vout"]).map_err(|_| WatchError::State)?,
    )
    .map_err(|_| WatchError::State)?;
    if peer_notice["payload"]["txid"] != peer_txid.to_string()
        || purity_wire::uint(&peer_notice["payload"]["vout"]).map_err(|_| WatchError::State)?
            != u64::from(peer_vout)
    {
        return Err(WatchError::State);
    }
    let local_outpoint = OutPoint::new(local_txid, local_vout);
    let peer_outpoint = OutPoint::new(peer_txid, peer_vout);
    let (first_outpoint, second_outpoint) = if local_first {
        (local_outpoint, peer_outpoint)
    } else {
        (peer_outpoint, local_outpoint)
    };
    let local_witness = frozen.compute_wtxid();
    let (first_path, first_output) = watch_confirmed_funding(
        first_backend,
        terms.first(),
        first_outpoint,
        local_first.then_some(local_witness),
    )?;
    let first_inclusion = first_output.inclusion();
    terms
        .check_first_funding_confirmations(
            terms.first_min_confirmations(),
            first_inclusion.confirmations,
        )
        .map_err(|_| WatchError::Risk)?;
    terms
        .check_first_funding_chainwork(
            first_path
                .accumulated_work_from(first_inclusion.height)
                .ok_or(WatchError::State)?,
        )
        .map_err(|_| WatchError::Risk)?;
    let (second_path, second_output) = watch_confirmed_funding(
        second_backend,
        terms.second(),
        second_outpoint,
        (!local_first).then_some(local_witness),
    )?;
    let second_inclusion = second_output.inclusion();
    let second_risk = terms.terms()["risk"]["chains"]
        .as_array()
        .and_then(|chains| {
            chains
                .iter()
                .find(|risk| risk["chain_profile"] == terms.second().chain_profile)
        })
        .ok_or(WatchError::State)?;
    let min_confirmations =
        purity_wire::uint(&second_risk["min_confirmations"]).map_err(|_| WatchError::State)?;
    let min_work =
        purity_wire::uint(&second_risk["min_chainwork_delta"]).map_err(|_| WatchError::State)?;
    let mut min_work_bytes = [0u8; 32];
    min_work_bytes[24..].copy_from_slice(&min_work.to_be_bytes());
    if second_inclusion.confirmations < min_confirmations
        || second_path
            .accumulated_work_from(second_inclusion.height)
            .is_none_or(|work| work < Work::from_be_bytes(min_work_bytes))
    {
        return Err(WatchError::Risk);
    }
    let tips = empty_watch_mempool_tips(agreement, [first_backend, second_backend])?;
    if !same_tip(first_path.tip_observation(), &tips[0])
        || !same_tip(second_path.tip_observation(), &tips[1])
    {
        return Err(WatchError::Stale);
    }
    check_review_watch_cursors(state, &tips)?;
    let [first_tip, second_tip] = tips;
    let hits = state["watch_hits"].as_array().ok_or(WatchError::State)?;
    if !hits.iter().any(|hit| {
        hit["leg"] == "first"
            && hit["outpoint"] == first_outpoint.to_string()
            && hit["block_hash"] == first_inclusion.block_hash.to_string()
    }) || !hits.iter().any(|hit| {
        hit["leg"] == "second"
            && hit["outpoint"] == second_outpoint.to_string()
            && hit["block_hash"] == second_inclusion.block_hash.to_string()
    }) {
        return Err(WatchError::Stale);
    }
    Ok(BothFundedRiskReviewEvidence {
        trade_id: terms.trade_id().to_owned(),
        journal_revision: revision,
        first_tip,
        second_tip,
        first_outpoint,
        first_block: first_inclusion.block_hash,
        first_height: first_inclusion.height,
        first_confirmations: first_inclusion.confirmations,
        second_outpoint,
        second_block: second_inclusion.block_hash,
        second_height: second_inclusion.height,
        second_confirmations: second_inclusion.confirmations,
    })
}

/// Reconciles an Initiator's sole confirmed, unspent first-leg HTLC after a
/// pause. It never approves an existing peer funding, cancel, CPFP or secret.
pub fn review_first_funded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&FirstFundedRiskReviewEvidence) -> bool,
{
    review_single_first_funded_regtest_watch(
        journal,
        agreement,
        first_backend,
        second_backend,
        utc_reserve_seconds,
        true,
        authorize,
    )
}

/// Rechecks a Participant's sole peer first-leg HTLC before any own funding.
/// This clears only a watch pause, never authorizes second-leg funding.
pub fn review_participant_first_funded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&FirstFundedRiskReviewEvidence) -> bool,
{
    review_single_first_funded_regtest_watch(
        journal,
        agreement,
        first_backend,
        second_backend,
        utc_reserve_seconds,
        false,
        authorize,
    )
}

fn review_single_first_funded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    local_first: bool,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&FirstFundedRiskReviewEvidence) -> bool,
{
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (_, before) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    let eligible = if local_first {
        first_funded_review_eligible
    } else {
        participant_first_funded_review_eligible
    };
    if !eligible(&before) || (!local_first && utc_reserve_seconds == 0) {
        return Err(WatchError::State);
    }
    let (
        RegtestRecoverySource::Electrum(first_backend),
        RegtestRecoverySource::Electrum(second_backend),
    ) = (first_backend.into(), second_backend.into());
    let cycle = poll_both_regtest_watches(journal, agreement, first_backend, second_backend, 128)?;
    if !cycle.first.caught_up || !cycle.second.caught_up {
        return Err(WatchError::Stale);
    }
    let (revision, state) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if revision != cycle.second.revision || !eligible(&state) {
        return Err(WatchError::State);
    }
    let evidence = observe_first_funded_review(
        journal,
        agreement,
        &state,
        revision,
        [first_backend, second_backend],
        local_first,
    )?;
    let now_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    if !evidence.first_tip.is_fresh(now_utc, 30)
        || !evidence.second_tip.is_fresh(now_utc, 30)
        || now_utc
            .checked_add(utc_reserve_seconds)
            .is_none_or(|limit| limit >= terms.second_funding_utc())
    {
        return Err(WatchError::Risk);
    }
    terms
        .check_funding_utc_headroom(now_utc, utc_reserve_seconds)
        .map_err(|_| WatchError::Risk)?;
    terms
        .check_funding_mtp_headroom(evidence.first_tip.mtp, evidence.second_tip.mtp)
        .map_err(|_| WatchError::Risk)?;
    if !authorize(&evidence) {
        return Ok(false);
    }
    let after = observe_first_funded_review(
        journal,
        agreement,
        &state,
        revision,
        [first_backend, second_backend],
        local_first,
    )?;
    if !same_tip(&after.first_tip, &evidence.first_tip)
        || !same_tip(&after.second_tip, &evidence.second_tip)
        || after.funding_block != evidence.funding_block
        || after.funding_outpoint != evidence.funding_outpoint
    {
        return Err(WatchError::Stale);
    }
    let final_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    if !after.first_tip.is_fresh(final_utc, 30)
        || !after.second_tip.is_fresh(final_utc, 30)
        || final_utc
            .checked_add(utc_reserve_seconds)
            .is_none_or(|limit| limit >= terms.second_funding_utc())
    {
        return Err(WatchError::Risk);
    }
    terms
        .check_funding_utc_headroom(final_utc, utc_reserve_seconds)
        .map_err(|_| WatchError::Risk)?;
    let review = json!({
        "kind":if local_first {"first-funded-watch-v1"} else {"participant-first-funded-watch-v1"},
        "agreement_id":terms.agreement_id(),
        "reviewed_at_utc":final_utc.to_string(),
        "utc_reserve_seconds":utc_reserve_seconds.to_string(),
        "first":review_tip(&evidence.first_tip),
        "second":review_tip(&evidence.second_tip),
        "funding":{"txid":evidence.funding_outpoint.txid.to_string(),"vout":evidence.funding_outpoint.vout.to_string(),"block_hash":evidence.funding_block.to_string(),"height":evidence.funding_height.to_string(),"confirmations":evidence.funding_confirmations.to_string()},
    });
    if !local_first {
        let mut review = review;
        review["peer_funding"] = review["funding"].take();
        review
            .as_object_mut()
            .ok_or(WatchError::State)?
            .remove("funding");
        journal.clear_participant_first_funded_watch_fault(trade_id, revision, &review)?;
    } else {
        journal.clear_first_funded_watch_fault(trade_id, revision, &review)?;
    }
    Ok(true)
}

/// Rechecks both exact, confirmed and unspent funding outputs after a pause.
/// Clearing the watch pause does not authorize secret exposure or settlement.
pub fn review_both_funded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&BothFundedRiskReviewEvidence) -> bool,
{
    review_both_funded_regtest_watch_for_role(
        journal,
        agreement,
        first_backend,
        second_backend,
        utc_reserve_seconds,
        true,
        authorize,
    )
}

/// Participant-side review of the signed first-leg peer funding and its own
/// frozen second leg. Secret observation may continue but no redeem history is allowed.
pub fn review_participant_both_funded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&BothFundedRiskReviewEvidence) -> bool,
{
    review_both_funded_regtest_watch_for_role(
        journal,
        agreement,
        first_backend,
        second_backend,
        utc_reserve_seconds,
        false,
        authorize,
    )
}

fn review_both_funded_regtest_watch_for_role<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    utc_reserve_seconds: u64,
    local_first: bool,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&BothFundedRiskReviewEvidence) -> bool,
{
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (_, before) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    let eligible = if local_first {
        both_funded_review_eligible
    } else {
        participant_both_funded_review_eligible
    };
    if !eligible(&before) {
        return Err(WatchError::State);
    }
    let (
        RegtestRecoverySource::Electrum(first_backend),
        RegtestRecoverySource::Electrum(second_backend),
    ) = (first_backend.into(), second_backend.into());
    let cycle = poll_both_regtest_watches(journal, agreement, first_backend, second_backend, 128)?;
    if !cycle.first.caught_up || !cycle.second.caught_up {
        return Err(WatchError::Stale);
    }
    let (revision, state) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if revision != cycle.second.revision || !eligible(&state) {
        return Err(WatchError::State);
    }
    let evidence = observe_both_funded_review(
        agreement,
        &state,
        revision,
        first_backend,
        second_backend,
        local_first,
    )?;
    let now_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    if utc_reserve_seconds == 0
        || !evidence.first_tip.is_fresh(now_utc, 30)
        || !evidence.second_tip.is_fresh(now_utc, 30)
        || now_utc
            .checked_add(utc_reserve_seconds)
            .is_none_or(|limit| limit >= terms.latest_reveal_utc())
    {
        return Err(WatchError::Risk);
    }
    terms
        .check_funding_utc_headroom(now_utc, utc_reserve_seconds)
        .map_err(|_| WatchError::Risk)?;
    terms
        .check_funding_mtp_headroom(evidence.first_tip.mtp, evidence.second_tip.mtp)
        .map_err(|_| WatchError::Risk)?;
    if !authorize(&evidence) {
        return Ok(false);
    }
    let after = observe_both_funded_review(
        agreement,
        &state,
        revision,
        first_backend,
        second_backend,
        local_first,
    )?;
    if !same_tip(&after.first_tip, &evidence.first_tip)
        || !same_tip(&after.second_tip, &evidence.second_tip)
        || after.first_outpoint != evidence.first_outpoint
        || after.first_block != evidence.first_block
        || after.second_outpoint != evidence.second_outpoint
        || after.second_block != evidence.second_block
    {
        return Err(WatchError::Stale);
    }
    let final_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    if !after.first_tip.is_fresh(final_utc, 30)
        || !after.second_tip.is_fresh(final_utc, 30)
        || final_utc
            .checked_add(utc_reserve_seconds)
            .is_none_or(|limit| limit >= terms.latest_reveal_utc())
    {
        return Err(WatchError::Risk);
    }
    terms
        .check_funding_utc_headroom(final_utc, utc_reserve_seconds)
        .map_err(|_| WatchError::Risk)?;
    terms
        .check_funding_mtp_headroom(after.first_tip.mtp, after.second_tip.mtp)
        .map_err(|_| WatchError::Risk)?;
    let first_funding = json!({"txid":evidence.first_outpoint.txid.to_string(),"vout":evidence.first_outpoint.vout.to_string(),"block_hash":evidence.first_block.to_string(),"height":evidence.first_height.to_string(),"confirmations":evidence.first_confirmations.to_string()});
    let second_funding = json!({"txid":evidence.second_outpoint.txid.to_string(),"vout":evidence.second_outpoint.vout.to_string(),"block_hash":evidence.second_block.to_string(),"height":evidence.second_height.to_string(),"confirmations":evidence.second_confirmations.to_string()});
    let review = json!({
        "kind":if local_first {"both-funded-watch-v1"} else {"participant-both-funded-watch-v1"},
        "agreement_id":terms.agreement_id(),
        "reviewed_at_utc":final_utc.to_string(),
        "utc_reserve_seconds":utc_reserve_seconds.to_string(),
        "first":review_tip(&evidence.first_tip),
        "second":review_tip(&evidence.second_tip),
        "funding":if local_first {&first_funding} else {&second_funding},
        "peer_funding":if local_first {&second_funding} else {&first_funding},
    });
    if local_first {
        journal.clear_both_funded_watch_fault(trade_id, revision, &review)?;
    } else {
        journal.clear_participant_both_funded_watch_fault(trade_id, revision, &review)?;
    }
    Ok(true)
}

/// An explicit application approval may clear only an unfunded READY/watch
/// pause after both confirmed and mempool scans have been independently checked.
pub fn review_unfunded_regtest_watch<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    authorize: F,
) -> Result<bool, WatchError>
where
    F: FnOnce(&UnfundedRiskReviewEvidence) -> bool,
{
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (_, before) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if before["watch_reorg_pending"]["first"] != true
        && before["watch_reorg_pending"]["second"] != true
    {
        return Ok(false);
    }
    if !unfunded_review_eligible(&before) {
        return Err(WatchError::State);
    }
    let (
        RegtestRecoverySource::Electrum(first_backend),
        RegtestRecoverySource::Electrum(second_backend),
    ) = (first_backend.into(), second_backend.into());
    let cycle = poll_both_regtest_watches(journal, agreement, first_backend, second_backend, 128)?;
    if !cycle.first.caught_up || !cycle.second.caught_up {
        return Err(WatchError::Stale);
    }
    let (revision, state) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if revision != cycle.second.revision || !unfunded_review_eligible(&state) {
        return Err(WatchError::State);
    }
    let backends = [first_backend, second_backend];
    let tips = empty_watch_mempool_tips(agreement, backends)?;
    check_review_watch_cursors(&state, &tips)?;
    let now_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    let [first_tip, second_tip] = tips;
    if !first_tip.is_fresh(now_utc, 30) || !second_tip.is_fresh(now_utc, 30) {
        return Err(WatchError::Stale);
    }
    let evidence = UnfundedRiskReviewEvidence {
        trade_id: trade_id.to_owned(),
        journal_revision: revision,
        first_tip,
        second_tip,
    };
    if !authorize(&evidence) {
        return Ok(false);
    }
    let [first_after, second_after] = empty_watch_mempool_tips(agreement, backends)?;
    let final_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| WatchError::State)?
        .as_secs();
    if !same_tip(&first_after, &evidence.first_tip)
        || !same_tip(&second_after, &evidence.second_tip)
        || !evidence.first_tip.is_fresh(final_utc, 30)
        || !evidence.second_tip.is_fresh(final_utc, 30)
    {
        return Err(WatchError::Stale);
    }
    let review = json!({
        "kind":"unfunded-watch-v1",
        "reviewed_at_utc":now_utc.to_string(),
        "first":review_tip(&evidence.first_tip),
        "second":review_tip(&evidence.second_tip),
    });
    journal.clear_unfunded_watch_fault(trade_id, revision, &review)?;
    Ok(true)
}

pub(crate) fn mark_watch_fault(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    leg: WatchLeg,
) -> Result<(), WatchError> {
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(WatchError::State)?;
    if state["watch_reorg_pending"][leg.key()] == true {
        return Ok(());
    }
    if !state["watch_reorg_pending"].is_object() {
        state["watch_reorg_pending"] = json!({});
    }
    state["watch_reorg_pending"][leg.key()] = true.into();
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(())
}

/// One two-chain watch cycle. A failed chain observation durably blocks new
/// funding and secret-release gates until explicit risk/reorg reconciliation.
/// A transient first-chain failure does not skip the second-chain scan.
pub fn poll_both_regtest_watches<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    max_blocks: u64,
) -> Result<WatchCycle, WatchError> {
    let trade_id = agreement.validated().trade_id();
    let revision = journal.load(trade_id)?.ok_or(WatchError::State)?.0;
    let first = match poll_confirmed_regtest_watch(
        journal,
        revision,
        agreement,
        WatchLeg::First,
        first_backend,
        max_blocks,
    ) {
        Ok(result) => result,
        Err(error) => {
            mark_watch_fault(journal, agreement, WatchLeg::First)?;
            if matches!(&error, WatchError::Backend | WatchError::Stale) {
                let revision = journal.load(trade_id)?.ok_or(WatchError::State)?.0;
                if let Err(other) = poll_confirmed_regtest_watch(
                    journal,
                    revision,
                    agreement,
                    WatchLeg::Second,
                    second_backend,
                    max_blocks,
                ) {
                    mark_watch_fault(journal, agreement, WatchLeg::Second)?;
                    if !matches!(other, WatchError::Backend | WatchError::Stale) {
                        return Err(other);
                    }
                }
            }
            return Err(error);
        }
    };
    let second = match poll_confirmed_regtest_watch(
        journal,
        first.revision,
        agreement,
        WatchLeg::Second,
        second_backend,
        max_blocks,
    ) {
        Ok(result) => result,
        Err(error) => {
            mark_watch_fault(journal, agreement, WatchLeg::Second)?;
            return Err(error);
        }
    };
    Ok(WatchCycle { first, second })
}

/// Reopens observation for every durable READY trade under the current writer.
/// This is one bounded pass; callers must reschedule it and handle each outcome.
pub fn poll_durable_regtest_watches<'a>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [impl Copy + Into<RegtestRecoverySource<'a>>; 2],
    max_blocks: u64,
) -> Result<Vec<RecoveryWatchOutcome>, crate::Error> {
    if !(1..=128).contains(&max_blocks) {
        return Err(crate::Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(crate::Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryWatchStatus::NotReady
        } else if state["watch_installed"] != true {
            RecoveryWatchStatus::NeedsAgreement
        } else if let Some(agreement) =
            match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                Ok(agreement) => Some(agreement),
                Err(crate::Error::Storage) => return Err(crate::Error::Storage),
                Err(crate::Error::Conflict) => {
                    journal.current_writer()?;
                    None
                }
            }
        {
            let first = agreement.validated().first().chain_profile.as_str();
            let second = agreement.validated().second().chain_profile.as_str();
            let select_backend = |profile| {
                if profile == assets.base_chain_profile {
                    Some(backends[0])
                } else if profile == assets.quote_chain_profile {
                    Some(backends[1])
                } else {
                    None
                }
            };
            match (select_backend(first), select_backend(second)) {
                (Some(first_backend), Some(second_backend)) => {
                    let result = poll_both_regtest_watches(
                        journal,
                        &agreement,
                        first_backend,
                        second_backend,
                        max_blocks,
                    );
                    match result {
                        Err(WatchError::Journal(error)) => return Err(error),
                        other => RecoveryWatchStatus::Watch(other),
                    }
                }
                _ => RecoveryWatchStatus::NeedsAgreement,
            }
        } else {
            RecoveryWatchStatus::NeedsAgreement
        };
        if matches!(status, RecoveryWatchStatus::NeedsAgreement) {
            journal.pause_both_watch_legs(&trade_id)?;
        }
        outcomes.push(RecoveryWatchOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Keeps the durable-trade observation pass running until the caller stops it.
/// Per-trade chain faults remain in the callback instead of stopping the loop.
pub fn run_durable_regtest_watch_loop<'a, F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [impl Copy + Into<RegtestRecoverySource<'a>>; 2],
    max_blocks: u64,
    interval: Duration,
    mut on_pass: F,
) -> Result<(), crate::Error>
where
    F: FnMut(&[RecoveryWatchOutcome]) -> bool,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(crate::Error::Conflict);
    }
    loop {
        let outcomes = poll_durable_regtest_watches(journal, assets, backends, max_blocks)?;
        if on_pass(&outcomes) {
            return Ok(());
        }
        std::thread::sleep(interval);
    }
}

/// Continuously schedules both confirmed-script watches. Backend failures are
/// retried with a sticky risk stop; storage or invalid state errors are fatal.
pub fn run_regtest_watch_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    first_backend: impl Into<RegtestRecoverySource<'a>>,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
    max_blocks: u64,
    interval: Duration,
    mut on_cycle: F,
) -> Result<(), WatchError>
where
    F: FnMut(&Result<WatchCycle, WatchError>) -> bool,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(WatchError::State);
    }
    let (first_backend, second_backend) = (first_backend.into(), second_backend.into());
    loop {
        let result = poll_both_regtest_watches(
            journal,
            agreement,
            first_backend,
            second_backend,
            max_blocks,
        );
        let stop = on_cycle(&result);
        match result {
            Ok(_) if stop => return Ok(()),
            Err(error) if stop || !matches!(error, WatchError::Backend | WatchError::Stale) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn watch_hits_past_the_cap_are_kept_only_for_the_expected_funding() {
        let own = "11".repeat(32);
        let peer_first = "22".repeat(32);
        let peer_second = "33".repeat(32);
        let state = |role: &str| {
            json!({"ready_event":{"payload":{"sender_role":role}},
                "frozen_funding":{"txid":own},
                "first_funding_outpoint":{"txid":peer_first,"vout":"0"},
                "peer_second_funding_outpoint":{"txid":peer_second,"vout":"1"}})
        };
        for (role, key, txid) in [
            ("Initiator", "first", &own),
            ("Initiator", "second", &peer_second),
            ("Participant", "first", &peer_first),
            ("Participant", "second", &own),
        ] {
            let expected = expected_watch_funding_txid(&state(role), key);
            assert_eq!(expected.as_deref(), Some(txid.as_str()), "{role} {key}");
            let hit = OutPoint::new(txid.parse().unwrap(), 7);
            assert!(expected_funding_hit(&expected, hit));
            let dust = OutPoint::new("44".repeat(32).parse().unwrap(), 0);
            assert!(!expected_funding_hit(&expected, dust));
        }
        assert!(!expected_funding_hit(
            &expected_watch_funding_txid(&json!({}), "first"),
            OutPoint::new(own.parse().unwrap(), 0)
        ));
    }

    use super::{
        both_funded_review_eligible, expected_funding_hit, expected_watch_funding_txid,
        first_funded_review_eligible, participant_both_funded_review_eligible, plan_next_scan,
        unfunded_review_eligible, WatchCursor,
    };
    use bitcoin::{
        block::Header, blockdata::constants::genesis_block, pow::Work, Network, OutPoint,
    };
    use purity_chain_backends::{ObservationSource, RegtestHeaderPath, TipObservation};
    use serde_json::json;

    #[test]
    fn unfunded_risk_review_rejects_any_money_or_secret_history() {
        let mut state =
            json!({"ready_sent":true,"watch_installed":true,"watch_reorg_pending":{"first":true}});
        assert!(unfunded_review_eligible(&state));
        for (field, value) in [
            ("watch_hits", json!([{"leg":"first"}])),
            ("frozen_funding", json!({"txid":"test"})),
            ("funding_released", json!(true)),
            ("funding_cancel_requested", json!(true)),
            ("funding_confirmation", json!({"txid":"test"})),
            ("peer_second_funding_confirmation", json!({"txid":"test"})),
            ("first_funding_notice_event", json!({"event_id":"test"})),
            ("first_funding_outpoint", json!("test:0")),
            ("funding_cancel_record", json!({"txid":"test"})),
            ("funding_cancel_confirmed_blocks", json!({"txid":"test"})),
            ("funding_cancel_original_confirmed", json!({"txid":"test"})),
            ("secret_exposure_possible", json!(true)),
            ("secret_hex", json!("test")),
            ("secret_scan_cursor", json!({"height":"1"})),
            ("observed_secret", json!({"secret":"test"})),
            ("queued_first_redeem", json!({"txid":"test"})),
            ("queued_second_redeem", json!({"txid":"test"})),
            ("first_redeem_confirmation", json!({"txid":"test"})),
            ("first_redeem_confirmed_blocks", json!({"txid":"test"})),
            ("second_redeem_confirmation", json!({"txid":"test"})),
            ("second_redeem_orphaned", json!({"txid":"test"})),
            ("recovery_pending_actions", json!([{"id":"test"}])),
            ("refund_attempts", json!([{"txid":"test"}])),
            ("funding_cpfp_attempts", json!([{"txid":"test"}])),
            (
                "htlc_spend_history",
                json!({"first":[{"block_hash":"test"}]}),
            ),
            ("settlement_observation_fault", json!({"first":true})),
        ] {
            state[field] = value;
            assert!(!unfunded_review_eligible(&state), "{field}");
            state.as_object_mut().unwrap().remove(field);
        }
    }

    #[test]
    fn participant_peer_first_review_requires_confirmed_notice_and_no_own_funds_or_secret() {
        let txid = "11".repeat(32);
        let mut state = json!({
            "ready_sent":true,"watch_installed":true,
            "ready_event":{"payload":{"sender_role":"Participant"}},
            "peer_ready_event":{"payload":{"sender_role":"Initiator"}},
            "watch_reorg_pending":{"first":true},
            "watch_plan":{"agreement_id":"agreement"},
            "first_funding_notice_event":{},"first_funding_notice_event_id":"notice",
            "first_funding_outpoint":{"txid":txid,"vout":"0"},
            "peer_first_funding_confirmation":{"agreement_id":"agreement","txid":txid,"vout":"0"},
            "watch_hits":[{"leg":"first","outpoint":format!("{txid}:0")}]
        });
        assert!(super::participant_first_funded_review_eligible(&state));
        for (field, value) in [
            ("frozen_funding", json!({"txid":txid})),
            ("funding_released", json!(true)),
            ("funding_confirmation", json!({"txid":txid})),
            ("funding_input_locators", json!({})),
            ("funding_cancel_requested", json!(true)),
            ("funding_cancel", json!({"txid":txid})),
            ("funding_cpfp_attempts", json!([{}])),
            ("refund_attempts", json!([{}])),
            ("local_abort_event", json!({})),
            ("peer_abort_event", json!({})),
            ("secret_exposure_possible", json!(true)),
            ("observed_secret", json!({})),
            ("secret_scan_cursor", json!({})),
            ("queued_first_redeem", json!({})),
            ("queued_second_redeem", json!({})),
            ("htlc_spend_history", json!({"first":[]})),
            ("settlement_observation_fault", json!({"first":true})),
            ("recovery_only", json!(true)),
        ] {
            state[field] = value;
            assert!(
                !super::participant_first_funded_review_eligible(&state),
                "{field}"
            );
            state.as_object_mut().unwrap().remove(field);
        }
        let valid = state.clone();
        for field in [
            "first_funding_notice_event",
            "first_funding_notice_event_id",
            "first_funding_outpoint",
            "peer_first_funding_confirmation",
        ] {
            let mut missing = valid.clone();
            missing.as_object_mut().unwrap().remove(field);
            assert!(
                !super::participant_first_funded_review_eligible(&missing),
                "{field}"
            );
        }
        state["peer_first_funding_confirmation"]["vout"] = "1".into();
        assert!(!super::participant_first_funded_review_eligible(&state));
        state = valid.clone();
        state["ready_event"]["payload"]["sender_role"] = "Initiator".into();
        assert!(!super::participant_first_funded_review_eligible(&state));
        state = valid.clone();
        state["watch_hits"][0]["leg"] = "second".into();
        assert!(!super::participant_first_funded_review_eligible(&state));
        state = valid;
        state["watch_hits"][0]["outpoint"] = format!("{txid}:1").into();
        assert!(!super::participant_first_funded_review_eligible(&state));
    }

    #[test]
    fn first_funded_review_rejects_peer_funding_and_recovery_histories() {
        let txid = "11".repeat(32);
        let mut state = json!({
            "ready_sent":true,
            "watch_installed":true,
            "ready_event":{"payload":{"sender_role":"Initiator"}},
            "peer_ready_event":{},
            "watch_reorg_pending":{"first":true},
            "funding_released":true,
            "frozen_funding":{"txid":txid},
            "funding_confirmation":{"txid":txid},
            "watch_hits":[{"leg":"first","outpoint":format!("{txid}:0")}],
        });
        assert!(first_funded_review_eligible(&state));
        for (field, value) in [
            ("funding_cancel_requested", json!(true)),
            ("peer_second_funding_notice", json!({"event_id":"test"})),
            ("peer_second_funding_notice_id", json!("test")),
            ("peer_second_funding_confirmation", json!({"txid":"test"})),
            (
                "peer_second_funding_outpoint",
                json!({"txid":"test","vout":"0"}),
            ),
            ("funding_cpfp_attempts", json!([{"txid":"other"}])),
            ("funding_cancel", json!({"txid":"other"})),
            ("refund_attempts", json!([{"txid":"other"}])),
            ("secret_exposure_possible", json!(true)),
            ("observed_secret", json!({"secret":"test"})),
            ("queued_first_redeem", json!({"txid":"other"})),
            (
                "htlc_spend_history",
                json!({"first":[{"block_hash":"test"}]}),
            ),
            ("settlement_observation_fault", json!({"first":true})),
            ("recovery_only", json!(true)),
        ] {
            state[field] = value;
            assert!(!first_funded_review_eligible(&state), "{field}");
            state.as_object_mut().unwrap().remove(field);
        }
        state["watch_hits"][0]["leg"] = "second".into();
        assert!(!first_funded_review_eligible(&state));
        state["watch_hits"][0]["leg"] = "first".into();
        state["watch_hits"][0]["outpoint"] = format!("{}:0", "22".repeat(32)).into();
        assert!(!first_funded_review_eligible(&state));
        state.as_object_mut().unwrap().remove("watch_hits");
        assert!(first_funded_review_eligible(&state));
    }

    #[test]
    fn both_funded_review_requires_two_confirmed_legs_and_no_spend_history() {
        let mut state = json!({
            "ready_sent":true,
            "watch_installed":true,
            "ready_event":{"payload":{"sender_role":"Initiator"}},
            "peer_ready_event":{},
            "watch_reorg_pending":{"second":true},
            "funding_released":true,
            "frozen_funding":{"txid":"11".repeat(32)},
            "funding_confirmation":{"txid":"11".repeat(32)},
            "peer_second_funding_notice":{"payload":{"txid":"22".repeat(32),"vout":"0"}},
            "peer_second_funding_outpoint":{"txid":"22".repeat(32),"vout":"0"},
            "peer_second_funding_confirmation":{"txid":"22".repeat(32),"vout":"0"},
            "watch_hits":[
                {"leg":"first","outpoint":format!("{}:0", "11".repeat(32))},
                {"leg":"second","outpoint":format!("{}:0", "22".repeat(32))},
            ],
        });
        assert!(both_funded_review_eligible(&state));
        for (field, value) in [
            ("funding_confirmation", json!(null)),
            ("peer_second_funding_confirmation", json!(null)),
            ("peer_second_funding_notice", json!(null)),
            ("funding_cancel_requested", json!(true)),
            ("funding_cpfp_attempts", json!([{"txid":"test"}])),
            ("refund_attempts", json!([{"txid":"test"}])),
            ("secret_exposure_possible", json!(true)),
            ("observed_secret", json!({"secret":"test"})),
            ("queued_first_redeem", json!({"txid":"test"})),
            (
                "htlc_spend_history",
                json!({"first":[{"block_hash":"test"}]}),
            ),
            ("settlement_observation_fault", json!({"first":true})),
            ("queued_second_redeem", json!({"txid":"test"})),
            ("recovery_only", json!(true)),
        ] {
            let previous = state[field].clone();
            state[field] = value;
            assert!(!both_funded_review_eligible(&state), "{field}");
            state[field] = previous;
        }
        state["watch_hits"][1]["outpoint"] = format!("{}:1", "22".repeat(32)).into();
        assert!(!both_funded_review_eligible(&state));
    }

    #[test]
    fn participant_both_funded_review_requires_confirmed_peer_and_own_outputs() {
        let mut state = json!({
            "ready_sent":true,
            "watch_installed":true,
            "ready_event":{"payload":{"sender_role":"Participant"}},
            "peer_ready_event":{},
            "watch_reorg_pending":{"first":true},
            "funding_released":true,
            "frozen_funding":{"txid":"22".repeat(32)},
            "funding_confirmation":{"txid":"22".repeat(32)},
            "first_funding_notice_event":{"payload":{"txid":"11".repeat(32),"vout":"0"}},
            "first_funding_outpoint":{"txid":"11".repeat(32),"vout":"0"},
            "peer_first_funding_confirmation":{"txid":"11".repeat(32),"vout":"0"},
            "watch_hits":[
                {"leg":"first","outpoint":format!("{}:0", "11".repeat(32))},
                {"leg":"second","outpoint":format!("{}:0", "22".repeat(32))},
            ],
        });
        assert!(participant_both_funded_review_eligible(&state));
        for (field, value) in [
            ("funding_confirmation", json!(null)),
            ("peer_first_funding_confirmation", json!(null)),
            ("first_funding_notice_event", json!(null)),
            ("funding_cancel_requested", json!(true)),
            ("funding_cpfp_attempts", json!([{"txid":"test"}])),
            ("refund_attempts", json!([{"txid":"test"}])),
            ("observed_secret", json!({"secret":"test"})),
            ("queued_first_redeem", json!({"txid":"test"})),
            (
                "htlc_spend_history",
                json!({"first":[{"block_hash":"test"}]}),
            ),
            ("settlement_observation_fault", json!({"first":true})),
            ("queued_second_redeem", json!({"txid":"test"})),
            ("recovery_only", json!(true)),
        ] {
            let previous = state[field].clone();
            state[field] = value;
            assert!(!participant_both_funded_review_eligible(&state), "{field}");
            state[field] = previous;
        }
        state["secret_scan_cursor"] = json!({"next_height":"102"});
        assert!(participant_both_funded_review_eligible(&state));
        state["watch_hits"][0]["outpoint"] = format!("{}:1", "11".repeat(32)).into();
        assert!(!participant_both_funded_review_eligible(&state));
    }

    fn next_header(previous: &Header, marker: u32) -> Header {
        Header {
            prev_blockhash: previous.block_hash(),
            time: previous.time + 600,
            nonce: marker,
            ..*previous
        }
    }

    fn path(headers: &[Header]) -> RegtestHeaderPath {
        let tip_header = headers.last().unwrap();
        let work = headers
            .iter()
            .fold(Work::from_be_bytes([0; 32]), |sum, header| {
                sum + header.work()
            });
        let mut times = headers
            .iter()
            .rev()
            .take(11)
            .map(|header| header.time)
            .collect::<Vec<_>>();
        times.sort_unstable();
        let tip = TipObservation {
            profile: "btc-regtest".into(),
            tip_hash: tip_header.block_hash().to_string(),
            height: (headers.len() - 1) as u64,
            mtp: times[times.len() / 2].into(),
            block_time: tip_header.time.into(),
            chainwork: hex::encode(work.to_be_bytes()),
            observed_at_utc: (tip_header.time + 1).into(),
            source: ObservationSource::Electrum,
        };
        purity_chain_backends::test_fixtures::path(tip, headers.iter().copied())
    }

    #[test]
    fn cursor_resumes_extension_and_rewinds_reorg_to_birthday() {
        let mut old = vec![genesis_block(Network::Regtest).header];
        for marker in 1..=5 {
            old.push(next_header(old.last().unwrap(), marker));
        }
        let old_path = path(&old);
        let cursor = WatchCursor {
            next_height: 6,
            tip_height: 5,
            tip_hash: old[5].block_hash(),
        };
        let birthday = old[1].block_hash();
        assert_eq!(
            plan_next_scan(Some(&cursor), &old_path, 1, birthday).unwrap(),
            (6, false)
        );
        let mut extension = old.clone();
        extension.push(next_header(extension.last().unwrap(), 6));
        assert_eq!(
            plan_next_scan(Some(&cursor), &path(&extension), 1, birthday).unwrap(),
            (6, false)
        );
        let mut fork = old[..4].to_vec();
        for marker in 60..=62 {
            fork.push(next_header(fork.last().unwrap(), marker));
        }
        assert_eq!(
            plan_next_scan(Some(&cursor), &path(&fork), 1, birthday).unwrap(),
            (1, true)
        );
        assert!(plan_next_scan(Some(&cursor), &path(&fork), 1, fork[4].block_hash()).is_err());
    }
}
