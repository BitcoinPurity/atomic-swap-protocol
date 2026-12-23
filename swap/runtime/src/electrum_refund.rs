use crate::{
    electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission},
    funding::{
        ensure_signed_transcript, funding_confirmation_baseline, persist_refund_lineage,
        RefundLineageObservation,
    },
    owned_frozen_regtest_htlc_outpoint, queue_observed_regtest_refund_with,
    quote_regtest_refund_fee, sign_observed_regtest_htlc_spend_with, FundingDispatchStatus,
    Journal, LocalRefundFeeQuotePolicy, LocalRefundReplacementPolicy, ObservedSpendRequest,
    RefundDispatchStatus, RefundFeeQuoteRequest, RefundRecoveryStatus, RegtestRecoverySource,
    StageFundingError,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    Amount, BlockHash, OutPoint, Transaction, TxOut, Txid, Wtxid,
};
use purity_chain_backends::{
    ElectrumBackend, ElectrumOutpointObservation, FeeObservation, TransactionLocation,
};
use purity_swap::{Error, SignRequest, SignedAgreement, SpendIntent, ValidatedLeg};
use serde_json::Value;

struct ActiveRefund<'a> {
    agreement: &'a SignedAgreement,
    revision: u64,
    state: Value,
    first: bool,
    outpoint: OutPoint,
    funding: Transaction,
}

impl<'a> ActiveRefund<'a> {
    fn load(
        journal: &Journal,
        agreement: &'a SignedAgreement,
    ) -> Result<Option<Self>, StageFundingError> {
        ensure_signed_transcript(journal, agreement)?;
        let trade = agreement.validated().trade_id();
        let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
        if state["recovery_only"] == true
            || state["funding_released"] != true
            || state["watch_installed"] != true
        {
            return Ok(None);
        }
        let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
            Some("Initiator") => true,
            Some("Participant") => false,
            _ => return Err(StageFundingError::State),
        };
        let outpoint = owned_frozen_regtest_htlc_outpoint(journal, agreement)?;
        let raw = hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        let funding = deserialize(&raw).map_err(|_| StageFundingError::State)?;
        Ok(Some(Self {
            agreement,
            revision,
            state,
            first,
            outpoint,
            funding,
        }))
    }

    fn leg(&self) -> &ValidatedLeg {
        if self.first {
            self.agreement.validated().first()
        } else {
            self.agreement.validated().second()
        }
    }

    fn leg_name(&self) -> &'static str {
        if self.first {
            "first"
        } else {
            "second"
        }
    }

    fn min_confirmations(&self) -> Result<u64, StageFundingError> {
        let profile = &self.leg().chain_profile;
        let floor = self.agreement.validated().terms()["risk"]["chains"]
            .as_array()
            .and_then(|entries| {
                entries
                    .iter()
                    .find(|entry| entry["chain_profile"] == *profile)
            })
            .ok_or(StageFundingError::State)?;
        purity_wire::uint(&floor["min_confirmations"]).map_err(|_| StageFundingError::State)
    }

    fn redeem_risk(&self) -> bool {
        self.state["secret_exposure_possible"] == true
            || [
                "observed_secret",
                "queued_first_redeem",
                "queued_second_redeem",
            ]
            .iter()
            .any(|field| self.state.get(*field).is_some())
    }

    fn candidates(&self) -> Result<Vec<(Transaction, u64)>, StageFundingError> {
        let Some(attempts) = self.state.get("refund_attempts") else {
            return Ok(Vec::new());
        };
        let leg = self.leg();
        let output = &self.funding.output[self.outpoint.vout as usize];
        attempts
            .as_array()
            .ok_or(StageFundingError::State)?
            .iter()
            .map(|candidate| {
                let raw = candidate["raw_hex"]
                    .as_str()
                    .ok_or(StageFundingError::State)?;
                let bytes = hex::decode(raw).map_err(|_| StageFundingError::State)?;
                let signed: Transaction =
                    deserialize(&bytes).map_err(|_| StageFundingError::State)?;
                let [payout] = signed.output.as_slice() else {
                    return Err(StageFundingError::State);
                };
                let fee = leg
                    .amount
                    .checked_sub(payout.value.to_sat())
                    .ok_or(StageFundingError::State)?;
                if candidate["agreement_id"] != self.agreement.validated().agreement_id()
                    || candidate["leg"] != self.leg_name()
                    || candidate["outpoint"] != self.outpoint.to_string()
                    || candidate["txid"] != signed.compute_txid().to_string()
                    || purity_wire::uint(&candidate["fee_sat"]).ok() != Some(fee)
                    || payout.script_pubkey != leg.refund_script
                    || payout.value.to_sat() < leg.min_net_amount
                    || fee == 0
                    || fee > leg.fee_cap
                    || serialize(&signed) != bytes
                {
                    return Err(StageFundingError::State);
                }
                leg.htlc
                    .verify_signed_spend(&signed, self.outpoint, output, true)?;
                Ok((signed, fee))
            })
            .collect()
    }

    fn unresolved_attempt(&self, candidates: &[(Transaction, u64)]) -> bool {
        candidates
            .iter()
            .enumerate()
            .any(|(index, (candidate, _))| {
                let txid = Value::String(candidate.compute_txid().to_string());
                [refund_action(index + 1), ElectrumAction::EmergencyRefund]
                    .iter()
                    .any(|action| {
                        action
                            .attempt(&self.state, &txid)
                            .is_some_and(|attempt| attempt["state"] == "unknown")
                    })
            })
    }

    fn observe(
        &self,
        backend: &ElectrumBackend,
    ) -> Result<ElectrumOutpointObservation, StageFundingError> {
        let leg = self.leg();
        if backend.bound_runtime_profile_id() != leg.chain_profile {
            return Err(StageFundingError::Backend);
        }
        let observed = backend
            .observe_script_outpoint(self.outpoint, &leg.htlc.script_pubkey())
            .map_err(|_| StageFundingError::Backend)?;
        if observed
            .funding
            .as_ref()
            .is_some_and(|funding| funding.transaction != self.funding)
        {
            return Err(StageFundingError::Backend);
        }
        let current = match observed.funding.as_ref().map(|row| &row.location) {
            Some(TransactionLocation::Confirmed { block, .. }) => Some(block.to_string()),
            _ => None,
        };
        if [
            funding_confirmation_baseline(&self.state),
            self.state["funding_cancel_original_confirmed"]["block_hash"].as_str(),
        ]
        .into_iter()
        .flatten()
        .any(|recorded| Some(recorded) != current.as_deref())
        {
            return Err(StageFundingError::Backend);
        }
        Ok(observed)
    }

    fn observe_or_pause(
        &self,
        journal: &mut Journal,
        backend: &ElectrumBackend,
    ) -> Result<ElectrumOutpointObservation, StageFundingError> {
        match self.observe(backend) {
            Ok(observed) => Ok(observed),
            Err(error) => {
                self.pause(journal)?;
                Err(error)
            }
        }
    }

    fn pause(&self, journal: &mut Journal) -> Result<(), StageFundingError> {
        persist_refund_lineage(
            journal,
            self.agreement.validated().trade_id(),
            self.leg_name(),
            &Default::default(),
            true,
        )
    }
}

pub(super) fn advance_refund_recovery<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    fee_policy: Option<LocalRefundReplacementPolicy>,
    reprice: bool,
    prepare: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    F: FnOnce(&mut Journal, u64, Option<u64>) -> Result<Option<Txid>, StageFundingError>,
{
    if fee_policy.is_some_and(|policy| {
        policy.max_fee_sat == 0
            || (reprice && !(1..=policy.max_fee_sat).contains(&policy.min_fee_increment_sat))
    }) {
        return Err(StageFundingError::LocalPolicy);
    }
    let mut context = ActiveRefund::load(journal, agreement)?.ok_or(StageFundingError::State)?;
    if backend.bound_runtime_profile_id() != context.leg().chain_profile {
        return Err(StageFundingError::Backend);
    }
    let candidates = context.candidates()?;
    let previous = candidates.last();
    let max_fee = fee_policy.map_or(context.leg().fee_cap, |policy| {
        policy.max_fee_sat.min(context.leg().fee_cap)
    });
    let reconcile = |journal| {
        inspect_or_dispatch_refund(
            journal,
            agreement,
            backend,
            max_fee,
            None::<fn(&ElectrumRefundDispatchReview) -> bool>,
        )
        .map(RefundRecoveryStatus::Refund)
    };
    if context.state.get("emergency_refunds").is_some() {
        return reconcile(journal);
    }
    if previous.is_some()
        && (!reprice
            || context.unresolved_attempt(&candidates)
            || context.state["refund_confirmed_blocks"].is_object()
            || context.redeem_risk())
    {
        return reconcile(journal);
    }
    let increment = fee_policy.map_or(1, |policy| policy.min_fee_increment_sat.max(1));
    let minimum = if let Some((_, fee)) = previous {
        match fee.checked_add(increment) {
            Some(minimum) if minimum <= max_fee => minimum,
            _ => {
                return Ok(RefundRecoveryStatus::Refund(
                    RefundDispatchStatus::ReplacementPolicyBlocked,
                ))
            }
        }
    } else {
        1
    };
    if funding_confirmation_baseline(&context.state).is_none() {
        let status = crate::reconcile_queued_regtest_funding(journal, agreement, backend)?;
        if status != FundingDispatchStatus::Confirmed {
            return Ok(RefundRecoveryStatus::Funding(status));
        }
        context = ActiveRefund::load(journal, agreement)?.ok_or(StageFundingError::State)?;
    }
    let observed = context.observe_or_pause(journal, backend)?;
    let depth = match observed.funding.as_ref().map(|row| &row.location) {
        Some(TransactionLocation::Confirmed { confirmations, .. }) => *confirmations,
        _ => 0,
    };
    if depth < context.min_confirmations()? {
        return Ok(RefundRecoveryStatus::Funding(
            FundingDispatchStatus::NotFound,
        ));
    }
    let leg = context.leg();
    let tip = observed.path.tip_observation();
    if !observed.available || observed.spender.is_some() {
        if previous.is_some() {
            return reconcile(journal);
        }
        let Some(spend) = observed.spender else {
            return Ok(RefundRecoveryStatus::HtlcNotUnspent);
        };
        let (block_hash, confirmations, mtp) = match spend.transaction.location {
            TransactionLocation::Mempool => (None, 0, Some(tip.mtp)),
            TransactionLocation::Confirmed {
                block,
                confirmations,
            } if confirmations <= depth => (
                Some(block),
                confirmations,
                observed
                    .path
                    .height_of_block(block)
                    .and_then(|at| at.checked_sub(1))
                    .and_then(|parent| observed.path.median_time_past_at(parent)),
            ),
            _ => return Err(StageFundingError::Backend),
        };
        let tx = &spend.transaction.transaction;
        let output = &context.funding.output[context.outpoint.vout as usize];
        let refund = leg
            .htlc
            .verify_signed_spend(tx, context.outpoint, output, false)
            .is_err();
        if refund
            && (!mtp.is_some_and(|mtp| leg.htlc.refund_available(mtp))
                || leg
                    .htlc
                    .verify_signed_spend(tx, context.outpoint, output, true)
                    .is_err())
        {
            context.pause(journal)?;
            return Err(StageFundingError::Binding(Error::Risk));
        }
        return Ok(RefundRecoveryStatus::HtlcSpendObserved {
            txid: tx.compute_txid(),
            block_hash,
            confirmations,
            refund,
        });
    }
    if !leg.htlc.refund_available(tip.mtp) {
        return Ok(RefundRecoveryStatus::WaitingForLock);
    }
    if !context.first && context.state.get("observed_secret").is_some() {
        let txid = |record: &Value, field: &str| {
            record[field]
                .as_str()
                .ok_or(StageFundingError::State)?
                .parse()
                .map_err(|_| StageFundingError::State)
        };
        context.pause(journal)?;
        return Ok(RefundRecoveryStatus::CrossChainRedeemRequiresReview {
            secret_source_txid: txid(&context.state["observed_secret"], "spending_txid")?,
            first_redeem_txid: context
                .state
                .get("queued_first_redeem")
                .map(|record| txid(record, "txid"))
                .transpose()?,
        });
    }
    if context.redeem_risk() {
        return Err(StageFundingError::LocalPolicy);
    }
    if let Some((candidate, _)) = previous {
        if !journal.has_unacked_action(
            agreement.validated().trade_id(),
            &refund_action(candidates.len()).action_id(candidate.compute_txid()),
        )? {
            return Err(StageFundingError::State);
        }
    }
    journal.current_writer()?;
    let trade = agreement.validated().trade_id();
    if journal
        .load(trade)?
        .is_none_or(|(revision, _)| revision != context.revision)
    {
        return Err(StageFundingError::State);
    }
    let prepared = match prepare(journal, context.revision, previous.map(|(_, fee)| *fee)) {
        Err(error @ (StageFundingError::Backend | StageFundingError::Binding(Error::Risk))) => {
            context.pause(journal)?;
            return Err(error);
        }
        result => result?,
    };
    let current = ActiveRefund::load(journal, agreement)?.ok_or(StageFundingError::State)?;
    let Some(txid) = prepared else {
        let (previous, _) = previous.ok_or(StageFundingError::State)?;
        if current.revision != context.revision {
            return Err(StageFundingError::State);
        }
        return Ok(RefundRecoveryStatus::Queued(previous.compute_txid()));
    };
    let checked_candidates = current.candidates()?;
    let ((signed, fee), prefix) = checked_candidates
        .split_last()
        .ok_or(StageFundingError::State)?;
    if current.revision <= context.revision
        || prefix != candidates
        || signed.compute_txid() != txid
        || current.redeem_risk()
        || !(minimum..=max_fee).contains(fee)
        || previous.is_some_and(|(old, old_fee)| {
            u128::from(*fee) * old.vsize() as u128 <= u128::from(*old_fee) * signed.vsize() as u128
        })
        || !journal.has_unacked_action(
            trade,
            &refund_action(checked_candidates.len()).action_id(txid),
        )?
    {
        return Err(StageFundingError::State);
    }
    let checked = current.observe_or_pause(journal, backend)?;
    if !checked.path.tip_observation().same_chain_state(tip)
        || !checked.available
        || checked.spender.is_some()
    {
        return Err(StageFundingError::Backend);
    }
    journal.current_writer()?;
    Ok(RefundRecoveryStatus::Queued(txid))
}

pub(super) enum RefundPricing {
    Fixed { fee_sat: u64, max_fee_sat: u64 },
    Estimate(LocalRefundFeeQuotePolicy),
}

/// Prepare one ordinary refund from Electrum-indexed funding and a same-tip fee quote.
pub fn prepare_regtest_refund_with_electrum<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    policy: LocalRefundFeeQuotePolicy,
    signer: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_refund(
        journal,
        agreement,
        backend,
        RefundPricing::Estimate(policy),
        false,
        signer,
    )
}

pub fn prepare_regtest_refund_with_fee<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    fee_sat: u64,
    max_fee_sat: u64,
    signer: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_refund(
        journal,
        agreement,
        backend,
        RefundPricing::Fixed {
            fee_sat,
            max_fee_sat,
        },
        false,
        signer,
    )
}

pub(super) fn prepare_refund<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    pricing: RefundPricing,
    reprice: bool,
    signer: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let (max_fee_sat, min_fee_increment_sat) = match pricing {
        RefundPricing::Fixed {
            fee_sat,
            max_fee_sat,
        } if !reprice
            && (1..=2_100_000_000_000_000).contains(&max_fee_sat)
            && (1..=max_fee_sat).contains(&fee_sat) =>
        {
            (max_fee_sat, 0)
        }
        RefundPricing::Estimate(policy)
            if policy.is_valid_for_preparation()
                && (!reprice || policy.min_fee_increment_sat > 0) =>
        {
            (policy.max_fee_sat, policy.min_fee_increment_sat)
        }
        _ => return Err(StageFundingError::LocalPolicy),
    };
    let Some(mut context) = ActiveRefund::load(journal, agreement)? else {
        return Ok(RefundRecoveryStatus::Funding(
            crate::FundingDispatchStatus::NoPending,
        ));
    };
    if backend.bound_runtime_profile_id() != context.leg().chain_profile {
        return Err(StageFundingError::Backend);
    }
    if context.redeem_risk() {
        return Err(StageFundingError::LocalPolicy);
    }
    let candidates = context.candidates()?;
    let previous = match (reprice, candidates.last()) {
        (true, None) => return Err(StageFundingError::State),
        (true, Some(previous)) => Some(previous),
        (false, Some((candidate, _))) => {
            return Ok(RefundRecoveryStatus::Queued(candidate.compute_txid()))
        }
        (false, None) => None,
    };
    if let Some((candidate, _)) = previous {
        let action = refund_action(candidates.len());
        if context.unresolved_attempt(&candidates)
            || context.state["refund_confirmed_blocks"].is_object()
        {
            let status = inspect_or_dispatch_refund(
                journal,
                agreement,
                backend,
                max_fee_sat,
                None::<fn(&ElectrumRefundDispatchReview) -> bool>,
            )?;
            return Ok(RefundRecoveryStatus::Refund(status));
        }
        if !journal.has_unacked_action(
            agreement.validated().trade_id(),
            &action.action_id(candidate.compute_txid()),
        )? {
            return Err(StageFundingError::State);
        }
    }
    if funding_confirmation_baseline(&context.state).is_none() {
        let status = crate::reconcile_queued_regtest_funding(journal, agreement, backend)?;
        if status != crate::FundingDispatchStatus::Confirmed {
            return Ok(RefundRecoveryStatus::Funding(status));
        }
        context = ActiveRefund::load(journal, agreement)?.ok_or(StageFundingError::State)?;
    }
    let trade = agreement.validated().trade_id();
    let observed = context.observe_or_pause(journal, backend)?;
    let leg = context.leg();
    let tip = observed.path.tip_observation();
    let min_confirmations = context.min_confirmations()?;
    if !observed.funding.as_ref().is_some_and(|row| {
        matches!(row.location,
        TransactionLocation::Confirmed {confirmations,..} if confirmations>=min_confirmations)
    }) {
        return Ok(RefundRecoveryStatus::Funding(
            crate::FundingDispatchStatus::NotFound,
        ));
    }
    if !leg.htlc.refund_available(tip.mtp) {
        return Ok(RefundRecoveryStatus::WaitingForLock);
    }
    if !observed.available || observed.spender.is_some() {
        if reprice {
            let status = inspect_or_dispatch_refund(
                journal,
                agreement,
                backend,
                max_fee_sat,
                None::<fn(&ElectrumRefundDispatchReview) -> bool>,
            )?;
            return Ok(RefundRecoveryStatus::Refund(status));
        }
        return Ok(RefundRecoveryStatus::HtlcNotUnspent);
    }
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let confirm = || {
        backend.observe_confirmed_htlc_output(
            context.outpoint,
            context.funding.compute_wtxid(),
            &expected,
            min_confirmations,
            30,
        )
    };
    let (path, output) = match confirm() {
        Ok(evidence) => evidence,
        Err(purity_chain_backends::LookupFailure::NotFound) => {
            return Ok(RefundRecoveryStatus::Funding(
                crate::FundingDispatchStatus::NotFound,
            ))
        }
        Err(_) => return Err(StageFundingError::Backend),
    };
    if !path.tip_observation().same_chain_state(tip) {
        return Err(StageFundingError::Backend);
    }
    let local = crate::verify_ready_event(&context.state["ready_event"], trade)?;
    let peer = crate::verify_ready_event(&context.state["peer_ready_event"], trade)?;
    let created = |event: &purity_wire::VerifiedEvent| {
        purity_wire::uint(&event.value()["created_at"]).map_err(|_| StageFundingError::State)
    };
    let then = created(&local)?.max(created(&peer)?);
    let ready = if context.first {
        agreement.validate_ready_pair(&local, &peer, then)?
    } else {
        agreement.validate_ready_pair(&peer, &local, then)?
    };
    let max_fee_sat = max_fee_sat.min(leg.fee_cap);
    let quote_fee = |estimate: &FeeObservation, policy, now_utc| {
        quote_regtest_refund_fee(RefundFeeQuoteRequest {
            observation: estimate,
            current_tip: tip,
            htlc: &leg.htlc,
            outpoint: context.outpoint,
            amount_sat: leg.amount,
            destination: &leg.refund_script,
            previous_fee_sat: None,
            policy,
            now_utc,
        })
    };
    let (fee, estimate) = match pricing {
        RefundPricing::Fixed { fee_sat, .. } => (fee_sat, None),
        RefundPricing::Estimate(local) => {
            let policy = LocalRefundFeeQuotePolicy {
                max_fee_sat,
                min_net_amount_sat: local.min_net_amount_sat.max(leg.min_net_amount),
                ..local
            };
            let estimate = backend
                .estimate_fee(policy.target_blocks, &leg.chain_profile)
                .map_err(|_| StageFundingError::Backend)?;
            let fee = quote_fee(&estimate, policy, crate::control_utc(0)?)?;
            (fee, Some((estimate, policy)))
        }
    };
    if fee > max_fee_sat
        || leg
            .amount
            .checked_sub(fee)
            .is_none_or(|net| net < leg.min_net_amount)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    if let Some((previous, previous_fee)) = previous {
        let minimum = previous_fee
            .checked_add(min_fee_increment_sat)
            .ok_or(StageFundingError::LocalPolicy)?;
        if fee < minimum {
            return Ok(RefundRecoveryStatus::Queued(previous.compute_txid()));
        }
    }
    let unsigned = leg.htlc.spend(
        context.outpoint,
        leg.amount,
        leg.refund_script.clone(),
        fee,
        true,
    )?;
    let request = ObservedSpendRequest {
        agreement,
        ready: &ready,
        first_leg: context.first,
        refund: true,
        output: &output,
        current_path: &path,
        local_identity: local.author(),
        now_utc: crate::control_utc(0)?,
        unsigned_tx: &unsigned,
        local_fee_cap: max_fee_sat,
    };
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    if let Some((previous, previous_fee)) = previous {
        let mut candidate = unsigned.clone();
        candidate.input[0].witness = bitcoin::Witness::from_slice(&[
            signature.to_vec(),
            Vec::new(),
            leg.htlc.script().as_bytes().to_vec(),
        ]);
        if u128::from(fee) * previous.vsize() as u128
            <= u128::from(*previous_fee) * candidate.vsize() as u128
        {
            return Err(StageFundingError::LocalPolicy);
        }
    }
    let (checked, current) = match confirm() {
        Ok(evidence) => evidence,
        Err(_) => {
            context.pause(journal)?;
            return Err(StageFundingError::Backend);
        }
    };
    if current.inclusion().block_hash != output.inclusion().block_hash
        || current.inclusion().height != output.inclusion().height
    {
        context.pause(journal)?;
        return Err(StageFundingError::Backend);
    }
    let now_utc = crate::control_utc(0)?;
    if !checked.tip_observation().same_chain_state(tip)
        || current.inclusion() != output.inclusion()
        || estimate
            .as_ref()
            .map(|(observation, policy)| quote_fee(observation, *policy, now_utc))
            .transpose()?
            .is_some_and(|current| current != fee)
    {
        return Err(StageFundingError::Backend);
    }
    queue_observed_regtest_refund_with(
        journal,
        context.revision,
        ObservedSpendRequest { now_utc, ..request },
        |_, _, _| Ok(signature),
    )
    .map(RefundRecoveryStatus::Queued)
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ElectrumRefundDispatchReview {
    pub trade_id: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub fee_sat: u64,
    pub tip_hash: BlockHash,
    pub mtp: u64,
    pub locktime: u64,
}

fn refund_action(candidates: usize) -> ElectrumAction {
    if candidates == 1 {
        ElectrumAction::Refund
    } else {
        ElectrumAction::RefundReplacement
    }
}

/// Reconcile the refund lineage and submit its latest candidate after individual approval.
pub fn dispatch_queued_regtest_refund_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    max_fee_sat: u64,
    approve: impl FnOnce(&ElectrumRefundDispatchReview) -> bool,
) -> Result<RefundDispatchStatus, StageFundingError> {
    inspect_or_dispatch_refund(journal, agreement, backend, max_fee_sat, Some(approve))
}

/// Observes the saved refund lineage through its own chain's Electrum service.
pub fn reconcile_queued_regtest_refund<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
) -> Result<RefundDispatchStatus, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = source.into();
    inspect_or_dispatch_refund(
        journal,
        agreement,
        backend,
        u64::MAX,
        None::<fn(&ElectrumRefundDispatchReview) -> bool>,
    )
}

pub(super) fn inspect_or_dispatch_refund(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    max_fee_sat: u64,
    approve: Option<impl FnOnce(&ElectrumRefundDispatchReview) -> bool>,
) -> Result<RefundDispatchStatus, StageFundingError> {
    journal.current_writer()?;
    let Some(context) = ActiveRefund::load(journal, agreement)? else {
        return Ok(RefundDispatchStatus::NoPending);
    };
    let candidates = context.candidates()?;
    let Some((signed, fee)) = candidates.last() else {
        return Ok(RefundDispatchStatus::NoPending);
    };
    let fee = *fee;
    let trade = agreement.validated().trade_id();
    let leg = context.leg();
    let leg_name = context.leg_name();
    let txid = signed.compute_txid();
    let action = refund_action(candidates.len());
    let observed = context.observe_or_pause(journal, backend)?;
    let depth = match observed.funding.as_ref().map(|funding| &funding.location) {
        Some(TransactionLocation::Confirmed { confirmations, .. }) => *confirmations,
        _ => 0,
    };
    let seen = observed.spender.as_ref().and_then(|row| {
        candidates
            .iter()
            .position(|(candidate, _)| row.transaction.transaction == *candidate)
    });
    let confirmed = observed
        .spender
        .as_ref()
        .and_then(|row| match row.transaction.location {
            TransactionLocation::Confirmed {
                block,
                confirmations,
            } if confirmations <= depth
                && seen.is_some()
                && observed
                    .path
                    .height_of_block(block)
                    .and_then(|height| height.checked_sub(1))
                    .and_then(|parent| observed.path.median_time_past_at(parent))
                    .is_some_and(|mtp| leg.htlc.refund_available(mtp)) =>
            {
                Some((row.transaction.transaction.compute_txid(), block))
            }
            _ => None,
        });
    let lineage = RefundLineageObservation {
        confirmed_candidate: confirmed,
        confirmation_lost: candidates.iter().any(|(candidate, _)| {
            let candidate = candidate.compute_txid();
            context.state["refund_confirmed_blocks"][candidate.to_string()]
                .as_str()
                .is_some_and(|hash| {
                    confirmed
                        .is_none_or(|(txid, block)| txid != candidate || hash != block.to_string())
                })
        }),
    };
    let confirmed_conflict = observed.spender.as_ref().is_some_and(|row| {
        matches!(
            row.transaction.location,
            TransactionLocation::Confirmed { .. }
        )
    }) && confirmed.is_none();
    persist_refund_lineage(journal, trade, leg_name, &lineage, confirmed_conflict)?;
    if lineage.confirmation_lost || confirmed_conflict {
        return Ok(RefundDispatchStatus::RevalidationRequired);
    }
    if confirmed.is_some() {
        return Ok(RefundDispatchStatus::Confirmed);
    }
    if let Some(spender) = observed.spender {
        return Ok(match (spender.transaction.location, seen) {
            (TransactionLocation::Mempool, Some(index)) if index + 1 == candidates.len() => {
                RefundDispatchStatus::InMempool
            }
            (TransactionLocation::Mempool, Some(_)) => {
                RefundDispatchStatus::OlderCandidateInMempool
            }
            _ => RefundDispatchStatus::ConflictingMempoolSpend,
        });
    }
    if let Some(receipt) = action
        .blocking_receipt(&context.state, approve.is_some())?
        .or(ElectrumAction::EmergencyRefund
            .receipt_for_txid(&context.state, &Value::String(txid.to_string()))?)
    {
        return Ok(refund_receipt_status(action, receipt));
    }
    if let [older @ .., (previous, previous_fee), _] = candidates.as_slice() {
        if u128::from(fee) * previous.vsize() as u128
            <= u128::from(*previous_fee) * signed.vsize() as u128
            || context.unresolved_attempt(&candidates[..older.len() + 1])
        {
            return Ok(RefundDispatchStatus::ReplacementPolicyBlocked);
        }
    }
    if context.redeem_risk() {
        return Ok(RefundDispatchStatus::CrossChainRedeemRequiresReview);
    }
    if fee > max_fee_sat {
        return Ok(RefundDispatchStatus::Rejected);
    }
    let min_confirmations = context.min_confirmations()?;
    if !observed.available || depth < min_confirmations {
        return Ok(RefundDispatchStatus::NoPending);
    }
    let tip = observed.path.tip_observation();
    if !leg.htlc.refund_available(tip.mtp) {
        return Ok(RefundDispatchStatus::Immature);
    }
    if !journal.has_unacked_action(trade, &action.action_id(txid))? {
        return Ok(RefundDispatchStatus::NoPending);
    }
    let Some(approve) = approve else {
        return Ok(RefundDispatchStatus::AwaitingApproval);
    };
    let at = crate::control_utc(0)?;
    let review = ElectrumRefundDispatchReview {
        trade_id: trade.into(),
        txid,
        wtxid: signed.compute_wtxid(),
        fee_sat: fee,
        tip_hash: tip
            .tip_hash
            .parse()
            .map_err(|_| StageFundingError::Backend)?,
        mtp: tip.mtp,
        locktime: purity_wire::uint(&agreement.validated().terms()[leg_name]["refund_locktime"])
            .map_err(|_| StageFundingError::State)?,
    };
    if !approve(&review) {
        return Ok(RefundDispatchStatus::Rejected);
    }
    let verify = || -> Result<(), StageFundingError> {
        let current = context.observe(backend)?;
        if !current.path.tip_observation().same_chain_state(tip)
            || !current.available
            || current.spender.is_some()
            || !current
                .funding
                .is_some_and(|row| matches!(row.location, TransactionLocation::Confirmed {confirmations,..} if confirmations >= min_confirmations))
            || crate::control_utc(0)?
                .checked_sub(at)
                .is_none_or(|age| age > 30)
        {
            return Err(StageFundingError::Backend);
        }
        Ok(())
    };
    verify()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision: context.revision,
            state: &context.state,
            backend,
            signed,
            tip,
            opposite_tip: None,
            now_utc: at,
        },
        verify,
    )?;
    Ok(refund_receipt_status(action, receipt))
}

fn refund_receipt_status(action: ElectrumAction, receipt: ElectrumReceipt) -> RefundDispatchStatus {
    match (action == ElectrumAction::RefundReplacement, receipt) {
        (false, ElectrumReceipt::Unknown) => RefundDispatchStatus::Unknown,
        (false, ElectrumReceipt::Accepted) => RefundDispatchStatus::BroadcastAccepted,
        (true, ElectrumReceipt::Unknown) => RefundDispatchStatus::ReplacementBroadcastUnknown,
        (true, ElectrumReceipt::Accepted) => RefundDispatchStatus::ReplacementBroadcastAccepted,
    }
}
