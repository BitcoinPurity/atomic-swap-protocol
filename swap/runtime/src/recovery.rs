use crate::watch::mark_watch_fault;
use crate::{
    poll_durable_regtest_resolutions, poll_durable_regtest_secret_sources,
    poll_durable_regtest_watches, reconcile_queued_regtest_first_redeem,
    reconcile_queued_regtest_funding, reconcile_queued_regtest_funding_cancel,
    reconcile_queued_regtest_funding_cpfp, reconcile_queued_regtest_refund,
    reconcile_queued_regtest_second_redeem, Error, FundingCancelDispatchStatus,
    FundingCpfpDispatchStatus, FundingCpfpObservationStatus, FundingDispatchStatus, Journal,
    LocalCpfpDispatchPolicy, LocalFundingRiskPolicy, LocalRevealDispatchPolicy,
    RecoveryResolutionOutcome, RecoverySecretOutcome, RecoveryWatchOutcome, RedeemDispatchStatus,
    RefundDispatchStatus, RegtestRecoverySource, StageFundingError,
};
use crate::{WatchError, WatchLeg};
use purity_chain_backends::ElectrumBackend;
use purity_swap::ApprovedAssetLimits;
use std::time::Duration;

#[derive(Debug)]
pub struct RecoveryObservationCycle {
    pub watches: Vec<RecoveryWatchOutcome>,
    pub fundings: Vec<RecoveryFundingOutcome>,
    pub peer_fundings: Vec<RecoveryPeerFundingOutcome>,
    pub cpfps: Vec<RecoveryCpfpOutcome>,
    pub second_redeems: Vec<RecoverySecondRedeemOutcome>,
    pub secrets: Vec<RecoverySecretOutcome>,
    pub resolutions: Vec<RecoveryResolutionOutcome>,
    pub protected_maker_orders: Vec<String>,
}

#[derive(Debug)]
pub struct RecoveryCycle {
    pub observations: RecoveryObservationCycle,
    pub cancels: Vec<RecoveryCancelOutcome>,
    pub refunds: Vec<RecoveryRefundOutcome>,
    pub first_redeems: Vec<RecoveryFirstRedeemOutcome>,
    pub first_redeem_replacements: Vec<RecoveryFirstRedeemReplacementOutcome>,
    pub second_redeem_replacements: Vec<RecoverySecondRedeemReplacementOutcome>,
    pub maker_inventory: Vec<crate::RecoveryMakerInventoryOutcome>,
    pub maker_unreleased_inventory: Vec<crate::RecoveryMakerInventoryOutcome>,
    pub maker_cancel_inventory: Vec<crate::RecoveryMakerInventoryOutcome>,
    pub watch_reviews: Vec<crate::RecoveryWatchReviewOutcome>,
    pub cpfp_dispatches: Vec<RecoveryCpfpDispatchOutcome>,
    pub cpfp_preparations: Vec<RecoveryCpfpPreparationOutcome>,
    pub cpfp_replacements: Vec<RecoveryCpfpPreparationOutcome>,
    pub funding_dispatches: Vec<RecoveryFundingDispatchOutcome>,
    pub funding_queues: Vec<RecoveryFundingQueueOutcome>,
    pub second_redeem_dispatches: Vec<RecoverySecondRedeemDispatchOutcome>,
    /// Distinct trades with persistent chain risk, settlement fault, or backup isolation.
    pub safety_paused_trades: usize,
    pub safety_pauses: Vec<RecoverySafetyPause>,
}

#[derive(Debug)]
pub struct RecoveryFundingQueueOutcome {
    pub trade_id: String,
    pub result: Result<crate::FundingQueueStatus, StageFundingError>,
}

#[derive(Debug, serde::Serialize)]
pub struct RecoverySafetyPause {
    pub trade_id: String,
    pub reasons: Vec<&'static str>,
}

pub fn poll_durable_regtest_funding_queues<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policies: &std::collections::BTreeMap<String, crate::LocalFundingQueuePolicy>,
) -> Result<Vec<RecoveryFundingQueueOutcome>, Error> {
    if policies.values().any(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let Some(policy) = policies.get(&trade_id) else {
            continue;
        };
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        if state["ready_sent"] != true {
            continue;
        }
        let result = (|| {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => agreement,
                    Err(Error::Storage) => return Err(StageFundingError::Journal(Error::Storage)),
                    Err(_) => {
                        journal.pause_both_watch_legs(&trade_id)?;
                        return Err(StageFundingError::State);
                    }
                };
            let terms = agreement.validated();
            let pair = if terms.first().chain_profile == assets.base_chain_profile
                && terms.second().chain_profile == assets.quote_chain_profile
            {
                (backends[0], backends[1])
            } else if terms.first().chain_profile == assets.quote_chain_profile
                && terms.second().chain_profile == assets.base_chain_profile
            {
                (backends[1], backends[0])
            } else {
                journal.pause_both_watch_legs(&trade_id)?;
                return Err(StageFundingError::State);
            };
            crate::queue_regtest_frozen_funding(journal, &agreement, pair, policy)
        })();
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcomes.push(RecoveryFundingQueueOutcome { trade_id, result });
    }
    Ok(outcomes)
}

impl RecoveryCycle {
    pub fn queue_fundings(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [&ElectrumBackend; 2],
        policies: &std::collections::BTreeMap<String, crate::LocalFundingQueuePolicy>,
    ) -> Result<(), Error> {
        self.funding_queues =
            poll_durable_regtest_funding_queues(journal, assets, backends, policies)?;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }
    pub fn review_watches<F>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [&ElectrumBackend; 2],
        policies: &std::collections::BTreeMap<String, crate::LocalWatchReviewPolicy>,
        authorize: F,
    ) -> Result<(), Error>
    where
        F: FnMut(&str, crate::WatchReviewEvidence<'_>) -> bool,
    {
        self.watch_reviews = crate::poll_durable_regtest_watch_reviews(
            journal, assets, backends, policies, authorize,
        )?;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }
    pub fn resolve_cancelled_maker_inventories<F>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [&ElectrumBackend; 2],
        policies: &std::collections::BTreeMap<String, crate::LocalMakerCancellationPolicy>,
        authorize: F,
    ) -> Result<(), Error>
    where
        F: FnMut(&str, &purity_swap::CancellationReview) -> bool,
    {
        self.maker_cancel_inventory = crate::poll_durable_regtest_cancelled_maker_inventories(
            journal, assets, backends, policies, authorize,
        )?;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }
    pub fn resolve_unreleased_maker_inventories<F>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        trades: &std::collections::BTreeSet<String>,
        authorize: F,
    ) -> Result<(), Error>
    where
        F: FnMut(&str, &serde_json::Value) -> bool,
    {
        self.maker_unreleased_inventory =
            crate::poll_durable_unreleased_maker_inventories(journal, assets, trades, authorize)?;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }
    pub fn resolve_maker_inventories<F>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [&ElectrumBackend; 2],
        policies: &std::collections::BTreeMap<String, crate::LocalMakerInventoryPolicy>,
        authorize: F,
    ) -> Result<(), Error>
    where
        F: FnMut(&str, &purity_swap::SettlementReview) -> bool,
    {
        self.maker_inventory = crate::poll_durable_regtest_maker_inventories(
            journal, assets, backends, policies, authorize,
        )?;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }
    pub fn reprice_first_redeems<'a, B: Copy + Into<RegtestRecoverySource<'a>>, S>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [B; 2],
        policies: &std::collections::BTreeMap<
            String,
            crate::LocalFirstRedeemReplacementQuotePolicy,
        >,
        mut signer: S,
    ) -> Result<(), Error>
    where
        S: FnMut(
            &str,
            &purity_swap::SpendIntent<'_>,
            &purity_swap::SignRequest,
            crate::ObservedSpendRequest<'_>,
        ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    {
        if policies.values().any(|policy| !policy.is_valid()) {
            return Err(Error::Conflict);
        }
        let mut outcomes = Vec::new();
        for trade_id in journal.recovery_trade_ids()? {
            let Some(policy) = policies.get(&trade_id) else {
                continue;
            };
            let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
            if state["recovery_only"] == true
                || state["ready_sent"] != true
                || state["funding_released"] != true
                || state["ready_event"]["payload"]["sender_role"] != "Participant"
            {
                continue;
            }
            let result = (|| {
                let agreement =
                    match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                        Ok(agreement) => agreement,
                        Err(Error::Storage) => {
                            return Err(StageFundingError::Journal(Error::Storage))
                        }
                        Err(_) => {
                            journal.current_writer()?;
                            journal.pause_both_watch_legs(&trade_id)?;
                            return Err(StageFundingError::State);
                        }
                    };
                let profile = &agreement.validated().first().chain_profile;
                let backend = if profile == assets.base_chain_profile {
                    backends[0]
                } else if profile == assets.quote_chain_profile {
                    backends[1]
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    return Err(StageFundingError::State);
                };
                crate::reprice_recovered_regtest_first_redeem_with_quote(
                    journal,
                    &agreement,
                    backend,
                    *policy,
                    |intent, request, context| signer(&trade_id, intent, request, context),
                )
            })();
            if let Err(StageFundingError::Journal(error)) = result {
                return Err(error);
            }
            outcomes.push(RecoveryFirstRedeemReplacementOutcome { trade_id, result });
        }
        self.first_redeem_replacements = outcomes;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }

    pub fn reprice_second_redeems<'a, B: Copy + Into<RegtestRecoverySource<'a>>, S>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [B; 2],
        policies: &std::collections::BTreeMap<
            String,
            crate::LocalSecondRedeemReplacementQuotePolicy,
        >,
        mut signer: S,
    ) -> Result<(), Error>
    where
        S: FnMut(
            &str,
            &purity_swap::SpendIntent<'_>,
            &purity_swap::SignRequest,
            crate::ObservedSpendRequest<'_>,
        ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    {
        if policies.values().any(|policy| !policy.is_valid()) {
            return Err(Error::Conflict);
        }
        let mut outcomes = Vec::new();
        for trade_id in journal.recovery_trade_ids()? {
            let Some(policy) = policies.get(&trade_id) else {
                continue;
            };
            let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
            if state["recovery_only"] == true
                || state["ready_sent"] != true
                || state["funding_released"] != true
                || state["ready_event"]["payload"]["sender_role"] != "Initiator"
            {
                continue;
            }
            let result = (|| {
                let agreement =
                    match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                        Ok(agreement) => agreement,
                        Err(Error::Storage) => {
                            return Err(StageFundingError::Journal(Error::Storage))
                        }
                        Err(_) => {
                            journal.current_writer()?;
                            journal.pause_both_watch_legs(&trade_id)?;
                            return Err(StageFundingError::State);
                        }
                    };
                let profile = &agreement.validated().second().chain_profile;
                let backend = if profile == assets.base_chain_profile {
                    backends[0]
                } else if profile == assets.quote_chain_profile {
                    backends[1]
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    return Err(StageFundingError::State);
                };
                crate::reprice_recovered_regtest_second_redeem_with_quote(
                    journal,
                    &agreement,
                    backend,
                    *policy,
                    |intent, request, context| signer(&trade_id, intent, request, context),
                )
            })();
            if let Err(StageFundingError::Journal(error)) = result {
                return Err(error);
            }
            outcomes.push(RecoverySecondRedeemReplacementOutcome { trade_id, result });
        }
        self.second_redeem_replacements = outcomes;
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }

    /// Run after existing-candidate dispatch; this only saves new candidates.
    pub fn prepare_cpfps<'a, B: Copy + Into<RegtestRecoverySource<'a>>, S>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [B; 2],
        policies: &std::collections::BTreeMap<String, LocalCpfpPreparationPolicy>,
        signer: S,
    ) -> Result<(), Error>
    where
        S: FnMut(
            &str,
            &purity_swap::CpfpIntent<'_>,
            &purity_swap::CpfpSignRequest,
        ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    {
        self.prepare_cpfp_candidates(journal, assets, backends, policies, signer, false)
    }

    pub fn reprice_cpfps<'a, B: Copy + Into<RegtestRecoverySource<'a>>, S>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [B; 2],
        policies: &std::collections::BTreeMap<String, LocalCpfpPreparationPolicy>,
        signer: S,
    ) -> Result<(), Error>
    where
        S: FnMut(
            &str,
            &purity_swap::CpfpIntent<'_>,
            &purity_swap::CpfpSignRequest,
        ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    {
        self.prepare_cpfp_candidates(journal, assets, backends, policies, signer, true)
    }

    fn prepare_cpfp_candidates<'a, B: Copy + Into<RegtestRecoverySource<'a>>, S>(
        &mut self,
        journal: &mut Journal,
        assets: &ApprovedAssetLimits<'_>,
        backends: [B; 2],
        policies: &std::collections::BTreeMap<String, LocalCpfpPreparationPolicy>,
        mut signer: S,
        replacement: bool,
    ) -> Result<(), Error>
    where
        S: FnMut(
            &str,
            &purity_swap::CpfpIntent<'_>,
            &purity_swap::CpfpSignRequest,
        ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    {
        if policies.values().any(|policy| !policy.is_valid()) {
            return Err(Error::Conflict);
        }
        let mut outcomes = Vec::new();
        for trade_id in journal.recovery_trade_ids()? {
            let Some(policy) = policies.get(&trade_id) else {
                continue;
            };
            let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
            if state["recovery_only"] == true
                || state["ready_sent"] != true
                || state["funding_released"] != true
            {
                continue;
            }
            let result = (|| {
                let agreement =
                    match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                        Ok(agreement) => agreement,
                        Err(Error::Storage) => {
                            return Err(StageFundingError::Journal(Error::Storage))
                        }
                        Err(_) => {
                            journal.current_writer()?;
                            journal.pause_both_watch_legs(&trade_id)?;
                            return Err(StageFundingError::State);
                        }
                    };
                let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => &agreement.validated().first().chain_profile,
                    Some("Participant") => &agreement.validated().second().chain_profile,
                    _ => return Err(StageFundingError::State),
                };
                let backend = if profile == assets.base_chain_profile {
                    backends[0]
                } else if profile == assets.quote_chain_profile {
                    backends[1]
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    return Err(StageFundingError::State);
                };
                let callback =
                    |intent: &purity_swap::CpfpIntent<'_>,
                     request: &purity_swap::CpfpSignRequest| {
                        signer(&trade_id, intent, request)
                    };
                if replacement {
                    crate::reprice_recovered_regtest_cpfp_with_quote(
                        journal,
                        &agreement,
                        backend,
                        &policy.change_pubkey,
                        policy.quote_policy,
                        callback,
                    )
                } else {
                    crate::advance_recovered_regtest_cpfp_with_quote(
                        journal,
                        &agreement,
                        backend,
                        &policy.change_pubkey,
                        policy.quote_policy,
                        callback,
                    )
                }
            })();
            if let Err(StageFundingError::Journal(error)) = result {
                return Err(error);
            }
            outcomes.push(RecoveryCpfpPreparationOutcome { trade_id, result });
        }
        if replacement {
            self.cpfp_replacements = outcomes;
        } else {
            self.cpfp_preparations = outcomes;
        }
        self.safety_pauses = load_recovery_safety_pauses(journal)?;
        self.safety_paused_trades = self.safety_pauses.len();
        Ok(())
    }

    fn confirmed_funding(&self, trade_id: &str) -> bool {
        if let Some(result) = self.cancels.iter().find_map(|item| {
            if item.trade_id == trade_id {
                match &item.status {
                    RecoveryCancelStatus::Prepared { result, .. }
                    | RecoveryCancelStatus::Repriced(result) => return Some(result),
                    _ => {}
                }
            }
            None
        }) {
            return matches!(
                result,
                Ok(crate::FundingCancelAgentStatus::Recovery(
                    crate::FundingRecoveryStatus::Funding(FundingDispatchStatus::Confirmed)
                        | crate::FundingRecoveryStatus::Cancel(
                            FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund
                        )
                ))
            );
        }
        self.observations.fundings.iter().any(|item| {
            item.trade_id == trade_id
                && matches!(
                    item.status,
                    RecoveryFundingStatus::Observed(Ok(FundingDispatchStatus::Confirmed))
                )
        })
    }

    pub fn cancel_requests_needing_resolution(&self) -> impl Iterator<Item = &str> {
        self.cancels
            .iter()
            .filter(|item| {
                matches!(
                    item.status,
                    RecoveryCancelStatus::CancelRequestedNoCandidate
                        | RecoveryCancelStatus::Prepared {
                            requested: true,
                            candidate_present: false,
                            ..
                        }
                ) && !self.confirmed_funding(&item.trade_id)
            })
            .map(|item| item.trade_id.as_str())
    }

    pub fn confirmed_cancelled_fundings_for_review(&self) -> impl Iterator<Item = &str> {
        self.cancels
            .iter()
            .filter(|item| {
                matches!(
                    item.status,
                    RecoveryCancelStatus::CancelRequestedNoCandidate
                        | RecoveryCancelStatus::Prepared {
                            requested: true,
                            candidate_present: false,
                            ..
                        }
                        | RecoveryCancelStatus::Dispatched(Ok(
                            FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund
                        ))
                        | RecoveryCancelStatus::Repriced(Ok(
                            crate::FundingCancelAgentStatus::Recovery(
                                crate::FundingRecoveryStatus::Cancel(
                                    FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund
                                )
                            )
                        ))
                ) && self.confirmed_funding(&item.trade_id)
                    && self.refunds.iter().any(|refund| {
                        refund.trade_id == item.trade_id
                            && matches!(refund.status, RecoveryRefundStatus::NoQueuedRefund)
                    })
            })
            .map(|item| item.trade_id.as_str())
    }
}

#[derive(Debug)]
pub enum RecoveryFundingStatus {
    NotReady,
    AwaitingFunding,
    NeedsAgreement,
    NeedsFundingReview,
    Observed(Result<FundingDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryFundingOutcome {
    pub trade_id: String,
    pub status: RecoveryFundingStatus,
}

#[derive(Debug)]
pub enum RecoveryPeerFundingStatus {
    NotReady,
    NoNotice,
    NeedsAgreement,
    NeedsFundingReview,
    Observed(Result<FundingDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryPeerFundingOutcome {
    pub trade_id: String,
    pub status: RecoveryPeerFundingStatus,
}

#[derive(Debug)]
pub enum RecoveryFundingDispatchStatus {
    NotReady,
    NotReleased,
    NoLocalPolicy,
    RecoveryOnly,
    NeedsAgreement,
    NeedsFundingReview,
    Dispatched(Result<FundingDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryFundingDispatchOutcome {
    pub trade_id: String,
    pub status: RecoveryFundingDispatchStatus,
}

pub fn poll_durable_regtest_queued_fundings(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    policy: Option<LocalFundingRiskPolicy>,
) -> Result<Vec<RecoveryFundingDispatchOutcome>, Error> {
    if policy.is_some_and(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryFundingDispatchStatus::NotReady
        } else if state["funding_released"] != true {
            RecoveryFundingDispatchStatus::NotReleased
        } else if state["recovery_only"] == true {
            RecoveryFundingDispatchStatus::RecoveryOnly
        } else if policy.is_none() {
            RecoveryFundingDispatchStatus::NoLocalPolicy
        } else {
            match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                Err(Error::Storage) => return Err(Error::Storage),
                Err(Error::Conflict) => {
                    journal.current_writer()?;
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryFundingDispatchStatus::NeedsAgreement
                }
                Ok(_) => RecoveryFundingDispatchStatus::NeedsFundingReview,
            }
        };
        outcomes.push(RecoveryFundingDispatchOutcome { trade_id, status });
    }
    Ok(outcomes)
}

#[derive(Debug)]
pub enum RecoveryCpfpStatus {
    NotReady,
    NoCandidates,
    NeedsAgreement,
    NeedsFundingReview,
    Observed(Result<FundingCpfpObservationStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryCpfpOutcome {
    pub trade_id: String,
    pub status: RecoveryCpfpStatus,
}

/// Keeps signed owned-change children observable without authorizing CPFP
/// publication, including after a cancellation request or recovery import.
pub fn poll_durable_regtest_cpfps<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryCpfpOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryCpfpStatus::NotReady
        } else if state.get("funding_cpfp_attempts").is_none() {
            RecoveryCpfpStatus::NoCandidates
        } else if state["funding_cpfp_attempts"]
            .as_array()
            .is_none_or(Vec::is_empty)
            || state["frozen_funding"].as_object().is_none()
        {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryCpfpStatus::NeedsFundingReview
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryCpfpStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => Some(&agreement.validated().first().chain_profile),
                    Some("Participant") => Some(&agreement.validated().second().chain_profile),
                    _ => None,
                };
                let backend = profile.and_then(|profile| {
                    if profile == assets.base_chain_profile {
                        Some(backends[0])
                    } else if profile == assets.quote_chain_profile {
                        Some(backends[1])
                    } else {
                        None
                    }
                });
                if let Some(backend) = backend {
                    match reconcile_queued_regtest_funding_cpfp(journal, &agreement, backend) {
                        Ok(status) => RecoveryCpfpStatus::Observed(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(error @ StageFundingError::Backend) => {
                            RecoveryCpfpStatus::Observed(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryCpfpStatus::NeedsFundingReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryCpfpStatus::NeedsAgreement
                }
            } else {
                RecoveryCpfpStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryCpfpOutcome { trade_id, status });
    }
    Ok(outcomes)
}

#[derive(Debug)]
pub enum RecoveryCpfpDispatchStatus {
    NotReady,
    NoQueuedCpfp,
    NoLocalPolicy,
    RecoveryOnly,
    NeedsAgreement,
    NeedsFundingReview,
    Dispatched(Result<FundingCpfpDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryCpfpDispatchOutcome {
    pub trade_id: String,
    pub status: RecoveryCpfpDispatchStatus,
}

/// Reconciles CPFP children under the retained policy configuration.
/// The separate Electrum dispatcher handles any approved upload.
pub fn poll_durable_regtest_queued_cpfps<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policy: Option<LocalCpfpDispatchPolicy>,
) -> Result<Vec<RecoveryCpfpDispatchOutcome>, Error> {
    poll_durable_regtest_queued_cpfps_controlled(journal, assets, backends, policy)
}

pub fn poll_durable_regtest_queued_cpfps_with_replacements<
    'a,
    B: Copy + Into<RegtestRecoverySource<'a>>,
>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policy: Option<LocalCpfpDispatchPolicy>,
    replacements: &std::collections::BTreeMap<String, LocalCpfpPreparationPolicy>,
) -> Result<Vec<RecoveryCpfpDispatchOutcome>, Error> {
    if replacements.values().any(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    poll_durable_regtest_queued_cpfps_controlled(journal, assets, backends, policy)
}

fn poll_durable_regtest_queued_cpfps_controlled<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policy: Option<LocalCpfpDispatchPolicy>,
) -> Result<Vec<RecoveryCpfpDispatchOutcome>, Error> {
    if policy.is_some_and(|policy| {
        policy.max_fee_sat == 0
            || policy.max_fee_sat > 2_100_000_000_000_000
            || policy.min_fee_increment_sat == 0
            || policy.min_fee_increment_sat > policy.max_fee_sat
    }) {
        return Err(Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryCpfpDispatchStatus::NotReady
        } else if state.get("funding_cpfp_attempts").is_none() {
            RecoveryCpfpDispatchStatus::NoQueuedCpfp
        } else if state["funding_cpfp_attempts"]
            .as_array()
            .is_none_or(Vec::is_empty)
            || state["frozen_funding"].as_object().is_none()
        {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryCpfpDispatchStatus::NeedsFundingReview
        } else if state["recovery_only"] == true {
            RecoveryCpfpDispatchStatus::RecoveryOnly
        } else if policy.is_none() {
            RecoveryCpfpDispatchStatus::NoLocalPolicy
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryCpfpDispatchStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => Some(&agreement.validated().first().chain_profile),
                    Some("Participant") => Some(&agreement.validated().second().chain_profile),
                    _ => None,
                };
                let backend = profile.and_then(|profile| {
                    if profile == assets.base_chain_profile {
                        Some(backends[0])
                    } else if profile == assets.quote_chain_profile {
                        Some(backends[1])
                    } else {
                        None
                    }
                });
                if let Some(backend) = backend {
                    let profile = profile.ok_or(Error::Conflict)?;
                    let dispatched =
                        reconcile_queued_regtest_funding_cpfp(journal, &agreement, backend)
                            .map(FundingCpfpDispatchStatus::from);
                    match dispatched {
                        Ok(status) => RecoveryCpfpDispatchStatus::Dispatched(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(error @ StageFundingError::Backend) => {
                            let leg = if profile == &agreement.validated().first().chain_profile {
                                WatchLeg::First
                            } else {
                                WatchLeg::Second
                            };
                            mark_watch_fault(journal, &agreement, leg).map_err(
                                |fault| match fault {
                                    WatchError::Journal(error) => error,
                                    _ => Error::Conflict,
                                },
                            )?;
                            RecoveryCpfpDispatchStatus::Dispatched(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryCpfpDispatchStatus::NeedsFundingReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryCpfpDispatchStatus::NeedsAgreement
                }
            } else {
                RecoveryCpfpDispatchStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryCpfpDispatchOutcome { trade_id, status });
    }
    Ok(outcomes)
}

#[derive(Debug)]
pub enum RecoverySecondRedeemStatus {
    NotReady,
    NoQueuedRedeem,
    NeedsAgreement,
    NeedsRedeemReview,
    Observed(Result<RedeemDispatchStatus, StageFundingError>),
    Prepared(Result<crate::SecondRedeemPreparationStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoverySecondRedeemOutcome {
    pub trade_id: String,
    pub status: RecoverySecondRedeemStatus,
}

#[derive(Debug)]
pub enum RecoverySecondRedeemDispatchStatus {
    NotReady,
    NoQueuedRedeem,
    NoLocalPolicy,
    RecoveryOnly,
    NeedsAgreement,
    NeedsRedeemReview,
    LocalPolicyRejected,
    Dispatched(Result<RedeemDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoverySecondRedeemDispatchOutcome {
    pub trade_id: String,
    pub status: RecoverySecondRedeemDispatchStatus,
}

pub fn poll_durable_regtest_queued_second_redeems<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policy: Option<&LocalRevealDispatchPolicy>,
) -> Result<Vec<RecoverySecondRedeemDispatchOutcome>, Error> {
    poll_durable_regtest_queued_second_redeems_with_replacements(
        journal,
        assets,
        backends,
        policy,
        &std::collections::BTreeMap::new(),
    )
}

pub fn poll_durable_regtest_queued_second_redeems_with_replacements<
    'a,
    B: Copy + Into<RegtestRecoverySource<'a>>,
>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policy: Option<&LocalRevealDispatchPolicy>,
    replacements: &std::collections::BTreeMap<
        String,
        crate::LocalSecondRedeemReplacementQuotePolicy,
    >,
) -> Result<Vec<RecoverySecondRedeemDispatchOutcome>, Error> {
    if replacements.values().any(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    if policy.is_some_and(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoverySecondRedeemDispatchStatus::NotReady
        } else if state.get("queued_second_redeem").is_none() {
            RecoverySecondRedeemDispatchStatus::NoQueuedRedeem
        } else if state["recovery_only"] == true {
            RecoverySecondRedeemDispatchStatus::RecoveryOnly
        } else if policy.is_none() && state.get("second_redeem_replacements").is_none() {
            RecoverySecondRedeemDispatchStatus::NoLocalPolicy
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let backend = |profile: &str| {
                    if profile == assets.base_chain_profile {
                        Some(backends[0])
                    } else if profile == assets.quote_chain_profile {
                        Some(backends[1])
                    } else {
                        None
                    }
                };
                if let (Some(_), Some(second)) = (
                    backend(&agreement.validated().first().chain_profile),
                    backend(&agreement.validated().second().chain_profile),
                ) {
                    if state.get("second_redeem_replacements").is_none() {
                        outcomes.push(RecoverySecondRedeemDispatchOutcome {
                            trade_id,
                            status: RecoverySecondRedeemDispatchStatus::NeedsRedeemReview,
                        });
                        continue;
                    }
                    let result =
                        reconcile_queued_regtest_second_redeem(journal, &agreement, second);
                    match result {
                        Ok(status) => RecoverySecondRedeemDispatchStatus::Dispatched(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(
                            StageFundingError::LocalPolicy
                            | StageFundingError::Binding(purity_swap::Error::Risk),
                        ) => RecoverySecondRedeemDispatchStatus::LocalPolicyRejected,
                        Err(error @ StageFundingError::Backend) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoverySecondRedeemDispatchStatus::Dispatched(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoverySecondRedeemDispatchStatus::NeedsRedeemReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoverySecondRedeemDispatchStatus::NeedsAgreement
                }
            } else {
                RecoverySecondRedeemDispatchStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoverySecondRedeemDispatchOutcome { trade_id, status });
    }
    Ok(outcomes)
}

#[derive(Default)]
pub struct LocalRecoveryDispatchPolicies {
    pub funding: Option<LocalFundingRiskPolicy>,
    pub cpfp: Option<LocalCpfpDispatchPolicy>,
    pub reveal: Option<LocalRevealDispatchPolicy>,
}

#[derive(Debug)]
pub enum RecoveryCancelStatus {
    NotReady,
    NoQueuedCancel,
    CancelRequestedNoCandidate,
    NeedsAgreement,
    NeedsFundingReview,
    ManualRecovery,
    Dispatched(Result<FundingCancelDispatchStatus, StageFundingError>),
    Repriced(Result<crate::FundingCancelAgentStatus, StageFundingError>),
    Prepared {
        requested: bool,
        candidate_present: bool,
        result: Result<crate::FundingCancelAgentStatus, StageFundingError>,
    },
}

#[derive(Debug)]
pub struct RecoveryCancelOutcome {
    pub trade_id: String,
    pub status: RecoveryCancelStatus,
}

#[derive(Debug)]
pub enum RecoveryRefundStatus {
    NotReady,
    NoQueuedRefund,
    NeedsAgreement,
    NeedsFundingReview,
    ManualRecovery,
    Dispatched(Result<RefundDispatchStatus, StageFundingError>),
    Prepared(Result<crate::RefundRecoveryStatus, StageFundingError>),
    Repriced(Result<crate::RefundRecoveryStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryRefundOutcome {
    pub trade_id: String,
    pub status: RecoveryRefundStatus,
}

#[derive(Debug)]
pub enum RecoveryFirstRedeemStatus {
    NotReady,
    NoQueuedRedeem,
    Prepared(Result<crate::ParticipantRecoveryStatus, StageFundingError>),
    NeedsAgreement,
    NeedsRedeemReview,
    ManualRecovery,
    Dispatched(Result<RedeemDispatchStatus, StageFundingError>),
}

#[derive(Debug)]
pub struct RecoveryFirstRedeemOutcome {
    pub trade_id: String,
    pub status: RecoveryFirstRedeemStatus,
}

/// Observes the Participant's already signed first-leg redeem. Submission
/// requires separate approval through the Electrum dispatcher.
pub fn poll_durable_regtest_queued_first_redeems<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryFirstRedeemOutcome>, Error> {
    poll_durable_regtest_queued_first_redeems_with_replacements(
        journal,
        assets,
        backends,
        &std::collections::BTreeMap::new(),
    )
}

pub fn poll_durable_regtest_queued_first_redeems_with_replacements<
    'a,
    B: Copy + Into<RegtestRecoverySource<'a>>,
>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    policies: &std::collections::BTreeMap<String, crate::LocalFirstRedeemReplacementQuotePolicy>,
) -> Result<Vec<RecoveryFirstRedeemOutcome>, Error> {
    if policies.values().any(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryFirstRedeemStatus::NotReady
        } else if state.get("queued_first_redeem").is_none() {
            RecoveryFirstRedeemStatus::NoQueuedRedeem
        } else if state["recovery_only"] == true {
            RecoveryFirstRedeemStatus::ManualRecovery
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryFirstRedeemStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let profile = &agreement.validated().first().chain_profile;
                let backend = if profile == assets.base_chain_profile {
                    Some(backends[0])
                } else if profile == assets.quote_chain_profile {
                    Some(backends[1])
                } else {
                    None
                };
                if state["ready_event"]["payload"]["sender_role"] != "Participant"
                    || state["observed_secret"].as_object().is_none()
                    || state["queued_first_redeem"].as_object().is_none()
                {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryFirstRedeemStatus::NeedsRedeemReview
                } else if let Some(backend) = backend {
                    match reconcile_queued_regtest_first_redeem(journal, &agreement, backend) {
                        Ok(status) => RecoveryFirstRedeemStatus::Dispatched(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(error @ StageFundingError::Backend) => {
                            RecoveryFirstRedeemStatus::Dispatched(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryFirstRedeemStatus::NeedsRedeemReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryFirstRedeemStatus::NeedsAgreement
                }
            } else {
                RecoveryFirstRedeemStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryFirstRedeemOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Observes already signed refund candidates through the selected Electrum service.
pub fn poll_durable_regtest_queued_refunds<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryRefundOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let attempts = state["refund_attempts"].as_array();
        let status = if state["ready_sent"] != true {
            RecoveryRefundStatus::NotReady
        } else if attempts.is_some_and(Vec::is_empty) || state.get("refund_attempts").is_none() {
            RecoveryRefundStatus::NoQueuedRefund
        } else if attempts.is_none() {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryRefundStatus::NeedsFundingReview
        } else if state["recovery_only"] == true {
            RecoveryRefundStatus::ManualRecovery
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryRefundStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let (profile, role) = match attempts
                    .and_then(|attempts| attempts.last())
                    .and_then(|attempt| attempt["leg"].as_str())
                {
                    Some("first") => (
                        Some(&agreement.validated().first().chain_profile),
                        "Initiator",
                    ),
                    Some("second") => (
                        Some(&agreement.validated().second().chain_profile),
                        "Participant",
                    ),
                    _ => (None, ""),
                };
                let backend = profile.and_then(|profile| {
                    if profile == assets.base_chain_profile {
                        Some(backends[0])
                    } else if profile == assets.quote_chain_profile {
                        Some(backends[1])
                    } else {
                        None
                    }
                });
                if state["ready_event"]["payload"]["sender_role"] != role
                    || state["frozen_funding"].as_object().is_none()
                {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryRefundStatus::NeedsFundingReview
                } else if let Some(backend) = backend {
                    match reconcile_queued_regtest_refund(journal, &agreement, backend) {
                        Ok(status) => RecoveryRefundStatus::Dispatched(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(error @ StageFundingError::Backend) => {
                            RecoveryRefundStatus::Dispatched(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryRefundStatus::NeedsFundingReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryRefundStatus::NeedsAgreement
                }
            } else {
                RecoveryRefundStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryRefundOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Observes only already signed and queued cancellation candidates.
pub fn poll_durable_regtest_queued_cancels<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryCancelOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryCancelStatus::NotReady
        } else if state["funding_cancel_requested"] == true
            && state["funding_cancel"].as_object().is_none()
        {
            RecoveryCancelStatus::CancelRequestedNoCandidate
        } else if state["funding_cancel"].as_object().is_none() {
            RecoveryCancelStatus::NoQueuedCancel
        } else if state["recovery_only"] == true {
            RecoveryCancelStatus::ManualRecovery
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryCancelStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                if state["frozen_funding"].as_object().is_none() {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryCancelStatus::NeedsFundingReview
                } else {
                    let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
                        Some("Initiator") => Some(&agreement.validated().first().chain_profile),
                        Some("Participant") => Some(&agreement.validated().second().chain_profile),
                        _ => None,
                    };
                    let backend = profile.and_then(|profile| {
                        if profile == assets.base_chain_profile {
                            Some(backends[0])
                        } else if profile == assets.quote_chain_profile {
                            Some(backends[1])
                        } else {
                            None
                        }
                    });
                    if let Some(backend) = backend {
                        match reconcile_queued_regtest_funding_cancel(journal, &agreement, backend)
                        {
                            Ok(status) => RecoveryCancelStatus::Dispatched(Ok(status)),
                            Err(StageFundingError::Journal(error)) => return Err(error),
                            Err(error @ StageFundingError::Backend) => {
                                RecoveryCancelStatus::Dispatched(Err(error))
                            }
                            Err(_) => {
                                journal.pause_both_watch_legs(&trade_id)?;
                                RecoveryCancelStatus::NeedsFundingReview
                            }
                        }
                    } else {
                        journal.pause_both_watch_legs(&trade_id)?;
                        RecoveryCancelStatus::NeedsAgreement
                    }
                }
            } else {
                RecoveryCancelStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryCancelOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Reconciles every released local frozen funding transaction without
/// rebroadcasting it. Per-trade backend faults keep their own risk pause.
pub fn poll_durable_regtest_fundings<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryFundingOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryFundingStatus::NotReady
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryFundingStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                if state["funding_released"] != true {
                    RecoveryFundingStatus::AwaitingFunding
                } else if state["frozen_funding"].as_object().is_none() {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryFundingStatus::NeedsFundingReview
                } else {
                    let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
                        Some("Initiator") => Some(&agreement.validated().first().chain_profile),
                        Some("Participant") => Some(&agreement.validated().second().chain_profile),
                        _ => None,
                    };
                    let backend = profile.and_then(|profile| {
                        if profile == assets.base_chain_profile {
                            Some(backends[0])
                        } else if profile == assets.quote_chain_profile {
                            Some(backends[1])
                        } else {
                            None
                        }
                    });
                    if let Some(backend) = backend {
                        match reconcile_queued_regtest_funding(journal, &agreement, backend) {
                            Ok(status) => RecoveryFundingStatus::Observed(Ok(status)),
                            Err(StageFundingError::Journal(error)) => return Err(error),
                            Err(error @ StageFundingError::Backend) => {
                                RecoveryFundingStatus::Observed(Err(error))
                            }
                            Err(_) => {
                                journal.pause_both_watch_legs(&trade_id)?;
                                RecoveryFundingStatus::NeedsFundingReview
                            }
                        }
                    } else {
                        journal.pause_both_watch_legs(&trade_id)?;
                        RecoveryFundingStatus::NeedsAgreement
                    }
                }
            } else {
                RecoveryFundingStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoveryFundingOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Observes persisted peer notices without signing, broadcasting or clearing
/// historical risk. Missing notices never become guessed outpoints.
pub fn poll_durable_regtest_peer_fundings<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoveryPeerFundingOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoveryPeerFundingStatus::NotReady
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoveryPeerFundingStatus::NeedsAgreement
        } else {
            let peer = match state["ready_event"]["payload"]["sender_role"].as_str() {
                Some("Initiator") => Some((
                    WatchLeg::Second,
                    [
                        "peer_second_funding_notice",
                        "peer_second_funding_notice_id",
                        "peer_second_funding_outpoint",
                    ],
                )),
                Some("Participant") => Some((
                    WatchLeg::First,
                    [
                        "first_funding_notice_event",
                        "first_funding_notice_event_id",
                        "first_funding_outpoint",
                    ],
                )),
                _ => None,
            };
            match peer {
                Some((_, fields)) if fields.iter().all(|field| state.get(*field).is_none()) => {
                    RecoveryPeerFundingStatus::NoNotice
                }
                Some((leg, _)) => {
                    let agreement = match crate::recover_signed_agreement_transcript(
                        journal, &trade_id, assets,
                    ) {
                        Ok(agreement) => Some(agreement),
                        Err(Error::Storage) => return Err(Error::Storage),
                        Err(Error::Conflict) => {
                            journal.current_writer()?;
                            journal.pause_both_watch_legs(&trade_id)?;
                            None
                        }
                    };
                    if let Some(agreement) = agreement {
                        let profile = match leg {
                            WatchLeg::First => &agreement.validated().first().chain_profile,
                            WatchLeg::Second => &agreement.validated().second().chain_profile,
                        };
                        let backend = if profile == assets.base_chain_profile {
                            Some(backends[0])
                        } else if profile == assets.quote_chain_profile {
                            Some(backends[1])
                        } else {
                            None
                        };
                        if let Some(backend) = backend {
                            let result = match leg {
                                WatchLeg::First => crate::reconcile_peer_first_regtest_funding(
                                    journal, &agreement, backend,
                                ),
                                WatchLeg::Second => crate::reconcile_peer_second_regtest_funding(
                                    journal, &agreement, backend,
                                ),
                            };
                            match result {
                                Ok(status) => RecoveryPeerFundingStatus::Observed(Ok(status)),
                                Err(StageFundingError::Journal(error)) => return Err(error),
                                Err(error @ StageFundingError::Backend) => {
                                    mark_watch_fault(journal, &agreement, leg).map_err(
                                        |fault| match fault {
                                            WatchError::Journal(error) => error,
                                            _ => Error::Conflict,
                                        },
                                    )?;
                                    RecoveryPeerFundingStatus::Observed(Err(error))
                                }
                                Err(_) => {
                                    journal.pause_both_watch_legs(&trade_id)?;
                                    RecoveryPeerFundingStatus::NeedsFundingReview
                                }
                            }
                        } else {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoveryPeerFundingStatus::NeedsAgreement
                        }
                    } else {
                        RecoveryPeerFundingStatus::NeedsAgreement
                    }
                }
                None => {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoveryPeerFundingStatus::NeedsAgreement
                }
            }
        };
        outcomes.push(RecoveryPeerFundingOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Reconciles a queued Initiator second-leg spend without signing or
/// broadcasting it. In particular, NotFound never becomes a resend decision.
pub fn poll_durable_regtest_second_redeems<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
) -> Result<Vec<RecoverySecondRedeemOutcome>, Error> {
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoverySecondRedeemStatus::NotReady
        } else if state.get("queued_second_redeem").is_none() {
            RecoverySecondRedeemStatus::NoQueuedRedeem
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoverySecondRedeemStatus::NeedsAgreement
        } else {
            let agreement =
                match crate::recover_signed_agreement_transcript(journal, &trade_id, assets) {
                    Ok(agreement) => Some(agreement),
                    Err(Error::Storage) => return Err(Error::Storage),
                    Err(Error::Conflict) => {
                        journal.current_writer()?;
                        journal.pause_both_watch_legs(&trade_id)?;
                        None
                    }
                };
            if let Some(agreement) = agreement {
                let profile = &agreement.validated().second().chain_profile;
                let backend = if profile == assets.base_chain_profile {
                    Some(backends[0])
                } else if profile == assets.quote_chain_profile {
                    Some(backends[1])
                } else {
                    None
                };
                if state["ready_event"]["payload"]["sender_role"] != "Initiator"
                    || state["secret_exposure_possible"] != true
                    || state["queued_second_redeem"].as_object().is_none()
                {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoverySecondRedeemStatus::NeedsRedeemReview
                } else if let Some(backend) = backend {
                    match reconcile_queued_regtest_second_redeem(journal, &agreement, backend) {
                        Ok(RedeemDispatchStatus::NoPending) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoverySecondRedeemStatus::NeedsRedeemReview
                        }
                        Ok(status) => RecoverySecondRedeemStatus::Observed(Ok(status)),
                        Err(StageFundingError::Journal(error)) => return Err(error),
                        Err(error @ StageFundingError::Backend) => {
                            RecoverySecondRedeemStatus::Observed(Err(error))
                        }
                        Err(_) => {
                            journal.pause_both_watch_legs(&trade_id)?;
                            RecoverySecondRedeemStatus::NeedsRedeemReview
                        }
                    }
                } else {
                    journal.pause_both_watch_legs(&trade_id)?;
                    RecoverySecondRedeemStatus::NeedsAgreement
                }
            } else {
                RecoverySecondRedeemStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoverySecondRedeemOutcome { trade_id, status });
    }
    Ok(outcomes)
}

/// Polls all durable READY observation paths under one writer. The order lets
/// a newly observed secret inform the settlement pass in the same cycle.
pub fn poll_durable_regtest_observations<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    max_blocks: u64,
) -> Result<RecoveryObservationCycle, Error> {
    if !(1..=128).contains(&max_blocks) {
        return Err(Error::Conflict);
    }
    let watches = poll_durable_regtest_watches(journal, assets, backends, max_blocks)?;
    let fundings = poll_durable_regtest_fundings(journal, assets, backends)?;
    let peer_fundings = poll_durable_regtest_peer_fundings(journal, assets, backends)?;
    let cpfps = poll_durable_regtest_cpfps(journal, assets, backends)?;
    let second_redeems = poll_durable_regtest_second_redeems(journal, assets, backends)?;
    let secrets = poll_durable_regtest_secret_sources(journal, assets, backends, max_blocks)?;
    let resolutions = poll_durable_regtest_resolutions(journal, assets, backends)?;
    let protected_maker_orders = crate::protect_durable_maker_inventories(journal)?;
    Ok(RecoveryObservationCycle {
        watches,
        fundings,
        peer_fundings,
        cpfps,
        second_redeems,
        secrets,
        resolutions,
        protected_maker_orders,
    })
}

/// Repeats the bounded observation pass until the caller stops it. No
/// transport, signing, broadcast or risk-approval callback is invoked here.
pub fn run_durable_regtest_observation_loop<'a, B: Copy + Into<RegtestRecoverySource<'a>>, F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    max_blocks: u64,
    interval: Duration,
    mut on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryObservationCycle) -> bool,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(Error::Conflict);
    }
    loop {
        let cycle = poll_durable_regtest_observations(journal, assets, backends, max_blocks)?;
        if on_cycle(&cycle) {
            return Ok(());
        }
        std::thread::sleep(interval);
    }
}

/// Performs observation before revisiting previously signed protective money
/// actions. Every action's specialized dispatcher rechecks current chain state.
pub fn poll_durable_regtest_recovery_cycle(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
) -> Result<RecoveryCycle, Error> {
    poll_durable_regtest_recovery_cycle_with_cpfp_policy(
        journal, assets, backends, max_blocks, None,
    )
}

pub fn poll_durable_regtest_recovery_cycle_with_cpfp_policy(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    cpfp_policy: Option<LocalCpfpDispatchPolicy>,
) -> Result<RecoveryCycle, Error> {
    poll_durable_regtest_recovery_cycle_with_policies(
        journal,
        assets,
        backends,
        max_blocks,
        None,
        cpfp_policy,
    )
}

pub fn poll_durable_regtest_recovery_cycle_with_policies(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    funding_policy: Option<LocalFundingRiskPolicy>,
    cpfp_policy: Option<LocalCpfpDispatchPolicy>,
) -> Result<RecoveryCycle, Error> {
    poll_durable_regtest_recovery_cycle_with_dispatch_policies(
        journal,
        assets,
        backends,
        max_blocks,
        &LocalRecoveryDispatchPolicies {
            funding: funding_policy,
            cpfp: cpfp_policy,
            reveal: None,
        },
    )
}

pub fn poll_durable_regtest_recovery_cycle_with_dispatch_policies(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
) -> Result<RecoveryCycle, Error> {
    poll_durable_regtest_recovery_cycle_with_refund_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        &std::collections::BTreeMap::new(),
        |_, _, _, _| unreachable!("no refund preparation policy"),
    )
}

pub fn poll_durable_regtest_recovery_cycle_with_refund_preparation<S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    signer: S,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    poll_durable_regtest_recovery_cycle_with_refund_signing(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        refund_policies,
        &std::collections::BTreeMap::new(),
        signer,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn poll_durable_regtest_recovery_cycle_with_refund_signing<S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    replacement_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    signer: S,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    poll_durable_regtest_recovery_cycle_with_htlc_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        refund_policies,
        replacement_policies,
        &std::collections::BTreeMap::new(),
        signer,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn poll_durable_regtest_recovery_cycle_with_htlc_preparation<S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    replacement_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    first_redeem_policies: &std::collections::BTreeMap<
        String,
        crate::LocalFirstRedeemFeeQuotePolicy,
    >,
    signer: S,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    poll_durable_regtest_recovery_cycle_with_swap_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        &LocalSwapPreparationPolicies {
            refunds: refund_policies,
            refund_replacements: replacement_policies,
            first_redeems: first_redeem_policies,
            first_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeems: &std::collections::BTreeMap::new(),
        },
        signer,
        |_| Err(purity_swap::Error::Contract),
    )
}

pub struct LocalSwapPreparationPolicies<'a> {
    pub refunds: &'a std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    pub refund_replacements:
        &'a std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    pub first_redeems:
        &'a std::collections::BTreeMap<String, crate::LocalFirstRedeemFeeQuotePolicy>,
    pub first_redeem_replacements:
        &'a std::collections::BTreeMap<String, crate::LocalFirstRedeemReplacementQuotePolicy>,
    pub second_redeem_replacements:
        &'a std::collections::BTreeMap<String, crate::LocalSecondRedeemReplacementQuotePolicy>,
    pub second_redeems:
        &'a std::collections::BTreeMap<String, crate::LocalSecondRedeemPreparationPolicy>,
}

#[allow(clippy::too_many_arguments)]
pub fn poll_durable_regtest_recovery_cycle_with_swap_preparation<S, P>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    signer: S,
    secret_provider: P,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
{
    poll_recovery_cycle_with_swap_and_cancel_policy(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        preparation,
        signer,
        secret_provider,
    )
}

#[allow(clippy::too_many_arguments)]
fn poll_recovery_cycle_with_swap_and_cancel_policy<S, P>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    mut signer: S,
    _secret_provider: P,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
{
    let refund_policies = preparation.refunds;
    let replacement_policies = preparation.refund_replacements;
    let first_redeem_policies = preparation.first_redeems;
    if preparation
        .second_redeem_replacements
        .values()
        .any(|policy| !policy.is_valid())
    {
        return Err(Error::Conflict);
    }
    if preparation
        .first_redeem_replacements
        .values()
        .any(|policy| !policy.is_valid())
    {
        return Err(Error::Conflict);
    }
    if preparation
        .second_redeems
        .values()
        .any(|policy| !policy.is_valid())
    {
        return Err(Error::Conflict);
    }
    if first_redeem_policies
        .values()
        .any(|policy| !policy.is_valid())
    {
        return Err(Error::Conflict);
    }
    if replacement_policies
        .values()
        .any(|policy| !policy.is_valid_for_preparation() || policy.min_fee_increment_sat == 0)
    {
        return Err(Error::Conflict);
    }
    if refund_policies
        .values()
        .any(|policy| !policy.is_valid_for_preparation())
    {
        return Err(Error::Conflict);
    }
    let funding_policy = policies.funding;
    let cpfp_policy = policies.cpfp;
    if policies
        .reveal
        .as_ref()
        .is_some_and(|policy| !policy.is_valid())
    {
        return Err(Error::Conflict);
    }
    if funding_policy.is_some_and(|policy| !policy.is_valid()) {
        return Err(Error::Conflict);
    }
    if cpfp_policy.is_some_and(|policy| {
        policy.max_fee_sat == 0
            || policy.max_fee_sat > 2_100_000_000_000_000
            || policy.min_fee_increment_sat == 0
            || policy.min_fee_increment_sat > policy.max_fee_sat
    }) {
        return Err(Error::Conflict);
    }
    let mut observations =
        poll_durable_regtest_observations(journal, assets, backends, max_blocks)?;
    let cancels = poll_durable_regtest_queued_cancels(journal, assets, backends)?;
    let mut refunds = poll_durable_regtest_queued_refunds(journal, assets, backends)?;
    for outcome in &mut refunds {
        let replacement = !matches!(outcome.status, RecoveryRefundStatus::NoQueuedRefund);
        let policy = if replacement {
            if !matches!(
                outcome.status,
                RecoveryRefundStatus::Dispatched(Ok(RefundDispatchStatus::InMempool
                    | RefundDispatchStatus::OlderCandidateInMempool
                    | RefundDispatchStatus::ReplacementPolicyBlocked))
            ) {
                continue;
            }
            replacement_policies.get(&outcome.trade_id)
        } else {
            refund_policies.get(&outcome.trade_id)
        };
        let Some(policy) = policy else {
            continue;
        };
        let (_, state) = journal.load(&outcome.trade_id)?.ok_or(Error::Conflict)?;
        if state["recovery_only"] == true {
            outcome.status = RecoveryRefundStatus::ManualRecovery;
            continue;
        }
        if state["funding_released"] != true {
            continue;
        }
        let agreement =
            match crate::recover_signed_agreement_transcript(journal, &outcome.trade_id, assets) {
                Ok(agreement) => agreement,
                Err(Error::Storage) => return Err(Error::Storage),
                Err(Error::Conflict) => {
                    journal.current_writer()?;
                    journal.pause_both_watch_legs(&outcome.trade_id)?;
                    outcome.status = RecoveryRefundStatus::NeedsAgreement;
                    continue;
                }
            };
        let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
            Some("Initiator") => &agreement.validated().first().chain_profile,
            Some("Participant") => &agreement.validated().second().chain_profile,
            _ => {
                journal.pause_both_watch_legs(&outcome.trade_id)?;
                outcome.status = RecoveryRefundStatus::NeedsFundingReview;
                continue;
            }
        };
        let backend = if profile == assets.base_chain_profile {
            backends[0]
        } else if profile == assets.quote_chain_profile {
            backends[1]
        } else {
            journal.pause_both_watch_legs(&outcome.trade_id)?;
            outcome.status = RecoveryRefundStatus::NeedsAgreement;
            continue;
        };
        let sign = |intent: &purity_swap::SpendIntent<'_>,
                    request: &purity_swap::SignRequest,
                    context: crate::ObservedSpendRequest<'_>| {
            signer(&outcome.trade_id, intent, request, context)
        };
        let result = if replacement {
            crate::reprice_recovered_regtest_refund_with_quote(
                journal, &agreement, backend, *policy, sign,
            )
        } else {
            crate::advance_recovered_regtest_refund_with_quote(
                journal, &agreement, backend, *policy, sign,
            )
        };
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcome.status = if replacement {
            RecoveryRefundStatus::Repriced(result)
        } else {
            RecoveryRefundStatus::Prepared(result)
        };
    }
    let mut first_redeems = poll_durable_regtest_queued_first_redeems_with_replacements(
        journal,
        assets,
        backends,
        preparation.first_redeem_replacements,
    )?;
    for outcome in &mut first_redeems {
        let Some(policy) = first_redeem_policies.get(&outcome.trade_id) else {
            continue;
        };
        if !matches!(outcome.status, RecoveryFirstRedeemStatus::NoQueuedRedeem) {
            continue;
        }
        let (_, state) = journal.load(&outcome.trade_id)?.ok_or(Error::Conflict)?;
        if state["recovery_only"] == true {
            outcome.status = RecoveryFirstRedeemStatus::ManualRecovery;
            continue;
        }
        let agreement =
            match crate::recover_signed_agreement_transcript(journal, &outcome.trade_id, assets) {
                Ok(agreement) => agreement,
                Err(Error::Storage) => return Err(Error::Storage),
                Err(Error::Conflict) => {
                    journal.current_writer()?;
                    journal.pause_both_watch_legs(&outcome.trade_id)?;
                    outcome.status = RecoveryFirstRedeemStatus::NeedsAgreement;
                    continue;
                }
            };
        let profile = &agreement.validated().first().chain_profile;
        let backend = if profile == assets.base_chain_profile {
            backends[0]
        } else if profile == assets.quote_chain_profile {
            backends[1]
        } else {
            journal.pause_both_watch_legs(&outcome.trade_id)?;
            outcome.status = RecoveryFirstRedeemStatus::NeedsAgreement;
            continue;
        };
        let result = crate::advance_recovered_regtest_first_redeem_with_quote(
            journal,
            &agreement,
            backend,
            *policy,
            |intent, request, context| signer(&outcome.trade_id, intent, request, context),
        );
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcome.status = RecoveryFirstRedeemStatus::Prepared(result);
    }
    let second_redeem_dispatches = poll_durable_regtest_queued_second_redeems_with_replacements(
        journal,
        assets,
        backends,
        policies.reveal.as_ref(),
        preparation.second_redeem_replacements,
    )?;
    let funding_dispatches = poll_durable_regtest_queued_fundings(journal, assets, funding_policy)?;
    let cpfp_dispatches =
        poll_durable_regtest_queued_cpfps(journal, assets, backends, cpfp_policy)?;
    // Dispatch precedes preparation so a new candidate cannot be sent in this cycle.
    for outcome in &mut observations.second_redeems {
        if !preparation.second_redeems.contains_key(&outcome.trade_id) {
            continue;
        }
        if !matches!(outcome.status, RecoverySecondRedeemStatus::NoQueuedRedeem) {
            continue;
        }
        let (_, state) = journal.load(&outcome.trade_id)?.ok_or(Error::Conflict)?;
        if state["recovery_only"] == true
            || state["funding_released"] != true
            || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        {
            continue;
        }
        if state["funding_cancel_requested"] == true
            || state.get("local_abort_event").is_some()
            || state.get("peer_abort_event").is_some()
            || state["watch_reorg_pending"]["first"] == true
            || state["watch_reorg_pending"]["second"] == true
        {
            outcome.status = RecoverySecondRedeemStatus::Prepared(Err(StageFundingError::State));
            continue;
        }
        let agreement =
            match crate::recover_signed_agreement_transcript(journal, &outcome.trade_id, assets) {
                Ok(agreement) => agreement,
                Err(Error::Storage) => return Err(Error::Storage),
                Err(_) => {
                    journal.current_writer()?;
                    journal.pause_both_watch_legs(&outcome.trade_id)?;
                    outcome.status = RecoverySecondRedeemStatus::NeedsAgreement;
                    continue;
                }
            };
        outcome.status = match crate::load_peer_second_funding_outpoint(journal, &agreement) {
            Ok(Some(_)) => RecoverySecondRedeemStatus::NeedsRedeemReview,
            Ok(None) => RecoverySecondRedeemStatus::Prepared(Ok(
                crate::SecondRedeemPreparationStatus::WaitingForPeerFunding,
            )),
            Err(StageFundingError::Journal(error)) => return Err(error),
            Err(error) => RecoverySecondRedeemStatus::Prepared(Err(error)),
        };
    }
    let safety_pauses = load_recovery_safety_pauses(journal)?;
    let safety_paused_trades = safety_pauses.len();
    Ok(RecoveryCycle {
        observations,
        cancels,
        refunds,
        first_redeems,
        first_redeem_replacements: vec![],
        second_redeem_replacements: vec![],
        maker_inventory: vec![],
        maker_unreleased_inventory: vec![],
        maker_cancel_inventory: vec![],
        watch_reviews: vec![],
        cpfp_dispatches,
        cpfp_preparations: vec![],
        cpfp_replacements: vec![],
        funding_dispatches,
        funding_queues: vec![],
        second_redeem_dispatches,
        safety_paused_trades,
        safety_pauses,
    })
}

#[derive(Clone)]
pub struct LocalCpfpPreparationPolicy {
    pub quote_policy: crate::LocalCpfpFeeQuotePolicy,
    pub change_pubkey: bitcoin::PublicKey,
}

impl LocalCpfpPreparationPolicy {
    pub fn is_valid(&self) -> bool {
        self.quote_policy.is_valid() && self.change_pubkey.compressed
    }
}

#[derive(Debug)]
pub struct RecoveryCpfpPreparationOutcome {
    pub trade_id: String,
    pub result: Result<crate::FundingCpfpPreparationStatus, StageFundingError>,
}

#[derive(Debug)]
pub struct RecoveryFirstRedeemReplacementOutcome {
    pub trade_id: String,
    pub result: Result<crate::FirstRedeemReplacementPreparationStatus, StageFundingError>,
}

#[derive(Debug)]
pub struct RecoverySecondRedeemReplacementOutcome {
    pub trade_id: String,
    pub result: Result<crate::SecondRedeemReplacementPreparationStatus, StageFundingError>,
}

pub fn load_recovery_safety_pauses(journal: &Journal) -> Result<Vec<RecoverySafetyPause>, Error> {
    let mut safety_pauses = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(Error::Conflict)?;
        let mut reasons = Vec::new();
        if state["recovery_only"] == true {
            reasons.push("recovery_only");
        }
        if state["watch_reorg_pending"]["first"] == true {
            reasons.push("first_watch_risk");
        }
        if state["watch_reorg_pending"]["second"] == true {
            reasons.push("second_watch_risk");
        }
        if state["settlement_observation_fault"]["first"] == true {
            reasons.push("first_settlement_fault");
        }
        if state["settlement_observation_fault"]["second"] == true {
            reasons.push("second_settlement_fault");
        }
        if !reasons.is_empty() {
            safety_pauses.push(RecoverySafetyPause { trade_id, reasons });
        }
    }
    Ok(safety_pauses)
}

#[derive(Clone)]
pub struct LocalCancelPreparationPolicy {
    pub quote_policy: crate::LocalCancelFeeQuotePolicy,
    pub return_script: bitcoin::ScriptBuf,
}

impl LocalCancelPreparationPolicy {
    pub fn is_valid(&self) -> bool {
        self.quote_policy.is_valid() && self.return_script.is_p2wpkh()
    }
}

#[allow(clippy::too_many_arguments)]
pub fn poll_durable_regtest_recovery_cycle_with_cancel_preparation<S, P, C>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    cancel_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    signer: S,
    secret_provider: P,
    cancel_signer: C,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
    C: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    poll_recovery_cycle_with_cancel_policies(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        preparation,
        cancel_policies,
        None,
        signer,
        secret_provider,
        cancel_signer,
        |_, _, _| Err(purity_swap::Error::Contract),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn poll_durable_regtest_recovery_cycle_with_cancel_policies<S, P, C, R>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    cancel_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    replacement_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    signer: S,
    secret_provider: P,
    cancel_signer: C,
    replacement_signer: R,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
    C: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
    R: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    poll_recovery_cycle_with_cancel_policies(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        preparation,
        cancel_policies,
        Some(replacement_policies),
        signer,
        secret_provider,
        cancel_signer,
        replacement_signer,
    )
}

#[allow(clippy::too_many_arguments)]
fn poll_recovery_cycle_with_cancel_policies<S, P, C, R>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    cancel_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    replacement_policies: Option<&std::collections::BTreeMap<String, LocalCancelPreparationPolicy>>,
    signer: S,
    secret_provider: P,
    mut cancel_signer: C,
    mut replacement_signer: R,
) -> Result<RecoveryCycle, Error>
where
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
    C: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
    R: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    if cancel_policies.values().any(|policy| !policy.is_valid())
        || replacement_policies
            .is_some_and(|policies| policies.values().any(|policy| !policy.is_valid()))
    {
        return Err(Error::Conflict);
    }
    let mut cycle = poll_recovery_cycle_with_swap_and_cancel_policy(
        journal,
        assets,
        backends,
        max_blocks,
        policies,
        preparation,
        signer,
        secret_provider,
    )?;
    for outcome in &mut cycle.cancels {
        let replacement = !matches!(
            outcome.status,
            RecoveryCancelStatus::NoQueuedCancel | RecoveryCancelStatus::CancelRequestedNoCandidate
        );
        let policy = if replacement {
            if !matches!(
                outcome.status,
                RecoveryCancelStatus::Dispatched(Ok(FundingCancelDispatchStatus::CancelInMempool
                    | FundingCancelDispatchStatus::LocalPolicyRejected))
            ) {
                continue;
            }
            replacement_policies.and_then(|policies| policies.get(&outcome.trade_id))
        } else {
            cancel_policies.get(&outcome.trade_id)
        };
        let Some(policy) = policy else {
            continue;
        };
        let (_, state) = journal.load(&outcome.trade_id)?.ok_or(Error::Conflict)?;
        if state["funding_released"] != true {
            continue;
        }
        if state["recovery_only"] == true {
            outcome.status = RecoveryCancelStatus::ManualRecovery;
            continue;
        }
        let agreement =
            match crate::recover_signed_agreement_transcript(journal, &outcome.trade_id, assets) {
                Ok(agreement) => agreement,
                Err(Error::Storage) => return Err(Error::Storage),
                Err(_) => {
                    journal.current_writer()?;
                    journal.pause_both_watch_legs(&outcome.trade_id)?;
                    outcome.status = RecoveryCancelStatus::NeedsAgreement;
                    continue;
                }
            };
        let profile = match state["ready_event"]["payload"]["sender_role"].as_str() {
            Some("Initiator") => &agreement.validated().first().chain_profile,
            Some("Participant") => &agreement.validated().second().chain_profile,
            _ => {
                journal.pause_both_watch_legs(&outcome.trade_id)?;
                outcome.status = RecoveryCancelStatus::NeedsFundingReview;
                continue;
            }
        };
        let backend = if profile == assets.base_chain_profile {
            backends[0]
        } else if profile == assets.quote_chain_profile {
            backends[1]
        } else {
            journal.pause_both_watch_legs(&outcome.trade_id)?;
            outcome.status = RecoveryCancelStatus::NeedsAgreement;
            continue;
        };
        let result = if replacement {
            crate::reprice_recovered_regtest_cancel_with_quote(
                journal,
                &agreement,
                backend,
                policy.return_script.clone(),
                policy.quote_policy,
                |intent, request| replacement_signer(&outcome.trade_id, intent, request),
            )
        } else {
            crate::advance_recovered_regtest_cancel_with_quote(
                journal,
                &agreement,
                backend,
                policy.return_script.clone(),
                policy.quote_policy,
                |intent, request| cancel_signer(&outcome.trade_id, intent, request),
            )
        };
        if let Err(StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        let (_, latest) = journal.load(&outcome.trade_id)?.ok_or(Error::Conflict)?;
        outcome.status = if replacement {
            RecoveryCancelStatus::Repriced(result)
        } else {
            RecoveryCancelStatus::Prepared {
                requested: latest["funding_cancel_requested"] == true,
                candidate_present: latest.get("funding_cancel").is_some(),
                result,
            }
        };
    }
    cycle.safety_pauses = load_recovery_safety_pauses(journal)?;
    cycle.safety_paused_trades = cycle.safety_pauses.len();
    Ok(cycle)
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_cancel_preparation<F, S, P, C>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    cancel_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    mut signer: S,
    mut secret_provider: P,
    mut cancel_signer: C,
    mut on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
    C: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(Error::Conflict);
    }
    loop {
        let cycle = poll_durable_regtest_recovery_cycle_with_cancel_preparation(
            journal,
            assets,
            backends,
            max_blocks,
            policies,
            preparation,
            cancel_policies,
            &mut signer,
            &mut secret_provider,
            &mut cancel_signer,
        )?;
        if on_cycle(&cycle) {
            return Ok(());
        }
        std::thread::sleep(interval);
    }
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_cancel_policies<F, S, P, C, R>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    cancel_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    replacement_policies: &std::collections::BTreeMap<String, LocalCancelPreparationPolicy>,
    mut signer: S,
    mut secret_provider: P,
    mut cancel_signer: C,
    mut replacement_signer: R,
    mut on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
    C: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
    R: FnMut(
        &str,
        &purity_swap::CancelIntent<'_>,
        &purity_swap::CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(Error::Conflict);
    }
    loop {
        let cycle = poll_durable_regtest_recovery_cycle_with_cancel_policies(
            journal,
            assets,
            backends,
            max_blocks,
            policies,
            preparation,
            cancel_policies,
            replacement_policies,
            &mut signer,
            &mut secret_provider,
            &mut cancel_signer,
            &mut replacement_signer,
        )?;
        if on_cycle(&cycle) {
            return Ok(());
        }
        std::thread::sleep(interval);
    }
}

/// The caller owns process supervision, local risk approval and fee policy.
/// This loop never signs a new transaction or initiates secret disclosure.
pub fn run_durable_regtest_recovery_loop<F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
{
    run_durable_regtest_recovery_loop_with_cpfp_policy(
        journal, assets, backends, max_blocks, interval, None, on_cycle,
    )
}

pub fn run_durable_regtest_recovery_loop_with_cpfp_policy<F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    cpfp_policy: Option<LocalCpfpDispatchPolicy>,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
{
    run_durable_regtest_recovery_loop_with_policies(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        None,
        cpfp_policy,
        on_cycle,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_policies<F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    funding_policy: Option<LocalFundingRiskPolicy>,
    cpfp_policy: Option<LocalCpfpDispatchPolicy>,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
{
    run_durable_regtest_recovery_loop_with_dispatch_policies(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        &LocalRecoveryDispatchPolicies {
            funding: funding_policy,
            cpfp: cpfp_policy,
            reveal: None,
        },
        on_cycle,
    )
}

pub fn run_durable_regtest_recovery_loop_with_dispatch_policies<F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
{
    run_durable_regtest_recovery_loop_with_refund_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        policies,
        &std::collections::BTreeMap::new(),
        |_, _, _, _| unreachable!("no refund preparation policy"),
        on_cycle,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_refund_preparation<F, S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    signer: S,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    run_durable_regtest_recovery_loop_with_refund_signing(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        policies,
        refund_policies,
        &std::collections::BTreeMap::new(),
        signer,
        on_cycle,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_refund_signing<F, S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    replacement_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    signer: S,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    run_durable_regtest_recovery_loop_with_htlc_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        policies,
        refund_policies,
        replacement_policies,
        &std::collections::BTreeMap::new(),
        signer,
        on_cycle,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_htlc_preparation<F, S>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    refund_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    replacement_policies: &std::collections::BTreeMap<String, crate::LocalRefundFeeQuotePolicy>,
    first_redeem_policies: &std::collections::BTreeMap<
        String,
        crate::LocalFirstRedeemFeeQuotePolicy,
    >,
    signer: S,
    on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    run_durable_regtest_recovery_loop_with_swap_preparation(
        journal,
        assets,
        backends,
        max_blocks,
        interval,
        policies,
        &LocalSwapPreparationPolicies {
            refunds: refund_policies,
            refund_replacements: replacement_policies,
            first_redeems: first_redeem_policies,
            first_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeems: &std::collections::BTreeMap::new(),
        },
        signer,
        |_| Err(purity_swap::Error::Contract),
        on_cycle,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_durable_regtest_recovery_loop_with_swap_preparation<F, S, P>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
    max_blocks: u64,
    interval: Duration,
    policies: &LocalRecoveryDispatchPolicies,
    preparation: &LocalSwapPreparationPolicies<'_>,
    mut signer: S,
    mut secret_provider: P,
    mut on_cycle: F,
) -> Result<(), Error>
where
    F: FnMut(&RecoveryCycle) -> bool,
    S: FnMut(
        &str,
        &purity_swap::SpendIntent<'_>,
        &purity_swap::SignRequest,
        crate::ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
    P: FnMut(&str) -> Result<zeroize::Zeroizing<[u8; 32]>, purity_swap::Error>,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(Error::Conflict);
    }
    loop {
        let cycle = poll_durable_regtest_recovery_cycle_with_swap_preparation(
            journal,
            assets,
            backends,
            max_blocks,
            policies,
            preparation,
            &mut signer,
            &mut secret_provider,
        )?;
        if on_cycle(&cycle) {
            return Ok(());
        }
        std::thread::sleep(interval);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_cancel_resolution_lists_only_requested_trades_without_candidates() {
        let mut cycle = RecoveryCycle {
            funding_queues: vec![],
            cpfp_preparations: vec![],
            cpfp_replacements: vec![],
            observations: RecoveryObservationCycle {
                peer_fundings: Vec::new(),
                protected_maker_orders: vec![],
                watches: vec![],
                cpfps: vec![],
                fundings: vec![
                    RecoveryFundingOutcome {
                        trade_id: "requested".into(),
                        status: RecoveryFundingStatus::Observed(Ok(
                            FundingDispatchStatus::InMempool,
                        )),
                    },
                    RecoveryFundingOutcome {
                        trade_id: "confirmed".into(),
                        status: RecoveryFundingStatus::Observed(Ok(
                            FundingDispatchStatus::Confirmed,
                        )),
                    },
                    RecoveryFundingOutcome {
                        trade_id: "confirmed-with-candidate".into(),
                        status: RecoveryFundingStatus::Observed(Ok(
                            FundingDispatchStatus::Confirmed,
                        )),
                    },
                    RecoveryFundingOutcome {
                        trade_id: "refund-queued".into(),
                        status: RecoveryFundingStatus::Observed(Ok(
                            FundingDispatchStatus::Confirmed,
                        )),
                    },
                ],
                second_redeems: vec![],
                secrets: vec![],
                resolutions: vec![],
            },
            cancels: vec![
                RecoveryCancelOutcome {
                    trade_id: "requested".into(),
                    status: RecoveryCancelStatus::CancelRequestedNoCandidate,
                },
                RecoveryCancelOutcome {
                    trade_id: "open".into(),
                    status: RecoveryCancelStatus::NoQueuedCancel,
                },
                RecoveryCancelOutcome {
                    trade_id: "confirmed".into(),
                    status: RecoveryCancelStatus::CancelRequestedNoCandidate,
                },
                RecoveryCancelOutcome {
                    trade_id: "confirmed-with-candidate".into(),
                    status: RecoveryCancelStatus::Dispatched(Ok(
                        FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund,
                    )),
                },
                RecoveryCancelOutcome {
                    trade_id: "refund-queued".into(),
                    status: RecoveryCancelStatus::CancelRequestedNoCandidate,
                },
            ],
            refunds: vec![
                RecoveryRefundOutcome {
                    trade_id: "confirmed".into(),
                    status: RecoveryRefundStatus::NoQueuedRefund,
                },
                RecoveryRefundOutcome {
                    trade_id: "confirmed-with-candidate".into(),
                    status: RecoveryRefundStatus::NoQueuedRefund,
                },
                RecoveryRefundOutcome {
                    trade_id: "refund-queued".into(),
                    status: RecoveryRefundStatus::Dispatched(Ok(RefundDispatchStatus::InMempool)),
                },
            ],
            first_redeems: vec![],
            first_redeem_replacements: vec![],
            second_redeem_replacements: vec![],
            maker_inventory: vec![],
            maker_unreleased_inventory: vec![],
            maker_cancel_inventory: vec![],
            watch_reviews: vec![],
            cpfp_dispatches: vec![],
            funding_dispatches: vec![],
            second_redeem_dispatches: vec![],
            safety_paused_trades: 0,
            safety_pauses: vec![],
        };
        assert_eq!(
            cycle
                .cancel_requests_needing_resolution()
                .collect::<Vec<_>>(),
            vec!["requested"]
        );
        assert_eq!(
            cycle
                .confirmed_cancelled_fundings_for_review()
                .collect::<Vec<_>>(),
            vec!["confirmed", "confirmed-with-candidate"]
        );
        cycle.cancels[0].status = RecoveryCancelStatus::Prepared {
            requested: true,
            candidate_present: false,
            result: Ok(crate::FundingCancelAgentStatus::Recovery(
                crate::FundingRecoveryStatus::Funding(FundingDispatchStatus::Confirmed),
            )),
        };
        cycle.refunds.push(RecoveryRefundOutcome {
            trade_id: "requested".into(),
            status: RecoveryRefundStatus::NoQueuedRefund,
        });
        assert!(cycle.cancel_requests_needing_resolution().next().is_none());
        assert_eq!(
            cycle
                .confirmed_cancelled_fundings_for_review()
                .collect::<Vec<_>>(),
            vec!["requested", "confirmed", "confirmed-with-candidate"]
        );
        cycle.cancels[0].status = RecoveryCancelStatus::Repriced(Ok(
            crate::FundingCancelAgentStatus::Recovery(crate::FundingRecoveryStatus::Cancel(
                FundingCancelDispatchStatus::OriginalConfirmedNeedsRefund,
            )),
        ));
        assert_eq!(
            cycle
                .confirmed_cancelled_fundings_for_review()
                .collect::<Vec<_>>(),
            vec!["requested", "confirmed", "confirmed-with-candidate"]
        );
        cycle.observations.fundings[0].status =
            RecoveryFundingStatus::Observed(Ok(FundingDispatchStatus::Confirmed));
        for result in [
            Ok(crate::FundingCancelAgentStatus::Recovery(
                crate::FundingRecoveryStatus::Funding(FundingDispatchStatus::InMempool),
            )),
            Err(StageFundingError::Backend),
        ] {
            cycle.cancels[0].status = RecoveryCancelStatus::Prepared {
                requested: true,
                candidate_present: false,
                result,
            };
            assert_eq!(
                cycle
                    .cancel_requests_needing_resolution()
                    .collect::<Vec<_>>(),
                vec!["requested"]
            );
            assert_eq!(
                cycle
                    .confirmed_cancelled_fundings_for_review()
                    .collect::<Vec<_>>(),
                vec!["confirmed", "confirmed-with-candidate"]
            );
        }
    }
}
