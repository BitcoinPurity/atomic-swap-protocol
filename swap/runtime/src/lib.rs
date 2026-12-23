use bitcoin::{
    consensus::deserialize,
    hashes::{
        hmac::{Hmac, HmacEngine},
        sha256, Hash, HashEngine,
    },
    secp256k1::{Message, Secp256k1},
    sighash::{EcdsaSighashType, SighashCache},
    Amount, BlockHash, OutPoint, PublicKey, ScriptBuf, Sequence, Transaction, TxOut, Txid,
};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305, XNonce,
};
use purity_swap::{
    evaluate_reveal, validate_signed_agreement, ApprovedAssetLimits, RevealEvidence,
    SignedAgreement,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::Path,
    str::FromStr,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use thiserror::Error;
use zeroize::Zeroizing;
mod maker;
mod maker_cancel;
pub use maker::{
    accept_order, dispatch_pending_accept, dispatch_pending_accepts,
    poll_durable_unreleased_maker_inventories, protect_durable_maker_inventories,
    resolve_unreleased_maker_inventory, stage_pre_ready_maker_abort, MakerAbortInventoryRequest,
    MakerError,
};
pub use maker_cancel::{
    poll_durable_regtest_cancelled_maker_inventories, resolve_cancelled_regtest_maker_inventory,
    LocalMakerCancellationPolicy, RegtestMakerCancellationRequest,
};
mod negotiation_relay;
pub use negotiation_relay::{
    dispatch_private_accept, dispatch_private_accepts, dispatch_private_take,
    poll_private_accept_relay, poll_private_take_relay, resume_local_accept, NegotiationDispatch,
    NegotiationRelayRequest,
};
mod negotiation;
pub use negotiation::{
    claim_order_network_slot, local_take_storage_id, order_negotiation_inbox_id,
    prepare_local_accept, prepare_local_take, receive_private_accept, receive_private_take,
    LocalAcceptRequest, LocalTake, LocalTakeRequest, NegotiationError, NegotiationReception,
};
mod control;
mod local_receipt;
mod peer_public_receipt;
mod public_receipt;
mod public_receipt_transport;
mod receipt;
mod receipt_proposal;
pub use control::{
    abort_preparation_identity, prepare_local_abort, prepare_local_abort_ack, LocalAbortRequest,
};
pub use local_receipt::{dispatch_pending_receipt_proposal, prepare_local_receipt_proposal};
pub use peer_public_receipt::{record_peer_public_trade_receipt, review_public_trade_receipt_pair};
pub use public_receipt::prepare_public_trade_receipt;
pub use public_receipt_transport::{
    dispatch_pending_public_trade_receipt, dispatch_public_trade_receipt_via_relays,
    queue_public_trade_receipt, PublicReceiptRelayDispatch,
};
pub use receipt::{
    observe_regtest_receipt, verify_regtest_receipt, RegtestReceiptLegProof, RegtestReceiptRequest,
    VerifiedRegtestReceipt,
};
pub use receipt_proposal::record_peer_receipt_proposal;
mod checkpoint;
mod emergency_first_redeem;
pub use emergency_first_redeem::{
    dispatch_regtest_emergency_first_redeem, prepare_regtest_emergency_first_redeem,
    stage_regtest_emergency_first_redeem, EmergencyFirstRedeemDispatch, EmergencyFirstRedeemReview,
};
mod emergency_funding_cancel;
pub use emergency_funding_cancel::{
    dispatch_regtest_emergency_funding_cancel,
    dispatch_regtest_emergency_funding_cancel_with_replacement,
    prepare_regtest_emergency_funding_cancel,
    prepare_regtest_emergency_funding_cancel_with_replacement,
    stage_regtest_emergency_funding_cancel,
    stage_regtest_emergency_funding_cancel_with_replacement, EmergencyFundingCancelDispatch,
    EmergencyFundingCancelDispatchPolicy, EmergencyFundingCancelReview,
};
mod emergency_refund;
pub use emergency_refund::{
    dispatch_regtest_emergency_refund, dispatch_regtest_emergency_refund_with_replacement,
    prepare_regtest_emergency_refund, prepare_regtest_emergency_refund_with_replacement,
    stage_regtest_emergency_refund, stage_regtest_emergency_refund_with_replacement,
    EmergencyRefundDispatch, EmergencyRefundReview,
};
mod recovery_authorization;
pub use recovery_authorization::{
    authorize_regtest_recovery, prepare_regtest_recovery_authorization,
    RegtestRecoveryAuthorizationRequest, RegtestRecoveryAuthorizationReview,
    RegtestRecoveryKeyProof, RegtestRecoveryRole, RegtestRecoverySource,
};
mod funding_notice;
mod local_secret;
pub use local_secret::{
    bind_local_swap_secret, load_initiator_secret, local_swap_secret_handle,
    local_swap_secret_storage_id, prepare_local_swap_secret, LocalSecretHandle, LocalSecretRequest,
};
mod electrum_refund;
mod electrum_submission;
pub use electrum_refund::{
    dispatch_queued_regtest_refund_with_electrum, prepare_regtest_refund_with_electrum,
    prepare_regtest_refund_with_fee, reconcile_queued_regtest_refund, ElectrumRefundDispatchReview,
};
mod funding_preparation;
mod funding_queue;
pub use funding_preparation::{
    prepare_native_regtest_funding, prepare_regtest_funding_with_quote, quote_regtest_funding_fee,
    FundingFeeQuoteRequest, FundingPreparationRequest, FundingPreparationStatus,
    LocalFundingFeeQuotePolicy, LocalFundingPreparationPolicy,
};
pub use funding_queue::{
    dispatch_queued_regtest_funding_with_electrum, queue_regtest_frozen_funding,
    ElectrumFundingDispatchReview, FundingQueueStatus, LocalFundingQueuePolicy, OwnedFundingInput,
};
mod ready;
pub use ready::{
    prepare_local_ready, prepare_local_ready_with_backends, prepare_local_ready_with_electrum,
    ready_preparation_identity, ready_preparation_mailbox, LocalReadyIdentity, LocalReadyRequest,
};
mod inbox;
mod relay_inbox;
mod relay_outbox;
pub use checkpoint::{CheckpointStore, PendingCheckpoint, SqliteCheckpointStore};
pub use funding_notice::{dispatch_pending_local_funding_notice, prepare_local_funding_notice};
pub use inbox::{
    private_swap_mailbox, receive_private_swap_event, PrivateMailbox, PrivateSwapError,
    PrivateSwapReception,
};
pub use relay_inbox::{
    poll_private_relay_inbox, poll_public_receipt_relay_inbox, publish_private_relay_event,
    valid_private_relay_url, RelayInboxError, RelayInboxPoll,
};
pub use relay_outbox::{
    dispatch_private_relay_control, private_swap_sender, PrivateControlDispatch,
    PrivateControlKind, PrivateRelayDispatchError, PrivateSender,
};
mod watch;
mod watch_review;
pub use watch::{
    poll_both_regtest_watches, poll_confirmed_regtest_watch, poll_durable_regtest_watches,
    review_both_funded_regtest_watch, review_first_funded_regtest_watch,
    review_participant_both_funded_regtest_watch, review_participant_first_funded_regtest_watch,
    review_unfunded_regtest_watch, run_durable_regtest_watch_loop, run_regtest_watch_loop,
    BothFundedRiskReviewEvidence, FirstFundedRiskReviewEvidence, RecoveryWatchOutcome,
    RecoveryWatchStatus, UnfundedRiskReviewEvidence, WatchCycle, WatchError, WatchLeg, WatchPoll,
};
pub use watch_review::{
    load_watch_review_context, poll_durable_regtest_watch_reviews, LocalWatchReviewPolicy,
    LocalWatchReviewScope, RecoveryWatchReviewOutcome, RecoveryWatchReviewStatus,
    WatchReviewContext, WatchReviewEvidence,
};
mod funding;
mod recovery;
mod settlement;
pub use funding::dispatch_queued_regtest_second_redeem_with_electrum as dispatch_recovered_regtest_second_redeem;
pub use funding::{
    advance_recovered_regtest_cancel_with_quote, advance_recovered_regtest_cpfp_with_quote,
    advance_recovered_regtest_first_redeem_with_quote, advance_recovered_regtest_refund_with_quote,
    advance_recovered_regtest_second_redeem_with_quote, advance_regtest_cancel_refund_recovery,
    advance_regtest_cancel_refund_recovery_with_reprice, advance_regtest_funding_cancel_agent,
    advance_regtest_funding_cancel_agent_with_reprice, advance_regtest_funding_recovery,
    advance_regtest_participant_recovery, advance_regtest_refund_recovery,
    advance_regtest_refund_recovery_with_reprice, begin_regtest_funding_cancel_after_abort,
    begin_regtest_funding_cancel_after_cutoff, bind_first_regtest_funding,
    bind_second_regtest_funding, dispatch_queued_regtest_first_redeem_with_electrum,
    dispatch_queued_regtest_funding_cancel_with_electrum,
    dispatch_queued_regtest_funding_cpfp_with_electrum,
    dispatch_queued_regtest_second_redeem_with_electrum, load_peer_first_funding_outpoint,
    load_peer_second_funding_outpoint, load_regtest_funding_input_locators,
    load_regtest_observed_secret, load_regtest_second_redeem_preparation,
    mark_regtest_secret_exposure, mark_regtest_secret_exposure_with_backends,
    observe_and_record_regtest_secret_with_backend, observe_regtest_redeem_secret,
    observe_regtest_redeem_secret_with_backend, owned_frozen_regtest_htlc_outpoint,
    persist_regtest_second_redeem_preparation, poll_durable_regtest_secret_sources,
    poll_regtest_secret_scan_with_backend, prepare_regtest_first_redeem_replacement_with_fee,
    prepare_regtest_first_redeem_with_electrum, prepare_regtest_first_redeem_with_fee,
    queue_first_regtest_funding, queue_first_regtest_funding_with_backends,
    queue_observed_regtest_first_redeem, queue_observed_regtest_first_redeem_replacement,
    queue_observed_regtest_first_redeem_replacement_with, queue_observed_regtest_first_redeem_with,
    queue_observed_regtest_first_redeem_with_backend, queue_observed_regtest_refund,
    queue_observed_regtest_refund_with, queue_observed_regtest_refund_with_backend,
    queue_regtest_funding_cancel, queue_regtest_funding_cancel_with_signer,
    queue_regtest_funding_cpfp, queue_regtest_funding_cpfp_with_signer,
    queue_regtest_second_redeem, queue_second_regtest_funding,
    queue_second_regtest_funding_with_backends, quote_regtest_first_redeem_fee,
    quote_regtest_first_redeem_replacement_fee, quote_regtest_funding_cancel_fee,
    quote_regtest_funding_cpfp_fee, quote_regtest_funding_cpfp_replacement_fee,
    quote_regtest_refund_fee, reconcile_peer_first_regtest_funding,
    reconcile_peer_second_regtest_funding, reconcile_queued_regtest_first_redeem,
    reconcile_queued_regtest_funding, reconcile_queued_regtest_funding_cancel,
    reconcile_queued_regtest_funding_cpfp, reconcile_queued_regtest_second_redeem,
    reconcile_regtest_observed_secret_source, record_peer_first_funding_notice,
    record_peer_second_funding_notice, record_regtest_observed_secret,
    record_regtest_reveal_dispatch_review, reprice_recovered_regtest_cancel_with_quote,
    reprice_recovered_regtest_cpfp_with_quote, reprice_recovered_regtest_first_redeem_with_quote,
    reprice_recovered_regtest_refund_with_quote,
    reprice_recovered_regtest_second_redeem_with_quote, resume_regtest_second_redeem,
    run_regtest_cancel_refund_agent_loop, run_regtest_cancel_refund_agent_loop_with_reprice,
    run_regtest_funding_cancel_agent_loop, run_regtest_funding_cancel_agent_loop_with_reprice,
    run_regtest_funding_cancel_loop, run_regtest_funding_cpfp_loop,
    run_regtest_funding_reconcile_loop, run_regtest_funding_recovery_loop,
    run_regtest_initiator_recovery_loop, run_regtest_observed_secret_source_loop,
    run_regtest_participant_recovery_loop, run_regtest_redeem_recovery_loop,
    run_regtest_refund_agent_loop, run_regtest_refund_agent_loop_with_reprice,
    run_regtest_refund_recovery_loop, run_regtest_secret_watch_loop,
    sign_observed_regtest_htlc_spend, sign_observed_regtest_htlc_spend_with,
    stage_first_regtest_funding, stage_first_regtest_funding_with_backends,
    stage_first_regtest_funding_with_signer, stage_second_regtest_funding,
    stage_second_regtest_funding_with_backends, stage_second_regtest_funding_with_signer,
    CancelFeeQuoteRequest, CancelRefundRecoveryStatus, CancelRefundReplacementPolicy,
    CpfpFeeQuoteRequest, CpfpReplacementFeeQuoteRequest, ElectrumCancelDispatchReview,
    ElectrumCpfpDispatchReview, ElectrumFirstRedeemDispatchReview,
    ElectrumSecondRedeemDispatchReview, ExposureRequest, FirstFundingBinding, FirstFundingRequest,
    FirstRedeemFeeQuoteRequest, FirstRedeemReplacementFeeQuoteRequest,
    FirstRedeemReplacementPreparationStatus, FundingCancelAgentStatus, FundingCancelDispatchStatus,
    FundingCpfpDispatchStatus, FundingCpfpObservationStatus, FundingCpfpPreparationStatus,
    FundingDispatchStatus, FundingRecoveryStatus, InitiatorRecoveryProof, LocalCancelFeePolicy,
    LocalCancelFeeQuotePolicy, LocalCancelReplacementPolicy, LocalCpfpDispatchPolicy,
    LocalCpfpFeePolicy, LocalCpfpFeeQuotePolicy, LocalFirstRedeemFeeQuotePolicy,
    LocalFirstRedeemReplacementQuotePolicy, LocalFundingRiskPolicy, LocalRedeemReplacementPolicy,
    LocalRefundFeeQuotePolicy, LocalRefundReplacementPolicy, LocalRevealDispatchPolicy,
    LocalSecondRedeemPreparationPolicy, LocalSecondRedeemReplacementQuotePolicy,
    ObservedSecretRecovery, ObservedSpendRequest, ParticipantRecoveryContext,
    ParticipantRecoveryStatus, PreparedSecondRedeem, PreviousCancelFee, RecoverySecretOutcome,
    RecoverySecretStatus, RedeemDispatchStatus, RefundDispatchStatus, RefundFeeQuoteRequest,
    RefundRecoveryStatus, SecondFundingBinding, SecondFundingRequest, SecondRedeemDispatchRequest,
    SecondRedeemPreparationStatus, SecondRedeemReplacementPreparationStatus, SecretScanPoll,
    SecretSourceStatus, SecretWatchProgress, StageFundingError,
};
pub use funding_queue::dispatch_queued_regtest_funding_with_electrum as dispatch_recovered_regtest_funding;
pub use recovery::{
    load_recovery_safety_pauses, poll_durable_regtest_cpfps, poll_durable_regtest_funding_queues,
    poll_durable_regtest_fundings, poll_durable_regtest_observations,
    poll_durable_regtest_peer_fundings, poll_durable_regtest_queued_cancels,
    poll_durable_regtest_queued_cpfps, poll_durable_regtest_queued_cpfps_with_replacements,
    poll_durable_regtest_queued_first_redeems,
    poll_durable_regtest_queued_first_redeems_with_replacements,
    poll_durable_regtest_queued_fundings, poll_durable_regtest_queued_refunds,
    poll_durable_regtest_queued_second_redeems,
    poll_durable_regtest_queued_second_redeems_with_replacements,
    poll_durable_regtest_recovery_cycle, poll_durable_regtest_recovery_cycle_with_cancel_policies,
    poll_durable_regtest_recovery_cycle_with_cancel_preparation,
    poll_durable_regtest_recovery_cycle_with_cpfp_policy,
    poll_durable_regtest_recovery_cycle_with_dispatch_policies,
    poll_durable_regtest_recovery_cycle_with_htlc_preparation,
    poll_durable_regtest_recovery_cycle_with_policies,
    poll_durable_regtest_recovery_cycle_with_refund_preparation,
    poll_durable_regtest_recovery_cycle_with_refund_signing,
    poll_durable_regtest_recovery_cycle_with_swap_preparation, poll_durable_regtest_second_redeems,
    run_durable_regtest_observation_loop, run_durable_regtest_recovery_loop,
    run_durable_regtest_recovery_loop_with_cancel_policies,
    run_durable_regtest_recovery_loop_with_cancel_preparation,
    run_durable_regtest_recovery_loop_with_cpfp_policy,
    run_durable_regtest_recovery_loop_with_dispatch_policies,
    run_durable_regtest_recovery_loop_with_htlc_preparation,
    run_durable_regtest_recovery_loop_with_policies,
    run_durable_regtest_recovery_loop_with_refund_preparation,
    run_durable_regtest_recovery_loop_with_refund_signing,
    run_durable_regtest_recovery_loop_with_swap_preparation, LocalCancelPreparationPolicy,
    LocalCpfpPreparationPolicy, LocalRecoveryDispatchPolicies, LocalSwapPreparationPolicies,
    RecoveryCancelOutcome, RecoveryCancelStatus, RecoveryCpfpDispatchOutcome,
    RecoveryCpfpDispatchStatus, RecoveryCpfpOutcome, RecoveryCpfpPreparationOutcome,
    RecoveryCpfpStatus, RecoveryCycle, RecoveryFirstRedeemOutcome,
    RecoveryFirstRedeemReplacementOutcome, RecoveryFirstRedeemStatus,
    RecoveryFundingDispatchOutcome, RecoveryFundingDispatchStatus, RecoveryFundingOutcome,
    RecoveryFundingQueueOutcome, RecoveryFundingStatus, RecoveryObservationCycle,
    RecoveryPeerFundingOutcome, RecoveryPeerFundingStatus, RecoveryRefundOutcome,
    RecoveryRefundStatus, RecoverySafetyPause, RecoverySecondRedeemDispatchOutcome,
    RecoverySecondRedeemDispatchStatus, RecoverySecondRedeemOutcome,
    RecoverySecondRedeemReplacementOutcome, RecoverySecondRedeemStatus,
};
pub use settlement::{
    observe_and_record_regtest_htlc_resolution, observe_regtest_htlc_resolution,
    poll_both_regtest_htlc_resolutions, poll_durable_regtest_maker_inventories,
    poll_durable_regtest_resolutions, resolve_regtest_maker_inventory,
    review_paused_regtest_settlement, review_regtest_settlement, run_regtest_htlc_resolution_loop,
    LocalMakerInventoryPolicy, MakerInventoryResolution, RecoveryMakerInventoryOutcome,
    RecoveryResolutionOutcome, RecoveryResolutionStatus, RegtestHtlcObservation, RegtestHtlcStatus,
    RegtestMakerSettlementRequest, RegtestResolutionCycle, RegtestSettlementReviewRequest,
    RegtestSettlementView,
};
#[derive(Debug, Error)]
pub enum Error {
    #[error("journal storage error")]
    Storage,
    #[error("stale revision, nonmonotonic state or conflicting action")]
    Conflict,
}

#[cfg(test)]
#[path = "../tests/support/electrum.rs"]
mod fixture_electrum;

#[cfg(test)]
mod cancel_history_risk_tests {
    use super::validate_cancel_history_risk;
    use serde_json::json;

    #[test]
    fn opposing_funding_and_cancel_confirmations_require_own_leg_pause() {
        for (role, own_leg) in [("Initiator", "first"), ("Participant", "second")] {
            let mut state = json!({
                "ready_event":{"payload":{"sender_role":role}},
                "funding_cancel_original_confirmed":{"block_hash":"11".repeat(32)},
                "funding_cancel_confirmed_blocks":{"candidate":"22".repeat(32)},
                "watch_reorg_pending":{"first":false,"second":false},
            });
            assert!(validate_cancel_history_risk(&state).is_err());
            state["watch_reorg_pending"][own_leg] = true.into();
            assert!(validate_cancel_history_risk(&state).is_ok());
            state["watch_reorg_pending"][own_leg] = false.into();
            state
                .as_object_mut()
                .unwrap()
                .remove("funding_cancel_original_confirmed");
            assert!(validate_cancel_history_risk(&state).is_ok());
            state["funding_confirmation"] = json!({"block_hash":"33".repeat(32)});
            assert!(validate_cancel_history_risk(&state).is_err());
            state["watch_reorg_pending"][own_leg] = true.into();
            assert!(validate_cancel_history_risk(&state).is_ok());
            state["ready_event"]["payload"]["sender_role"] = "unknown".into();
            assert!(validate_cancel_history_risk(&state).is_err());
        }
    }

    #[test]
    fn changed_original_funding_confirmation_requires_own_leg_pause() {
        for (role, own_leg, other_leg) in [
            ("Initiator", "first", "second"),
            ("Participant", "second", "first"),
        ] {
            let mut state = json!({
                "ready_event":{"payload":{"sender_role":role}},
                "funding_cancel_original_confirmed":{"block_hash":"11".repeat(32)},
                "funding_confirmation":{"block_hash":"22".repeat(32)},
                "watch_reorg_pending":{"first":false,"second":false},
            });
            assert!(validate_cancel_history_risk(&state).is_err());
            state["watch_reorg_pending"][other_leg] = true.into();
            assert!(validate_cancel_history_risk(&state).is_err());
            state["watch_reorg_pending"][own_leg] = true.into();
            assert!(validate_cancel_history_risk(&state).is_ok());
            state["watch_reorg_pending"][own_leg] = false.into();
            state["funding_confirmation"]["block_hash"] = "11".repeat(32).into();
            assert!(validate_cancel_history_risk(&state).is_ok());
        }
    }
}

fn verify_agreement_transcript(
    trade_id: &str,
    record: &Value,
) -> Result<[purity_wire::VerifiedEvent; 3], Error> {
    let fields = record.as_object().ok_or(Error::Conflict)?;
    if fields.len() != 6 || record["version"] != "1" {
        return Err(Error::Conflict);
    }
    let now = purity_wire::uint(&record["verified_at_utc"]).map_err(|_| Error::Conflict)?;
    let future_tolerance =
        purity_wire::uint(&record["future_tolerance_seconds"]).map_err(|_| Error::Conflict)?;
    let time = purity_wire::VerifyTime {
        now,
        future_tolerance,
    };
    let verify = |name: &str| {
        purity_wire::verify(
            &serde_json::to_vec(&record[name]).map_err(|_| Error::Conflict)?,
            time,
        )
        .map_err(|_| Error::Conflict)
    };
    let events = [verify("order")?, verify("take")?, verify("accept")?];
    if events[0].kind() != "ORDER"
        || events[1].kind() != "TAKE"
        || events[2].kind() != "ACCEPT"
        || events[1].value()["payload"]["order_id"] != events[0].id()
        || events[2].value()["payload"]["order_id"] != events[0].id()
        || events[2].value()["payload"]["take_id"] != events[1].id()
        || events[2].value()["payload"]["trade_id"] != trade_id
        || events[0].value()["network_context"] != events[1].value()["network_context"]
        || events[0].value()["network_context"] != events[2].value()["network_context"]
    {
        return Err(Error::Conflict);
    }
    Ok(events)
}

fn validate_transcript_against_state(
    trade_id: &str,
    state: &Value,
) -> Result<Option<[purity_wire::VerifiedEvent; 3]>, Error> {
    let Some(record) = state.get("signed_agreement_transcript") else {
        return Ok(None);
    };
    let events = verify_agreement_transcript(trade_id, record)?;
    if let Some(ready) = state.get("ready_event") {
        if ready["payload"]["agreement_id"] != events[2].value()["payload"]["agreement_id"]
            || ready["network_context"] != events[2].value()["network_context"]
        {
            return Err(Error::Conflict);
        }
    }
    Ok(Some(events))
}

/// Persists the original signed ORDER/TAKE/ACCEPT for crash recovery. This
/// historical transcript is never a fresh funding or broadcast authorization.
pub fn persist_signed_agreement_transcript(
    journal: &mut Journal,
    trade_id: &str,
    events: [&Value; 3],
    assets: &ApprovedAssetLimits<'_>,
    time: purity_wire::VerifyTime,
) -> Result<u64, Error> {
    let record = serde_json::json!({
        "version":"1",
        "verified_at_utc":time.now.to_string(),
        "future_tolerance_seconds":time.future_tolerance.to_string(),
        "order":events[0],
        "take":events[1],
        "accept":events[2],
    });
    let verified = verify_agreement_transcript(trade_id, &record)?;
    let agreement = validate_signed_agreement(&verified[0], &verified[1], &verified[2], assets)
        .map_err(|_| Error::Conflict)?;
    if agreement.validated().trade_id() != trade_id {
        return Err(Error::Conflict);
    }
    journal.current_writer()?;
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    if let Some(previous) = state.get("signed_agreement_transcript") {
        return if previous == &record {
            Ok(revision)
        } else {
            Err(Error::Conflict)
        };
    }
    state["signed_agreement_transcript"] = record;
    journal.commit(trade_id, revision, &state, &[])
}

/// Re-verifies stored signatures and semantics under the caller's trusted
/// asset limits. Recovery-only state remains recovery-only after this read.
pub fn recover_signed_agreement_transcript(
    journal: &Journal,
    trade_id: &str,
    assets: &ApprovedAssetLimits<'_>,
) -> Result<SignedAgreement, Error> {
    journal.current_writer()?;
    let (_, state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let verified = validate_transcript_against_state(trade_id, &state)?.ok_or(Error::Conflict)?;
    let agreement = validate_signed_agreement(&verified[0], &verified[1], &verified[2], assets)
        .map_err(|_| Error::Conflict)?;
    if agreement.validated().trade_id() != trade_id {
        return Err(Error::Conflict);
    }
    Ok(agreement)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Action {
    pub id: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadyDispatchStatus {
    NoPending,
    RiskPaused,
    Retryable,
    TransportAccepted,
}

/// Sends only the exact signed READY stored with the local watch plan. A
/// transport failure leaves the outbox pending; a crash after transport
/// acceptance can resend the same event without creating a new signature.
pub fn dispatch_pending_ready<F>(
    journal: &mut Journal,
    trade_id: &str,
    send: F,
) -> Result<ReadyDispatchStatus, Error>
where
    F: FnOnce(&Value) -> bool,
{
    let (_, state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    if state["ready_sent"] != true || state["watch_installed"] != true {
        return Err(Error::Conflict);
    }
    let event = state.get("ready_event").ok_or(Error::Conflict)?;
    let ready = verify_ready_event(event, trade_id)?;
    let action_id = ready.id();
    if state["ready_event_id"] != action_id {
        return Err(Error::Conflict);
    }
    if state["funding_cancel_requested"] == true
        || state.get("peer_abort_event").is_some()
        || state.get("local_abort_event").is_some()
    {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    if !journal.has_unacked_action(trade_id, action_id)? {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    validate_transcript_against_state(trade_id, &state)?.ok_or(Error::Conflict)?;
    let risk_paused = state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true;
    if risk_paused {
        return Ok(ReadyDispatchStatus::RiskPaused);
    }
    if !ready_current(event)? {
        return Err(Error::Conflict);
    }
    let accepted = journal.with_pending_action(trade_id, action_id, |action| {
        if action.payload.as_object().map(|fields| fields.len()) != Some(2)
            || action.payload["type"] != "READY"
            || action.payload["event"] != *event
            || !ready_current(event)?
        {
            return Err(Error::Conflict);
        }
        if risk_paused {
            Ok(ReadyDispatchStatus::RiskPaused)
        } else if send(&action.payload["event"]) {
            Ok(ReadyDispatchStatus::TransportAccepted)
        } else {
            Ok(ReadyDispatchStatus::Retryable)
        }
    })?;
    match accepted {
        None => Ok(ReadyDispatchStatus::NoPending),
        Some(Ok(ReadyDispatchStatus::TransportAccepted)) => {
            journal.ack(trade_id, action_id)?;
            Ok(ReadyDispatchStatus::TransportAccepted)
        }
        Some(Ok(status)) => Ok(status),
        Some(Err(error)) => Err(error),
    }
}

/// Stores the exact peer READY independently of funding. Historical receipt
/// never authorizes a new money action or clears an existing recovery pause.
pub fn record_peer_ready(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    ready: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    journal.current_writer()?;
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let transcript = validate_transcript_against_state(trade_id, &state)?.ok_or(Error::Conflict)?;
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || transcript[2].id() != agreement.accept_event_id()
    {
        return Err(Error::Conflict);
    }
    let local = verify_ready_event(&state["ready_event"], trade_id)?;
    let peer = verify_ready_event(ready.value(), trade_id)?;
    let pair_at = purity_wire::uint(&local.value()["created_at"])
        .map_err(|_| Error::Conflict)?
        .max(purity_wire::uint(&peer.value()["created_at"]).map_err(|_| Error::Conflict)?);
    if pair_at > now_utc {
        return Err(Error::Conflict);
    }
    let (initiator, participant) = match local.value()["payload"]["sender_role"].as_str() {
        Some("Initiator") => (&local, &peer),
        Some("Participant") => (&peer, &local),
        _ => return Err(Error::Conflict),
    };
    agreement
        .validate_ready_pair(initiator, participant, pair_at)
        .map_err(|_| Error::Conflict)?;
    if let Some(existing) = state.get("peer_ready_event") {
        return if existing == peer.value() && state["peer_ready_event_id"] == peer.id() {
            Ok(false)
        } else {
            Err(Error::Conflict)
        };
    }
    state["peer_ready_event"] = peer.value().clone();
    state["peer_ready_event_id"] = peer.id().into();
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(true)
}

/// Stores a signed peer ABORT as a durable stop for new cooperation. The
/// peer's transaction claims never prove cancellation, refund, or finality.
pub fn record_peer_abort(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    abort: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    let now_utc = control_utc(now_utc)?;
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let maker = terms.terms()["maker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let taker = terms.terms()["taker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let peer = if local == maker {
        taker
    } else if local == taker {
        maker
    } else {
        return Err(Error::Conflict);
    };
    let event = abort.value();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || abort.kind() != "ABORT"
        || abort.author() != peer
        || state["peer_ready_event"]
            .as_object()
            .is_some_and(|_| state["peer_ready_event"]["author_pubkey"] != peer)
        || event["payload"]["trade_id"] != trade_id
        || event["payload"]["agreement_id"] != terms.agreement_id()
        || event["network_context"] != state["ready_event"]["network_context"]
        || purity_wire::uint(&event["created_at"])
            .ok()
            .is_none_or(|created| created > now_utc)
        || purity_wire::uint(&event["expires_at"])
            .ok()
            .is_none_or(|expires| now_utc >= expires)
    {
        return Err(Error::Conflict);
    }
    if let Some(existing) = state.get("peer_abort_event") {
        return if existing == event && state["peer_abort_event_id"] == abort.id() {
            Ok(false)
        } else {
            Err(Error::Conflict)
        };
    }
    state["peer_abort_event"] = event.clone();
    state["peer_abort_event_id"] = abort.id().into();
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(true)
}

/// Commits a locally signed ABORT and its exact outbox event before transport.
/// Existing chain observation and recovery actions remain live.
pub fn stage_local_abort(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    abort: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    let now_utc = control_utc(now_utc)?;
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let maker = terms.terms()["maker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let taker = terms.terms()["taker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let event = abort.value();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["recovery_only"] == true
        || (local != maker && local != taker)
        || abort.kind() != "ABORT"
        || abort.author() != local
        || event["payload"]["trade_id"] != trade_id
        || event["payload"]["agreement_id"] != terms.agreement_id()
        || event["network_context"] != state["ready_event"]["network_context"]
        || purity_wire::uint(&event["created_at"])
            .ok()
            .is_none_or(|created| created > now_utc)
        || purity_wire::uint(&event["expires_at"])
            .ok()
            .is_none_or(|expires| now_utc >= expires)
    {
        return Err(Error::Conflict);
    }
    if let Some(existing) = state.get("local_abort_event") {
        return if existing == event && state["local_abort_event_id"] == abort.id() {
            Ok(false)
        } else {
            Err(Error::Conflict)
        };
    }
    state["local_abort_event"] = event.clone();
    state["local_abort_event_id"] = abort.id().into();
    journal.commit(
        trade_id,
        revision,
        &state,
        &[Action {
            id: abort.id().to_owned(),
            payload: serde_json::json!({"type":"ABORT","event":event}),
        }],
    )?;
    Ok(true)
}

/// Sends the exact signed local ABORT. Transport acceptance only ACKs the
/// outbox; it does not release funds or stop recovery observation.
pub fn dispatch_pending_abort<F>(
    journal: &mut Journal,
    trade_id: &str,
    now_utc: u64,
    send: F,
) -> Result<ReadyDispatchStatus, Error>
where
    F: FnOnce(&Value) -> bool,
{
    let (_, state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let event = state.get("local_abort_event").ok_or(Error::Conflict)?;
    let action_id = state["local_abort_event_id"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let sent = journal.with_pending_action(trade_id, action_id, |action| {
        if action.payload.as_object().map(|fields| fields.len()) != Some(2)
            || action.payload["type"] != "ABORT"
            || action.payload["event"] != *event
            || control_utc(now_utc)?
                >= purity_wire::uint(&event["expires_at"]).map_err(|_| Error::Conflict)?
        {
            return Err(Error::Conflict);
        }
        if send(&action.payload["event"]) {
            Ok(ReadyDispatchStatus::TransportAccepted)
        } else {
            Ok(ReadyDispatchStatus::Retryable)
        }
    })?;
    match sent {
        None => Ok(ReadyDispatchStatus::NoPending),
        Some(Ok(ReadyDispatchStatus::TransportAccepted)) => {
            journal.ack(trade_id, action_id)?;
            Ok(ReadyDispatchStatus::TransportAccepted)
        }
        Some(Ok(status)) => Ok(status),
        Some(Err(error)) => Err(error),
    }
}

/// Persists a peer's signed acknowledgement of our exact ABORT. This is
/// message evidence only; it never settles assets or releases inventory.
pub fn record_peer_abort_ack(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    ack: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    let now_utc = control_utc(now_utc)?;
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let maker = terms.terms()["maker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let taker = terms.terms()["taker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let peer = if local == maker {
        taker
    } else if local == taker {
        maker
    } else {
        return Err(Error::Conflict);
    };
    let event = ack.value();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state.get("local_abort_event").is_none()
        || ack.kind() != "ABORT_ACK"
        || ack.author() != peer
        || state["peer_ready_event"]
            .as_object()
            .is_some_and(|_| state["peer_ready_event"]["author_pubkey"] != peer)
        || event["payload"]["trade_id"] != trade_id
        || event["payload"]["agreement_id"] != terms.agreement_id()
        || event["payload"]["abort_id"] != state["local_abort_event_id"]
        || event["network_context"] != state["ready_event"]["network_context"]
        || purity_wire::uint(&event["created_at"])
            .ok()
            .is_none_or(|created| created > now_utc)
        || purity_wire::uint(&event["expires_at"])
            .ok()
            .is_none_or(|expires| now_utc >= expires)
    {
        return Err(Error::Conflict);
    }
    if let Some(existing) = state.get("peer_abort_ack_event") {
        return if existing == event && state["peer_abort_ack_event_id"] == ack.id() {
            Ok(false)
        } else {
            Err(Error::Conflict)
        };
    }
    state["peer_abort_ack_event"] = event.clone();
    state["peer_abort_ack_event_id"] = ack.id().into();
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(true)
}

/// Commits our acknowledgement of a previously persisted peer ABORT.
pub fn stage_local_abort_ack(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    ack: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    let now_utc = control_utc(now_utc)?;
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let maker = terms.terms()["maker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let taker = terms.terms()["taker_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let event = ack.value();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["recovery_only"] == true
        || state.get("peer_abort_event").is_none()
        || (local != maker && local != taker)
        || ack.kind() != "ABORT_ACK"
        || ack.author() != local
        || event["payload"]["trade_id"] != trade_id
        || event["payload"]["agreement_id"] != terms.agreement_id()
        || event["payload"]["abort_id"] != state["peer_abort_event_id"]
        || event["network_context"] != state["ready_event"]["network_context"]
        || purity_wire::uint(&event["created_at"])
            .ok()
            .is_none_or(|created| created > now_utc)
        || purity_wire::uint(&event["expires_at"])
            .ok()
            .is_none_or(|expires| now_utc >= expires)
    {
        return Err(Error::Conflict);
    }
    if let Some(existing) = state.get("local_abort_ack_event") {
        return if existing == event && state["local_abort_ack_event_id"] == ack.id() {
            Ok(false)
        } else {
            Err(Error::Conflict)
        };
    }
    state["local_abort_ack_event"] = event.clone();
    state["local_abort_ack_event_id"] = ack.id().into();
    journal.commit(
        trade_id,
        revision,
        &state,
        &[Action {
            id: ack.id().to_owned(),
            payload: serde_json::json!({"type":"ABORT_ACK","event":event}),
        }],
    )?;
    Ok(true)
}

/// Sends only the persisted ACK; a transport ACK has no settlement effect.
pub fn dispatch_pending_abort_ack<F>(
    journal: &mut Journal,
    trade_id: &str,
    now_utc: u64,
    send: F,
) -> Result<ReadyDispatchStatus, Error>
where
    F: FnOnce(&Value) -> bool,
{
    let (_, state) = journal.load(trade_id)?.ok_or(Error::Conflict)?;
    let event = state.get("local_abort_ack_event").ok_or(Error::Conflict)?;
    let action_id = state["local_abort_ack_event_id"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let sent = journal.with_pending_action(trade_id, action_id, |action| {
        if action.payload.as_object().map(|fields| fields.len()) != Some(2)
            || action.payload["type"] != "ABORT_ACK"
            || action.payload["event"] != *event
            || control_utc(now_utc)?
                >= purity_wire::uint(&event["expires_at"]).map_err(|_| Error::Conflict)?
        {
            return Err(Error::Conflict);
        }
        if send(&action.payload["event"]) {
            Ok(ReadyDispatchStatus::TransportAccepted)
        } else {
            Ok(ReadyDispatchStatus::Retryable)
        }
    })?;
    match sent {
        None => Ok(ReadyDispatchStatus::NoPending),
        Some(Ok(ReadyDispatchStatus::TransportAccepted)) => {
            journal.ack(trade_id, action_id)?;
            Ok(ReadyDispatchStatus::TransportAccepted)
        }
        Some(Ok(status)) => Ok(status),
        Some(Err(error)) => Err(error),
    }
}

fn control_utc(request_utc: u64) -> Result<u64, Error> {
    let host_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::Conflict)?
        .as_secs();
    Ok(request_utc.max(host_utc))
}

fn ready_current(event: &Value) -> Result<bool, Error> {
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?;
    let expiry = purity_wire::uint(&event["expires_at"]).map_err(|_| Error::Conflict)?;
    let now = control_utc(0)?;
    Ok(created <= now.saturating_add(120) && now < expiry)
}

fn mixed_spend_history_needs_pause(state: &Value) -> bool {
    let latest_refund = |leg| {
        state["htlc_spend_history"][leg]
            .as_array()
            .and_then(|records| records.last())
            .and_then(|record| record["refund"].as_bool())
    };
    latest_refund("first")
        .zip(latest_refund("second"))
        .is_some_and(|(first, second)| first != second)
        && ["first", "second"].into_iter().any(|leg| {
            state["watch_reorg_pending"][leg] != true
                || state["settlement_observation_fault"][leg] != true
        })
}

fn action_is_sendable(state: &Value, action: &Action) -> bool {
    if state["recovery_only"] == true || mixed_spend_history_needs_pause(state) {
        return false;
    }
    match action.payload["type"].as_str() {
        Some("TAKE") => {
            state["kind"] == "local_take_v1"
                && state.get("accept").is_none()
                && state["take_id"] == action.id
                && state["take"] == action.payload["event"]
        }
        Some("ACCEPT") => {
            state["kind"] == "maker_order_v1"
                && state["inventory"]["closed"] != true
                && !matches!(
                    state["inventory"]["trades"][action.payload["event"]["payload"]["trade_id"]
                        .as_str()
                        .unwrap_or("")]["resolution"]
                        .as_str(),
                    Some("Settled" | "RefundConfirmed" | "UnreleasedAborted" | "CancelConfirmed")
                )
        }
        Some("BROADCAST_FUNDING" | "READY") => {
            state["funding_cancel_requested"] != true
                && state.get("peer_abort_event").is_none()
                && state.get("local_abort_event").is_none()
                && state["watch_reorg_pending"]["first"] != true
                && state["watch_reorg_pending"]["second"] != true
                && (action.payload["type"] != "READY"
                    || (state.get("signed_agreement_transcript").is_some()
                        && ready_current(&action.payload["event"]).unwrap_or(false)))
        }
        Some("BROADCAST_CANCEL") => {
            let latest = state["funding_cancel_replacements"]
                .as_array()
                .and_then(|records| records.last())
                .or_else(|| state.get("funding_cancel"));
            state.get("observed_secret").is_none()
                && state.get("queued_first_redeem").is_none()
                && latest.is_some_and(|record| {
                    record["txid"] == action.payload["txid"]
                        && record["raw_hex"] == action.payload["raw_hex"]
                })
        }
        Some("FUNDING_NOTICE") => {
            state["local_funding_notice_event_id"] == action.id
                && state["local_funding_notice_event"] == action.payload["event"]
                && state["funding_cancel_requested"] != true
                && state.get("peer_abort_event").is_none()
                && state.get("local_abort_event").is_none()
                && state["watch_reorg_pending"]["first"] != true
                && state["watch_reorg_pending"]["second"] != true
        }
        Some("RECEIPT_PROPOSE") => {
            state["local_receipt_proposals"]
                .as_array()
                .and_then(|r| r.last())
                .is_some_and(|record| {
                    record["event"]["event_id"] == action.id
                        && record["event"] == action.payload["event"]
                        && ready_current(&record["event"]).unwrap_or(false)
                        && control_utc(0).is_ok_and(|now| {
                            purity_wire::uint(&record["event"]["created_at"])
                                .is_ok_and(|created| created <= now)
                        })
                })
                && ["first", "second"].iter().all(|leg| {
                    state["watch_reorg_pending"][leg] != true
                        && state["settlement_observation_fault"][leg] != true
                })
        }
        Some("TRADE_RECEIPT") => public_receipt_transport::action_is_sendable(state, action),
        Some("BROADCAST_REFUND") => state.get("observed_secret").is_none(),
        Some("BROADCAST_CPFP") => state["funding_cancel_requested"] != true,
        _ => true,
    }
}
pub struct Journal {
    connection: Connection,
    key: Zeroizing<[u8; 32]>,
    writer_epoch: i64,
    checkpoint: Option<JournalCheckpoint>,
}

#[derive(Clone, Copy)]
enum CommitAuthority {
    Ordinary,
    PeerReceiptProposal,
    PeerPublicReceipt,
    LocalReceiptProposal,
    PublicReceipt,
    PublicReceiptPublication,
    SettlementReview,
    SecondRedeemPublication,
    MakerInventoryResolution,
    MakerUnreleasedInventoryResolution,
    MakerCancellationInventoryResolution,
    PreReadyMakerAbort,
    LocalFundingNotice,
    LocalSecret,
    RecoveryAuthorization,
    EmergencyRefund,
    EmergencyFirstRedeem,
    EmergencyFundingCancel,
    EmergencyFundingCancelReplacement,
    ElectrumSubmission(electrum_submission::ElectrumAction),
    RecoveryImport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TradeInspection {
    pub revision: u64,
    pub risk_first: bool,
    pub risk_second: bool,
    pub settlement_fault_first: bool,
    pub settlement_fault_second: bool,
    pub secret_recorded: bool,
    pub secret_exposure_possible: bool,
    pub recovery_only: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WatchReviewScope {
    Unfunded,
    FirstFunded,
    BothFunded,
    ParticipantBothFunded,
    ParticipantFirstFunded,
}

#[derive(Clone, Copy)]
enum PendingActionMode {
    Send,
    PublicReceipt,
    ElectrumDispatch(electrum_submission::ElectrumAction, u64),
}

#[cfg(test)]
mod row_key_migration_tests {
    use super::*;
    #[test]
    fn a_legacy_guarded_journal_migrates_to_keyed_rows_under_the_same_checkpoint() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal.sqlite");
        let key = [42u8; 32];
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE trades(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL); CREATE TABLE outbox(trade TEXT NOT NULL REFERENCES trades(id), id TEXT NOT NULL, payload TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trade,id)); CREATE TABLE writer_fence(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL); CREATE TABLE journal_meta(id INTEGER PRIMARY KEY CHECK(id=1), key_check TEXT NOT NULL); CREATE TABLE journal_guard(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode='external-checkpoint-v1')); INSERT INTO journal_guard VALUES(1,'external-checkpoint-v1'); INSERT INTO writer_fence VALUES(1,3);").unwrap();
        let state = serde_json::json!({"stage":"created"});
        let action = serde_json::json!({"type":"NOTICE"});
        legacy
            .execute(
                "INSERT INTO journal_meta VALUES(1,?1)",
                [seal_value(
                    &key,
                    b"purity-journal-key-v1",
                    &Value::String("purity-journal-key-v1".into()),
                )
                .unwrap()],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO trades VALUES('legacy-trade',2,?1)",
                [seal_value(
                    &key,
                    &serde_json::to_vec(&("state", "legacy-trade", 2u64)).unwrap(),
                    &state,
                )
                .unwrap()],
            )
            .unwrap();
        legacy
            .execute(
                "INSERT INTO outbox VALUES('legacy-trade','funding:legacy',?1,0)",
                [seal_value(
                    &key,
                    &serde_json::to_vec(&("action", "legacy-trade", "funding:legacy")).unwrap(),
                    &action,
                )
                .unwrap()],
            )
            .unwrap();
        let digest = journal_digest(&legacy, &key).unwrap();
        drop(legacy);
        let mut store =
            crate::checkpoint::SqliteCheckpointStore::open(&dir.path().join("checkpoint.sqlite"))
                .unwrap();
        store.compare_and_swap(None, digest).unwrap();
        let journal = Journal::open_guarded(&path, &key, store).unwrap();
        assert_eq!(
            journal.load("legacy-trade").unwrap(),
            Some((2, state.clone()))
        );
        assert_eq!(
            journal.pending("legacy-trade").unwrap()[0].id,
            "funding:legacy"
        );
        assert_eq!(journal.recovery_trade_ids().unwrap(), ["legacy-trade"]);
        let raw: Vec<String> = journal
            .connection
            .prepare("SELECT id FROM trades UNION ALL SELECT trade FROM outbox UNION ALL SELECT id FROM outbox")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(!raw.iter().any(|id| id.contains("legacy")));
        let check: String = journal
            .connection
            .query_row("SELECT key_check FROM journal_meta WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_ne!(
            open_value(&key, b"purity-journal-key-v1", &check).unwrap(),
            Value::String("purity-journal-key-v1".into())
        );
    }
}

#[cfg(test)]
mod reveal_review_fence_tests {
    use super::*;
    #[test]
    fn first_reveal_callback_requires_a_durable_matching_attempt() {
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                "trade",
                0,
                &serde_json::json!({"stage":"recovering"}),
                &[Action {
                    id: "second-redeem:queued".into(),
                    payload: serde_json::json!({
                        "type":"BROADCAST_SECOND_REDEEM", "txid":"queued", "raw_hex":"00"
                    }),
                }],
            )
            .unwrap();
        assert!(journal
            .with_pending_electrum_action(
                "trade",
                "second-redeem:queued",
                electrum_submission::ElectrumAction::SecondRedeem,
                1,
                &serde_json::json!({"state":"unknown"}),
                |_| panic!("missing attempt must not authorize first reveal"),
            )
            .unwrap()
            .is_none());
    }
}

struct JournalCheckpoint {
    store: Box<dyn CheckpointStore>,
    expected: [u8; 32],
    quarantined: bool,
}

fn commit_journal_transaction(
    tx: rusqlite::Transaction<'_>,
    key: &[u8; 32],
    checkpoint: &mut Option<JournalCheckpoint>,
) -> Result<(), Error> {
    let next = if let Some(checkpoint) = checkpoint.as_mut() {
        let next = journal_digest(&tx, key)?;
        if let Err(error) = checkpoint.store.begin_checkpoint(checkpoint.expected, next) {
            checkpoint.quarantined = true;
            return Err(error);
        }
        Some(next)
    } else {
        None
    };
    if tx.commit().is_err() {
        if let Some(checkpoint) = checkpoint.as_mut() {
            checkpoint.quarantined = true;
        }
        return Err(Error::Storage);
    }
    if let (Some(checkpoint), Some(next)) = (checkpoint.as_mut(), next) {
        if checkpoint
            .store
            .finish_checkpoint(checkpoint.expected, next)
            .is_err()
        {
            checkpoint.quarantined = true;
            return Err(Error::Conflict);
        }
        checkpoint.expected = next;
    }
    Ok(())
}

// The digest covers the real identifiers, so migrating row keys leaves it unchanged.
fn journal_digest(connection: &Connection, key: &[u8; 32]) -> Result<[u8; 32], Error> {
    let writer_epoch: i64 = connection
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .map_err(|_| Error::Storage)?;
    let named = has_row_names(connection)?;
    let mut trades_query = connection
        .prepare(if named {
            "SELECT id,revision,state,name FROM trades"
        } else {
            "SELECT id,revision,state,NULL FROM trades"
        })
        .map_err(|_| Error::Storage)?;
    let mut trades = trades_query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|_| Error::Storage)?
        .map(|row| {
            let (id, revision, state, name) = row.map_err(|_| Error::Storage)?;
            let id = match (named, name) {
                (false, None) => id,
                (true, Some(name)) => open_trade_name(key, &id, &name)?,
                _ => return Err(Error::Storage),
            };
            Ok((id, revision, state))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    trades.sort();
    let mut outbox_query = connection
        .prepare(if named {
            "SELECT trade,id,payload,sent,name FROM outbox"
        } else {
            "SELECT trade,id,payload,sent,NULL FROM outbox"
        })
        .map_err(|_| Error::Storage)?;
    let mut outbox = outbox_query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(|_| Error::Storage)?
        .map(|row| {
            let (trade, id, payload, sent, name) = row.map_err(|_| Error::Storage)?;
            let (trade, id) = match (named, name) {
                (false, None) => (trade, id),
                (true, Some(name)) => open_action_name(key, &trade, &id, &name)?,
                _ => return Err(Error::Storage),
            };
            Ok((trade, id, payload, sent))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    outbox.sort();
    let bytes = serde_json::to_vec(&(writer_epoch, trades, outbox)).map_err(|_| Error::Storage)?;
    Ok(sha256::Hash::hash(&bytes).to_byte_array())
}

fn has_row_names(connection: &Connection) -> Result<bool, Error> {
    connection
        .query_row(
            "SELECT count(*) FROM pragma_table_info('trades') WHERE name='name'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count == 1)
        .map_err(|_| Error::Storage)
}

// Row keys are HMACs of the identifiers under a subkey of the journal key; the
// identifiers themselves stay in AEAD-sealed name columns.
fn row_key(key: &[u8; 32], parts: &impl Serialize) -> Result<String, Error> {
    let mut subkey = HmacEngine::<sha256::Hash>::new(key);
    subkey.input(b"purity-journal-row-key-v1");
    let subkey = Hmac::<sha256::Hash>::from_engine(subkey);
    let mut engine = HmacEngine::<sha256::Hash>::new(subkey.as_byte_array());
    engine.input(&serde_json::to_vec(parts).map_err(|_| Error::Storage)?);
    Ok(hex::encode(
        Hmac::<sha256::Hash>::from_engine(engine).to_byte_array(),
    ))
}

/// Row key of a trade in the journal file, for tools that read it directly.
pub fn journal_trade_row(key: &[u8; 32], id: &str) -> Result<String, Error> {
    row_key(key, &("trade", id))
}

/// Row key of an outbox action in the journal file, for tools that read it directly.
pub fn journal_action_row(key: &[u8; 32], trade: &str, id: &str) -> Result<String, Error> {
    row_key(key, &("action", trade, id))
}

fn trade_name(key: &[u8; 32], id: &str) -> Result<String, Error> {
    let row = journal_trade_row(key, id)?;
    seal_value(
        key,
        &serde_json::to_vec(&("trade-name", row)).map_err(|_| Error::Storage)?,
        &Value::String(id.into()),
    )
}

fn open_trade_name(key: &[u8; 32], row: &str, name: &str) -> Result<String, Error> {
    let id = open_value(
        key,
        &serde_json::to_vec(&("trade-name", row)).map_err(|_| Error::Storage)?,
        name,
    )?;
    let id = id.as_str().ok_or(Error::Storage)?;
    if journal_trade_row(key, id)? != row {
        return Err(Error::Storage);
    }
    Ok(id.into())
}

fn action_name(key: &[u8; 32], trade: &str, id: &str) -> Result<String, Error> {
    let aad = (
        "action-name",
        journal_trade_row(key, trade)?,
        journal_action_row(key, trade, id)?,
    );
    seal_value(
        key,
        &serde_json::to_vec(&aad).map_err(|_| Error::Storage)?,
        &serde_json::json!([trade, id]),
    )
}

fn open_action_name(
    key: &[u8; 32],
    trade_row: &str,
    row: &str,
    name: &str,
) -> Result<(String, String), Error> {
    let value = open_value(
        key,
        &serde_json::to_vec(&("action-name", trade_row, row)).map_err(|_| Error::Storage)?,
        name,
    )?;
    let (trade, id): (String, String) =
        serde_json::from_value(value).map_err(|_| Error::Storage)?;
    if journal_trade_row(key, &trade)? != trade_row || journal_action_row(key, &trade, &id)? != row
    {
        return Err(Error::Storage);
    }
    Ok((trade, id))
}

fn migrate_row_keys(tx: &rusqlite::Transaction<'_>, key: &[u8; 32]) -> Result<(), Error> {
    if !has_row_names(tx)? {
        tx.execute_batch(
            "ALTER TABLE trades ADD COLUMN name TEXT; ALTER TABLE outbox ADD COLUMN name TEXT",
        )
        .map_err(|_| Error::Storage)?;
    }
    tx.execute_batch("PRAGMA defer_foreign_keys=ON")
        .map_err(|_| Error::Storage)?;
    let trades: Vec<String> = tx
        .prepare("SELECT id FROM trades WHERE name IS NULL")
        .map_err(|_| Error::Storage)?
        .query_map([], |row| row.get(0))
        .map_err(|_| Error::Storage)?
        .collect::<Result<_, _>>()
        .map_err(|_| Error::Storage)?;
    for id in trades {
        tx.execute(
            "UPDATE trades SET id=?1,name=?2 WHERE id=?3",
            params![journal_trade_row(key, &id)?, trade_name(key, &id)?, id],
        )
        .map_err(|_| Error::Storage)?;
    }
    let actions: Vec<(String, String)> = tx
        .prepare("SELECT trade,id FROM outbox WHERE name IS NULL")
        .map_err(|_| Error::Storage)?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|_| Error::Storage)?
        .collect::<Result<_, _>>()
        .map_err(|_| Error::Storage)?;
    for (trade, id) in actions {
        tx.execute(
            "UPDATE outbox SET trade=?1,id=?2,name=?3 WHERE trade=?4 AND id=?5",
            params![
                journal_trade_row(key, &trade)?,
                journal_action_row(key, &trade, &id)?,
                action_name(key, &trade, &id)?,
                trade,
                id
            ],
        )
        .map_err(|_| Error::Storage)?;
    }
    Ok(())
}

const KEY_CHECK: &str = "purity-journal-key-v2";

fn take_over_writer(tx: &rusqlite::Transaction<'_>, key: &[u8; 32]) -> Result<i64, Error> {
    let aad = b"purity-journal-key-v1";
    let key_check: Option<String> = tx
        .query_row("SELECT key_check FROM journal_meta WHERE id=1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|_| Error::Storage)?;
    let keyed = if let Some(check) = key_check {
        match open_value(key, aad, &check)?.as_str() {
            Some(KEY_CHECK) => true,
            Some("purity-journal-key-v1") => false,
            _ => return Err(Error::Storage),
        }
    } else {
        let existing: Option<(String, u64, String)> = tx
            .query_row("SELECT id,revision,state FROM trades LIMIT 1", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        if let Some((id, revision, state)) = existing {
            open_value(
                key,
                &serde_json::to_vec(&("state", &id, revision)).map_err(|_| Error::Storage)?,
                &state,
            )?;
        }
        false
    };
    // The new key check also makes binaries that predate keyed rows refuse the journal.
    if !keyed {
        migrate_row_keys(tx, key)?;
        tx.execute(
            "INSERT OR REPLACE INTO journal_meta(id,key_check) VALUES(1,?1)",
            [seal_value(key, aad, &Value::String(KEY_CHECK.into()))?],
        )
        .map_err(|_| Error::Storage)?;
    }
    let sent_actions = {
        let mut query = tx
            .prepare("SELECT trade,id,payload,name FROM outbox WHERE sent=1")
            .map_err(|_| Error::Storage)?;
        let rows = query
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|_| Error::Storage)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|_| Error::Storage)?
    };
    for (trade, id, raw, name) in sent_actions {
        let (real_trade, real_id) = open_action_name(key, &trade, &id, &name)?;
        let payload = open_value(
            key,
            &serde_json::to_vec(&("action", &real_trade, &real_id)).map_err(|_| Error::Storage)?,
            &raw,
        )?;
        if payload["type"]
            .as_str()
            .is_some_and(|kind| kind.starts_with("BROADCAST_"))
        {
            tx.execute(
                "UPDATE outbox SET sent=0 WHERE trade=?1 AND id=?2",
                params![trade, id],
            )
            .map_err(|_| Error::Storage)?;
        }
    }
    tx.execute(
        "INSERT OR IGNORE INTO writer_fence(id,epoch) VALUES(1,0)",
        [],
    )
    .map_err(|_| Error::Storage)?;
    tx.execute("UPDATE writer_fence SET epoch=epoch+1 WHERE id=1", [])
        .map_err(|_| Error::Storage)?;
    let writer_epoch = tx
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .map_err(|_| Error::Storage)?;
    Ok(writer_epoch)
}

impl Journal {
    pub fn memory() -> Result<Self, Error> {
        let mut key = [0u8; 32];
        getrandom::getrandom(&mut key).map_err(|_| Error::Storage)?;
        Self::initialize(
            Connection::open_in_memory().map_err(|_| Error::Storage)?,
            &key,
            false,
        )
    }
    pub fn open(path: &Path, key: &[u8; 32]) -> Result<Self, Error> {
        Self::initialize(
            Connection::open(path).map_err(|_| Error::Storage)?,
            key,
            false,
        )
    }
    /// Reads one encrypted trade without acquiring a writer epoch. This is an
    /// informational snapshot, never authorization for a money action.
    pub fn inspect_trade_read_only(
        path: &Path,
        key: &[u8; 32],
        id: &str,
    ) -> Result<Option<TradeInspection>, Error> {
        Ok(
            Self::read_trade_state_read_only(path, key, id)?.map(|(revision, state)| {
                TradeInspection {
                    revision,
                    risk_first: state["watch_reorg_pending"]["first"] == true,
                    risk_second: state["watch_reorg_pending"]["second"] == true,
                    settlement_fault_first: state["settlement_observation_fault"]["first"] == true,
                    settlement_fault_second: state["settlement_observation_fault"]["second"]
                        == true,
                    secret_recorded: state.get("observed_secret").is_some(),
                    secret_exposure_possible: state["secret_exposure_possible"] == true,
                    recovery_only: state["recovery_only"] == true,
                }
            }),
        )
    }

    pub fn inspect_reveal_dispatch_reviews_read_only(
        path: &Path,
        key: &[u8; 32],
        id: &str,
    ) -> Result<Option<Vec<Value>>, Error> {
        Self::read_trade_state_read_only(path, key, id)?
            .map(|(_, state)| {
                validate_reveal_dispatch_reviews(id, &state)?;
                Ok(state["reveal_dispatch_reviews"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default())
            })
            .transpose()
    }

    pub fn inspect_second_redeem_publication_read_only(
        path: &Path,
        key: &[u8; 32],
        id: &str,
    ) -> Result<Option<Value>, Error> {
        let Some((_, state)) = Self::read_trade_state_read_only(path, key, id)? else {
            return Ok(None);
        };
        validate_second_redeem_publication(id, &state)?;
        Ok(state.get("second_redeem_publication").cloned())
    }

    fn read_trade_state_read_only(
        path: &Path,
        key: &[u8; 32],
        id: &str,
    ) -> Result<Option<(u64, Value)>, Error> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| Error::Storage)?;
        let key_check: String = connection
            .query_row("SELECT key_check FROM journal_meta WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if open_value(key, b"purity-journal-key-v1", &key_check)? != Value::String(KEY_CHECK.into())
        {
            return Err(Error::Storage);
        }
        let row: Option<(u64, String)> = connection
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(key, id)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        row.map(|(revision, encrypted)| {
            let state = open_value(
                key,
                &serde_json::to_vec(&("state", id, revision)).map_err(|_| Error::Storage)?,
                &encrypted,
            )?;
            Ok((revision, state))
        })
        .transpose()
    }
    /// Creates a new guarded journal. The checkpoint store must be protected
    /// independently from the journal file and its WAL.
    pub fn create_guarded<S: CheckpointStore + 'static>(
        path: &Path,
        key: &[u8; 32],
        mut store: S,
    ) -> Result<Self, Error> {
        if store.current()?.is_some() {
            return Err(Error::Conflict);
        }
        let mut file = std::fs::OpenOptions::new();
        file.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        file.open(path).map_err(|_| Error::Storage)?;
        #[cfg(feature = "regtest-fault-injection")]
        store.after_regtest_journal_file_create()?;
        let mut journal = Self::initialize(
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
                .map_err(|_| Error::Storage)?,
            key,
            true,
        )?;
        let digest = journal_digest(&journal.connection, key)?;
        store.compare_and_swap(None, digest)?;
        journal.checkpoint = Some(JournalCheckpoint {
            store: Box::new(store),
            expected: digest,
            quarantined: false,
        });
        Ok(journal)
    }
    /// Refuses to open if the independently stored digest is absent or differs
    /// from the current encrypted journal and outbox snapshot.
    /// Operator release for a guarded commit interrupted after its external
    /// checkpoint began and before SQLite committed. The database must still
    /// equal the checkpoint's previous digest, and the operator names the
    /// pending next digest after confirming on both chains that nothing from
    /// the lost transition was broadcast. A restored older database looks the
    /// same, so the release is never automatic.
    pub fn release_interrupted_commit<S: CheckpointStore + 'static>(
        path: &Path,
        key: &[u8; 32],
        mut store: S,
        pending_next: [u8; 32],
    ) -> Result<(), Error> {
        let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| Error::Storage)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let guard_mode: Option<String> = tx
            .query_row("SELECT mode FROM journal_guard WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        let key_check: String = tx
            .query_row("SELECT key_check FROM journal_meta WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if guard_mode.as_deref() != Some("external-checkpoint-v1")
            || !matches!(
                open_value(key, b"purity-journal-key-v1", &key_check)?.as_str(),
                Some(KEY_CHECK | "purity-journal-key-v1")
            )
        {
            return Err(Error::Conflict);
        }
        let (previous, next) = store.pending_checkpoint()?.ok_or(Error::Conflict)?;
        if next != pending_next
            || store.current()? != Some(previous)
            || journal_digest(&tx, key)? != previous
        {
            return Err(Error::Conflict);
        }
        store.abort_checkpoint(previous, next)
    }

    pub fn open_guarded<S: CheckpointStore + 'static>(
        path: &Path,
        key: &[u8; 32],
        mut store: S,
    ) -> Result<Self, Error> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| Error::Storage)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|_| Error::Storage)?;
        connection
            .execute_batch("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON")
            .map_err(|_| Error::Storage)?;
        loop {
            let tx = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|_| Error::Storage)?;
            let guard_mode: Option<String> = tx
                .query_row("SELECT mode FROM journal_guard WHERE id=1", [], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(|_| Error::Storage)?;
            if guard_mode.as_deref() != Some("external-checkpoint-v1") {
                return Err(Error::Conflict);
            }
            let expected = store.current()?.ok_or(Error::Conflict)?;
            let actual = journal_digest(&tx, key)?;
            if let Some((previous, next)) = store.pending_checkpoint()? {
                if Instant::now() < deadline {
                    drop(tx);
                    std::thread::sleep(Duration::from_millis(10));
                    continue;
                }
                if expected != previous {
                    return Err(Error::Conflict);
                }
                if actual == previous {
                    // An unchanged database can also be a restored old copy
                    // after a committed state transition. Only the exact
                    // writer takeover (which changes no trade state) may be
                    // rolled back automatically.
                    take_over_writer(&tx, key)?;
                    if journal_digest(&tx, key)? != next {
                        return Err(Error::Conflict);
                    }
                    store.abort_checkpoint(previous, next)?;
                } else if actual == next {
                    store.finish_checkpoint(previous, next)?;
                } else {
                    return Err(Error::Conflict);
                }
                drop(tx);
                continue;
            }
            if actual != expected {
                drop(tx);
                if Instant::now() >= deadline {
                    return Err(Error::Conflict);
                }
                std::thread::sleep(Duration::from_millis(10));
                continue;
            }
            let writer_epoch = take_over_writer(&tx, key)?;
            let next = journal_digest(&tx, key)?;
            store.begin_checkpoint(expected, next)?;
            tx.commit().map_err(|_| Error::Storage)?;
            store.finish_checkpoint(expected, next)?;
            return Ok(Self {
                connection,
                key: Zeroizing::new(*key),
                writer_epoch,
                checkpoint: Some(JournalCheckpoint {
                    store: Box::new(store),
                    expected: next,
                    quarantined: false,
                }),
            });
        }
    }
    fn check_checkpoint(&self) -> Result<(), Error> {
        if let Some(checkpoint) = &self.checkpoint {
            if checkpoint.quarantined
                || checkpoint.store.pending_checkpoint()?.is_some()
                || checkpoint.store.current()? != Some(checkpoint.expected)
                || journal_digest(&self.connection, &self.key)? != checkpoint.expected
            {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }
    fn initialize(
        mut connection: Connection,
        key: &[u8; 32],
        guarded: bool,
    ) -> Result<Self, Error> {
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| Error::Storage)?;
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS trades(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, name TEXT); CREATE TABLE IF NOT EXISTS outbox(trade TEXT NOT NULL REFERENCES trades(id), id TEXT NOT NULL, payload TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, name TEXT, PRIMARY KEY(trade,id)); CREATE TABLE IF NOT EXISTS writer_fence(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS journal_meta(id INTEGER PRIMARY KEY CHECK(id=1), key_check TEXT NOT NULL); CREATE TABLE IF NOT EXISTS journal_guard(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode='external-checkpoint-v1'));").map_err(|_|Error::Storage)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        if guarded {
            tx.execute(
                "INSERT INTO journal_guard(id,mode) VALUES(1,'external-checkpoint-v1')",
                [],
            )
            .map_err(|_| Error::Conflict)?;
        } else {
            let guard_mode: Option<String> = tx
                .query_row("SELECT mode FROM journal_guard WHERE id=1", [], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(|_| Error::Storage)?;
            if guard_mode.is_some() {
                return Err(Error::Conflict);
            }
        }
        let writer_epoch = take_over_writer(&tx, key)?;
        tx.commit().map_err(|_| Error::Storage)?;
        Ok(Self {
            connection,
            key: Zeroizing::new(*key),
            writer_epoch,
            checkpoint: None,
        })
    }
    fn current_writer(&self) -> Result<(), Error> {
        self.check_checkpoint()?;
        let current: i64 = self
            .connection
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub fn load(&self, id: &str) -> Result<Option<(u64, Value)>, Error> {
        let r: Option<(u64, String)> = self
            .connection
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, id)?],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        r.map(|(n, s)| {
            open_value(
                &self.key,
                &serde_json::to_vec(&("state", id, n)).map_err(|_| Error::Storage)?,
                &s,
            )
            .map(|v| (n, v))
        })
        .transpose()
    }
    /// Enumerates persisted trades for recovery scheduling after writer takeover.
    /// The caller must still load each trade and use its guarded action entrypoints.
    pub fn recovery_trade_ids(&self) -> Result<Vec<String>, Error> {
        self.current_writer()?;
        let mut query = self
            .connection
            .prepare("SELECT id,name FROM trades")
            .map_err(|_| Error::Storage)?;
        let mut ids = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|_| Error::Storage)?
            .map(|row| {
                let (row, name) = row.map_err(|_| Error::Storage)?;
                open_trade_name(&self.key, &row, &name)
            })
            .collect::<Result<Vec<_>, Error>>()?;
        ids.sort();
        Ok(ids)
    }
    pub(crate) fn ensure_new_trade_namespace(&self) -> Result<(), Error> {
        for trade in self.recovery_trade_ids()? {
            if self
                .load(&trade)?
                .ok_or(Error::Conflict)?
                .1
                .get("restored_revision")
                .is_some()
            {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }
    /// Pauses only the second leg after a second-leg observation failure, so the
    /// first-leg redeem with a recorded secret stays available.
    pub(crate) fn pause_second_watch_leg(&mut self, id: &str) -> Result<(), Error> {
        self.current_writer()?;
        let (revision, mut state) = self.load(id)?.ok_or(Error::Conflict)?;
        if state["watch_reorg_pending"]["second"] == true {
            return Ok(());
        }
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = serde_json::json!({});
        }
        state["watch_reorg_pending"]["second"] = true.into();
        self.commit(id, revision, &state, &[])?;
        Ok(())
    }
    pub(crate) fn pause_both_watch_legs(&mut self, id: &str) -> Result<(), Error> {
        self.current_writer()?;
        let (revision, mut state) = self.load(id)?.ok_or(Error::Conflict)?;
        if state["watch_reorg_pending"]["first"] == true
            && state["watch_reorg_pending"]["second"] == true
        {
            return Ok(());
        }
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = serde_json::json!({});
        }
        state["watch_reorg_pending"]["first"] = true.into();
        state["watch_reorg_pending"]["second"] = true.into();
        self.commit(id, revision, &state, &[])?;
        Ok(())
    }
    pub(crate) fn protect_mixed_spend_history(&mut self, id: &str) -> Result<bool, Error> {
        self.current_writer()?;
        let (revision, mut state) = self.load(id)?.ok_or(Error::Conflict)?;
        if !mixed_spend_history_needs_pause(&state) {
            return Ok(false);
        }
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = serde_json::json!({});
        }
        if !state["settlement_observation_fault"].is_object() {
            state["settlement_observation_fault"] = serde_json::json!({});
        }
        for leg in ["first", "second"] {
            state["watch_reorg_pending"][leg] = true.into();
            state["settlement_observation_fault"][leg] = true.into();
        }
        self.commit(id, revision, &state, &[])?;
        Ok(true)
    }
    pub fn commit(
        &mut self,
        id: &str,
        expected: u64,
        state: &Value,
        actions: &[Action],
    ) -> Result<u64, Error> {
        self.commit_inner(id, expected, state, actions, CommitAuthority::Ordinary)
    }

    pub(crate) fn commit_local_secret(
        &mut self,
        id: &str,
        expected: u64,
        state: &Value,
    ) -> Result<u64, Error> {
        self.commit_inner(id, expected, state, &[], CommitAuthority::LocalSecret)
    }

    pub(crate) fn record_second_redeem_publication(
        &mut self,
        id: &str,
        expected: u64,
        tip: &purity_chain_backends::TipObservation,
        now_utc: u64,
    ) -> Result<u64, Error> {
        let (revision, mut state) = self.load(id)?.ok_or(Error::Conflict)?;
        if revision != expected
            || state["recovery_only"] == true
            || state["secret_exposure_possible"] != true
            || !tip.is_fresh(now_utc, 30)
            || tip.profile != state["watch_plan"]["second"]["chain_profile"]
            || state.get("queued_second_redeem").is_none()
        {
            return Err(Error::Conflict);
        }
        if state.get("second_redeem_publication").is_some() {
            return Ok(revision);
        }
        let queued = &state["queued_second_redeem"];
        state["second_redeem_publication"] = serde_json::json!({
            "version":"1", "source":"mempool",
            "agreement_id":queued["agreement_id"], "txid":queued["txid"],
            "second_outpoint":queued["second_outpoint"], "chain_profile":tip.profile,
            "tip_hash":tip.tip_hash, "tip_height":tip.height.to_string(),
            "tip_mtp":tip.mtp.to_string(), "tip_chainwork":tip.chainwork,
            "observed_at_utc":now_utc.to_string()
        });
        self.commit_inner(
            id,
            expected,
            &state,
            &[],
            CommitAuthority::SecondRedeemPublication,
        )
    }

    pub(crate) fn append_settlement_risk_review(
        &mut self,
        id: &str,
        expected: u64,
        review: &Value,
    ) -> Result<u64, Error> {
        let (revision, mut state) = self.load(id)?.ok_or(Error::Conflict)?;
        if revision != expected
            || !matches!(
                review["kind"].as_str(),
                Some("regtest-settlement-risk-v1" | "regtest-paused-settlement-risk-v1")
            )
            || review["trade_id"] != id
            || review["agreement_id"].as_str().is_none()
            || purity_wire::uint(&review["reviewed_at_utc"]).is_err()
            || !review["evidence"].is_object()
        {
            return Err(Error::Conflict);
        }
        let reviews = state
            .as_object_mut()
            .ok_or(Error::Conflict)?
            .entry("settlement_risk_reviews")
            .or_insert_with(|| serde_json::json!([]))
            .as_array_mut()
            .ok_or(Error::Conflict)?;
        if reviews.len() >= 1024 {
            return Err(Error::Conflict);
        }
        reviews.push(review.clone());
        self.commit_inner(id, expected, &state, &[], CommitAuthority::SettlementReview)
    }

    pub(crate) fn record_maker_inventory_resolution(
        &mut self,
        id: &str,
        expected: u64,
        state: &Value,
    ) -> Result<u64, Error> {
        self.commit_inner(
            id,
            expected,
            state,
            &[],
            CommitAuthority::MakerInventoryResolution,
        )
    }

    fn commit_inner(
        &mut self,
        id: &str,
        expected: u64,
        state: &Value,
        actions: &[Action],
        authority: CommitAuthority,
    ) -> Result<u64, Error> {
        self.check_checkpoint()?;
        if !state.is_object() || expected >= i64::MAX as u64 {
            return Err(Error::Conflict);
        }
        if actions
            .iter()
            .any(|action| matches!(action.payload["type"].as_str(), Some("TAKE" | "ACCEPT")))
        {
            self.ensure_new_trade_namespace()?;
        }
        if matches!(authority, CommitAuthority::RecoveryAuthorization)
            && (self.checkpoint.is_none()
                || state["recovery_authorizations"]
                    .as_array()
                    .and_then(|records| records.last())
                    .is_none_or(|record| {
                        purity_wire::uint(&record["body"]["journal_revision"]).ok()
                            != Some(expected)
                            || purity_wire::uint(&record["body"]["writer_epoch"]).ok()
                                != u64::try_from(self.writer_epoch).ok()
                    }))
        {
            return Err(Error::Conflict);
        }
        if matches!(authority, CommitAuthority::EmergencyRefund)
            && (self.checkpoint.is_none()
                || !actions.is_empty()
                || state["emergency_refunds"]
                    .as_array()
                    .and_then(|r| r.last())
                    .is_none_or(|r| {
                        purity_wire::uint(&r["body"]["journal_revision"]).ok() != Some(expected)
                            || purity_wire::uint(&r["body"]["writer_epoch"]).ok()
                                != u64::try_from(self.writer_epoch).ok()
                    }))
        {
            return Err(Error::Conflict);
        }
        if matches!(authority, CommitAuthority::EmergencyFirstRedeem)
            && (self.checkpoint.is_none()
                || !actions.is_empty()
                || purity_wire::uint(&state["emergency_first_redeem"]["body"]["journal_revision"])
                    .ok()
                    != Some(expected)
                || purity_wire::uint(&state["emergency_first_redeem"]["body"]["writer_epoch"]).ok()
                    != u64::try_from(self.writer_epoch).ok())
        {
            return Err(Error::Conflict);
        }
        if matches!(authority, CommitAuthority::EmergencyFundingCancel)
            && (self.checkpoint.is_none()
                || !actions.is_empty()
                || purity_wire::uint(
                    &state["emergency_funding_cancel"]["body"]["journal_revision"],
                )
                .ok()
                    != Some(expected)
                || purity_wire::uint(&state["emergency_funding_cancel"]["body"]["writer_epoch"])
                    .ok()
                    != u64::try_from(self.writer_epoch).ok())
        {
            return Err(Error::Conflict);
        }
        if matches!(authority, CommitAuthority::ElectrumSubmission(_))
            && (self.checkpoint.is_none() || !actions.is_empty())
        {
            return Err(Error::Conflict);
        }
        if matches!(
            authority,
            CommitAuthority::EmergencyFundingCancelReplacement
        ) {
            let body = &state["emergency_funding_cancel_replacements"]
                .as_array()
                .and_then(|v| v.last())
                .ok_or(Error::Conflict)?["body"];
            if self.checkpoint.is_none()
                || !actions.is_empty()
                || purity_wire::uint(&body["journal_revision"]).ok() != Some(expected)
                || purity_wire::uint(&body["writer_epoch"]).ok()
                    != u64::try_from(self.writer_epoch).ok()
            {
                return Err(Error::Conflict);
            }
        }
        if state["recovery_only"] == true && !actions.is_empty() {
            return Err(Error::Conflict);
        }
        if state["kind"] == "maker_order_v1"
            && state["inventory"]["closed"] == true
            && !actions.is_empty()
        {
            return Err(Error::Conflict);
        }
        let restoring = expected == 0
            && state["recovery_only"] == true
            && matches!(authority, CommitAuthority::RecoveryImport);
        if expected == 0
            && !restoring
            && (state["recovery_only"] == true
                || state.get("restored_revision").is_some()
                || state.get("recovery_pending_actions").is_some())
        {
            return Err(Error::Conflict);
        }
        emergency_first_redeem::validate_state(id, state)?;
        emergency_refund::validate_state(id, state)?;
        emergency_funding_cancel::validate_state(id, state)?;
        if expected == 0 {
            for action in electrum_submission::ElectrumAction::ALL {
                electrum_submission::validate_transition(action, None, state, restoring, false)?;
            }
            emergency_first_redeem::validate_transition(None, state, restoring, false)?;
            emergency_refund::validate_transition(None, state, restoring, false)?;
            emergency_funding_cancel::validate_transition(None, state, restoring, false)?;
            emergency_funding_cancel::validate_replacement_transition(
                None, state, restoring, false,
            )?;
        }
        recovery_authorization::validate_state(id, state)?;
        if expected == 0 {
            recovery_authorization::validate_transition(None, state, actions, restoring, false)?;
        }
        local_secret::validate_state(id, state)?;
        receipt_proposal::validate_state(id, state)?;
        peer_public_receipt::validate_state(id, state)?;
        local_receipt::validate_state(id, state)?;
        public_receipt::validate_state(id, state)?;
        public_receipt_transport::validate_state(id, state)?;
        if expected == 0 {
            public_receipt_transport::validate_transition(None, state, actions, restoring, false)?;
            public_receipt::validate_transition(None, state, actions, restoring, false)?;
        }
        if expected == 0 {
            local_receipt::validate_transition(None, state, actions, restoring, false)?;
        }
        if expected == 0 {
            peer_public_receipt::validate_transition(None, state, actions, restoring, false)?;
            receipt_proposal::validate_transition(None, state, actions, restoring, false)?;
        }
        if expected == 0 {
            local_secret::validate_transition(
                id,
                None,
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::LocalSecret),
            )?;
        }
        let _ = validate_transcript_against_state(id, state)?;
        funding_notice::validate_local_funding_notice(id, state)?;
        if expected == 0 && !restoring && state.get("local_funding_notice_event").is_some() {
            return Err(Error::Conflict);
        }
        validate_exposure_record(id, state)?;
        validate_second_redeem_preparation_record(id, state)?;
        validate_observed_secret_record(id, state)?;
        validate_observed_secret_source_confirmation(state)?;
        validate_queued_first_redeem_record(id, state)?;
        validate_first_redeem_replacements_record(state)?;
        validate_queued_second_redeem_record(id, state)?;
        validate_second_redeem_replacements_record(id, state)?;
        validate_second_redeem_publication(id, state)?;
        if expected == 0 && !restoring && state.get("second_redeem_publication").is_some() {
            return Err(Error::Conflict);
        }
        validate_reveal_dispatch_reviews(id, state)?;
        validate_refund_attempts_record(id, state)?;
        validate_funding_cpfp_attempts_record(id, state)?;
        validate_secret_scan_cursor(id, state)?;
        validate_htlc_funding_history(state)?;
        validate_htlc_spend_history(state)?;
        validate_settlement_spend_tip_anchor(state)?;
        validate_cancel_history_risk(state)?;
        if let Some(pending) = state.get("watch_reorg_pending") {
            let flags = pending.as_object().ok_or(Error::Conflict)?;
            if flags.is_empty()
                || flags.len() > 2
                || flags.iter().any(|(leg, value)| {
                    !matches!(leg.as_str(), "first" | "second") || !value.is_boolean()
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(faults) = state.get("settlement_observation_fault") {
            let faults = faults.as_object().ok_or(Error::Conflict)?;
            if faults.is_empty()
                || faults.len() > 2
                || faults.iter().any(|(leg, value)| {
                    !matches!(leg.as_str(), "first" | "second")
                        || !value.is_boolean()
                        || (value == true && state["watch_reorg_pending"][leg] != true)
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(hits) = state.get("watch_hits") {
            if hits.as_array().is_none_or(|items| items.len() > 10_000) {
                return Err(Error::Conflict);
            }
        }
        if let Some(reviews) = state.get("watch_risk_reviews") {
            if !reviews.is_array() || reviews.as_array().is_some_and(|items| items.len() > 1024) {
                return Err(Error::Conflict);
            }
            if expected == 0 && !restoring {
                return Err(Error::Conflict);
            }
        }
        if let Some(reviews) = state.get("settlement_risk_reviews") {
            if reviews
                .as_array()
                .is_none_or(|items| items.is_empty() || items.len() > 1024)
                || expected == 0 && !restoring
            {
                return Err(Error::Conflict);
            }
        }
        let ready_event_id = if state["ready_sent"] == true {
            let event = state.get("ready_event").ok_or(Error::Conflict)?;
            let verified = verify_ready_event(event, id)?;
            if state["ready_event_id"] != verified.id() || state["watch_installed"] != true {
                return Err(Error::Conflict);
            }
            validate_watch_plan(event, &state["watch_plan"])?;
            Some(verified.id().to_owned())
        } else {
            None
        };
        if let Some(peer) = state.get("peer_ready_event") {
            let verified = verify_ready_event(peer, id)?;
            if state["peer_ready_event_id"] != verified.id()
                || state["ready_sent"] != true
                || peer["author_pubkey"] == state["ready_event"]["author_pubkey"]
                || peer["payload"]["agreement_id"]
                    != state["ready_event"]["payload"]["agreement_id"]
                || peer["payload"]["sender_role"] == state["ready_event"]["payload"]["sender_role"]
            {
                return Err(Error::Conflict);
            }
        } else if state.get("peer_ready_event_id").is_some() {
            return Err(Error::Conflict);
        }
        if let Some(abort) = state.get("peer_abort_event") {
            let created = purity_wire::uint(&abort["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(abort).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            if verified.kind() != "ABORT"
                || state["peer_abort_event_id"] != verified.id()
                || state["ready_sent"] != true
                || verified.author() == state["ready_event"]["author_pubkey"]
                || (state.get("peer_ready_event").is_some()
                    && verified.author() != state["peer_ready_event"]["author_pubkey"])
                || abort["payload"]["trade_id"] != id
                || abort["payload"]["agreement_id"]
                    != state["ready_event"]["payload"]["agreement_id"]
                || abort["network_context"] != state["ready_event"]["network_context"]
            {
                return Err(Error::Conflict);
            }
        } else if state.get("peer_abort_event_id").is_some() {
            return Err(Error::Conflict);
        }
        if let Some(abort) = state.get("local_abort_event") {
            let created = purity_wire::uint(&abort["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(abort).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            let transcript = if state["ready_sent"] != true {
                Some(validate_transcript_against_state(id, state)?.ok_or(Error::Conflict)?)
            } else {
                None
            };
            let author = transcript
                .as_ref()
                .map(|events| events[0].author())
                .or_else(|| state["ready_event"]["author_pubkey"].as_str())
                .ok_or(Error::Conflict)?;
            let context = transcript
                .as_ref()
                .map(|events| &events[0].value()["network_context"])
                .unwrap_or(&state["ready_event"]["network_context"]);
            let agreement_id = transcript
                .as_ref()
                .map(|events| &events[2].value()["payload"]["agreement_id"])
                .unwrap_or(&state["ready_event"]["payload"]["agreement_id"]);
            if verified.kind() != "ABORT"
                || state["local_abort_event_id"] != verified.id()
                || verified.author() != author
                || abort["payload"]["trade_id"] != id
                || abort["payload"]["agreement_id"] != *agreement_id
                || abort["network_context"] != *context
                || (expected == 0 && !restoring)
            {
                return Err(Error::Conflict);
            }
        } else if state.get("local_abort_event_id").is_some() {
            return Err(Error::Conflict);
        }
        if let Some(ack) = state.get("peer_abort_ack_event") {
            let created = purity_wire::uint(&ack["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(ack).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            if verified.kind() != "ABORT_ACK"
                || state["peer_abort_ack_event_id"] != verified.id()
                || state.get("local_abort_event").is_none()
                || verified.author() == state["ready_event"]["author_pubkey"]
                || (state.get("peer_ready_event").is_some()
                    && verified.author() != state["peer_ready_event"]["author_pubkey"])
                || ack["payload"]["trade_id"] != id
                || ack["payload"]["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
                || ack["payload"]["abort_id"] != state["local_abort_event_id"]
                || ack["network_context"] != state["ready_event"]["network_context"]
            {
                return Err(Error::Conflict);
            }
        } else if state.get("peer_abort_ack_event_id").is_some() {
            return Err(Error::Conflict);
        }
        if let Some(ack) = state.get("local_abort_ack_event") {
            let created = purity_wire::uint(&ack["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(ack).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            if verified.kind() != "ABORT_ACK"
                || state["local_abort_ack_event_id"] != verified.id()
                || state.get("peer_abort_event").is_none()
                || verified.author() != state["ready_event"]["author_pubkey"]
                || ack["payload"]["trade_id"] != id
                || ack["payload"]["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
                || ack["payload"]["abort_id"] != state["peer_abort_event_id"]
                || ack["network_context"] != state["ready_event"]["network_context"]
                || (expected == 0 && !restoring)
            {
                return Err(Error::Conflict);
            }
        } else if state.get("local_abort_ack_event_id").is_some() {
            return Err(Error::Conflict);
        }
        if let Some(notice) = state.get("first_funding_notice_event") {
            let created = purity_wire::uint(&notice["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(notice).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            let outpoint = state["first_funding_outpoint"]
                .as_object()
                .ok_or(Error::Conflict)?;
            if verified.kind() != "FUNDING_NOTICE"
                || state["first_funding_notice_event_id"] != verified.id()
                || state["ready_event"]["payload"]["sender_role"] != "Participant"
                || verified.author() != state["peer_ready_event"]["author_pubkey"]
                || notice["network_context"] != state["ready_event"]["network_context"]
                || notice["payload"]["trade_id"] != id
                || notice["payload"]["agreement_id"]
                    != state["ready_event"]["payload"]["agreement_id"]
                || notice["payload"]["leg"] != "first"
                || notice["payload"]["ready_events"]
                    != serde_json::json!([state["peer_ready_event"], state["ready_event"]])
                || outpoint.len() != 2
                || outpoint.get("txid") != Some(&notice["payload"]["txid"])
                || outpoint.get("vout") != Some(&notice["payload"]["vout"])
            {
                return Err(Error::Conflict);
            }
        } else if state.get("first_funding_notice_event_id").is_some()
            || state.get("first_funding_outpoint").is_some()
        {
            return Err(Error::Conflict);
        }
        if let Some(confirmed) = state.get("peer_first_funding_confirmation") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            let vout = purity_wire::uint(&confirmed["vout"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 7
                || state["ready_event"]["payload"]["sender_role"] != "Participant"
                || state.get("first_funding_notice_event").is_none()
                || confirmed["agreement_id"] != state["watch_plan"]["agreement_id"]
                || confirmed["txid"] != state["first_funding_outpoint"]["txid"]
                || confirmed["vout"] != state["first_funding_outpoint"]["vout"]
                || Txid::from_str(confirmed["txid"].as_str().ok_or(Error::Conflict)?).is_err()
                || vout > u64::from(u32::MAX)
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(notice) = state.get("peer_second_funding_notice") {
            let created = purity_wire::uint(&notice["created_at"]).map_err(|_| Error::Conflict)?;
            let verified = purity_wire::verify(
                &serde_json::to_vec(notice).map_err(|_| Error::Conflict)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| Error::Conflict)?;
            let outpoint = state["peer_second_funding_outpoint"]
                .as_object()
                .ok_or(Error::Conflict)?;
            let script = hex::decode(
                state["watch_plan"]["second"]["script_pubkey"]
                    .as_str()
                    .ok_or(Error::Conflict)?,
            )
            .map_err(|_| Error::Conflict)?;
            let txid = Txid::from_str(notice["payload"]["txid"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            let vout =
                purity_wire::uint(&notice["payload"]["vout"]).map_err(|_| Error::Conflict)?;
            if verified.kind() != "FUNDING_NOTICE"
                || state["peer_second_funding_notice_id"] != verified.id()
                || state["ready_event"]["payload"]["sender_role"] != "Initiator"
                || state["peer_ready_event"]["payload"]["sender_role"] != "Participant"
                || verified.author() != state["peer_ready_event"]["author_pubkey"]
                || state["funding_released"] != true
                || notice["network_context"] != state["ready_event"]["network_context"]
                || notice["payload"]["trade_id"] != id
                || notice["payload"]["agreement_id"] != state["watch_plan"]["agreement_id"]
                || notice["payload"]["leg"] != "second"
                || notice["payload"]["ready_events"]
                    != serde_json::json!([state["ready_event"], state["peer_ready_event"]])
                || notice["payload"]["txid"] != txid.to_string()
                || vout > u64::from(u32::MAX)
                || outpoint.len() != 2
                || outpoint.get("txid") != Some(&notice["payload"]["txid"])
                || outpoint.get("vout") != Some(&notice["payload"]["vout"])
                || script.len() != 34
                || script[0..2] != [0x00, 0x20]
                || notice["payload"]["script_hash"] != hex::encode(&script[2..])
            {
                return Err(Error::Conflict);
            }
        } else if state.get("peer_second_funding_notice_id").is_some()
            || state.get("peer_second_funding_outpoint").is_some()
        {
            return Err(Error::Conflict);
        }
        let frozen = state.get("frozen_funding");
        if state.get("staged_at_utc").is_some()
            && (frozen.is_none() || purity_wire::uint(&state["staged_at_utc"]).is_err())
        {
            return Err(Error::Conflict);
        }
        if state["funding_released"] == true && frozen.is_none() {
            return Err(Error::Conflict);
        }
        if state.get("funding_input_locators").is_some() && frozen.is_none() {
            return Err(Error::Conflict);
        }
        if let Some(record) = frozen {
            let fields = record.as_object().ok_or(Error::Conflict)?;
            let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
            let prevouts = record["prevouts"].as_array().ok_or(Error::Conflict)?;
            if fields.len() != 3 || raw.len() > 2_000_000 || prevouts.is_empty() {
                return Err(Error::Conflict);
            }
            let bytes = hex::decode(raw).map_err(|_| Error::Conflict)?;
            let tx: Transaction = deserialize(&bytes).map_err(|_| Error::Conflict)?;
            if tx.compute_txid().to_string() != record["txid"]
                || tx.input.len() != prevouts.len()
                || tx.input.iter().any(|input| {
                    !input.script_sig.is_empty()
                        || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
                        || input.witness.len() != 2
                })
            {
                return Err(Error::Conflict);
            }
            let secp = Secp256k1::verification_only();
            for (index, (input, prevout)) in tx.input.iter().zip(prevouts).enumerate() {
                let amount =
                    purity_wire::uint(&prevout["amount_sat"]).map_err(|_| Error::Conflict)?;
                if prevout.as_object().map(|v| v.len()) != Some(4)
                    || prevout["txid"] != input.previous_output.txid.to_string()
                    || purity_wire::uint(&prevout["vout"]).ok()
                        != Some(u64::from(input.previous_output.vout))
                    || amount == 0
                {
                    return Err(Error::Conflict);
                }
                let script = hex::decode(prevout["script_pubkey"].as_str().ok_or(Error::Conflict)?)
                    .map_err(|_| Error::Conflict)?;
                let script = ScriptBuf::from_bytes(script);
                let witness = input.witness.iter().collect::<Vec<_>>();
                let signature = bitcoin::ecdsa::Signature::from_slice(witness[0])
                    .map_err(|_| Error::Conflict)?;
                let pubkey = PublicKey::from_slice(witness[1]).map_err(|_| Error::Conflict)?;
                if !script.is_p2wpkh()
                    || !pubkey.compressed
                    || signature.sighash_type != EcdsaSighashType::All
                    || ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().map_err(|_| Error::Conflict)?)
                        != script
                {
                    return Err(Error::Conflict);
                }
                let sighash = SighashCache::new(&tx)
                    .p2wpkh_signature_hash(
                        index,
                        &script,
                        Amount::from_sat(amount),
                        EcdsaSighashType::All,
                    )
                    .map_err(|_| Error::Conflict)?;
                secp.verify_ecdsa(
                    &Message::from_digest(sighash.to_byte_array()),
                    &signature.signature,
                    &pubkey.inner,
                )
                .map_err(|_| Error::Conflict)?;
            }
            if let Some(locators) = state.get("funding_input_locators") {
                let (own, other) = match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => ("first", "second"),
                    Some("Participant") => ("second", "first"),
                    _ => return Err(Error::Conflict),
                };
                let inputs = locators["inputs"].as_array().ok_or(Error::Conflict)?;
                if locators.as_object().map(|fields| fields.len()) != Some(5)
                    || locators["version"] != "1"
                    || locators["funding_txid"] != record["txid"]
                    || locators["intended_profile"] != state["watch_plan"][own]["chain_profile"]
                    || locators["opposite_profile"] != state["watch_plan"][other]["chain_profile"]
                    || inputs.len() != tx.input.len()
                {
                    return Err(Error::Conflict);
                }
                for (input, locator) in tx.input.iter().zip(inputs) {
                    let root_txid =
                        Txid::from_str(locator["root_txid"].as_str().ok_or(Error::Conflict)?)
                            .map_err(|_| Error::Conflict)?;
                    let mut height =
                        purity_wire::uint(&locator["root_height"]).map_err(|_| Error::Conflict)?;
                    let root_vout = u32::try_from(
                        purity_wire::uint(&locator["root_vout"]).map_err(|_| Error::Conflict)?,
                    )
                    .map_err(|_| Error::Conflict)?;
                    let mut terminal = OutPoint::new(root_txid, root_vout);
                    let steps = locator["steps"].as_array().ok_or(Error::Conflict)?;
                    if locator.as_object().map(|fields| fields.len()) != Some(7)
                        || locator["outpoint"] != input.previous_output.to_string()
                        || locator["root_txid"] != root_txid.to_string()
                        || height == 0
                        || locator["intended_root_block"] == locator["opposite_root_block"]
                    {
                        return Err(Error::Conflict);
                    }
                    for name in ["intended_root_block", "opposite_root_block"] {
                        let hash =
                            BlockHash::from_str(locator[name].as_str().ok_or(Error::Conflict)?)
                                .map_err(|_| Error::Conflict)?;
                        if locator[name] != hash.to_string() {
                            return Err(Error::Conflict);
                        }
                    }
                    for (index, step) in steps.iter().enumerate() {
                        let txid = Txid::from_str(step["txid"].as_str().ok_or(Error::Conflict)?)
                            .map_err(|_| Error::Conflict)?;
                        let hash = BlockHash::from_str(
                            step["block_hash"].as_str().ok_or(Error::Conflict)?,
                        )
                        .map_err(|_| Error::Conflict)?;
                        let next_height =
                            purity_wire::uint(&step["height"]).map_err(|_| Error::Conflict)?;
                        let vout = u32::try_from(
                            purity_wire::uint(&step["next_output_vout"])
                                .map_err(|_| Error::Conflict)?,
                        )
                        .map_err(|_| Error::Conflict)?;
                        if step.as_object().map(|fields| fields.len()) != Some(4)
                            || step["txid"] != txid.to_string()
                            || step["block_hash"] != hash.to_string()
                            || next_height < height
                            || (index == 0 && next_height - height < 100)
                        {
                            return Err(Error::Conflict);
                        }
                        height = next_height;
                        terminal = OutPoint::new(txid, vout);
                    }
                    if terminal != input.previous_output {
                        return Err(Error::Conflict);
                    }
                }
            }
        }
        if state["funding_cancel_requested"] == true {
            let record = state["funding_cancel_record"]
                .as_object()
                .ok_or(Error::Conflict)?;
            let funding_txid = frozen
                .and_then(|value| value["txid"].as_str())
                .ok_or(Error::Conflict)?;
            let requested = purity_wire::uint(&state["funding_cancel_record"]["requested_at_utc"])
                .map_err(|_| Error::Conflict)?;
            let cutoff = purity_wire::uint(&state["funding_cancel_record"]["cutoff_utc"])
                .map_err(|_| Error::Conflict)?;
            let abort_trigger = if record.len() == 5 {
                let abort_id = record
                    .get("abort_event_id")
                    .and_then(Value::as_str)
                    .ok_or(Error::Conflict)?;
                let abort = if state["local_abort_event_id"] == abort_id {
                    state.get("local_abort_event")
                } else if state["peer_abort_event_id"] == abort_id {
                    state.get("peer_abort_event")
                } else {
                    None
                }
                .ok_or(Error::Conflict)?;
                let created =
                    purity_wire::uint(&abort["created_at"]).map_err(|_| Error::Conflict)?;
                state["funding_released"] == true && requested >= created
            } else {
                false
            };
            if (record.len() != 4 && record.len() != 5)
                || record.get("agreement_id") != state["ready_event"]["payload"].get("agreement_id")
                || record.get("funding_txid").and_then(Value::as_str) != Some(funding_txid)
                || (record.len() == 4 && requested < cutoff)
                || (record.len() == 5 && !abort_trigger)
                || state["secret_exposure_possible"] == true
            {
                return Err(Error::Conflict);
            }
        } else if state.get("funding_cancel_record").is_some() {
            return Err(Error::Conflict);
        }
        let cancel_replacements = state
            .get("funding_cancel_replacements")
            .map(|value| value.as_array().ok_or(Error::Conflict))
            .transpose()?;
        if cancel_replacements.is_some() && state.get("funding_cancel").is_none() {
            return Err(Error::Conflict);
        }
        if let Some(first_cancel) = state.get("funding_cancel") {
            let mut previous_cancel: Option<&Value> = None;
            for cancel in
                std::iter::once(first_cancel).chain(cancel_replacements.into_iter().flatten())
            {
                let fields = cancel.as_object().ok_or(Error::Conflict)?;
                let frozen = frozen.ok_or(Error::Conflict)?;
                let original_raw = hex::decode(frozen["raw_hex"].as_str().ok_or(Error::Conflict)?)
                    .map_err(|_| Error::Conflict)?;
                let original: Transaction =
                    deserialize(&original_raw).map_err(|_| Error::Conflict)?;
                let raw = cancel["raw_hex"].as_str().ok_or(Error::Conflict)?;
                let bytes = hex::decode(raw).map_err(|_| Error::Conflict)?;
                let signed: Transaction = deserialize(&bytes).map_err(|_| Error::Conflict)?;
                let records = frozen["prevouts"].as_array().ok_or(Error::Conflict)?;
                let fee = purity_wire::uint(&cancel["fee_sat"]).map_err(|_| Error::Conflict)?;
                let max_fee =
                    purity_wire::uint(&cancel["max_fee_sat"]).map_err(|_| Error::Conflict)?;
                let min_step = purity_wire::uint(&cancel["min_fee_increment_sat"])
                    .map_err(|_| Error::Conflict)?;
                if state["funding_cancel_requested"] != true
                    || fields.len() != if previous_cancel.is_some() { 8 } else { 7 }
                    || raw.len() > 2_000_000
                    || bitcoin::consensus::serialize(&signed) != bytes
                    || cancel["agreement_id"] != state["funding_cancel_record"]["agreement_id"]
                    || cancel["original_txid"] != original.compute_txid().to_string()
                    || cancel["txid"] != signed.compute_txid().to_string()
                    || signed.version != bitcoin::transaction::Version::TWO
                    || signed.lock_time != bitcoin::absolute::LockTime::ZERO
                    || signed.input.len() != original.input.len()
                    || records.len() != original.input.len()
                    || signed.output.len() != 1
                    || !signed.output[0].script_pubkey.is_p2wpkh()
                    || signed.output[0].value.to_sat() < 546
                    || fee == 0
                    || min_step == 0
                    || fee > max_fee
                {
                    return Err(Error::Conflict);
                }
                let mut total_in = 0u64;
                let mut return_owned = false;
                let secp = Secp256k1::verification_only();
                for (index, ((input, original_input), record)) in signed
                    .input
                    .iter()
                    .zip(&original.input)
                    .zip(records)
                    .enumerate()
                {
                    let amount =
                        purity_wire::uint(&record["amount_sat"]).map_err(|_| Error::Conflict)?;
                    let script = ScriptBuf::from_bytes(
                        hex::decode(record["script_pubkey"].as_str().ok_or(Error::Conflict)?)
                            .map_err(|_| Error::Conflict)?,
                    );
                    let witness = input.witness.iter().collect::<Vec<_>>();
                    if input.previous_output != original_input.previous_output
                        || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
                        || !input.script_sig.is_empty()
                        || witness.len() != 2
                        || !script.is_p2wpkh()
                    {
                        return Err(Error::Conflict);
                    }
                    let signature = bitcoin::ecdsa::Signature::from_slice(witness[0])
                        .map_err(|_| Error::Conflict)?;
                    let pubkey = PublicKey::from_slice(witness[1]).map_err(|_| Error::Conflict)?;
                    let mut normalized = signature.signature;
                    normalized.normalize_s();
                    if !pubkey.compressed
                        || signature.sighash_type != EcdsaSighashType::All
                        || normalized != signature.signature
                        || ScriptBuf::new_p2wpkh(
                            &pubkey.wpubkey_hash().map_err(|_| Error::Conflict)?,
                        ) != script
                    {
                        return Err(Error::Conflict);
                    }
                    let hash = SighashCache::new(&signed)
                        .p2wpkh_signature_hash(
                            index,
                            &script,
                            Amount::from_sat(amount),
                            EcdsaSighashType::All,
                        )
                        .map_err(|_| Error::Conflict)?;
                    secp.verify_ecdsa(
                        &Message::from_digest(hash.to_byte_array()),
                        &signature.signature,
                        &pubkey.inner,
                    )
                    .map_err(|_| Error::Conflict)?;
                    total_in = total_in.checked_add(amount).ok_or(Error::Conflict)?;
                    return_owned |= script == signed.output[0].script_pubkey;
                }
                let original_out = original
                    .output
                    .iter()
                    .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
                    .ok_or(Error::Conflict)?;
                let original_fee = total_in.checked_sub(original_out).ok_or(Error::Conflict)?;
                if !return_owned
                    || total_in.checked_sub(signed.output[0].value.to_sat()) != Some(fee)
                    || fee < original_fee.checked_add(min_step).ok_or(Error::Conflict)?
                {
                    return Err(Error::Conflict);
                }
                if let Some(previous) = previous_cancel {
                    let previous_fee =
                        purity_wire::uint(&previous["fee_sat"]).map_err(|_| Error::Conflict)?;
                    let previous_increment = purity_wire::uint(&previous["min_fee_increment_sat"])
                        .map_err(|_| Error::Conflict)?;
                    let previous_raw =
                        hex::decode(previous["raw_hex"].as_str().ok_or(Error::Conflict)?)
                            .map_err(|_| Error::Conflict)?;
                    let previous_tx: Transaction =
                        deserialize(&previous_raw).map_err(|_| Error::Conflict)?;
                    if cancel["previous_txid"] != previous["txid"]
                        || signed.output[0].script_pubkey != previous_tx.output[0].script_pubkey
                        || fee
                            < previous_fee
                                .checked_add(previous_increment.max(min_step))
                                .ok_or(Error::Conflict)?
                    {
                        return Err(Error::Conflict);
                    }
                }
                previous_cancel = Some(cancel);
            }
        }
        if let Some(confirmed) = state.get("funding_cancel_original_confirmed") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 6
                || state.get("funding_cancel").is_none()
                || confirmed["agreement_id"] != state["funding_cancel_record"]["agreement_id"]
                || confirmed["original_txid"] != state["funding_cancel"]["original_txid"]
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(confirmed) = state.get("funding_confirmation") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 6
                || state["funding_released"] != true
                || confirmed["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
                || confirmed["txid"] != state["frozen_funding"]["txid"]
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(confirmed) = state.get("peer_second_funding_confirmation") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            let vout = purity_wire::uint(&confirmed["vout"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 7
                || state["ready_event"]["payload"]["sender_role"] != "Initiator"
                || state["funding_released"] != true
                || state.get("peer_second_funding_notice").is_none()
                || confirmed["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
                || confirmed["txid"] != state["peer_second_funding_outpoint"]["txid"]
                || confirmed["vout"] != state["peer_second_funding_outpoint"]["vout"]
                || Txid::from_str(confirmed["txid"].as_str().ok_or(Error::Conflict)?).is_err()
                || vout > u64::from(u32::MAX)
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(confirmed) = state.get("second_redeem_confirmation") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 6
                || state["secret_exposure_possible"] != true
                || state.get("queued_second_redeem").is_none()
                || confirmed["agreement_id"] != state["exposure_record"]["agreement_id"]
                || confirmed["txid"] != state["queued_second_redeem"]["txid"]
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(orphaned) = state.get("second_redeem_orphaned") {
            let fields = orphaned.as_object().ok_or(Error::Conflict)?;
            if fields.len() != 3
                || state["secret_exposure_possible"] != true
                || state["watch_reorg_pending"]["second"] != true
                || state.get("queued_second_redeem").is_none()
                || orphaned["agreement_id"] != state["exposure_record"]["agreement_id"]
                || orphaned["txid"] != state["queued_second_redeem"]["txid"]
                || BlockHash::from_str(orphaned["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(confirmed) = state.get("first_redeem_confirmation") {
            let fields = confirmed.as_object().ok_or(Error::Conflict)?;
            let height =
                purity_wire::uint(&confirmed["tip_height"]).map_err(|_| Error::Conflict)?;
            let confirmations =
                purity_wire::uint(&confirmed["confirmations"]).map_err(|_| Error::Conflict)?;
            if fields.len() != 6
                || state.get("queued_first_redeem").is_none()
                || confirmed["agreement_id"] != state["queued_first_redeem"]["agreement_id"]
                || confirmed["txid"] != state["queued_first_redeem"]["txid"]
                || BlockHash::from_str(confirmed["block_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || BlockHash::from_str(confirmed["tip_hash"].as_str().ok_or(Error::Conflict)?)
                    .is_err()
                || confirmations == 0
                || confirmations > height.saturating_add(1)
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(confirmed) = state.get("refund_confirmed_blocks") {
            let records = confirmed.as_object().ok_or(Error::Conflict)?;
            let attempts = state["refund_attempts"].as_array().ok_or(Error::Conflict)?;
            for (txid, block) in records {
                if Txid::from_str(txid).is_err()
                    || BlockHash::from_str(block.as_str().ok_or(Error::Conflict)?).is_err()
                    || !attempts
                        .iter()
                        .any(|attempt| attempt["txid"] == txid.as_str())
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(confirmed) = state.get("funding_cpfp_confirmed_blocks") {
            let blocks = confirmed.as_object().ok_or(Error::Conflict)?;
            let attempts = state["funding_cpfp_attempts"]
                .as_array()
                .ok_or(Error::Conflict)?;
            for (txid, block) in blocks {
                if Txid::from_str(txid).is_err()
                    || BlockHash::from_str(block.as_str().ok_or(Error::Conflict)?).is_err()
                    || !attempts
                        .iter()
                        .any(|attempt| attempt["txid"] == txid.as_str())
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(confirmed) = state.get("funding_cancel_confirmed_blocks") {
            let blocks = confirmed.as_object().ok_or(Error::Conflict)?;
            let first = state.get("funding_cancel").ok_or(Error::Conflict)?;
            let replacements = state["funding_cancel_replacements"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            for (txid, block) in blocks {
                if Txid::from_str(txid).is_err()
                    || BlockHash::from_str(block.as_str().ok_or(Error::Conflict)?).is_err()
                    || !std::iter::once(first)
                        .chain(replacements.iter())
                        .any(|candidate| candidate["txid"] == txid.as_str())
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(confirmed) = state.get("first_redeem_confirmed_blocks") {
            let records = confirmed.as_object().ok_or(Error::Conflict)?;
            let replacements = state["first_redeem_replacements"]
                .as_array()
                .ok_or(Error::Conflict)?;
            for (txid, block) in records {
                if Txid::from_str(txid).is_err()
                    || BlockHash::from_str(block.as_str().ok_or(Error::Conflict)?).is_err()
                    || (state["first_redeem_confirmation"]["txid"] == txid.as_str()
                        && state["first_redeem_confirmation"]["block_hash"] != *block)
                    || state["queued_first_redeem"]["txid"] != txid.as_str()
                        && !replacements
                            .iter()
                            .any(|record| record["txid"] == txid.as_str())
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(confirmed) = state.get("second_redeem_confirmed_blocks") {
            let records = confirmed.as_object().ok_or(Error::Conflict)?;
            let original_confirmation = state["second_redeem_confirmation"]["txid"].as_str();
            let count = records.len()
                + usize::from(
                    original_confirmation.is_some_and(|txid| !records.contains_key(txid)),
                );
            if count > 1 && state["watch_reorg_pending"]["second"] != true {
                return Err(Error::Conflict);
            }
            let replacements = state["second_redeem_replacements"]
                .as_array()
                .ok_or(Error::Conflict)?;
            for (txid, block) in records {
                if Txid::from_str(txid).is_err()
                    || BlockHash::from_str(block.as_str().ok_or(Error::Conflict)?).is_err()
                    || (state["second_redeem_confirmation"]["txid"] == txid.as_str()
                        && state["second_redeem_confirmation"]["block_hash"] != *block)
                    || state["queued_second_redeem"]["txid"] != txid.as_str()
                        && !replacements
                            .iter()
                            .any(|record| record["txid"] == txid.as_str())
                {
                    return Err(Error::Conflict);
                }
            }
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let old: Option<(u64, String)> = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, id)?],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        if old.as_ref().map_or(0, |x| x.0) != expected {
            return Err(Error::Conflict);
        }
        if old.is_none() {
            negotiation::validate_transition(id, None, state, actions, restoring)?;
            maker::validate_inventory_transition(id, None, state, restoring, false)?;
        }
        let mut prior_ready = false;
        let mut prior_frozen = false;
        let mut prior_funding_released = false;
        let mut prior_queued_redeem = false;
        let mut prior_redeem_replacement_count = 0;
        let mut prior_queued_second_redeem = false;
        let mut prior_second_redeem_replacement_count = 0;
        let mut prior_funding_cancel = false;
        let mut prior_local_abort = false;
        let mut prior_local_abort_ack = false;
        let mut prior_cancel_replacement_count = 0;
        let mut prior_refund_count = 0;
        let mut prior_cpfp_count = 0;
        #[cfg(feature = "regtest-fault-injection")]
        let mut commit_fields: Vec<String> = state.as_object().unwrap().keys().cloned().collect();
        if let Some((_, raw)) = old {
            let previous = open_value(
                &self.key,
                &serde_json::to_vec(&("state", id, expected)).map_err(|_| Error::Storage)?,
                &raw,
            )?;
            #[cfg(feature = "regtest-fault-injection")]
            {
                commit_fields = previous
                    .as_object()
                    .ok_or(Error::Conflict)?
                    .keys()
                    .chain(state.as_object().unwrap().keys())
                    .filter(|field| previous.get(*field) != state.get(*field))
                    .cloned()
                    .collect::<std::collections::BTreeSet<_>>()
                    .into_iter()
                    .collect();
            }
            negotiation::validate_transition(id, Some(&previous), state, actions, restoring)?;
            public_receipt::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::PublicReceipt),
            )?;
            public_receipt_transport::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::PublicReceiptPublication),
            )?;
            local_receipt::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::LocalReceiptProposal),
            )?;
            peer_public_receipt::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::PeerPublicReceipt),
            )?;
            receipt_proposal::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::PeerReceiptProposal),
            )?;
            emergency_first_redeem::validate_transition(
                Some(&previous),
                state,
                restoring,
                matches!(authority, CommitAuthority::EmergencyFirstRedeem),
            )?;
            for action in electrum_submission::ElectrumAction::ALL {
                electrum_submission::validate_transition(
                    action,
                    Some(&previous),
                    state,
                    restoring,
                    matches!(authority, CommitAuthority::ElectrumSubmission(kind) if action == kind),
                )?;
            }
            emergency_refund::validate_transition(
                Some(&previous),
                state,
                restoring,
                matches!(authority, CommitAuthority::EmergencyRefund),
            )?;
            emergency_funding_cancel::validate_transition(
                Some(&previous),
                state,
                restoring,
                matches!(authority, CommitAuthority::EmergencyFundingCancel),
            )?;
            emergency_funding_cancel::validate_replacement_transition(
                Some(&previous),
                state,
                restoring,
                matches!(
                    authority,
                    CommitAuthority::EmergencyFundingCancelReplacement
                ),
            )?;
            recovery_authorization::validate_transition(
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::RecoveryAuthorization),
            )?;
            local_secret::validate_transition(
                id,
                Some(&previous),
                state,
                actions,
                restoring,
                matches!(authority, CommitAuthority::LocalSecret),
            )?;
            maker::validate_inventory_transition(
                id,
                Some(&previous),
                state,
                restoring,
                matches!(
                    authority,
                    CommitAuthority::MakerInventoryResolution
                        | CommitAuthority::MakerUnreleasedInventoryResolution
                        | CommitAuthority::MakerCancellationInventoryResolution
                ),
            )?;
            if state["kind"] == "maker_order_v1"
                && !restoring
                && ((state["inventory"]["closed"] == true && !actions.is_empty())
                    || (maker::inventory_has_risk(&tx, &self.key, state)?
                        && (!actions.is_empty()
                            || state["accepted"] != previous["accepted"]
                            || state["takes"] != previous["takes"])))
            {
                return Err(Error::Conflict);
            }
            if matches!(
                authority,
                CommitAuthority::MakerInventoryResolution
                    | CommitAuthority::MakerUnreleasedInventoryResolution
                    | CommitAuthority::MakerCancellationInventoryResolution
            ) {
                let new = state["maker_inventory_resolutions"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                let prior = previous["maker_inventory_resolutions"].as_object();
                let appended = new
                    .iter()
                    .filter(|(trade, _)| prior.is_none_or(|old| !old.contains_key(*trade)))
                    .collect::<Vec<_>>();
                if appended.len() != 1
                    || new.len() != prior.map_or(0, |old| old.len()) + 1
                    || !actions.is_empty()
                    || state["recovery_only"] == true
                {
                    return Err(Error::Conflict);
                }
                let (trade, record) = appended[0];
                let (swap_revision, swap_raw): (u64, String) = tx
                    .query_row(
                        "SELECT revision,state FROM trades WHERE id=?1",
                        [journal_trade_row(&self.key, trade)?],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()
                    .map_err(|_| Error::Storage)?
                    .ok_or(Error::Conflict)?;
                let source = open_value(
                    &self.key,
                    &serde_json::to_vec(&("state", trade, swap_revision))
                        .map_err(|_| Error::Storage)?,
                    &swap_raw,
                )?;
                let transcript =
                    validate_transcript_against_state(trade, &source)?.ok_or(Error::Conflict)?;
                let take = record["take_id"].as_str().ok_or(Error::Conflict)?;
                let unreleased = matches!(
                    authority,
                    CommitAuthority::MakerUnreleasedInventoryResolution
                );
                let cancellation = matches!(
                    authority,
                    CommitAuthority::MakerCancellationInventoryResolution
                );
                let cancel_review: Option<purity_swap::CancellationReview> = if cancellation {
                    let review = serde_json::from_value(record["review"].clone())
                        .map_err(|_| Error::Conflict)?;
                    maker_cancel::validate_cancelled_maker_source(trade, &source, Some(&review))?;
                    Some(review)
                } else {
                    None
                };
                let review: Option<purity_swap::SettlementReview> = if unreleased {
                    maker::validate_unreleased_maker_source(trade, &source)?;
                    if record["abort_event_id"] != source["local_abort_event_id"] {
                        return Err(Error::Conflict);
                    }
                    None
                } else if cancellation {
                    None
                } else {
                    Some(
                        serde_json::from_value(record["review"].clone())
                            .map_err(|_| Error::Conflict)?,
                    )
                };
                let expected_resolution = match review.as_ref().map(|review| review.outcome) {
                    Some(purity_swap::SettlementOutcome::Redeemed) => "Settled",
                    Some(purity_swap::SettlementOutcome::Refunded) => "RefundConfirmed",
                    None if cancellation => "CancelConfirmed",
                    None => "UnreleasedAborted",
                };
                if record.as_object().map(|fields| fields.len()) != Some(9)
                    || record["kind"]
                        != if unreleased {
                            "maker-unreleased-inventory-resolution-v1"
                        } else if cancellation {
                            "regtest-maker-cancellation-resolution-v1"
                        } else {
                            "regtest-maker-inventory-resolution-v1"
                        }
                    || record["order_id"] != id
                    || record["trade_id"] != *trade
                    || purity_wire::uint(&record["swap_revision"]).ok() != Some(swap_revision)
                    || record["resolution"] != expected_resolution
                    || record["agreement_id"] != transcript[2].value()["payload"]["agreement_id"]
                    || record["accept_event_id"] != transcript[2].id()
                    || transcript[0].id() != id
                    || transcript[1].id() != take
                    || state["accepted"][take] != *transcript[2].value()
                    || (!unreleased
                        && source["ready_event"]["author_pubkey"] != transcript[0].author())
                    || source["recovery_only"] == true
                    || ["first", "second"].iter().any(|leg| {
                        source["watch_reorg_pending"][leg] == true
                            || source["settlement_observation_fault"][leg] == true
                    })
                {
                    return Err(Error::Conflict);
                }
                let mut expected_inventory = previous["inventory"].clone();
                expected_inventory["trades"][trade]["resolution"] = expected_resolution.into();
                let amount = expected_inventory["trades"][trade]["amount"]
                    .as_u64()
                    .ok_or(Error::Conflict)?;
                expected_inventory["reserved"] = expected_inventory["reserved"]
                    .as_u64()
                    .and_then(|value| value.checked_sub(amount))
                    .ok_or(Error::Conflict)?
                    .into();
                if expected_resolution == "Settled" {
                    expected_inventory["remaining"] = expected_inventory["remaining"]
                        .as_u64()
                        .and_then(|value| value.checked_sub(amount))
                        .ok_or(Error::Conflict)?
                        .into();
                }
                if previous["inventory"]["trades"][trade]["resolution"] != Value::Null
                    || state["inventory"] != expected_inventory
                    || state["accepted"] != previous["accepted"]
                    || state["takes"] != previous["takes"]
                {
                    return Err(Error::Conflict);
                }
                if let Some(review) = review {
                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map_err(|_| Error::Conflict)?
                        .as_secs();
                    let uncertainty = review
                        .utc_upper
                        .checked_sub(review.utc_lower)
                        .ok_or(Error::Conflict)?
                        / 2;
                    purity_swap::evaluate_settlement(
                        &review.policy,
                        &review.first,
                        &review.second,
                        now.checked_sub(uncertainty).ok_or(Error::Conflict)?,
                        now.checked_add(uncertainty).ok_or(Error::Conflict)?,
                    )
                    .map_err(|_| Error::Conflict)?;
                }
                if let Some(review) = cancel_review {
                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map_err(|_| Error::Conflict)?
                        .as_secs();
                    let uncertainty = review
                        .utc_upper
                        .checked_sub(review.utc_lower)
                        .ok_or(Error::Conflict)?
                        / 2;
                    purity_swap::evaluate_cancellation(
                        &review.policy,
                        &review.evidence,
                        now.checked_sub(uncertainty).ok_or(Error::Conflict)?,
                        now.checked_add(uncertainty).ok_or(Error::Conflict)?,
                    )
                    .map_err(|_| Error::Conflict)?;
                }
            }
            if previous.get("signed_agreement_transcript").is_some()
                && previous.get("signed_agreement_transcript")
                    != state.get("signed_agreement_transcript")
            {
                return Err(Error::Conflict);
            }
            prior_ready = previous["ready_sent"] == true;
            prior_frozen = previous.get("frozen_funding").is_some();
            prior_funding_released = previous["funding_released"] == true;
            prior_queued_redeem = previous.get("queued_first_redeem").is_some();
            if let Some(replacements) = previous.get("first_redeem_replacements") {
                prior_redeem_replacement_count =
                    replacements.as_array().ok_or(Error::Conflict)?.len();
            }
            prior_queued_second_redeem = previous.get("queued_second_redeem").is_some();
            if let Some(records) = previous.get("second_redeem_replacements") {
                prior_second_redeem_replacement_count =
                    records.as_array().ok_or(Error::Conflict)?.len();
            }
            match previous.get("second_redeem_publication") {
                Some(old) if state.get("second_redeem_publication") != Some(old) => {
                    return Err(Error::Conflict);
                }
                None if state.get("second_redeem_publication").is_some()
                    && (!matches!(authority, CommitAuthority::SecondRedeemPublication)
                        || !prior_queued_second_redeem) =>
                {
                    return Err(Error::Conflict);
                }
                _ => {}
            }
            prior_funding_cancel = previous.get("funding_cancel").is_some();
            prior_local_abort = previous.get("local_abort_event").is_some();
            if !prior_ready
                && !prior_local_abort
                && state.get("local_abort_event").is_some()
                && !restoring
            {
                if !matches!(authority, CommitAuthority::PreReadyMakerAbort) {
                    return Err(Error::Conflict);
                }
                maker::validate_unreleased_maker_source(id, state)?;
                let events =
                    validate_transcript_against_state(id, state)?.ok_or(Error::Conflict)?;
                let (order_revision, order_raw): (u64, String) = tx
                    .query_row(
                        "SELECT revision,state FROM trades WHERE id=?1",
                        [journal_trade_row(&self.key, events[0].id())?],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .map_err(|_| Error::Storage)?;
                let order = open_value(
                    &self.key,
                    &serde_json::to_vec(&("state", events[0].id(), order_revision))
                        .map_err(|_| Error::Storage)?,
                    &order_raw,
                )?;
                if order["kind"] != "maker_order_v1"
                    || order["order_id"] != events[0].id()
                    || order["recovery_only"] == true
                    || order["accepted"][events[1].id()] != *events[2].value()
                {
                    return Err(Error::Conflict);
                }
            }
            prior_local_abort_ack = previous.get("local_abort_ack_event").is_some();
            if let Some(old_replacements) = previous.get("funding_cancel_replacements") {
                let old_replacements = old_replacements.as_array().ok_or(Error::Conflict)?;
                let new_replacements = state["funding_cancel_replacements"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !new_replacements.starts_with(old_replacements) {
                    return Err(Error::Conflict);
                }
                prior_cancel_replacement_count = old_replacements.len();
            }
            if let Some(old_refunds) = previous.get("refund_attempts") {
                let old_refunds = old_refunds.as_array().ok_or(Error::Conflict)?;
                let new_refunds = state["refund_attempts"].as_array().ok_or(Error::Conflict)?;
                if !new_refunds.starts_with(old_refunds) {
                    return Err(Error::Conflict);
                }
                prior_refund_count = old_refunds.len();
            }
            if let Some(old_attempts) = previous.get("funding_cpfp_attempts") {
                let old_attempts = old_attempts.as_array().ok_or(Error::Conflict)?;
                let new_attempts = state["funding_cpfp_attempts"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !new_attempts.starts_with(old_attempts) {
                    return Err(Error::Conflict);
                }
                prior_cpfp_count = old_attempts.len();
            }
            if (state["funding_cancel_requested"] == true
                || state.get("funding_confirmation").is_some()
                || state["funding_cpfp_confirmed_blocks"]
                    .as_object()
                    .is_some_and(|blocks| !blocks.is_empty()))
                && state["funding_cpfp_attempts"]
                    .as_array()
                    .is_some_and(|attempts| attempts.len() > prior_cpfp_count)
            {
                return Err(Error::Conflict);
            }
            if previous["recovery_only"] == true
                && state["recovery_only"] != true
                && !matches!(authority, CommitAuthority::RecoveryAuthorization)
            {
                return Err(Error::Conflict);
            }
            if previous.get("peer_abort_event").is_some()
                && (previous.get("peer_abort_event") != state.get("peer_abort_event")
                    || previous.get("peer_abort_event_id") != state.get("peer_abort_event_id"))
            {
                return Err(Error::Conflict);
            }
            if prior_local_abort
                && (previous.get("local_abort_event") != state.get("local_abort_event")
                    || previous.get("local_abort_event_id") != state.get("local_abort_event_id"))
            {
                return Err(Error::Conflict);
            }
            if previous.get("peer_abort_ack_event").is_some()
                && (previous.get("peer_abort_ack_event") != state.get("peer_abort_ack_event")
                    || previous.get("peer_abort_ack_event_id")
                        != state.get("peer_abort_ack_event_id"))
            {
                return Err(Error::Conflict);
            }
            if prior_local_abort_ack
                && (previous.get("local_abort_ack_event") != state.get("local_abort_ack_event")
                    || previous.get("local_abort_ack_event_id")
                        != state.get("local_abort_ack_event_id"))
            {
                return Err(Error::Conflict);
            }
            if state.get("peer_abort_ack_event").is_some()
                && previous.get("local_abort_event").is_none()
                || state.get("local_abort_ack_event").is_some()
                    && previous.get("peer_abort_event").is_none()
            {
                return Err(Error::Conflict);
            }
            if (state.get("peer_abort_event").is_some() || state.get("local_abort_event").is_some())
                && ((!prior_frozen && frozen.is_some())
                    || (!prior_funding_released && state["funding_released"] == true)
                    || (previous["secret_exposure_possible"] != true
                        && state["secret_exposure_possible"] == true)
                    || actions.iter().any(|action| {
                        matches!(
                            action.payload["type"].as_str(),
                            Some("READY" | "BROADCAST_FUNDING")
                        )
                    }))
            {
                return Err(Error::Conflict);
            }
            if let Some(old_hits) = previous.get("watch_hits") {
                let old_hits = old_hits.as_array().ok_or(Error::Conflict)?;
                let new_hits = state["watch_hits"].as_array().ok_or(Error::Conflict)?;
                if !new_hits.starts_with(old_hits) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old_history) = previous.get("htlc_spend_history") {
                for leg in ["first", "second"] {
                    if let Some(old_entries) = old_history.get(leg) {
                        let old_entries = old_entries.as_array().ok_or(Error::Conflict)?;
                        let new_entries = state["htlc_spend_history"][leg]
                            .as_array()
                            .ok_or(Error::Conflict)?;
                        if !new_entries.starts_with(old_entries) {
                            return Err(Error::Conflict);
                        }
                    }
                }
            }
            if let Some(old_history) = previous.get("htlc_funding_history") {
                for leg in ["first", "second"] {
                    if let Some(old_entries) = old_history.get(leg) {
                        let old_entries = old_entries.as_array().ok_or(Error::Conflict)?;
                        let new_entries = state["htlc_funding_history"][leg]
                            .as_array()
                            .ok_or(Error::Conflict)?;
                        if !new_entries.starts_with(old_entries) {
                            return Err(Error::Conflict);
                        }
                    }
                }
            }
            if let Some(old_anchors) = previous.get("settlement_spend_tip_anchor") {
                for (leg, old_anchor) in old_anchors.as_object().ok_or(Error::Conflict)? {
                    if state["settlement_spend_tip_anchor"][leg] != *old_anchor {
                        return Err(Error::Conflict);
                    }
                }
            }
            if previous.get("watch_risk_reviews") != state.get("watch_risk_reviews") {
                return Err(Error::Conflict);
            }
            if previous.get("settlement_risk_reviews") != state.get("settlement_risk_reviews") {
                let old = previous["settlement_risk_reviews"].as_array();
                let new = state["settlement_risk_reviews"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !matches!(authority, CommitAuthority::SettlementReview)
                    || old.is_some_and(|records| !new.starts_with(records))
                    || new.len() != old.map_or(0, Vec::len) + 1
                {
                    return Err(Error::Conflict);
                }
            }
            if previous["funding_cancel_requested"] == true
                && (state["funding_cancel_requested"] != true
                    || previous.get("funding_cancel_record") != state.get("funding_cancel_record"))
            {
                return Err(Error::Conflict);
            }
            if previous["funding_cancel_requested"] != true
                && state["funding_cancel_requested"] == true
                && (state.get("observed_secret").is_some()
                    || state.get("queued_first_redeem").is_some())
            {
                return Err(Error::Conflict);
            }
            for k in [
                "secret_exposure_possible",
                "ready_sent",
                "watch_installed",
                "funding_released",
            ] {
                if previous[k] == true && state[k] != true {
                    return Err(Error::Conflict);
                }
            }
            for leg in ["first", "second"] {
                if previous["watch_reorg_pending"][leg] == true
                    && state["watch_reorg_pending"][leg] != true
                {
                    return Err(Error::Conflict);
                }
                if previous["settlement_observation_fault"][leg] == true
                    && state["settlement_observation_fault"][leg] != true
                {
                    return Err(Error::Conflict);
                }
            }
            if previous.get("frozen_funding").is_some() && previous.get("frozen_funding") != frozen
            {
                return Err(Error::Conflict);
            }
            if (previous.get("funding_input_locators").is_some()
                && previous.get("funding_input_locators") != state.get("funding_input_locators"))
                || (previous.get("frozen_funding").is_some()
                    && previous.get("funding_input_locators").is_none()
                    && state.get("funding_input_locators").is_some())
            {
                return Err(Error::Conflict);
            }
            if previous.get("staged_at_utc").is_some()
                && previous.get("staged_at_utc") != state.get("staged_at_utc")
            {
                return Err(Error::Conflict);
            }
            if previous.get("second_redeem_preparation").is_some()
                && previous.get("second_redeem_preparation")
                    != state.get("second_redeem_preparation")
                || (previous["recovery_only"] == true
                    || previous["secret_exposure_possible"] == true)
                    && previous.get("second_redeem_preparation").is_none()
                    && state.get("second_redeem_preparation").is_some()
            {
                return Err(Error::Conflict);
            }
            if previous["secret_exposure_possible"] == true
                && (previous.get("exposure_record") != state.get("exposure_record")
                    || previous.get("secret_hex") != state.get("secret_hex"))
            {
                return Err(Error::Conflict);
            }
            if let Some(old) = previous
                .get("reveal_dispatch_reviews")
                .and_then(Value::as_array)
            {
                let new = state["reveal_dispatch_reviews"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !new.starts_with(old)
                    || previous["recovery_only"] == true && new.len() != old.len()
                {
                    return Err(Error::Conflict);
                }
            } else if previous["recovery_only"] == true
                && state.get("reveal_dispatch_reviews").is_some()
            {
                return Err(Error::Conflict);
            }
            if previous.get("observed_secret").is_some()
                && previous.get("observed_secret") != state.get("observed_secret")
            {
                return Err(Error::Conflict);
            }
            if previous
                .get("observed_secret_source_confirmation")
                .is_some()
                && previous.get("observed_secret_source_confirmation")
                    != state.get("observed_secret_source_confirmation")
            {
                return Err(Error::Conflict);
            }
            if previous.get("queued_first_redeem").is_some()
                && previous.get("queued_first_redeem") != state.get("queued_first_redeem")
            {
                return Err(Error::Conflict);
            }
            if let Some(old) = previous.get("first_redeem_replacements") {
                let old = old.as_array().ok_or(Error::Conflict)?;
                let new = state["first_redeem_replacements"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !new.starts_with(old) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous.get("second_redeem_replacements") {
                let old = old.as_array().ok_or(Error::Conflict)?;
                let new = state["second_redeem_replacements"]
                    .as_array()
                    .ok_or(Error::Conflict)?;
                if !new.starts_with(old) {
                    return Err(Error::Conflict);
                }
            }
            if previous.get("queued_second_redeem").is_some()
                && previous.get("queued_second_redeem") != state.get("queued_second_redeem")
            {
                return Err(Error::Conflict);
            }
            if previous.get("funding_cancel").is_some()
                && previous.get("funding_cancel") != state.get("funding_cancel")
            {
                return Err(Error::Conflict);
            }
            if previous.get("funding_cancel_original_confirmed").is_some()
                && previous.get("funding_cancel_original_confirmed")
                    != state.get("funding_cancel_original_confirmed")
            {
                return Err(Error::Conflict);
            }
            if previous.get("funding_confirmation").is_some()
                && previous.get("funding_confirmation") != state.get("funding_confirmation")
            {
                return Err(Error::Conflict);
            }
            if previous.get("peer_second_funding_confirmation").is_some()
                && previous.get("peer_second_funding_confirmation")
                    != state.get("peer_second_funding_confirmation")
            {
                return Err(Error::Conflict);
            }
            if previous.get("peer_first_funding_confirmation").is_some()
                && previous.get("peer_first_funding_confirmation")
                    != state.get("peer_first_funding_confirmation")
            {
                return Err(Error::Conflict);
            }
            if previous.get("second_redeem_confirmation").is_some()
                && previous.get("second_redeem_confirmation")
                    != state.get("second_redeem_confirmation")
            {
                return Err(Error::Conflict);
            }
            if previous.get("second_redeem_orphaned").is_some()
                && previous.get("second_redeem_orphaned") != state.get("second_redeem_orphaned")
            {
                return Err(Error::Conflict);
            }
            if previous.get("first_redeem_confirmation").is_some()
                && previous.get("first_redeem_confirmation")
                    != state.get("first_redeem_confirmation")
            {
                return Err(Error::Conflict);
            }
            if let Some(old) = previous
                .get("refund_confirmed_blocks")
                .and_then(Value::as_object)
            {
                let new = state["refund_confirmed_blocks"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                if old.iter().any(|(txid, block)| new.get(txid) != Some(block)) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous
                .get("funding_cpfp_confirmed_blocks")
                .and_then(Value::as_object)
            {
                let new = state["funding_cpfp_confirmed_blocks"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                if old.iter().any(|(txid, block)| new.get(txid) != Some(block)) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous
                .get("funding_cancel_confirmed_blocks")
                .and_then(Value::as_object)
            {
                let new = state["funding_cancel_confirmed_blocks"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                if old.iter().any(|(txid, block)| new.get(txid) != Some(block)) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous
                .get("first_redeem_confirmed_blocks")
                .and_then(Value::as_object)
            {
                let new = state["first_redeem_confirmed_blocks"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                if old.iter().any(|(txid, block)| new.get(txid) != Some(block)) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous
                .get("second_redeem_confirmed_blocks")
                .and_then(Value::as_object)
            {
                let new = state["second_redeem_confirmed_blocks"]
                    .as_object()
                    .ok_or(Error::Conflict)?;
                if old.iter().any(|(txid, block)| new.get(txid) != Some(block)) {
                    return Err(Error::Conflict);
                }
            }
            if let Some(old) = previous.get("secret_scan_cursor") {
                let new = state.get("secret_scan_cursor").ok_or(Error::Conflict)?;
                if old["agreement_id"] != new["agreement_id"]
                    || old["second_outpoint"] != new["second_outpoint"]
                    || (old["funding_block_hash"] != new["funding_block_hash"]
                        && old["tip_hash"] == new["tip_hash"])
                    || (old["tip_hash"] == new["tip_hash"]
                        && old["tip_height"] == new["tip_height"]
                        && purity_wire::uint(&new["next_height"]).map_err(|_| Error::Conflict)?
                            < purity_wire::uint(&old["next_height"])
                                .map_err(|_| Error::Conflict)?)
                {
                    return Err(Error::Conflict);
                }
            }
            if prior_ready
                && (previous.get("ready_event") != state.get("ready_event")
                    || previous["ready_event_id"] != state["ready_event_id"]
                    || previous.get("watch_plan") != state.get("watch_plan"))
            {
                return Err(Error::Conflict);
            }
            if previous.get("peer_ready_event").is_some()
                && (previous.get("peer_ready_event") != state.get("peer_ready_event")
                    || previous["peer_ready_event_id"] != state["peer_ready_event_id"])
            {
                return Err(Error::Conflict);
            }
            if previous.get("first_funding_notice_event").is_some()
                && (previous.get("first_funding_notice_event")
                    != state.get("first_funding_notice_event")
                    || previous["first_funding_notice_event_id"]
                        != state["first_funding_notice_event_id"]
                    || previous["first_funding_outpoint"] != state["first_funding_outpoint"])
            {
                return Err(Error::Conflict);
            }
            match previous.get("local_funding_notice_event") {
                Some(old) if state.get("local_funding_notice_event") != Some(old)
                    || previous.get("local_funding_notice_event_id") != state.get("local_funding_notice_event_id") => {
                    return Err(Error::Conflict);
                }
                None if state.get("local_funding_notice_event").is_some()
                    && (!matches!(authority, CommitAuthority::LocalFundingNotice)
                        || !actions.iter().any(|action| {
                            state["local_funding_notice_event_id"] == action.id
                                && action.payload == serde_json::json!({"type":"FUNDING_NOTICE","event":state["local_funding_notice_event"]})
                        })) => {
                    return Err(Error::Conflict);
                }
                _ => {}
            }
            if previous.get("peer_second_funding_notice").is_some()
                && (previous.get("peer_second_funding_notice")
                    != state.get("peer_second_funding_notice")
                    || previous["peer_second_funding_notice_id"]
                        != state["peer_second_funding_notice_id"]
                    || previous["peer_second_funding_outpoint"]
                        != state["peer_second_funding_outpoint"])
            {
                return Err(Error::Conflict);
            }
        }
        if state["ready_sent"] == true
            && !restoring
            && ((!prior_frozen && frozen.is_some())
                || (!prior_funding_released && state["funding_released"] == true))
            && state.get("signed_agreement_transcript").is_none()
        {
            return Err(Error::Conflict);
        }
        if state["funding_released"] == true && !prior_funding_released && !restoring {
            let frozen = frozen.ok_or(Error::Conflict)?;
            let txid = frozen["txid"].as_str().ok_or(Error::Conflict)?;
            let raw = frozen["raw_hex"].as_str().ok_or(Error::Conflict)?;
            if !prior_frozen
                || !actions.iter().any(|action| {
                    action.id == format!("funding:{txid}")
                        && action.payload.as_object().map(|v| v.len()) == Some(3)
                        && action.payload["type"] == "BROADCAST_FUNDING"
                        && action.payload["txid"] == txid
                        && action.payload["raw_hex"] == raw
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(queued) = state.get("queued_first_redeem") {
            let txid = queued["txid"].as_str().ok_or(Error::Conflict)?;
            let raw = queued["raw_hex"].as_str().ok_or(Error::Conflict)?;
            if !restoring
                && !prior_queued_redeem
                && !matches!(authority, CommitAuthority::EmergencyFirstRedeem)
                && !actions.iter().any(|action| {
                    action.id == format!("redeem:{txid}")
                        && action.payload.as_object().map(|v| v.len()) == Some(3)
                        && action.payload["type"] == "BROADCAST_REDEEM"
                        && action.payload["txid"] == txid
                        && action.payload["raw_hex"] == raw
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(replacements) = state.get("first_redeem_replacements") {
            for record in
                &replacements.as_array().ok_or(Error::Conflict)?[prior_redeem_replacement_count..]
            {
                let txid = record["txid"].as_str().ok_or(Error::Conflict)?;
                let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
                if !restoring
                    && !actions.iter().any(|action| {
                        action.id == format!("redeem:{txid}")
                            && action.payload.as_object().map(|v| v.len()) == Some(3)
                            && action.payload["type"] == "BROADCAST_REDEEM"
                            && action.payload["txid"] == txid
                            && action.payload["raw_hex"] == raw
                    })
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(replacements) = state.get("second_redeem_replacements") {
            for record in &replacements.as_array().ok_or(Error::Conflict)?
                [prior_second_redeem_replacement_count..]
            {
                let txid = record["txid"].as_str().ok_or(Error::Conflict)?;
                let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
                if !restoring
                    && !actions.iter().any(|action| {
                        action.id == format!("second-redeem:{txid}")
                            && action.payload.as_object().map(|v| v.len()) == Some(3)
                            && action.payload["type"] == "BROADCAST_SECOND_REDEEM"
                            && action.payload["txid"] == txid
                            && action.payload["raw_hex"] == raw
                    })
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(queued) = state.get("queued_second_redeem") {
            let txid = queued["txid"].as_str().ok_or(Error::Conflict)?;
            let raw = queued["raw_hex"].as_str().ok_or(Error::Conflict)?;
            if !restoring
                && !prior_queued_second_redeem
                && !actions.iter().any(|action| {
                    action.id == format!("second-redeem:{txid}")
                        && action.payload.as_object().map(|v| v.len()) == Some(3)
                        && action.payload["type"] == "BROADCAST_SECOND_REDEEM"
                        && action.payload["txid"] == txid
                        && action.payload["raw_hex"] == raw
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(cancel) = state.get("funding_cancel") {
            let txid = cancel["txid"].as_str().ok_or(Error::Conflict)?;
            let raw = cancel["raw_hex"].as_str().ok_or(Error::Conflict)?;
            if !restoring
                && !prior_funding_cancel
                && !matches!(authority, CommitAuthority::EmergencyFundingCancel)
                && !actions.iter().any(|action| {
                    action.id == format!("cancel:{txid}")
                        && action.payload.as_object().map(|v| v.len()) == Some(3)
                        && action.payload["type"] == "BROADCAST_CANCEL"
                        && action.payload["txid"] == txid
                        && action.payload["raw_hex"] == raw
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(replacements) = state.get("funding_cancel_replacements") {
            for record in
                &replacements.as_array().ok_or(Error::Conflict)?[prior_cancel_replacement_count..]
            {
                let txid = record["txid"].as_str().ok_or(Error::Conflict)?;
                let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
                if !restoring
                    && !matches!(
                        authority,
                        CommitAuthority::EmergencyFundingCancelReplacement
                    )
                    && !actions.iter().any(|action| {
                        action.id == format!("cancel:{txid}")
                            && action.payload.as_object().map(|v| v.len()) == Some(3)
                            && action.payload["type"] == "BROADCAST_CANCEL"
                            && action.payload["txid"] == txid
                            && action.payload["raw_hex"] == raw
                    })
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(refunds) = state.get("refund_attempts") {
            for refund in &refunds.as_array().ok_or(Error::Conflict)?[prior_refund_count..] {
                let txid = refund["txid"].as_str().ok_or(Error::Conflict)?;
                let raw = refund["raw_hex"].as_str().ok_or(Error::Conflict)?;
                if !restoring
                    && !actions.iter().any(|action| {
                        action.id == format!("refund:{txid}")
                            && action.payload.as_object().map(|v| v.len()) == Some(3)
                            && action.payload["type"] == "BROADCAST_REFUND"
                            && action.payload["txid"] == txid
                            && action.payload["raw_hex"] == raw
                    })
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(attempts) = state.get("funding_cpfp_attempts") {
            for attempt in &attempts.as_array().ok_or(Error::Conflict)?[prior_cpfp_count..] {
                let txid = attempt["txid"].as_str().ok_or(Error::Conflict)?;
                let raw = attempt["raw_hex"].as_str().ok_or(Error::Conflict)?;
                if !restoring
                    && !actions.iter().any(|action| {
                        action.id == format!("cpfp:{txid}")
                            && action.payload.as_object().map(|v| v.len()) == Some(3)
                            && action.payload["type"] == "BROADCAST_CPFP"
                            && action.payload["txid"] == txid
                            && action.payload["raw_hex"] == raw
                    })
                {
                    return Err(Error::Conflict);
                }
            }
        }
        if let Some(ready_id) = ready_event_id {
            if !prior_ready
                && state["recovery_only"] != true
                && !actions.iter().any(|action| {
                    action.id == ready_id
                        && action.payload["type"] == "READY"
                        && action.payload["event"] == state["ready_event"]
                        && action.payload.as_object().map(|v| v.len()) == Some(2)
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(abort) = state.get("local_abort_event") {
            if !prior_local_abort
                && !restoring
                && !actions.iter().any(|action| {
                    state["local_abort_event_id"] == action.id
                        && action.payload["type"] == "ABORT"
                        && action.payload["event"] == *abort
                        && action.payload.as_object().map(|fields| fields.len()) == Some(2)
                })
            {
                return Err(Error::Conflict);
            }
        }
        if let Some(ack) = state.get("local_abort_ack_event") {
            if !prior_local_abort_ack
                && !restoring
                && !actions.iter().any(|action| {
                    state["local_abort_ack_event_id"] == action.id
                        && action.payload["type"] == "ABORT_ACK"
                        && action.payload["event"] == *ack
                        && action.payload.as_object().map(|fields| fields.len()) == Some(2)
                })
            {
                return Err(Error::Conflict);
            }
        }
        let revision = expected + 1;
        let row = journal_trade_row(&self.key, id)?;
        tx.execute("INSERT INTO trades(id,revision,state,name) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,state=excluded.state",params![row,revision,seal_value(&self.key,&serde_json::to_vec(&("state",id,revision)).map_err(|_|Error::Storage)?,state)?,trade_name(&self.key,id)?]).map_err(|_|Error::Storage)?;
        for a in actions {
            if a.payload["type"] == "FUNDING_NOTICE"
                && (state["local_funding_notice_event_id"] != a.id
                    || a.payload
                        != serde_json::json!({"type":"FUNDING_NOTICE","event":state["local_funding_notice_event"]}))
            {
                return Err(Error::Conflict);
            }
            let existing: Option<String> = tx
                .query_row(
                    "SELECT payload FROM outbox WHERE trade=?1 AND id=?2",
                    params![row, journal_action_row(&self.key, id, &a.id)?],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| Error::Storage)?;
            if let Some(raw) = existing {
                if open_value(
                    &self.key,
                    &serde_json::to_vec(&("action", id, &a.id)).map_err(|_| Error::Storage)?,
                    &raw,
                )? != a.payload
                {
                    return Err(Error::Conflict);
                }
            } else {
                tx.execute(
                    "INSERT INTO outbox(trade,id,payload,name) VALUES(?1,?2,?3,?4)",
                    params![
                        row,
                        journal_action_row(&self.key, id, &a.id)?,
                        seal_value(
                            &self.key,
                            &serde_json::to_vec(&("action", id, &a.id))
                                .map_err(|_| Error::Storage)?,
                            &a.payload
                        )?,
                        action_name(&self.key, id, &a.id)?
                    ],
                )
                .map_err(|_| Error::Storage)?;
            }
        }
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(checkpoint) = self.checkpoint.as_mut() {
            let action_types = actions
                .iter()
                .filter_map(|action| action.payload["type"].as_str())
                .collect::<Vec<_>>();
            checkpoint
                .store
                .before_regtest_commit(id, expected, &commit_fields, &action_types)?;
        }
        commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(revision)
    }
    /// Holds the writer fence across one bounded control-message effect.
    /// Money actions require their specialized chain-aware dispatcher.
    pub fn with_pending_action<F, R>(
        &mut self,
        trade: &str,
        id: &str,
        send: F,
    ) -> Result<Option<R>, Error>
    where
        F: FnOnce(&Action) -> R,
    {
        self.with_pending_action_inner(trade, id, PendingActionMode::Send, None, send)
    }

    fn with_pending_public_receipt_action<F, R>(
        &mut self,
        trade: &str,
        id: &str,
        send: F,
    ) -> Result<Option<R>, Error>
    where
        F: FnOnce(&Action) -> R,
    {
        self.with_pending_action_inner(trade, id, PendingActionMode::PublicReceipt, None, send)
    }

    pub(crate) fn with_pending_electrum_action<F, R>(
        &mut self,
        trade: &str,
        id: &str,
        kind: electrum_submission::ElectrumAction,
        revision: u64,
        attempt: &Value,
        dispatch: F,
    ) -> Result<Option<R>, Error>
    where
        F: FnOnce(&Action) -> R,
    {
        self.with_pending_action_inner(
            trade,
            id,
            PendingActionMode::ElectrumDispatch(kind, revision),
            Some(attempt),
            dispatch,
        )
    }

    fn with_pending_action_inner<F, R>(
        &mut self,
        trade: &str,
        id: &str,
        mode: PendingActionMode,
        review: Option<&Value>,
        send: F,
    ) -> Result<Option<R>, Error>
    where
        F: FnOnce(&Action) -> R,
    {
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let raw: Option<String> = tx
            .query_row(
                "SELECT payload FROM outbox WHERE trade=?1 AND id=?2 AND sent=0",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, id)?
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        let result = if let Some(raw) = raw {
            let action = Action {
                id: id.to_owned(),
                payload: open_value(
                    &self.key,
                    &serde_json::to_vec(&("action", trade, id)).map_err(|_| Error::Storage)?,
                    &raw,
                )?,
            };
            let (revision, sealed): (u64, String) = tx
                .query_row(
                    "SELECT revision,state FROM trades WHERE id=?1",
                    [journal_trade_row(&self.key, trade)?],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|_| Error::Storage)?;
            let state = open_value(
                &self.key,
                &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
                &sealed,
            )?;
            let electrum_reveal = matches!(
                mode,
                PendingActionMode::ElectrumDispatch(
                    electrum_submission::ElectrumAction::SecondRedeem
                        | electrum_submission::ElectrumAction::SecondRedeemReplacement,
                    _
                )
            );
            let reveal_ready = !electrum_reveal
                || (action.payload["type"] == "BROADCAST_SECOND_REDEEM"
                    && state["ready_event"]["payload"]["sender_role"] == "Initiator"
                    && state["secret_exposure_possible"] == true
                    && state["funding_cancel_requested"] != true
                    && state.get("local_abort_event").is_none()
                    && state.get("peer_abort_event").is_none()
                    && state["watch_reorg_pending"]["first"] != true
                    && state["watch_reorg_pending"]["second"] != true
                    && state["settlement_observation_fault"]["first"] != true
                    && state["settlement_observation_fault"]["second"] != true);
            let submission_allowed = match mode {
                PendingActionMode::ElectrumDispatch(kind, expected) => {
                    let protective = matches!(
                        kind,
                        electrum_submission::ElectrumAction::FirstRedeem
                            | electrum_submission::ElectrumAction::FirstRedeemReplacement
                    );
                    // A redeem with a recorded secret and a refund can only return
                    // funds to this party. Their callers re-check the current chain
                    // before staging, so a risk pause does not block them.
                    let exit = protective
                        || matches!(
                            kind,
                            electrum_submission::ElectrumAction::Refund
                                | electrum_submission::ElectrumAction::RefundReplacement
                        );
                    let attempt = kind.attempt(&state, &action.payload["txid"]);
                    revision == expected
                        && action.payload["type"] == kind.action_type()
                        && review.is_some()
                        && attempt == review
                        && attempt.is_some_and(|attempt| attempt["state"] == "unknown")
                        && (exit
                            || ["first", "second"].iter().all(|leg| {
                                state["settlement_observation_fault"][leg] != true
                                    && state["watch_reorg_pending"][leg] != true
                            }))
                        && if protective {
                            state.get("observed_secret").is_some()
                                && match kind {
                                    electrum_submission::ElectrumAction::FirstRedeemReplacement => {
                                        kind.matches_latest_candidate(&state, &action.payload)
                                    }
                                    _ => state.get("first_redeem_replacements").is_none(),
                                }
                                && state.get("emergency_first_redeem").is_none()
                        } else if electrum_reveal {
                            match kind {
                                electrum_submission::ElectrumAction::SecondRedeemReplacement => {
                                    funding::second_redeem_has_public_evidence(&state)
                                        && kind.matches_latest_candidate(&state, &action.payload)
                                }
                                _ => state.get("second_redeem_replacements").is_none(),
                            }
                        } else if kind == electrum_submission::ElectrumAction::FundingCpfp {
                            state["funding_cancel_requested"] != true
                                && state["secret_exposure_possible"] != true
                                && state.get("observed_secret").is_none()
                                && state.get("local_abort_event_id").is_none()
                                && state.get("peer_abort_event_id").is_none()
                                && kind.matches_latest_candidate(&state, &action.payload)
                        } else if matches!(
                            kind,
                            electrum_submission::ElectrumAction::Cancel
                                | electrum_submission::ElectrumAction::CancelReplacement
                        ) {
                            state["funding_cancel_requested"] == true
                                && state["secret_exposure_possible"] != true
                                && state.get("observed_secret").is_none()
                                && state.get("queued_first_redeem").is_none()
                                && state.get("queued_second_redeem").is_none()
                                && match kind {
                                    electrum_submission::ElectrumAction::CancelReplacement => {
                                        kind.matches_latest_candidate(&state, &action.payload)
                                    }
                                    _ => state.get("funding_cancel_replacements").is_none(),
                                }
                        } else {
                            state["secret_exposure_possible"] != true
                        }
                }
                _ => electrum_submission::ElectrumAction::ALL.iter().all(|kind| {
                    action.payload["type"] != kind.action_type()
                        || kind.attempt(&state, &action.payload["txid"]).is_none()
                }),
            };
            if reveal_ready
                && submission_allowed
                && (action.payload["type"] != "TRADE_RECEIPT"
                    || matches!(mode, PendingActionMode::PublicReceipt))
                && (!matches!(mode, PendingActionMode::PublicReceipt)
                    || action.payload["type"] == "TRADE_RECEIPT")
                && (action.payload["type"] != "ACCEPT"
                    || (!maker::inventory_has_risk(&tx, &self.key, &state)?
                        && !maker::accept_source_is_blocked(&tx, &self.key, &action)?))
                && !mixed_spend_history_needs_pause(&state)
                && action_is_sendable(&state, &action)
                && (!matches!(mode, PendingActionMode::Send)
                    || !action.payload["type"]
                        .as_str()
                        .is_some_and(|kind| kind.starts_with("BROADCAST_")))
            {
                Some(send(&action))
            } else {
                None
            }
        } else {
            None
        };
        tx.commit().map_err(|_| Error::Storage)?;
        Ok(result)
    }
    /// Reports whether the exact outbox row remains durable, including when a
    /// local risk gate currently hides it from `pending` and dispatch.
    pub fn has_unacked_action(&self, trade: &str, id: &str) -> Result<bool, Error> {
        self.current_writer()?;
        self.connection
            .query_row(
                "SELECT 1 FROM outbox WHERE trade=?1 AND id=?2 AND sent=0",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, id)?
                ],
                |_| Ok(()),
            )
            .optional()
            .map(|row| row.is_some())
            .map_err(|_| Error::Storage)
    }
    pub fn pending(&self, id: &str) -> Result<Vec<Action>, Error> {
        self.current_writer()?;
        let state = self.load(id)?.map(|(_, state)| state);
        let mut query = self
            .connection
            .prepare("SELECT id,payload,name FROM outbox WHERE trade=?1 AND sent=0 ORDER BY rowid")
            .map_err(|_| Error::Storage)?;
        let trade_row = journal_trade_row(&self.key, id)?;
        let rows = query
            .query_map([&trade_row], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|_| Error::Storage)?;
        rows.map(|r| {
            let (row, payload, name) = r.map_err(|_| Error::Storage)?;
            let (_, action_id) = open_action_name(&self.key, &trade_row, &row, &name)?;
            let payload = open_value(
                &self.key,
                &serde_json::to_vec(&("action", id, &action_id)).map_err(|_| Error::Storage)?,
                &payload,
            )?;
            Ok(Action {
                id: action_id,
                payload,
            })
        })
        .filter(|action: &Result<Action, Error>| match action {
            Ok(action) => state
                .as_ref()
                .is_none_or(|state| action_is_sendable(state, action)),
            Err(_) => true,
        })
        .collect()
    }
    pub fn ack(&mut self, trade: &str, id: &str) -> Result<(), Error> {
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let raw: String = tx
            .query_row(
                "SELECT payload FROM outbox WHERE trade=?1 AND id=?2 AND sent=0",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, id)?
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| Error::Storage)?
            .ok_or(Error::Conflict)?;
        let payload = open_value(
            &self.key,
            &serde_json::to_vec(&("action", trade, id)).map_err(|_| Error::Storage)?,
            &raw,
        )?;
        if payload["type"]
            .as_str()
            .is_none_or(|kind| kind.starts_with("BROADCAST_"))
        {
            return Err(Error::Conflict);
        }
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Storage)?;
        let state = open_value(
            &self.key,
            &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
            &sealed,
        )?;
        if !action_is_sendable(
            &state,
            &Action {
                id: id.to_owned(),
                payload,
            },
        ) {
            return Err(Error::Conflict);
        }
        if tx
            .execute(
                "UPDATE outbox SET sent=1 WHERE trade=?1 AND id=?2 AND sent=0",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, id)?
                ],
            )
            .map_err(|_| Error::Storage)?
            != 1
        {
            return Err(Error::Conflict);
        }
        commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(())
    }

    /// Explicitly makes the original READY sendable again after a relay ACK
    /// did not establish peer delivery. No new READY signature is created.
    pub fn requeue_ready(&mut self, trade: &str, now_utc: u64) -> Result<bool, Error> {
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Storage)?;
        let state = open_value(
            &self.key,
            &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
            &sealed,
        )?;
        if state["ready_sent"] != true || state["watch_installed"] != true {
            return Err(Error::Conflict);
        }
        let event = state.get("ready_event").ok_or(Error::Conflict)?;
        let ready = verify_ready_event(event, trade)?;
        if state["ready_event_id"] != ready.id() {
            return Err(Error::Conflict);
        }
        purity_wire::verify(
            &serde_json::to_vec(event).map_err(|_| Error::Conflict)?,
            purity_wire::VerifyTime {
                now: now_utc,
                future_tolerance: 120,
            },
        )
        .map_err(|_| Error::Conflict)?;
        let action_id = ready.id();
        let (raw, sent): (String, i64) = tx
            .query_row(
                "SELECT payload,sent FROM outbox WHERE trade=?1 AND id=?2",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, action_id)?
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Conflict)?;
        let payload = open_value(
            &self.key,
            &serde_json::to_vec(&("action", trade, action_id)).map_err(|_| Error::Storage)?,
            &raw,
        )?;
        let action = Action {
            id: action_id.to_owned(),
            payload,
        };
        if action.payload.as_object().map(|fields| fields.len()) != Some(2)
            || action.payload["type"] != "READY"
            || action.payload["event"] != *event
            || !action_is_sendable(&state, &action)
        {
            return Err(Error::Conflict);
        }
        if sent == 0 {
            return Ok(false);
        }
        if sent != 1
            || tx
                .execute(
                    "UPDATE outbox SET sent=0 WHERE trade=?1 AND id=?2 AND sent=1",
                    params![
                        journal_trade_row(&self.key, trade)?,
                        journal_action_row(&self.key, trade, action_id)?
                    ],
                )
                .map_err(|_| Error::Storage)?
                != 1
        {
            return Err(Error::Conflict);
        }
        commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(true)
    }

    /// Reopens the exact local ABORT after a relay ACK without peer delivery.
    pub fn requeue_abort(&mut self, trade: &str, now_utc: u64) -> Result<bool, Error> {
        self.requeue_abort_control(
            trade,
            now_utc,
            "ABORT",
            "local_abort_event",
            "local_abort_event_id",
        )
    }

    /// Reopens the exact local ABORT_ACK for another relay attempt.
    pub fn requeue_abort_ack(&mut self, trade: &str, now_utc: u64) -> Result<bool, Error> {
        self.requeue_abort_control(
            trade,
            now_utc,
            "ABORT_ACK",
            "local_abort_ack_event",
            "local_abort_ack_event_id",
        )
    }

    pub fn requeue_local_funding_notice(
        &mut self,
        trade: &str,
        now_utc: u64,
    ) -> Result<bool, Error> {
        self.requeue_abort_control(
            trade,
            now_utc,
            "FUNDING_NOTICE",
            "local_funding_notice_event",
            "local_funding_notice_event_id",
        )
    }

    fn requeue_abort_control(
        &mut self,
        trade: &str,
        now_utc: u64,
        kind: &str,
        event_field: &str,
        id_field: &str,
    ) -> Result<bool, Error> {
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Storage)?;
        let state = open_value(
            &self.key,
            &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
            &sealed,
        )?;
        if state["ready_sent"] != true
            || state["watch_installed"] != true
            || (kind == "ABORT_ACK" && state.get("peer_abort_event").is_none())
        {
            return Err(Error::Conflict);
        }
        let event = state.get(event_field).ok_or(Error::Conflict)?;
        let verified = purity_wire::verify(
            &serde_json::to_vec(event).map_err(|_| Error::Conflict)?,
            purity_wire::VerifyTime {
                now: control_utc(now_utc)?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        let action_id = state[id_field].as_str().ok_or(Error::Conflict)?;
        if verified.kind() != kind
            || verified.id() != action_id
            || verified.author() != state["ready_event"]["author_pubkey"]
            || event["payload"]["trade_id"] != trade
            || event["payload"]["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
            || event["network_context"] != state["ready_event"]["network_context"]
        {
            return Err(Error::Conflict);
        }
        let (raw, sent): (String, i64) = tx
            .query_row(
                "SELECT payload,sent FROM outbox WHERE trade=?1 AND id=?2",
                params![
                    journal_trade_row(&self.key, trade)?,
                    journal_action_row(&self.key, trade, action_id)?
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Conflict)?;
        let payload = open_value(
            &self.key,
            &serde_json::to_vec(&("action", trade, action_id)).map_err(|_| Error::Storage)?,
            &raw,
        )?;
        let action = Action {
            id: action_id.to_owned(),
            payload,
        };
        if action.payload.as_object().map(|fields| fields.len()) != Some(2)
            || action.payload["type"] != kind
            || action.payload["event"] != *event
            || !action_is_sendable(&state, &action)
        {
            return Err(Error::Conflict);
        }
        if sent == 0 {
            return Ok(false);
        }
        if sent != 1
            || tx
                .execute(
                    "UPDATE outbox SET sent=0 WHERE trade=?1 AND id=?2 AND sent=1",
                    params![
                        journal_trade_row(&self.key, trade)?,
                        journal_action_row(&self.key, trade, action_id)?
                    ],
                )
                .map_err(|_| Error::Storage)?
                != 1
        {
            return Err(Error::Conflict);
        }
        commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(true)
    }

    pub(crate) fn clear_unfunded_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
    ) -> Result<(), Error> {
        self.clear_reviewed_watch_fault(
            trade,
            expected_revision,
            review,
            WatchReviewScope::Unfunded,
        )
    }

    pub(crate) fn clear_first_funded_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
    ) -> Result<(), Error> {
        self.clear_reviewed_watch_fault(
            trade,
            expected_revision,
            review,
            WatchReviewScope::FirstFunded,
        )
    }

    pub(crate) fn clear_participant_first_funded_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
    ) -> Result<(), Error> {
        self.clear_reviewed_watch_fault(
            trade,
            expected_revision,
            review,
            WatchReviewScope::ParticipantFirstFunded,
        )
    }

    pub(crate) fn clear_both_funded_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
    ) -> Result<(), Error> {
        self.clear_reviewed_watch_fault(
            trade,
            expected_revision,
            review,
            WatchReviewScope::BothFunded,
        )
    }

    pub(crate) fn clear_participant_both_funded_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
    ) -> Result<(), Error> {
        self.clear_reviewed_watch_fault(
            trade,
            expected_revision,
            review,
            WatchReviewScope::ParticipantBothFunded,
        )
    }

    fn clear_reviewed_watch_fault(
        &mut self,
        trade: &str,
        expected_revision: u64,
        review: &Value,
        scope: WatchReviewScope,
    ) -> Result<(), Error> {
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if current != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [journal_trade_row(&self.key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Storage)?;
        if revision != expected_revision || revision >= i64::MAX as u64 {
            return Err(Error::Conflict);
        }
        let mut state = open_value(
            &self.key,
            &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
            &sealed,
        )?;
        if !(if scope == WatchReviewScope::FirstFunded {
            watch::first_funded_review_eligible(&state)
                && review["kind"] == "first-funded-watch-v1"
                && review["agreement_id"] == state["watch_plan"]["agreement_id"]
                && purity_wire::uint(&review["utc_reserve_seconds"])
                    .is_ok_and(|reserve| reserve > 0)
                && review["funding"]["txid"] == state["frozen_funding"]["txid"]
                && review["funding"]["block_hash"].as_str().is_some()
                && purity_wire::uint(&review["funding"]["vout"]).is_ok()
                && purity_wire::uint(&review["funding"]["height"]).is_ok()
                && purity_wire::uint(&review["funding"]["confirmations"]).is_ok()
        } else if scope == WatchReviewScope::ParticipantFirstFunded {
            watch::participant_first_funded_review_eligible(&state)
                && review["kind"] == "participant-first-funded-watch-v1"
                && review["agreement_id"] == state["watch_plan"]["agreement_id"]
                && purity_wire::uint(&review["utc_reserve_seconds"])
                    .is_ok_and(|reserve| reserve > 0)
                && review["peer_funding"]["txid"] == state["first_funding_outpoint"]["txid"]
                && review["peer_funding"]["vout"] == state["first_funding_outpoint"]["vout"]
                && review["peer_funding"]["block_hash"].as_str().is_some()
                && purity_wire::uint(&review["peer_funding"]["height"]).is_ok()
                && purity_wire::uint(&review["peer_funding"]["confirmations"]).is_ok_and(|n| n > 0)
        } else if scope == WatchReviewScope::BothFunded {
            watch::both_funded_review_eligible(&state)
                && review["kind"] == "both-funded-watch-v1"
                && review["agreement_id"] == state["watch_plan"]["agreement_id"]
                && purity_wire::uint(&review["utc_reserve_seconds"])
                    .is_ok_and(|reserve| reserve > 0)
                && review["funding"]["txid"] == state["frozen_funding"]["txid"]
                && review["peer_funding"]["txid"] == state["peer_second_funding_outpoint"]["txid"]
                && review["peer_funding"]["vout"] == state["peer_second_funding_outpoint"]["vout"]
                && ["funding", "peer_funding"].iter().all(|key| {
                    review[key]["block_hash"].as_str().is_some()
                        && purity_wire::uint(&review[key]["vout"]).is_ok()
                        && purity_wire::uint(&review[key]["height"]).is_ok()
                        && purity_wire::uint(&review[key]["confirmations"]).is_ok()
                })
        } else if scope == WatchReviewScope::ParticipantBothFunded {
            watch::participant_both_funded_review_eligible(&state)
                && review["kind"] == "participant-both-funded-watch-v1"
                && review["agreement_id"] == state["watch_plan"]["agreement_id"]
                && purity_wire::uint(&review["utc_reserve_seconds"])
                    .is_ok_and(|reserve| reserve > 0)
                && review["funding"]["txid"] == state["frozen_funding"]["txid"]
                && review["peer_funding"]["txid"] == state["first_funding_outpoint"]["txid"]
                && review["peer_funding"]["vout"] == state["first_funding_outpoint"]["vout"]
                && ["funding", "peer_funding"].iter().all(|key| {
                    review[key]["block_hash"].as_str().is_some()
                        && purity_wire::uint(&review[key]["vout"]).is_ok()
                        && purity_wire::uint(&review[key]["height"]).is_ok()
                        && purity_wire::uint(&review[key]["confirmations"]).is_ok()
                })
        } else {
            watch::unfunded_review_eligible(&state) && review["kind"] == "unfunded-watch-v1"
        }) || purity_wire::uint(&review["reviewed_at_utc"]).is_err()
        {
            return Err(Error::Conflict);
        }
        for leg in ["first", "second"] {
            let cursor = &state["watch_cursors"][leg];
            let tip = &review[leg];
            if cursor["tip_hash"] != tip["tip_hash"]
                || cursor["tip_height"] != tip["height"]
                || purity_wire::uint(&cursor["next_height"]).map_err(|_| Error::Conflict)?
                    != purity_wire::uint(&tip["height"])
                        .map_err(|_| Error::Conflict)?
                        .saturating_add(1)
                || purity_wire::uint(&tip["mtp"]).is_err()
                || tip["electrum_script_mempool_empty"] != true
                || tip["chainwork"].as_str().is_none()
            {
                return Err(Error::Conflict);
            }
        }
        let ready = state["ready_event_id"].as_str().ok_or(Error::Conflict)?;
        let requires_own_funding = matches!(
            scope,
            WatchReviewScope::FirstFunded
                | WatchReviewScope::BothFunded
                | WatchReviewScope::ParticipantBothFunded
        );
        let funding_id = if requires_own_funding {
            Some(format!(
                "funding:{}",
                state["frozen_funding"]["txid"]
                    .as_str()
                    .ok_or(Error::Conflict)?
            ))
        } else {
            None
        };
        let mut statement = tx
            .prepare("SELECT id,payload,name FROM outbox WHERE trade=?1")
            .map_err(|_| Error::Storage)?;
        let trade_row = journal_trade_row(&self.key, trade)?;
        let mut rows = statement.query([&trade_row]).map_err(|_| Error::Storage)?;
        let mut seen_ready = false;
        let mut seen_funding = false;
        while let Some(row) = rows.next().map_err(|_| Error::Storage)? {
            let (_, id) = open_action_name(
                &self.key,
                &trade_row,
                &row.get::<_, String>(0).map_err(|_| Error::Storage)?,
                &row.get::<_, String>(2).map_err(|_| Error::Storage)?,
            )?;
            let raw: String = row.get(1).map_err(|_| Error::Storage)?;
            let payload = open_value(
                &self.key,
                &serde_json::to_vec(&("action", trade, &id)).map_err(|_| Error::Storage)?,
                &raw,
            )?;
            if id == ready {
                if payload.as_object().map(|fields| fields.len()) != Some(2)
                    || payload["type"] != "READY"
                    || payload["event"] != state["ready_event"]
                    || seen_ready
                {
                    return Err(Error::Conflict);
                }
                seen_ready = true;
            } else if funding_id.as_deref() == Some(id.as_str()) {
                if payload.as_object().map(|fields| fields.len()) != Some(3)
                    || payload["type"] != "BROADCAST_FUNDING"
                    || payload["txid"] != state["frozen_funding"]["txid"]
                    || payload["raw_hex"] != state["frozen_funding"]["raw_hex"]
                    || seen_funding
                {
                    return Err(Error::Conflict);
                }
                seen_funding = true;
            } else if state["local_funding_notice_event_id"] == id {
                if payload
                    != serde_json::json!({"type":"FUNDING_NOTICE","event":state["local_funding_notice_event"]})
                {
                    return Err(Error::Conflict);
                }
            } else {
                return Err(Error::Conflict);
            }
        }
        drop(rows);
        drop(statement);
        if !seen_ready || requires_own_funding && !seen_funding {
            return Err(Error::Conflict);
        }
        let reviews = state
            .as_object_mut()
            .ok_or(Error::Conflict)?
            .entry("watch_risk_reviews")
            .or_insert_with(|| serde_json::json!([]))
            .as_array_mut()
            .ok_or(Error::Conflict)?;
        if reviews.len() >= 1024 {
            return Err(Error::Conflict);
        }
        reviews.push(review.clone());
        state["watch_reorg_pending"]["first"] = false.into();
        state["watch_reorg_pending"]["second"] = false.into();
        let next_revision = revision + 1;
        if tx
            .execute(
                "UPDATE trades SET revision=?1,state=?2 WHERE id=?3 AND revision=?4",
                params![
                    next_revision,
                    seal_value(
                        &self.key,
                        &serde_json::to_vec(&("state", trade, next_revision))
                            .map_err(|_| Error::Storage)?,
                        &state
                    )?,
                    journal_trade_row(&self.key, trade)?,
                    revision
                ],
            )
            .map_err(|_| Error::Storage)?
            != 1
        {
            return Err(Error::Conflict);
        }
        commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(())
    }
}

fn validate_second_redeem_preparation_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("second_redeem_preparation") else {
        return Ok(());
    };
    let events = validate_transcript_against_state(trade_id, state)?.ok_or(Error::Conflict)?;
    let payload = &events[2].value()["payload"];
    let terms = &payload["settlement"];
    let leg = &terms["second"];
    let outpoint = OutPoint::from_str(record["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let raw = record["unsigned_tx"].as_str().ok_or(Error::Conflict)?;
    if raw.len() > 200_000 {
        return Err(Error::Conflict);
    }
    let unsigned: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    if record["signature"].as_str().ok_or(Error::Conflict)?.len() > 146 {
        return Err(Error::Conflict);
    }
    let signature = bitcoin::ecdsa::Signature::from_slice(
        &hex::decode(record["signature"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let number = |value: &Value| purity_wire::uint(value).map_err(|_| Error::Conflict);
    if record.as_object().ok_or(Error::Conflict)?.len() != 5
        || record["version"] != "1"
        || record["agreement_id"] != payload["agreement_id"]
        || record["agreement_id"] != state["watch_plan"]["agreement_id"]
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["funding_released"] != true
        || state["peer_second_funding_outpoint"]["txid"] != outpoint.txid.to_string()
        || number(&state["peer_second_funding_outpoint"]["vout"])? != u64::from(outpoint.vout)
        || record["unsigned_tx"] != hex::encode(bitcoin::consensus::serialize(&unsigned))
        || record["signature"] != hex::encode(signature.to_vec())
        || state["secret_exposure_possible"] == true
            && state["exposure_record"]["redeem_txid"] != unsigned.compute_txid().to_string()
    {
        return Err(Error::Conflict);
    }
    let contract = purity_swap::Htlc::new(
        sha256::Hash::from_str(terms["secret_hash"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?
            .to_byte_array(),
        PublicKey::from_str(leg["redeem_pubkey"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
        PublicKey::from_str(leg["refund_pubkey"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
        u32::try_from(number(&leg["refund_locktime"])?).map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    purity_swap::sign_htlc_spend_with(
        &purity_swap::SpendIntent {
            contract: &contract,
            prevout: outpoint,
            amount: number(&leg["amount"])?,
            destination: ScriptBuf::from_bytes(
                hex::decode(leg["payout_script"].as_str().ok_or(Error::Conflict)?)
                    .map_err(|_| Error::Conflict)?,
            ),
            fee_cap: number(&leg["fee_cap"])?,
            min_net_amount: number(&leg["min_net_amount"])?,
            refund: false,
        },
        &purity_swap::SignRequest {
            unsigned_tx: unsigned.clone(),
        },
        |_, _| Ok(signature),
    )
    .map_err(|_| Error::Conflict)?;
    if let Some(queued) = state.get("queued_second_redeem") {
        let signed: Transaction = deserialize(
            &hex::decode(queued["raw_hex"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?,
        )
        .map_err(|_| Error::Conflict)?;
        let mut stripped = signed.clone();
        for input in &mut stripped.input {
            input.witness.clear();
        }
        if stripped != unsigned
            || signed.input[0].witness.iter().next() != Some(signature.to_vec().as_slice())
        {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

fn validate_exposure_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    if state["secret_exposure_possible"] != true {
        return if state.get("exposure_record").is_none() {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let secret = hex::decode(state["secret_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let record = state["exposure_record"]
        .as_object()
        .ok_or(Error::Conflict)?;
    if secret.len() != 32
        || record.len() != 4
        || record
            .get("agreement_id")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        || record
            .get("redeem_txid")
            .and_then(Value::as_str)
            .is_none_or(|value| bitcoin::Txid::from_str(value).is_err())
        || record.get("secret_hash").and_then(Value::as_str)
            != Some(sha256::Hash::hash(&secret).to_string().as_str())
        || state.get("ready_event").is_some()
            && state["ready_event"]["payload"]["agreement_id"] != record["agreement_id"]
        || state.get("ready_event").is_some()
            && state["ready_event"]["payload"]["trade_id"] != trade_id
    {
        return Err(Error::Conflict);
    }
    let evidence: RevealEvidence =
        serde_json::from_value(record.get("risk_evidence").ok_or(Error::Conflict)?.clone())
            .map_err(|_| Error::Conflict)?;
    evaluate_reveal(
        &evidence.policy,
        &evidence.first,
        &evidence.second,
        evidence.utc_lower,
        evidence.utc_upper,
    )
    .map_err(|_| Error::Conflict)?;
    if evidence.first_tip != evidence.first.tip || evidence.second_tip != evidence.second.tip {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_cancel_history_risk(state: &Value) -> Result<(), Error> {
    let original_confirmed = state.get("funding_cancel_original_confirmed").is_some()
        || state.get("funding_confirmation").is_some();
    let cancel_confirmed = state["funding_cancel_confirmed_blocks"]
        .as_object()
        .is_some_and(|blocks| !blocks.is_empty());
    let changed_original_confirmation = match (
        state["funding_cancel_original_confirmed"]["block_hash"].as_str(),
        state["funding_confirmation"]["block_hash"].as_str(),
    ) {
        (Some(previous), Some(current)) => previous != current,
        _ => false,
    };
    if !(original_confirmed && cancel_confirmed || changed_original_confirmation) {
        return Ok(());
    }
    let leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => "first",
        Some("Participant") => "second",
        _ => return Err(Error::Conflict),
    };
    if state["watch_reorg_pending"][leg] != true {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_htlc_funding_history(state: &Value) -> Result<(), Error> {
    let Some(history) = state.get("htlc_funding_history") else {
        return Ok(());
    };
    let legs = history.as_object().ok_or(Error::Conflict)?;
    if legs.is_empty() || legs.len() > 2 {
        return Err(Error::Conflict);
    }
    for (leg, records) in legs {
        if !matches!(leg.as_str(), "first" | "second") {
            return Err(Error::Conflict);
        }
        let records = records.as_array().ok_or(Error::Conflict)?;
        if records.is_empty() || records.len() > 1024 {
            return Err(Error::Conflict);
        }
        let mut outpoint = None;
        let mut blocks = std::collections::HashSet::new();
        for record in records {
            let fields = record.as_object().ok_or(Error::Conflict)?;
            if fields.len() != 3 {
                return Err(Error::Conflict);
            }
            let current = OutPoint::from_str(record["outpoint"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            let block = BlockHash::from_str(record["block_hash"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            let height = purity_wire::uint(&record["height"]).map_err(|_| Error::Conflict)?;
            if height == 0 || outpoint.is_some_and(|old| old != current) || !blocks.insert(block) {
                return Err(Error::Conflict);
            }
            outpoint = Some(current);
        }
        if records.len() > 1
            && (state["watch_reorg_pending"][leg] != true
                || state["settlement_observation_fault"][leg] != true)
        {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

fn validate_htlc_spend_history(state: &Value) -> Result<(), Error> {
    let Some(history) = state.get("htlc_spend_history") else {
        return Ok(());
    };
    let legs = history.as_object().ok_or(Error::Conflict)?;
    if legs.is_empty() || legs.len() > 2 {
        return Err(Error::Conflict);
    }
    for (leg, records) in legs {
        if !matches!(leg.as_str(), "first" | "second") {
            return Err(Error::Conflict);
        }
        let records = records.as_array().ok_or(Error::Conflict)?;
        if records.is_empty() || records.len() > 1024 {
            return Err(Error::Conflict);
        }
        let funding_outpoint = state["htlc_funding_history"][leg]
            .as_array()
            .and_then(|entries| entries.first())
            .map(|entry| &entry["outpoint"]);
        let mut outpoint = None;
        let mut blocks = std::collections::HashSet::new();
        for record in records {
            let fields = record.as_object().ok_or(Error::Conflict)?;
            if fields.len() != 4 || !record["refund"].is_boolean() {
                return Err(Error::Conflict);
            }
            let current = OutPoint::from_str(record["outpoint"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            Txid::from_str(record["txid"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            let block = BlockHash::from_str(record["block_hash"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            if outpoint.is_some_and(|old| old != current)
                || funding_outpoint.is_some_and(|funding| funding != &record["outpoint"])
                || !blocks.insert(block)
            {
                return Err(Error::Conflict);
            }
            outpoint = Some(current);
        }
        if records.len() > 1
            && (state["watch_reorg_pending"][leg] != true
                || state["settlement_observation_fault"][leg] != true)
        {
            return Err(Error::Conflict);
        }
    }
    if mixed_spend_history_needs_pause(state) {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_settlement_spend_tip_anchor(state: &Value) -> Result<(), Error> {
    let Some(anchors) = state.get("settlement_spend_tip_anchor") else {
        return Ok(());
    };
    let anchors = anchors.as_object().ok_or(Error::Conflict)?;
    if anchors.is_empty() || anchors.len() > 2 {
        return Err(Error::Conflict);
    }
    for (leg, anchor) in anchors {
        if !matches!(leg.as_str(), "first" | "second")
            || anchor.as_object().map(|fields| fields.len()) != Some(6)
        {
            return Err(Error::Conflict);
        }
        OutPoint::from_str(anchor["outpoint"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        Txid::from_str(anchor["txid"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        BlockHash::from_str(anchor["block_hash"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        BlockHash::from_str(anchor["tip_hash"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let tip_height = purity_wire::uint(&anchor["tip_height"]).map_err(|_| Error::Conflict)?;
        let spend_height =
            purity_wire::uint(&anchor["spend_height"]).map_err(|_| Error::Conflict)?;
        if spend_height == 0
            || tip_height < spend_height
            || !state["htlc_spend_history"][leg]
                .as_array()
                .is_some_and(|records| {
                    records.iter().any(|record| {
                        record["outpoint"] == anchor["outpoint"]
                            && record["txid"] == anchor["txid"]
                            && record["block_hash"] == anchor["block_hash"]
                    })
                })
        {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

fn validate_observed_secret_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("observed_secret") else {
        return Ok(());
    };
    let fields = record.as_object().ok_or(Error::Conflict)?;
    let secret = hex::decode(record["secret_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let outpoint = OutPoint::from_str(record["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    if fields.len() != 7
        || secret.len() != 32
        || record["secret_hash"] != sha256::Hash::hash(&secret).to_string()
        || record["spending_txid"]
            .as_str()
            .is_none_or(|value| bitcoin::Txid::from_str(value).is_err())
        || record["observed_tip"]
            .as_str()
            .is_none_or(|value| BlockHash::from_str(value).is_err())
        || !matches!(record["location"].as_str(), Some("mempool" | "confirmed"))
        || state["ready_sent"] != true
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["ready_event"]["payload"]["agreement_id"] != record["agreement_id"]
        || state["peer_ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != outpoint.txid.to_string()
        || (state["watch_reorg_pending"]["second"] != true
            && (state["funding_cancel"].is_object()
                || state["refund_attempts"]
                    .as_array()
                    .is_some_and(|attempts| !attempts.is_empty())))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_observed_secret_source_confirmation(state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("observed_secret_source_confirmation") else {
        return Ok(());
    };
    let fields = record.as_object().ok_or(Error::Conflict)?;
    let height = purity_wire::uint(&record["tip_height"]).map_err(|_| Error::Conflict)?;
    let confirmations = purity_wire::uint(&record["confirmations"]).map_err(|_| Error::Conflict)?;
    if fields.len() != 6
        || state.get("observed_secret").is_none()
        || record["agreement_id"] != state["observed_secret"]["agreement_id"]
        || record["txid"] != state["observed_secret"]["spending_txid"]
        || BlockHash::from_str(record["block_hash"].as_str().ok_or(Error::Conflict)?).is_err()
        || BlockHash::from_str(record["tip_hash"].as_str().ok_or(Error::Conflict)?).is_err()
        || confirmations == 0
        || confirmations > height.saturating_add(1)
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_queued_first_redeem_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("queued_first_redeem") else {
        return Ok(());
    };
    let fields = record.as_object().ok_or(Error::Conflict)?;
    let outpoint = OutPoint::from_str(record["first_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
    if raw.len() > 2_000_000 {
        return Err(Error::Conflict);
    }
    let tx: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let witness: Vec<&[u8]> = tx
        .input
        .first()
        .ok_or(Error::Conflict)?
        .witness
        .iter()
        .collect();
    let secret = hex::decode(
        state["observed_secret"]["secret_hex"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    if fields.len() != 5
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["funding_released"] != true
        || record["agreement_id"] != state["observed_secret"]["agreement_id"]
        || record["agreement_id"] != state["watch_plan"]["agreement_id"]
        || record["source_txid"] != state["observed_secret"]["spending_txid"]
        || tx.compute_txid().to_string() != record["txid"]
        || tx.input.len() != 1
        || tx.input[0].previous_output != outpoint
        || witness.len() != 4
        || witness[1] != secret
        || witness[2] != [1]
        || hex::encode(
            ScriptBuf::from_bytes(witness[3].to_vec())
                .to_p2wsh()
                .as_bytes(),
        ) != state["watch_plan"]["first"]["script_pubkey"]
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_first_redeem_replacements_record(state: &Value) -> Result<(), Error> {
    let Some(replacements) = state.get("first_redeem_replacements") else {
        return Ok(());
    };
    let replacements = replacements.as_array().ok_or(Error::Conflict)?;
    let initial = state.get("queued_first_redeem").ok_or(Error::Conflict)?;
    if replacements.is_empty() {
        return Err(Error::Conflict);
    }
    let initial_raw = hex::decode(initial["raw_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let initial_tx: Transaction = deserialize(&initial_raw).map_err(|_| Error::Conflict)?;
    let initial_output = initial_tx.output.first().ok_or(Error::Conflict)?;
    let outpoint = OutPoint::from_str(initial["first_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let secret = hex::decode(
        state["observed_secret"]["secret_hex"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let mut previous_txid = initial["txid"].as_str().ok_or(Error::Conflict)?;
    let mut previous_net = initial_output.value.to_sat();
    for record in replacements {
        let fields = record.as_object().ok_or(Error::Conflict)?;
        let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
        if raw.len() > 2_000_000 {
            return Err(Error::Conflict);
        }
        let tx: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let witness: Vec<&[u8]> = tx
            .input
            .first()
            .ok_or(Error::Conflict)?
            .witness
            .iter()
            .collect();
        let output = tx.output.first().ok_or(Error::Conflict)?;
        if fields.len() != 6
            || record["agreement_id"] != initial["agreement_id"]
            || record["first_outpoint"] != initial["first_outpoint"]
            || record["source_txid"] != initial["source_txid"]
            || record["previous_txid"] != previous_txid
            || tx.compute_txid().to_string() != record["txid"]
            || tx.version != bitcoin::transaction::Version::TWO
            || tx.lock_time != bitcoin::absolute::LockTime::ZERO
            || tx.input.len() != 1
            || tx.output.len() != 1
            || tx.input[0].previous_output != outpoint
            || !tx.input[0].script_sig.is_empty()
            || tx.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || output.script_pubkey != initial_output.script_pubkey
            || output.value.to_sat() < 546
            || output.value.to_sat() >= previous_net
            || witness.len() != 4
            || witness[1] != secret
            || witness[2] != [1]
            || hex::encode(
                ScriptBuf::from_bytes(witness[3].to_vec())
                    .to_p2wsh()
                    .as_bytes(),
            ) != state["watch_plan"]["first"]["script_pubkey"]
        {
            return Err(Error::Conflict);
        }
        previous_net = output.value.to_sat();
        previous_txid = record["txid"].as_str().ok_or(Error::Conflict)?;
    }
    Ok(())
}

fn validate_second_redeem_replacements_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(replacements) = state.get("second_redeem_replacements") else {
        return Ok(());
    };
    let replacements = replacements.as_array().ok_or(Error::Conflict)?;
    let initial = state.get("queued_second_redeem").ok_or(Error::Conflict)?;
    if replacements.is_empty() {
        return Err(Error::Conflict);
    }
    let initial_raw = hex::decode(initial["raw_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let initial_tx: Transaction = deserialize(&initial_raw).map_err(|_| Error::Conflict)?;
    let initial_output = initial_tx.output.first().ok_or(Error::Conflict)?;
    let outpoint = OutPoint::from_str(initial["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let secret = hex::decode(state["secret_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    if state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["secret_exposure_possible"] != true
        || ![
            "second_redeem_publication",
            "second_redeem_confirmation",
            "second_redeem_orphaned",
        ]
        .iter()
        .any(|name| {
            state[*name]["agreement_id"] == initial["agreement_id"]
                && state[*name]["txid"] == initial["txid"]
        })
    {
        return Err(Error::Conflict);
    }
    let events = validate_transcript_against_state(trade_id, state)?.ok_or(Error::Conflict)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let leg = &terms["second"];
    let amount = purity_wire::uint(&leg["amount"]).map_err(|_| Error::Conflict)?;
    let contract = purity_swap::Htlc::new(
        sha256::Hash::from_str(terms["secret_hash"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?
            .to_byte_array(),
        PublicKey::from_str(leg["redeem_pubkey"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
        PublicKey::from_str(leg["refund_pubkey"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
        u32::try_from(purity_wire::uint(&leg["refund_locktime"]).map_err(|_| Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let prevout = TxOut {
        value: Amount::from_sat(amount),
        script_pubkey: contract.script_pubkey(),
    };
    contract
        .verify_signed_spend(&initial_tx, outpoint, &prevout, false)
        .map_err(|_| Error::Conflict)?;
    let mut previous_txid = initial["txid"].as_str().ok_or(Error::Conflict)?;
    let mut previous_net = initial_output.value.to_sat();
    for record in replacements {
        let fields = record.as_object().ok_or(Error::Conflict)?;
        let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
        if raw.len() > 2_000_000 {
            return Err(Error::Conflict);
        }
        let tx: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let witness: Vec<&[u8]> = tx
            .input
            .first()
            .ok_or(Error::Conflict)?
            .witness
            .iter()
            .collect();
        let output = tx.output.first().ok_or(Error::Conflict)?;
        if fields.len() != 5
            || record["agreement_id"] != initial["agreement_id"]
            || record["second_outpoint"] != initial["second_outpoint"]
            || record["previous_txid"] != previous_txid
            || tx.compute_txid().to_string() != record["txid"]
            || tx.version != bitcoin::transaction::Version::TWO
            || tx.lock_time != bitcoin::absolute::LockTime::ZERO
            || tx.input.len() != 1
            || tx.output.len() != 1
            || tx.input[0].previous_output != outpoint
            || !tx.input[0].script_sig.is_empty()
            || tx.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || output.script_pubkey != initial_output.script_pubkey
            || output.value.to_sat() < 546
            || output.value.to_sat() >= previous_net
            || witness.len() != 4
            || witness[1] != secret
            || witness[2] != [1]
            || hex::encode(
                ScriptBuf::from_bytes(witness[3].to_vec())
                    .to_p2wsh()
                    .as_bytes(),
            ) != state["watch_plan"]["second"]["script_pubkey"]
        {
            return Err(Error::Conflict);
        }
        if amount.checked_sub(output.value.to_sat()).is_none_or(|fee| {
            purity_wire::uint(&leg["fee_cap"])
                .ok()
                .is_none_or(|cap| fee > cap)
        }) || output.value.to_sat()
            < purity_wire::uint(&leg["min_net_amount"]).map_err(|_| Error::Conflict)?
        {
            return Err(Error::Conflict);
        }
        contract
            .verify_signed_spend(&tx, outpoint, &prevout, false)
            .map_err(|_| Error::Conflict)?;
        previous_net = output.value.to_sat();
        previous_txid = record["txid"].as_str().ok_or(Error::Conflict)?;
    }
    Ok(())
}

fn validate_queued_second_redeem_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("queued_second_redeem") else {
        return Ok(());
    };
    let fields = record.as_object().ok_or(Error::Conflict)?;
    let outpoint = OutPoint::from_str(record["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
    if raw.len() > 2_000_000 {
        return Err(Error::Conflict);
    }
    let tx: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let witness: Vec<&[u8]> = tx
        .input
        .first()
        .ok_or(Error::Conflict)?
        .witness
        .iter()
        .collect();
    let secret = hex::decode(state["secret_hex"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let evidence: RevealEvidence =
        serde_json::from_value(state["exposure_record"]["risk_evidence"].clone())
            .map_err(|_| Error::Conflict)?;
    if fields.len() != 4
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["funding_released"] != true
        || state["secret_exposure_possible"] != true
        || record["agreement_id"] != state["exposure_record"]["agreement_id"]
        || record["agreement_id"] != state["watch_plan"]["agreement_id"]
        || record["txid"] != state["exposure_record"]["redeem_txid"]
        || evidence.second.funding_txid != outpoint.txid.to_byte_array()
        || evidence.second.funding_vout != outpoint.vout
        || tx.compute_txid().to_string() != record["txid"]
        || tx.input.len() != 1
        || tx.input[0].previous_output != outpoint
        || tx.output.len() != 1
        || witness.len() != 4
        || witness[1] != secret
        || witness[2] != [1]
        || hex::encode(
            ScriptBuf::from_bytes(witness[3].to_vec())
                .to_p2wsh()
                .as_bytes(),
        ) != state["watch_plan"]["second"]["script_pubkey"]
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_second_redeem_publication(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("second_redeem_publication") else {
        return Ok(());
    };
    validate_queued_second_redeem_record(trade_id, state)?;
    let queued = state.get("queued_second_redeem").ok_or(Error::Conflict)?;
    if record.as_object().map(|fields| fields.len()) != Some(11)
        || record["version"] != "1"
        || record["source"] != "mempool"
        || record["agreement_id"] != queued["agreement_id"]
        || record["txid"] != queued["txid"]
        || record["second_outpoint"] != queued["second_outpoint"]
        || record["chain_profile"] != state["watch_plan"]["second"]["chain_profile"]
        || purity_wire::uint(&record["observed_at_utc"]).map_err(|_| Error::Conflict)? == 0
        || purity_wire::uint(&record["tip_mtp"]).map_err(|_| Error::Conflict)? > u64::from(u32::MAX)
    {
        return Err(Error::Conflict);
    }
    purity_wire::uint(&record["tip_height"]).map_err(|_| Error::Conflict)?;
    for field in ["chain_profile", "tip_hash", "tip_chainwork"] {
        let value = record[field].as_str().ok_or(Error::Conflict)?;
        if value.len() != 64
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(Error::Conflict);
        }
    }
    if record["tip_chainwork"] == "00".repeat(32) {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_reveal_dispatch_reviews(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(reviews) = state.get("reveal_dispatch_reviews") else {
        return Ok(());
    };
    let reviews = reviews
        .as_array()
        .filter(|reviews| !reviews.is_empty())
        .ok_or(Error::Conflict)?;
    let events = validate_transcript_against_state(trade_id, state)?.ok_or(Error::Conflict)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let queued = &state["queued_second_redeem"];
    let second = OutPoint::from_str(queued["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let funding: Transaction = deserialize(
        &hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(Error::Conflict)?,
        )
        .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let mut previous_time = 0;
    for review in reviews {
        let fields = review.as_object().ok_or(Error::Conflict)?;
        let at = purity_wire::uint(&review["evaluated_at_utc"]).map_err(|_| Error::Conflict)?;
        let evidence: RevealEvidence =
            serde_json::from_value(review["risk_evidence"].clone()).map_err(|_| Error::Conflict)?;
        let first_output = funding
            .output
            .get(evidence.first.funding_vout as usize)
            .ok_or(Error::Conflict)?;
        if fields.len() != 5
            || review["version"] != "1"
            || state["secret_exposure_possible"] != true
            || state["ready_event"]["payload"]["sender_role"] != "Initiator"
            || review["agreement_id"] != queued["agreement_id"]
            || review["action_id"]
                != format!(
                    "second-redeem:{}",
                    queued["txid"].as_str().ok_or(Error::Conflict)?
                )
            || at < previous_time
            || at < evidence.utc_lower
            || serde_json::to_value(&evidence).map_err(|_| Error::Conflict)?
                != review["risk_evidence"]
            || evidence.first_tip != evidence.first.tip
            || evidence.second_tip != evidence.second.tip
            || evidence.first.funding_txid != funding.compute_txid().to_byte_array()
            || evidence.second.funding_txid != second.txid.to_byte_array()
            || evidence.second.funding_vout != second.vout
            || hex::encode(first_output.script_pubkey.as_bytes())
                != state["watch_plan"]["first"]["script_pubkey"]
            || first_output.value.to_sat()
                != purity_wire::uint(&terms["first"]["amount"]).map_err(|_| Error::Conflict)?
            || evidence.policy.latest_reveal
                > purity_wire::uint(&terms["deadlines"]["latest_reveal_utc"])
                    .map_err(|_| Error::Conflict)?
            || evidence.policy.max_clock_uncertainty == 0
            || evidence.policy.max_clock_uncertainty
                > purity_wire::uint(&terms["risk"]["clock_uncertainty_seconds"])
                    .map_err(|_| Error::Conflict)?
        {
            return Err(Error::Conflict);
        }
        evaluate_reveal(
            &evidence.policy,
            &evidence.first,
            &evidence.second,
            evidence.utc_lower,
            evidence.utc_upper,
        )
        .map_err(|_| Error::Conflict)?;
        funding::check_live_reveal_time(&evidence, at).map_err(|_| Error::Conflict)?;
        for (name, chain, policy) in [
            ("first", &evidence.first, &evidence.policy.first),
            ("second", &evidence.second, &evidence.policy.second),
        ] {
            let profile = terms[name]["chain_profile"]
                .as_str()
                .ok_or(Error::Conflict)?;
            if hex::encode(chain.profile) != profile
                || chain.refund_locktime
                    != purity_wire::uint(&terms[name]["refund_locktime"])
                        .map_err(|_| Error::Conflict)?
            {
                return Err(Error::Conflict);
            }
            funding::check_signed_chain_risk(terms, profile, policy)
                .map_err(|_| Error::Conflict)?;
        }
        previous_time = at;
    }
    Ok(())
}

fn validate_funding_cpfp_attempts_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get("funding_cpfp_attempts") else {
        return Ok(());
    };
    let records = records.as_array().ok_or(Error::Conflict)?;
    if records.is_empty()
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["funding_released"] != true
    {
        return Err(Error::Conflict);
    }
    let frozen_raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let funding: Transaction = deserialize(&frozen_raw).map_err(|_| Error::Conflict)?;
    if bitcoin::consensus::serialize(&funding) != frozen_raw
        || funding.compute_txid().to_string() != state["frozen_funding"]["txid"]
        || funding.output.len() != 2
    {
        return Err(Error::Conflict);
    }
    let secp = Secp256k1::verification_only();
    let mut previous_txid: Option<String> = None;
    let mut previous_fee = 0u64;
    let mut previous_vout: Option<u64> = None;
    for record in records {
        let fields = record.as_object().ok_or(Error::Conflict)?;
        let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
        if fields.len() != 10 || raw.len() > 2_000_000 {
            return Err(Error::Conflict);
        }
        let raw_bytes = hex::decode(raw).map_err(|_| Error::Conflict)?;
        let child: Transaction = deserialize(&raw_bytes).map_err(|_| Error::Conflict)?;
        let vout = purity_wire::uint(&record["change_vout"]).map_err(|_| Error::Conflict)?;
        let change_index = usize::try_from(vout).map_err(|_| Error::Conflict)?;
        let change = funding.output.get(change_index).ok_or(Error::Conflict)?;
        let other = funding
            .output
            .get(1usize.checked_sub(change_index).ok_or(Error::Conflict)?)
            .ok_or(Error::Conflict)?;
        let fee = purity_wire::uint(&record["fee_sat"]).map_err(|_| Error::Conflict)?;
        let max_fee = purity_wire::uint(&record["max_fee_sat"]).map_err(|_| Error::Conflict)?;
        let min_net = purity_wire::uint(&record["min_net_amount"]).map_err(|_| Error::Conflict)?;
        let min_step =
            purity_wire::uint(&record["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?;
        let witness = child
            .input
            .first()
            .ok_or(Error::Conflict)?
            .witness
            .iter()
            .collect::<Vec<_>>();
        if record["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
            || record["funding_txid"] != funding.compute_txid().to_string()
            || record["txid"] != child.compute_txid().to_string()
            || bitcoin::consensus::serialize(&child) != raw_bytes
            || previous_txid
                .as_ref()
                .map_or(!record["previous_txid"].is_null(), |txid| {
                    record["previous_txid"] != *txid
                })
            || previous_vout.is_some_and(|prior| prior != vout)
            || child.version != bitcoin::transaction::Version::TWO
            || child.lock_time != bitcoin::absolute::LockTime::ZERO
            || child.input.len() != 1
            || child.output.len() != 1
            || child.input[0].previous_output
                != OutPoint::new(
                    funding.compute_txid(),
                    u32::try_from(vout).map_err(|_| Error::Conflict)?,
                )
            || !child.input[0].script_sig.is_empty()
            || child.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || child.output[0].script_pubkey != change.script_pubkey
            || !change.script_pubkey.is_p2wpkh()
            || !other.script_pubkey.is_p2wsh()
            || witness.len() != 2
            || fee == 0
            || fee > max_fee
            || min_step == 0
            || change
                .value
                .to_sat()
                .checked_sub(child.output[0].value.to_sat())
                != Some(fee)
            || child.output[0].value.to_sat() < min_net.max(546)
            || (previous_txid.is_some()
                && fee < previous_fee.checked_add(min_step).ok_or(Error::Conflict)?)
        {
            return Err(Error::Conflict);
        }
        let signature =
            bitcoin::ecdsa::Signature::from_slice(witness[0]).map_err(|_| Error::Conflict)?;
        let pubkey = PublicKey::from_slice(witness[1]).map_err(|_| Error::Conflict)?;
        let mut normalized = signature.signature;
        normalized.normalize_s();
        if !pubkey.compressed
            || signature.sighash_type != EcdsaSighashType::All
            || normalized != signature.signature
            || ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().map_err(|_| Error::Conflict)?)
                != change.script_pubkey
        {
            return Err(Error::Conflict);
        }
        let hash = SighashCache::new(&child)
            .p2wpkh_signature_hash(
                0,
                &change.script_pubkey,
                change.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| Error::Conflict)?;
        secp.verify_ecdsa(
            &Message::from_digest(hash.to_byte_array()),
            &signature.signature,
            &pubkey.inner,
        )
        .map_err(|_| Error::Conflict)?;
        previous_txid = Some(child.compute_txid().to_string());
        previous_fee = fee;
        previous_vout = Some(vout);
    }
    Ok(())
}

fn validate_refund_attempts_record(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(refunds) = state.get("refund_attempts") else {
        return Ok(());
    };
    let refunds = refunds.as_array().ok_or(Error::Conflict)?;
    if refunds.is_empty()
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["funding_released"] != true
    {
        return Err(Error::Conflict);
    }
    let frozen: Transaction = deserialize(
        &hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(Error::Conflict)?,
        )
        .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let mut last_fee = 0;
    let mut last_txid: Option<&str> = None;
    let mut last_outpoint: Option<OutPoint> = None;
    let mut last_destination: Option<ScriptBuf> = None;
    for record in refunds {
        let fields = record.as_object().ok_or(Error::Conflict)?;
        let leg = record["leg"].as_str().ok_or(Error::Conflict)?;
        let expected_role = match leg {
            "first" => "Initiator",
            "second" => "Participant",
            _ => return Err(Error::Conflict),
        };
        let outpoint = OutPoint::from_str(record["outpoint"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let funding_output = frozen
            .output
            .get(outpoint.vout as usize)
            .ok_or(Error::Conflict)?;
        let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
        if raw.len() > 2_000_000 {
            return Err(Error::Conflict);
        }
        let tx: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let witness: Vec<&[u8]> = tx
            .input
            .first()
            .ok_or(Error::Conflict)?
            .witness
            .iter()
            .collect();
        let output = tx.output.first().ok_or(Error::Conflict)?;
        let fee = purity_wire::uint(&record["fee_sat"]).map_err(|_| Error::Conflict)?;
        let txid = record["txid"].as_str().ok_or(Error::Conflict)?;
        if fields.len() != 7
            || record["agreement_id"] != state["ready_event"]["payload"]["agreement_id"]
            || record["agreement_id"] != state["watch_plan"]["agreement_id"]
            || state["ready_event"]["payload"]["sender_role"] != expected_role
            || outpoint.txid.to_string() != state["frozen_funding"]["txid"]
            || tx.input.len() != 1
            || tx.output.len() != 1
            || tx.input[0].previous_output != outpoint
            || !tx.input[0].script_sig.is_empty()
            || tx.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || tx.version != bitcoin::transaction::Version::TWO
            || tx.lock_time.to_consensus_u32() < 500_000_000
            || !output.script_pubkey.is_p2wpkh()
            || output.value.to_sat() < 546
            || witness.len() != 3
            || !witness[1].is_empty()
            || hex::encode(
                ScriptBuf::from_bytes(witness[2].to_vec())
                    .to_p2wsh()
                    .as_bytes(),
            ) != state["watch_plan"][leg]["script_pubkey"]
            || funding_output.script_pubkey != ScriptBuf::from_bytes(witness[2].to_vec()).to_p2wsh()
            || funding_output
                .value
                .to_sat()
                .checked_sub(output.value.to_sat())
                != Some(fee)
            || fee == 0
            || fee <= last_fee
            || tx.compute_txid().to_string() != txid
            || last_txid.map_or(!record["previous_txid"].is_null(), |previous| {
                record["previous_txid"] != previous
            })
            || last_outpoint.is_some_and(|previous| previous != outpoint)
            || last_destination
                .as_ref()
                .is_some_and(|previous| previous != &output.script_pubkey)
        {
            return Err(Error::Conflict);
        }
        last_fee = fee;
        last_txid = Some(txid);
        last_outpoint = Some(outpoint);
        last_destination = Some(output.script_pubkey.clone());
    }
    Ok(())
}

fn validate_secret_scan_cursor(trade_id: &str, state: &Value) -> Result<(), Error> {
    let Some(cursor) = state.get("secret_scan_cursor") else {
        return Ok(());
    };
    let fields = cursor.as_object().ok_or(Error::Conflict)?;
    let outpoint = OutPoint::from_str(cursor["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let next_height = purity_wire::uint(&cursor["next_height"]).map_err(|_| Error::Conflict)?;
    let tip_height = purity_wire::uint(&cursor["tip_height"]).map_err(|_| Error::Conflict)?;
    let frozen_raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let frozen: Transaction = deserialize(&frozen_raw).map_err(|_| Error::Conflict)?;
    let expected_script = hex::decode(
        state["watch_plan"]["second"]["script_pubkey"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    if fields.len() != 6
        || next_height > tip_height.saturating_add(1)
        || frozen
            .output
            .get(outpoint.vout as usize)
            .is_none_or(|output| output.script_pubkey.as_bytes() != expected_script)
        || cursor["tip_hash"]
            .as_str()
            .is_none_or(|hash| BlockHash::from_str(hash).is_err())
        || cursor["funding_block_hash"]
            .as_str()
            .is_none_or(|hash| BlockHash::from_str(hash).is_err())
        || state["ready_event"]["payload"]["trade_id"] != trade_id
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["ready_event"]["payload"]["agreement_id"] != cursor["agreement_id"]
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != outpoint.txid.to_string()
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn verify_ready_event(event: &Value, trade_id: &str) -> Result<purity_wire::VerifiedEvent, Error> {
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?;
    let raw = serde_json::to_vec(event).map_err(|_| Error::Conflict)?;
    let verified = purity_wire::verify(
        &raw,
        purity_wire::VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    if verified.kind() != "READY" || verified.value()["payload"]["trade_id"] != trade_id {
        return Err(Error::Conflict);
    }
    Ok(verified)
}

fn validate_watch_plan(ready: &Value, plan: &Value) -> Result<(), Error> {
    let starts = ready["payload"]["observation_start"]
        .as_array()
        .ok_or(Error::Conflict)?;
    if starts.len() != 2
        || plan.as_object().map(|v| v.len()) != Some(3)
        || plan["agreement_id"] != ready["payload"]["agreement_id"]
        || plan["first"]["chain_profile"] == plan["second"]["chain_profile"]
    {
        return Err(Error::Conflict);
    }
    for leg in ["first", "second"] {
        let entry = &plan[leg];
        let profile = entry["chain_profile"].as_str().ok_or(Error::Conflict)?;
        let start = starts
            .iter()
            .find(|start| start["chain_profile"] == profile)
            .ok_or(Error::Conflict)?;
        let from_height = purity_wire::uint(&entry["from_height"]).map_err(|_| Error::Conflict)?;
        let claimed_height = purity_wire::uint(&start["height"]).map_err(|_| Error::Conflict)?;
        let block_hash = entry["from_block_hash"].as_str().ok_or(Error::Conflict)?;
        let script = hex::decode(entry["script_pubkey"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        if entry.as_object().map(|v| v.len()) != Some(4)
            || from_height > claimed_height
            || BlockHash::from_str(block_hash)
                .map(|hash| hash.to_string() != block_hash)
                .unwrap_or(true)
            || !ScriptBuf::from_bytes(script).is_p2wsh()
        {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

fn seal_value(key: &[u8; 32], aad: &[u8], v: &Value) -> Result<String, Error> {
    let mut nonce = [0u8; 24];
    getrandom::getrandom(&mut nonce).map_err(|_| Error::Storage)?;
    let plaintext = Zeroizing::new(serde_json::to_vec(v).map_err(|_| Error::Storage)?);
    let cipher = XChaCha20Poly1305::new(key.into());
    let encrypted = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &plaintext,
                aad,
            },
        )
        .map_err(|_| Error::Storage)?;
    let mut out = nonce.to_vec();
    out.extend(encrypted);
    Ok(hex::encode(out))
}
fn open_value(key: &[u8; 32], aad: &[u8], raw: &str) -> Result<Value, Error> {
    let bytes = hex::decode(raw).map_err(|_| Error::Storage)?;
    if bytes.len() < 40 {
        return Err(Error::Storage);
    }
    let cipher = XChaCha20Poly1305::new(key.into());
    let plaintext = Zeroizing::new(
        cipher
            .decrypt(
                XNonce::from_slice(&bytes[..24]),
                Payload {
                    msg: &bytes[24..],
                    aad,
                },
            )
            .map_err(|_| Error::Storage)?,
    );
    serde_json::from_slice(&plaintext).map_err(|_| Error::Storage)
}

impl Journal {
    pub fn export_recovery(&self, id: &str, backup_key: &[u8; 32]) -> Result<Value, Error> {
        let snapshot = self
            .connection
            .unchecked_transaction()
            .map_err(|_| Error::Storage)?;
        let (revision, state) = self.load(id)?.ok_or(Error::Conflict)?;
        let body =
            serde_json::json!({"revision":revision,"state":state,"pending":self.pending(id)?});
        snapshot.commit().map_err(|_| Error::Storage)?;
        let aad = serde_json::to_vec(&("purity-recovery-1", id)).map_err(|_| Error::Storage)?;
        Ok(
            serde_json::json!({"version":"1","trade_id":id,"ciphertext":seal_value(backup_key,&aad,&body)?}),
        )
    }
    pub fn import_recovery(&mut self, package: &Value, backup_key: &[u8; 32]) -> Result<(), Error> {
        if package["version"] != "1" || package.as_object().map(|o| o.len()) != Some(3) {
            return Err(Error::Storage);
        }
        let id = package["trade_id"].as_str().ok_or(Error::Storage)?;
        if id.is_empty() || id.len() > 128 {
            return Err(Error::Storage);
        }
        if self.load(id)?.is_some() {
            return Err(Error::Conflict);
        }
        let raw = package["ciphertext"].as_str().ok_or(Error::Storage)?;
        if raw.len() > 8 * 1024 * 1024 {
            return Err(Error::Storage);
        }
        let body = open_value(
            backup_key,
            &serde_json::to_vec(&("purity-recovery-1", id)).map_err(|_| Error::Storage)?,
            raw,
        )?;
        if body.as_object().map(|fields| fields.len()) != Some(3)
            || body["revision"]
                .as_u64()
                .filter(|revision| *revision > 0 && *revision < i64::MAX as u64)
                .is_none()
            || body["pending"]
                .as_array()
                .filter(|actions| actions.len() <= 10_000)
                .is_none()
        {
            return Err(Error::Storage);
        }
        let mut state = body["state"].clone();
        if !state.is_object() {
            return Err(Error::Storage);
        }
        state["recovery_only"] = true.into();
        state["restored_revision"] = body["revision"].clone();
        state["recovery_pending_actions"] = body["pending"].clone();
        // Reconciliation must authorize any retry; never automatically replay an old funding/reveal.
        self.commit_inner(id, 0, &state, &[], CommitAuthority::RecoveryImport)?;
        Ok(())
    }
}

#[cfg(test)]
mod risk_review_tests {
    use super::{
        action_is_sendable, action_name, journal_action_row, journal_trade_row, seal_value,
        trade_name, validate_htlc_funding_history, validate_observed_secret_record,
        validate_observed_secret_source_confirmation, Action, Journal,
    };
    use bitcoin::hashes::{sha256, Hash};
    use serde_json::json;

    #[test]
    fn resolved_accept_is_unsendable_while_other_reservations_remain_open() {
        let finished = Action {
            id: "finished-accept".into(),
            payload: json!({"type":"ACCEPT","event":{"payload":{"trade_id":"finished"}}}),
        };
        let open = Action {
            id: "open-accept".into(),
            payload: json!({"type":"ACCEPT","event":{"payload":{"trade_id":"open"}}}),
        };
        let mut state = json!({"kind":"maker_order_v1","inventory":{"closed":false,
            "trades":{"finished":{"resolution":null},"open":{"resolution":null}}}});
        assert!(action_is_sendable(&state, &finished));
        for resolution in [
            "Settled",
            "RefundConfirmed",
            "UnreleasedAborted",
            "CancelConfirmed",
        ] {
            state["inventory"]["trades"]["finished"]["resolution"] = resolution.into();
            assert!(!action_is_sendable(&state, &finished), "{resolution}");
            assert!(action_is_sendable(&state, &open));
        }
    }

    #[test]
    fn completed_reservations_do_not_deliver_or_return_old_accepts() {
        use purity_order_protocol::{Inventory, MarketLimits, Price, Resolution};
        use purity_wire::{verify, VerifyTime};
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let now = 1800000001;
        let events = vectors
            .as_array()
            .unwrap()
            .iter()
            .take(3)
            .map(|v| {
                verify(
                    &serde_json::to_vec(&v["event"]).unwrap(),
                    VerifyTime {
                        now,
                        future_tolerance: 120,
                    },
                )
                .unwrap()
            })
            .collect::<Vec<_>>();
        let [order, take, accept] = events.as_slice() else {
            unreachable!()
        };
        let context = &order.value()["payload"]["context"];
        let limits = MarketLimits::new(
            context["base_asset_profile"].as_str().unwrap(),
            8,
            2100000000000000,
            context["quote_asset_profile"].as_str().unwrap(),
            8,
            2100000000000000,
        )
        .unwrap();
        let payload = &order.value()["payload"];
        let price = Price::new(
            purity_wire::uint(&payload["price"]["N"]).unwrap(),
            purity_wire::uint(&payload["price"]["D"]).unwrap(),
            8,
        )
        .unwrap();
        let trade = accept.value()["payload"]["trade_id"].as_str().unwrap();
        let assets = purity_swap::ApprovedAssetLimits {
            base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
            quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
            base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
            quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
            base_max_money: 2_100_000_000_000_000,
            quote_max_money: 2_100_000_000_000_000,
            base_dust: 546,
            quote_dust: 546,
        };
        let mut maker_key = [0; 32];
        maker_key[31] = 1;
        let mut taker_key = [0; 32];
        taker_key[31] = 2;
        let mut mailbox_key = [0; 32];
        mailbox_key[31] = 21;
        let outer = purity_wire::seal_private(
            take,
            &payload["contact"],
            purity_wire::SealKeys {
                signing_key: &taker_key,
                nonce: &[4; 32],
                entropy: &[5; 32],
                aux: &[6; 32],
            },
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap();
        let mut template = accept.value()["payload"]["settlement"].clone();
        for field in [
            "trade_id",
            "order_id",
            "take_id",
            "context",
            "maker_pubkey",
            "taker_pubkey",
        ] {
            template.as_object_mut().unwrap().remove(field);
        }
        let request = crate::LocalAcceptRequest {
            order,
            take_id: take.id(),
            settlement_template: &template,
            reservation_deadline: purity_wire::uint(
                &accept.value()["payload"]["reservation_deadline"],
            )
            .unwrap(),
            lifetime_seconds: 300,
        };
        for resolution in [Resolution::Settled, Resolution::RefundConfirmed] {
            let mut journal = Journal::memory().unwrap();
            crate::receive_private_take(
                &mut journal,
                &assets,
                order,
                &purity_wire::canonical(outer.value()).unwrap(),
                &mailbox_key,
                VerifyTime {
                    now,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            crate::accept_order(&mut journal, order, take, accept, &limits, now).unwrap();
            assert_eq!(
                crate::prepare_local_accept(&mut journal, &assets, request, &maker_key, now)
                    .unwrap()
                    .id(),
                accept.id()
            );
            let (revision, mut state) = journal.load(order.id()).unwrap().unwrap();
            let mut inventory = Inventory::restore(
                &state["inventory"],
                purity_wire::uint(&payload["amount"]).unwrap(),
                purity_wire::uint(&payload["min_fill"]).unwrap(),
                u64::try_from(price.step()).unwrap(),
            )
            .unwrap();
            inventory.resolve(trade, resolution).unwrap();
            state["inventory"] = serde_json::to_value(inventory).unwrap();
            // Seed a recorded outcome; approval and persistence are exercised by the node tests.
            let sealed = seal_value(
                &journal.key,
                &serde_json::to_vec(&("state", order.id(), revision)).unwrap(),
                &state,
            )
            .unwrap();
            journal
                .connection
                .execute(
                    "UPDATE trades SET state=?1 WHERE id=?2",
                    rusqlite::params![sealed, journal_trade_row(&journal.key, order.id()).unwrap()],
                )
                .unwrap();
            assert!(journal.pending(order.id()).unwrap().is_empty());
            let mut delivered = 0;
            assert_eq!(
                crate::dispatch_pending_accepts(
                    &mut journal,
                    order,
                    || now,
                    |_, _| {
                        delivered += 1;
                        Ok(())
                    }
                )
                .unwrap(),
                0
            );
            assert_eq!(delivered, 0);
            assert!(crate::accept_order(&mut journal, order, take, accept, &limits, now).is_err());
            assert!(
                crate::prepare_local_accept(&mut journal, &assets, request, &maker_key, now)
                    .is_err()
            );
            assert_eq!(
                journal.load(order.id()).unwrap().unwrap(),
                (revision, state)
            );
        }
    }

    #[test]
    fn settlement_review_requires_dedicated_append_and_preserves_history() {
        let mut journal = Journal::memory().unwrap();
        let trade = "settlement-review";
        let revision = journal.commit(trade, 0, &json!({}), &[]).unwrap();
        let review = json!({
            "kind":"regtest-settlement-risk-v1",
            "trade_id":trade,
            "agreement_id":"11".repeat(32),
            "reviewed_at_utc":"100",
            "evidence":{"outcome":"Redeemed"},
        });
        let mut direct = json!({"settlement_risk_reviews":[review.clone()]});
        assert!(journal.commit(trade, revision, &direct, &[]).is_err());
        let reviewed = journal
            .append_settlement_risk_review(trade, revision, &review)
            .unwrap();
        assert_eq!(reviewed, revision + 1);
        let (_, stored) = journal.load(trade).unwrap().unwrap();
        assert_eq!(stored["settlement_risk_reviews"], json!([review]));
        direct["settlement_risk_reviews"] = json!([]);
        assert!(journal.commit(trade, reviewed, &direct, &[]).is_err());
    }

    #[test]
    fn paused_settlement_review_is_append_only_and_keeps_pause() {
        let mut journal = Journal::memory().unwrap();
        let trade = "paused-settlement-review";
        let initial = json!({
            "watch_reorg_pending":{"first":true},
            "settlement_observation_fault":{"first":true},
        });
        let revision = journal.commit(trade, 0, &initial, &[]).unwrap();
        let review = json!({
            "kind":"regtest-paused-settlement-risk-v1",
            "trade_id":trade,
            "agreement_id":"11".repeat(32),
            "reviewed_at_utc":"100",
            "evidence":{"outcome":"Redeemed"},
        });
        let reviewed = journal
            .append_settlement_risk_review(trade, revision, &review)
            .unwrap();
        let (_, stored) = journal.load(trade).unwrap().unwrap();
        assert_eq!(reviewed, revision + 1);
        assert_eq!(stored["settlement_risk_reviews"], json!([review]));
        assert_eq!(stored["watch_reorg_pending"]["first"], true);
        assert_eq!(stored["settlement_observation_fault"]["first"], true);
        let mut without_review = stored.clone();
        without_review["settlement_risk_reviews"] = json!([]);
        assert!(journal
            .commit(trade, reviewed, &without_review, &[])
            .is_err());
    }

    #[test]
    fn settlement_spend_tip_anchor_cannot_be_rewritten() {
        let mut journal = Journal::memory().unwrap();
        let outpoint = format!("{}:0", "11".repeat(32));
        let history = json!({
            "htlc_spend_history":{"first":[{
                "outpoint":outpoint,
                "txid":"22".repeat(32),
                "block_hash":"33".repeat(32),
                "refund":false,
            }]},
            "settlement_spend_tip_anchor":{"first":{
                "outpoint":outpoint,
                "txid":"22".repeat(32),
                "block_hash":"33".repeat(32),
                "tip_hash":"44".repeat(32),
                "tip_height":"102",
                "spend_height":"102",
            }},
        });
        let revision = journal.commit("t", 0, &history, &[]).unwrap();
        let mut changed = history;
        changed["settlement_spend_tip_anchor"]["first"]["tip_hash"] = "55".repeat(32).into();
        assert!(journal.commit("t", revision, &changed, &[]).is_err());
    }

    #[test]
    fn legacy_mixed_spend_history_is_repaired_under_writer_fence() {
        let mut journal = Journal::memory().unwrap();
        let state = json!({
            "htlc_spend_history":{
                "first":[{"outpoint":format!("{}:0", "11".repeat(32)),"txid":"33".repeat(32),"block_hash":"44".repeat(32),"refund":false}],
                "second":[{"outpoint":format!("{}:0", "22".repeat(32)),"txid":"55".repeat(32),"block_hash":"66".repeat(32),"refund":true}],
            },
            "watch_reorg_pending":{"first":false,"second":true},
            "settlement_observation_fault":{"second":true},
        });
        let sealed = seal_value(
            &journal.key,
            &serde_json::to_vec(&("state", "legacy", 1u64)).unwrap(),
            &state,
        )
        .unwrap();
        journal
            .connection
            .execute(
                "INSERT INTO trades(id,revision,state,name) VALUES(?1,1,?2,?3)",
                rusqlite::params![
                    journal_trade_row(&journal.key, "legacy").unwrap(),
                    sealed,
                    trade_name(&journal.key, "legacy").unwrap()
                ],
            )
            .unwrap();
        assert!(journal.protect_mixed_spend_history("legacy").unwrap());
        let (revision, repaired) = journal.load("legacy").unwrap().unwrap();
        assert_eq!(revision, 2);
        assert_eq!(repaired["htlc_spend_history"], state["htlc_spend_history"]);
        for leg in ["first", "second"] {
            assert_eq!(repaired["watch_reorg_pending"][leg], true);
            assert_eq!(repaired["settlement_observation_fault"][leg], true);
        }
        assert!(!journal.protect_mixed_spend_history("legacy").unwrap());
    }

    #[test]
    fn legacy_mixed_spend_history_blocks_electrum_cpfp_submission() {
        let mut journal = Journal::memory().unwrap();
        let attempt = json!({"txid":"child","state":"unknown"});
        let state = json!({
            "funding_cpfp_attempts":[{"txid":"child","raw_hex":"00"}],
            "electrum_cpfp_dispatches":[attempt.clone()],
        });
        let sealed_state = seal_value(
            &journal.key,
            &serde_json::to_vec(&("state", "legacy", 1u64)).unwrap(),
            &state,
        )
        .unwrap();
        journal
            .connection
            .execute(
                "INSERT INTO trades(id,revision,state,name) VALUES(?1,1,?2,?3)",
                rusqlite::params![
                    journal_trade_row(&journal.key, "legacy").unwrap(),
                    sealed_state,
                    trade_name(&journal.key, "legacy").unwrap()
                ],
            )
            .unwrap();
        let action = json!({"type":"BROADCAST_CPFP","txid":"child","raw_hex":"00"});
        let sealed_action = seal_value(
            &journal.key,
            &serde_json::to_vec(&("action", "legacy", "cpfp")).unwrap(),
            &action,
        )
        .unwrap();
        journal
            .connection
            .execute(
                "INSERT INTO outbox(trade,id,payload,sent,name) VALUES(?1,?2,?3,0,?4)",
                rusqlite::params![
                    journal_trade_row(&journal.key, "legacy").unwrap(),
                    journal_action_row(&journal.key, "legacy", "cpfp").unwrap(),
                    sealed_action,
                    action_name(&journal.key, "legacy", "cpfp").unwrap()
                ],
            )
            .unwrap();
        let submit = |journal: &mut Journal| {
            journal
                .with_pending_electrum_action(
                    "legacy",
                    "cpfp",
                    crate::electrum_submission::ElectrumAction::FundingCpfp,
                    1,
                    &attempt,
                    |_| true,
                )
                .unwrap()
        };
        assert_eq!(submit(&mut journal), Some(true));
        let mut mixed = state;
        mixed["htlc_spend_history"] = json!({
            "first":[{"refund":false}],
            "second":[{"refund":true}],
        });
        let sealed_mixed = seal_value(
            &journal.key,
            &serde_json::to_vec(&("state", "legacy", 1u64)).unwrap(),
            &mixed,
        )
        .unwrap();
        journal
            .connection
            .execute(
                "UPDATE trades SET state=?1 WHERE id=?2",
                [
                    sealed_mixed,
                    journal_trade_row(&journal.key, "legacy").unwrap(),
                ],
            )
            .unwrap();
        assert_eq!(submit(&mut journal), None);
    }

    #[test]
    fn risk_pauses_keep_protective_exits_and_block_new_risk() {
        use crate::electrum_submission::ElectrumAction;
        let paused = json!({"first":true,"second":true});
        let cases = [
            (
                ElectrumAction::Refund,
                json!({"type":"BROADCAST_REFUND","txid":"refund","raw_hex":"00"}),
                json!({"funding_released":true,"refund_attempts":[{"txid":"refund","raw_hex":"00"}],
                    "electrum_refund_dispatch":{"txid":"refund","state":"unknown"}}),
                true,
            ),
            (
                ElectrumAction::FirstRedeem,
                json!({"type":"BROADCAST_REDEEM","txid":"redeem","raw_hex":"00"}),
                json!({"funding_released":true,"observed_secret":{},
                    "queued_first_redeem":{"txid":"redeem","raw_hex":"00"},
                    "electrum_first_redeem_dispatch":{"txid":"redeem","state":"unknown"}}),
                true,
            ),
            (
                ElectrumAction::FundingCpfp,
                json!({"type":"BROADCAST_CPFP","txid":"child","raw_hex":"00"}),
                json!({"funding_released":true,"funding_cpfp_attempts":[{"txid":"child","raw_hex":"00"}],
                    "electrum_cpfp_dispatches":[{"txid":"child","state":"unknown"}]}),
                false,
            ),
        ];
        for (index, (kind, action, mut state, allowed)) in cases.into_iter().enumerate() {
            let trade = format!("paused-{index}");
            state["watch_reorg_pending"] = paused.clone();
            state["settlement_observation_fault"] = paused.clone();
            let mut journal = Journal::memory().unwrap();
            let sealed_state = seal_value(
                &journal.key,
                &serde_json::to_vec(&("state", trade.as_str(), 1u64)).unwrap(),
                &state,
            )
            .unwrap();
            journal
                .connection
                .execute(
                    "INSERT INTO trades(id,revision,state,name) VALUES(?1,1,?2,?3)",
                    rusqlite::params![
                        journal_trade_row(&journal.key, &trade).unwrap(),
                        sealed_state,
                        trade_name(&journal.key, &trade).unwrap()
                    ],
                )
                .unwrap();
            let sealed_action = seal_value(
                &journal.key,
                &serde_json::to_vec(&("action", trade.as_str(), "exit")).unwrap(),
                &action,
            )
            .unwrap();
            journal
                .connection
                .execute(
                    "INSERT INTO outbox(trade,id,payload,sent,name) VALUES(?1,?2,?3,0,?4)",
                    rusqlite::params![
                        journal_trade_row(&journal.key, &trade).unwrap(),
                        journal_action_row(&journal.key, &trade, "exit").unwrap(),
                        sealed_action,
                        action_name(&journal.key, &trade, "exit").unwrap()
                    ],
                )
                .unwrap();
            let attempt = kind.attempt(&state, &action["txid"]).unwrap().clone();
            let sent = journal
                .with_pending_electrum_action(&trade, "exit", kind, 1, &attempt, |_| true)
                .unwrap();
            assert_eq!(sent.is_some(), allowed, "{}", action["type"]);
        }
    }

    #[test]
    fn htlc_funding_history_is_structured_and_append_only() {
        let original = json!({
            "outpoint":format!("{}:0", "11".repeat(32)),
            "block_hash":"22".repeat(32),
            "height":"101",
        });
        let mut state = json!({"htlc_funding_history":{"first":[original.clone()]}});
        assert!(validate_htlc_funding_history(&state).is_ok());
        let mut journal = Journal::memory().unwrap();
        let revision = journal.commit("trade", 0, &state, &[]).unwrap();
        state["htlc_funding_history"]["first"] = json!([]);
        assert!(journal.commit("trade", revision, &state, &[]).is_err());
        state["htlc_funding_history"]["first"] = json!([original]);
        state["htlc_funding_history"]["first"][0]["height"] = "102".into();
        assert!(journal.commit("trade", revision, &state, &[]).is_err());
        state["htlc_funding_history"]["first"][0]["height"] = "101".into();
        state["htlc_funding_history"]["first"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "outpoint":format!("{}:0", "11".repeat(32)),
                "block_hash":"33".repeat(32),
                "height":"102",
            }));
        assert!(journal.commit("trade", revision, &state, &[]).is_err());
        state["watch_reorg_pending"] = json!({"first":true});
        assert!(journal.commit("trade", revision, &state, &[]).is_err());
        state["settlement_observation_fault"] = json!({"first":true});
        let reviewed_revision = journal.commit("trade", revision, &state, &[]).unwrap();
        state
            .as_object_mut()
            .unwrap()
            .remove("settlement_observation_fault");
        assert!(journal
            .commit("trade", reviewed_revision, &state, &[])
            .is_err());
    }

    #[test]
    fn observed_secret_with_signed_second_leg_exit_requires_atomic_risk_pause() {
        let secret = [7u8; 32];
        let mut state = json!({
            "observed_secret": {
                "agreement_id":"agreement",
                "second_outpoint":format!("{}:0", "11".repeat(32)),
                "spending_txid":"22".repeat(32),
                "secret_hex":hex::encode(secret),
                "secret_hash":sha256::Hash::hash(&secret).to_string(),
                "observed_tip":"33".repeat(32),
                "location":"mempool",
            },
            "ready_sent":true,
            "ready_event":{"payload":{"trade_id":"trade","sender_role":"Participant","agreement_id":"agreement"}},
            "peer_ready_event":{"payload":{"sender_role":"Initiator"}},
            "funding_released":true,
            "frozen_funding":{"txid":"11".repeat(32)},
            "watch_reorg_pending":{"second":false},
        });
        assert!(validate_observed_secret_record("trade", &state).is_ok());
        state["funding_cancel"] = json!({"txid":"44".repeat(32)});
        assert!(validate_observed_secret_record("trade", &state).is_err());
        state.as_object_mut().unwrap().remove("funding_cancel");
        state["refund_attempts"] = json!([{"txid":"55".repeat(32)}]);
        assert!(validate_observed_secret_record("trade", &state).is_err());
        state["watch_reorg_pending"]["second"] = true.into();
        assert!(validate_observed_secret_record("trade", &state).is_ok());
    }

    #[test]
    fn secret_source_confirmation_must_match_immutable_secret_record() {
        let mut state = json!({
            "observed_secret": {
                "agreement_id":"agreement",
                "spending_txid":"11".repeat(32),
            },
            "observed_secret_source_confirmation": {
                "agreement_id":"agreement",
                "txid":"11".repeat(32),
                "block_hash":"22".repeat(32),
                "tip_hash":"33".repeat(32),
                "tip_height":"101",
                "confirmations":"1",
            },
        });
        assert!(validate_observed_secret_source_confirmation(&state).is_ok());
        for (field, value) in [
            ("agreement_id", json!("other")),
            ("txid", json!("44".repeat(32))),
            ("block_hash", json!("invalid")),
            ("tip_hash", json!("invalid")),
            ("tip_height", json!("-1")),
            ("confirmations", json!("0")),
            ("confirmations", json!("103")),
        ] {
            let old = state["observed_secret_source_confirmation"][field].clone();
            state["observed_secret_source_confirmation"][field] = value;
            assert!(
                validate_observed_secret_source_confirmation(&state).is_err(),
                "accepted invalid {field}"
            );
            state["observed_secret_source_confirmation"][field] = old;
        }
        state.as_object_mut().unwrap().remove("observed_secret");
        assert!(validate_observed_secret_source_confirmation(&state).is_err());
    }

    #[test]
    fn peer_abort_fences_cooperation_but_not_existing_fund_recovery() {
        let allowed = |abort_field: &str, kind: &str, txid: &str| {
            let mut state = json!({"funding_cancel":{"txid":"cancel","raw_hex":"00"}});
            state[abort_field] = json!({});
            action_is_sendable(
                &state,
                &Action {
                    id: kind.to_owned(),
                    payload: json!({"type":kind,"txid":txid,"raw_hex":"00"}),
                },
            )
        };
        for abort_field in ["peer_abort_event", "local_abort_event"] {
            assert!(!allowed(abort_field, "READY", ""));
            assert!(!allowed(abort_field, "BROADCAST_FUNDING", "funding"));
            assert!(allowed(abort_field, "BROADCAST_CPFP", "child"));
            assert!(allowed(abort_field, "BROADCAST_CANCEL", "cancel"));
            assert!(allowed(abort_field, "BROADCAST_REFUND", "refund"));
            assert!(allowed(abort_field, "BROADCAST_REDEEM", "redeem"));
        }
    }

    #[test]
    fn observed_secret_fences_pending_cancel_broadcast() {
        let action = Action {
            id: "cancel:txid".into(),
            payload: json!({"type":"BROADCAST_CANCEL","txid":"txid","raw_hex":"00"}),
        };
        let mut state = json!({
            "funding_cancel":{"txid":"txid","raw_hex":"00"},
            "funding_cancel_requested":true,
        });
        assert!(action_is_sendable(&state, &action));
        state["observed_secret"] = json!({});
        assert!(!action_is_sendable(&state, &action));
    }

    #[test]
    fn observed_secret_fences_pending_refund_broadcast() {
        let action = Action {
            id: "refund:txid".into(),
            payload: json!({"type":"BROADCAST_REFUND","txid":"txid","raw_hex":"00"}),
        };
        let mut state = json!({"refund_attempts":[{"txid":"txid","raw_hex":"00"}]});
        assert!(action_is_sendable(&state, &action));
        state["observed_secret"] = json!({});
        assert!(!action_is_sendable(&state, &action));
    }

    #[test]
    fn requested_funding_cancel_fences_pending_cpfp_broadcast() {
        let action = Action {
            id: "cpfp:txid".into(),
            payload: json!({"type":"BROADCAST_CPFP","txid":"txid","raw_hex":"00"}),
        };
        let mut state = json!({"funding_cpfp_attempts":[{"txid":"txid","raw_hex":"00"}]});
        assert!(action_is_sendable(&state, &action));
        state["funding_cancel_requested"] = true.into();
        assert!(!action_is_sendable(&state, &action));
    }

    #[test]
    fn legacy_mixed_spend_history_blocks_outbox_until_durably_paused() {
        let mut state = json!({
            "htlc_spend_history":{
                "first":[{"refund":false}],
                "second":[{"refund":true}],
            },
            "watch_reorg_pending":{"first":false,"second":true},
            "settlement_observation_fault":{"second":true},
            "funding_cancel":{"txid":"cancel","raw_hex":"00"},
        });
        for kind in [
            "READY",
            "BROADCAST_FUNDING",
            "BROADCAST_CANCEL",
            "BROADCAST_REFUND",
            "BROADCAST_CPFP",
            "BROADCAST_REDEEM",
        ] {
            assert!(!action_is_sendable(
                &state,
                &Action {
                    id: kind.into(),
                    payload: json!({"type":kind,"txid":"cancel","raw_hex":"00"}),
                },
            ));
        }
        state["watch_reorg_pending"]["first"] = true.into();
        state["settlement_observation_fault"]["first"] = true.into();
        assert!(action_is_sendable(
            &state,
            &Action {
                id: "redeem".into(),
                payload: json!({"type":"BROADCAST_REDEEM"}),
            },
        ));
    }

    #[test]
    fn unfunded_review_is_the_only_way_to_clear_a_pause_and_keeps_immutable_evidence() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let ready = &vectors[6]["event"];
        let trade = ready["payload"]["trade_id"].as_str().unwrap();
        let id = ready["event_id"].as_str().unwrap();
        let starts = ready["payload"]["observation_start"].as_array().unwrap();
        let first_hash = "22".repeat(32);
        let second_hash = "44".repeat(32);
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                trade,
                0,
                &json!({
                    "ready_sent":true,
                    "ready_event_id":id,
                    "ready_event":ready,
                    "watch_installed":true,
                    "watch_plan":{
                        "agreement_id":ready["payload"]["agreement_id"],
                        "first":{"chain_profile":starts[0]["chain_profile"],"script_pubkey":format!("0020{}", "11".repeat(32)),"from_height":"0","from_block_hash":first_hash},
                        "second":{"chain_profile":starts[1]["chain_profile"],"script_pubkey":format!("0020{}", "33".repeat(32)),"from_height":"0","from_block_hash":second_hash}
                    },
                    "watch_cursors":{
                        "first":{"tip_hash":first_hash,"tip_height":"0","next_height":"1"},
                        "second":{"tip_hash":second_hash,"tip_height":"0","next_height":"1"}
                    },
                    "watch_reorg_pending":{"first":true,"second":false}
                }),
                &[Action {
                    id: id.into(),
                    payload: json!({"type":"READY","event":ready}),
                }],
            )
            .unwrap();
        let review = json!({
            "kind":"unfunded-watch-v1",
            "reviewed_at_utc":"1800000001",
            "first":{"tip_hash":first_hash,"height":"0","chainwork":"01","mtp":"1","electrum_script_mempool_empty":true},
            "second":{"tip_hash":second_hash,"height":"0","chainwork":"01","mtp":"1","electrum_script_mempool_empty":true}
        });
        let (_, mut state) = journal.load(trade).unwrap().unwrap();
        state["watch_reorg_pending"]["first"] = false.into();
        assert!(journal.commit(trade, 1, &state, &[]).is_err());
        let mut wrong_tip = review.clone();
        wrong_tip["first"]["tip_hash"] = "00".repeat(32).into();
        assert!(journal
            .clear_unfunded_watch_fault(trade, 1, &wrong_tip)
            .is_err());
        journal
            .clear_unfunded_watch_fault(trade, 1, &review)
            .unwrap();
        let (revision, state) = journal.load(trade).unwrap().unwrap();
        assert_eq!(revision, 2);
        assert_eq!(
            state["watch_reorg_pending"],
            json!({"first":false,"second":false})
        );
        assert_eq!(state["watch_risk_reviews"], json!([review]));
        let mut removed_review = state.clone();
        removed_review
            .as_object_mut()
            .unwrap()
            .remove("watch_risk_reviews");
        assert!(journal
            .commit(trade, revision, &removed_review, &[])
            .is_err());
        let mut later_fault = state;
        later_fault["watch_reorg_pending"]["first"] = true.into();
        later_fault["watch_hits"] = json!([{"leg":"second","outpoint":"test:0"}]);
        let fault_revision = journal.commit(trade, revision, &later_fault, &[]).unwrap();
        let (_, mut erased_hit) = journal.load(trade).unwrap().unwrap();
        erased_hit.as_object_mut().unwrap().remove("watch_hits");
        assert!(journal
            .commit(trade, fault_revision, &erased_hit, &[])
            .is_err());
        assert!(journal
            .clear_unfunded_watch_fault(trade, revision, &review)
            .is_err());
    }
}
