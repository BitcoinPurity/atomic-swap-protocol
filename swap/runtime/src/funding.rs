use crate::electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission};
use crate::watch::{mark_watch_fault, WatchError, WatchLeg};
use crate::{
    validate_funding_cpfp_attempts_record, Action, Error as JournalError, Journal,
    RegtestRecoverySource,
};
use bitcoin::{
    absolute,
    consensus::{deserialize, serialize},
    hashes::{sha256, Hash},
    pow::Work,
    secp256k1::{Secp256k1, SecretKey},
    transaction, Amount, BlockHash, OutPoint, PublicKey, ScriptBuf, Sequence, Transaction, TxIn,
    TxOut, Txid, Witness, Wtxid,
};
use purity_chain_backends::{
    CheckedFundingInputs, CoreCapabilities, ElectrumBackend, ElectrumOutpointObservation,
    FeeObservation, FundingAncestorLocator, FundingInputLocator, FundingInputPolicy, LookupFailure,
    MempoolAncestorPackageFee, MempoolAncestorPackageObservation, MempoolPackageObservation,
    RbfPolicy, RegtestHeaderPath, RegtestScriptSource, SpendingObservation, TipObservation,
    TransactionLocation, TransactionPollState, VerifiedRegtestHtlcOutput,
};
use purity_swap::{
    evaluate_reveal, sign_cpfp_with, sign_funding, sign_funding_cancel, sign_funding_cancel_with,
    sign_funding_with, sign_htlc_spend, sign_htlc_spend_with, validate_funding,
    ApprovedAssetLimits, CancelIntent, CancelSignRequest, ChainEvidence, ChainRisk, CpfpIntent,
    CpfpSignRequest, Error, FundingIntent, FundingSignRequest, Htlc, ObservedChainCapabilities,
    ReadyPair, RevealEvidence, RevealPolicy, SignRequest, SignedAgreement, SpendIntent,
};
use serde_json::{json, Value};
use std::{
    str::FromStr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// A first-leg binding check, not permission to export signatures or broadcast.
/// Wallet ownership, local risk approval and durable watch installation remain separate.
pub struct FirstFundingBinding {
    funding_txid: Txid,
    htlc_vout: u32,
    agreement_id: String,
    intended_tip: BlockHash,
    opposite_tip: BlockHash,
}

pub struct SecondFundingBinding {
    funding_txid: Txid,
    htlc_vout: u32,
    first_outpoint: OutPoint,
    agreement_id: String,
}

#[derive(Clone, Copy)]
pub struct ObservedSpendRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub ready: &'a ReadyPair,
    pub first_leg: bool,
    pub refund: bool,
    pub output: &'a VerifiedRegtestHtlcOutput,
    pub current_path: &'a RegtestHeaderPath,
    pub local_identity: &'a str,
    pub now_utc: u64,
    pub unsigned_tx: &'a Transaction,
    pub local_fee_cap: u64,
}

#[derive(Clone, Copy)]
pub struct ExposureRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub first_output: &'a VerifiedRegtestHtlcOutput,
    pub second_output: &'a VerifiedRegtestHtlcOutput,
    pub current_first: &'a RegtestHeaderPath,
    pub current_second: &'a RegtestHeaderPath,
    pub first_capabilities: CoreCapabilities,
    pub second_capabilities: CoreCapabilities,
    pub evidence: &'a RevealEvidence,
    pub unsigned_redeem: &'a Transaction,
    pub secret: &'a [u8; 32],
}

#[derive(Clone, Copy)]
pub struct SecondRedeemDispatchRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub first_output: &'a VerifiedRegtestHtlcOutput,
    pub second_output: &'a VerifiedRegtestHtlcOutput,
    pub current_first: &'a RegtestHeaderPath,
    pub current_second: &'a RegtestHeaderPath,
    pub evidence: &'a RevealEvidence,
}

/// Fresh, owned chain proof supplied only when a queued Initiator redeem has
/// never been observed on the network and therefore needs the first-send gate.
pub struct InitiatorRecoveryProof {
    pub first_output: VerifiedRegtestHtlcOutput,
    pub second_output: VerifiedRegtestHtlcOutput,
    pub current_first: RegtestHeaderPath,
    pub current_second: RegtestHeaderPath,
    pub evidence: RevealEvidence,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalRevealDispatchPolicy {
    pub reveal: RevealPolicy,
    pub max_first_amount: u64,
    pub max_second_amount: u64,
    pub max_redeem_fee_sat: u64,
    pub first_fee_budget_sat: u64,
    pub second_fee_budget_sat: u64,
}

impl LocalRevealDispatchPolicy {
    pub fn is_valid(&self) -> bool {
        [
            self.max_first_amount,
            self.max_second_amount,
            self.max_redeem_fee_sat,
            self.first_fee_budget_sat,
            self.second_fee_budget_sat,
        ]
        .iter()
        .all(|value| (1..=2_100_000_000_000_000).contains(value))
            && self.max_redeem_fee_sat <= self.second_fee_budget_sat
            && self.reveal.latest_reveal > 0
            && self.reveal.max_clock_uncertainty > 0
            && [&self.reveal.first, &self.reveal.second]
                .iter()
                .all(|risk| {
                    risk.min_confirmations > 0 && risk.confirmation_budget > 0 && risk.max_age > 0
                })
    }
}

pub(crate) fn check_live_reveal_time(
    proof: &RevealEvidence,
    host_now: u64,
) -> Result<(), StageFundingError> {
    let uncertainty = proof
        .utc_upper
        .checked_sub(proof.utc_lower)
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    let lower = host_now
        .checked_sub(uncertainty / 2)
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    let upper = lower
        .checked_add(uncertainty)
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    evaluate_reveal(&proof.policy, &proof.first, &proof.second, lower, upper)?;
    Ok(())
}

#[cfg(test)]
mod live_reveal_clock_tests {
    use super::*;
    use purity_swap::{ChainEvidence, ChainRisk, RevealPolicy};

    #[test]
    fn reveal_evidence_expires_against_the_actual_send_clock() {
        let now = 1_000_000;
        let risk = ChainRisk {
            min_confirmations: 1,
            min_chainwork_delta: 0,
            mtp_advance: 1,
            mtp_lag: 1,
            confirmation_budget: 1,
            observation_budget: 1,
            reorg_margin: 1,
            fee_bump_margin: 1,
            max_age: 30,
            require_mempool: false,
            require_replacement: false,
        };
        let policy = RevealPolicy {
            first: risk.clone(),
            second: risk,
            latest_reveal: now + 100,
            max_clock_uncertainty: 2,
        };
        let chain = |profile, locktime| ChainEvidence {
            profile,
            tip: profile,
            funding_txid: profile,
            funding_vout: 0,
            observed_utc: now,
            mtp: now - 100,
            refund_locktime: locktime,
            confirmations: 1,
            chainwork_delta: 1,
            unspent: true,
            mempool: true,
            replacement_reliable: true,
            fee_reserve_sufficient: true,
        };
        let first = chain([1; 32], now + 5_000);
        let second = chain([2; 32], now + 4_000);
        let proof = evaluate_reveal(&policy, &first, &second, now, now).unwrap();
        assert!(check_live_reveal_time(&proof, now + 30).is_ok());
        assert!(check_live_reveal_time(&proof, now + 31).is_err());
        assert!(check_live_reveal_time(&proof, now + 100).is_err());
        let uncertain = evaluate_reveal(&policy, &first, &second, now - 1, now + 1).unwrap();
        assert!(check_live_reveal_time(&uncertain, now + 29).is_ok());
        assert!(check_live_reveal_time(&uncertain, now + 30).is_err());
    }
}

pub fn mark_regtest_secret_exposure(
    journal: &mut Journal,
    expected_revision: u64,
    request: ExposureRequest<'_>,
) -> Result<u64, StageFundingError> {
    let terms = request.agreement.validated();
    let proof = request.evidence;
    evaluate_reveal(
        &proof.policy,
        &proof.first,
        &proof.second,
        proof.utc_lower,
        proof.utc_upper,
    )?;
    if proof.policy.latest_reveal > terms.latest_reveal_utc()
        || proof.policy.max_clock_uncertainty == 0
        || proof.policy.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| StageFundingError::Binding(Error::Risk))?
        || sha256::Hash::hash(request.secret).to_string() != terms.terms()["secret_hash"]
        || request.unsigned_redeem.input.len() != 1
        || request.unsigned_redeem.input[0].previous_output != request.second_output.outpoint()
        || request.unsigned_redeem.output.len() != 1
        || request.unsigned_redeem.output[0].script_pubkey != terms.second().payout_script
        || !request.unsigned_redeem.input[0].witness.is_empty()
        || terms
            .second()
            .htlc
            .validate_spend(request.unsigned_redeem, false)
            .is_err()
        || terms
            .second()
            .amount
            .checked_sub(request.unsigned_redeem.output[0].value.to_sat())
            .is_none_or(|fee| fee == 0 || fee > terms.second().fee_cap)
        || request.unsigned_redeem.output[0].value.to_sat() < terms.second().min_net_amount
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    for (leg_name, leg, output, path, evidence, policy) in [
        (
            "first",
            terms.first(),
            request.first_output,
            request.current_first,
            &proof.first,
            &proof.policy.first,
        ),
        (
            "second",
            terms.second(),
            request.second_output,
            request.current_second,
            &proof.second,
            &proof.policy.second,
        ),
    ] {
        check_reveal_chain(terms.terms(), leg_name, leg, output, path, evidence, policy)?;
    }
    let host_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::Binding(Error::Risk))?
        .as_secs();
    for (capabilities, path, evidence) in [
        (
            request.first_capabilities,
            request.current_first,
            &proof.first,
        ),
        (
            request.second_capabilities,
            request.current_second,
            &proof.second,
        ),
    ] {
        let tip = path.tip_observation();
        if capabilities.tip_hash.to_string() != tip.tip_hash
            || capabilities.tip_height != tip.height
            || hex::encode(capabilities.tip_chainwork.to_be_bytes()) != tip.chainwork
            || host_now
                .checked_sub(capabilities.observed_at_utc)
                .is_none_or(|age| age > 30)
            || evidence.mempool != capabilities.mempool_query
            || evidence.replacement_reliable != (capabilities.rbf == RbfPolicy::Always)
        {
            return Err(StageFundingError::Binding(Error::Risk));
        }
    }
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_first,
        request.current_second,
    )?;
    ensure_watch_caught_up(
        journal,
        terms.trade_id(),
        request.current_first,
        request.current_second,
    )?;
    let (revision, mut state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["peer_ready_event"]["payload"]["sender_role"] != "Participant"
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != request.first_output.outpoint().txid.to_string()
        || state["secret_exposure_possible"] == true
        || state["funding_cancel_requested"] == true
        || state.get("peer_abort_event").is_some()
        || state.get("local_abort_event").is_some()
        || state["recovery_only"] == true
    {
        return Err(StageFundingError::State);
    }
    if load_peer_second_funding_outpoint(journal, request.agreement)?
        .is_some_and(|outpoint| outpoint != request.second_output.outpoint())
    {
        return Err(StageFundingError::State);
    }
    state["secret_exposure_possible"] = true.into();
    state["secret_hex"] = hex::encode(request.secret).into();
    state["exposure_record"] = json!({
        "agreement_id":terms.agreement_id(),
        "redeem_txid":request.unsigned_redeem.compute_txid().to_string(),
        "secret_hash":terms.terms()["secret_hash"],
        "risk_evidence":proof,
    });
    Ok(journal.commit(terms.trade_id(), expected_revision, &state, &[])?)
}

/// Rechecks both HTLC outputs through the selected Electrum services before
/// the journal exposure transition. The caller still owns local risk approval.
pub fn mark_regtest_secret_exposure_with_backends(
    journal: &mut Journal,
    expected_revision: u64,
    mut request: ExposureRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
) -> Result<u64, StageFundingError> {
    let terms = request.agreement.validated();
    let first = RegtestRecoverySource::Electrum(first_backend);
    let second = RegtestRecoverySource::Electrum(second_backend);
    if first_backend.bound_runtime_profile_id() != terms.first().chain_profile
        || second_backend.bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    request.first_capabilities = first.funding_capabilities(request.current_first)?;
    request.second_capabilities = second.funding_capabilities(request.current_second)?;
    let policy = &request.evidence.policy;
    first.recheck_funding_output(
        request.first_output,
        request.current_first,
        u64::from(policy.first.min_confirmations).max(1),
        policy.first.max_age,
    )?;
    second.recheck_funding_output(
        request.second_output,
        request.current_second,
        u64::from(policy.second.min_confirmations).max(1),
        policy.second.max_age,
    )?;
    first.recheck_funding_tip(&terms.first().chain_profile, request.current_first)?;
    second.recheck_funding_tip(&terms.second().chain_profile, request.current_second)?;
    let host_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::Binding(Error::Risk))?
        .as_secs();
    check_live_reveal_time(request.evidence, host_now)?;
    mark_regtest_secret_exposure(journal, expected_revision, request)
}

/// Secret-free durable intent; possession of this record does not authorize publication.
pub struct PreparedSecondRedeem {
    pub unsigned_tx: Transaction,
    pub signature: bitcoin::ecdsa::Signature,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalSecondRedeemPreparationPolicy {
    pub reveal_policy: LocalRevealDispatchPolicy,
    pub quote_policy: LocalFirstRedeemFeeQuotePolicy,
    #[serde(default)]
    pub use_bound_local_secret: bool,
}

impl LocalSecondRedeemPreparationPolicy {
    pub fn is_valid(&self) -> bool {
        self.reveal_policy.is_valid()
            && self.quote_policy.is_valid()
            && self.quote_policy.max_fee_sat <= self.reveal_policy.max_redeem_fee_sat
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SecondRedeemPreparationStatus {
    WaitingForPeerFunding,
    Queued(Txid),
    AlreadyQueued(Txid),
}

/// Quotes and signs only an explicitly authorized Initiator template. Publication
/// remains subject to the independent, fresh two-chain dispatch gate.
pub fn advance_recovered_regtest_second_redeem_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backends: [impl Into<RegtestRecoverySource<'a>>; 2],
    policy: &LocalSecondRedeemPreparationPolicy,
    secret: &[u8; 32],
    signer: F,
) -> Result<SecondRedeemPreparationStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    let [first_backend, second_backend] = backends.map(Into::into);
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let (initial_revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["funding_released"] != true
    {
        return Err(StageFundingError::State);
    }
    if let Some(queued) = state.get("queued_second_redeem") {
        return Ok(SecondRedeemPreparationStatus::AlreadyQueued(
            Txid::from_str(queued["txid"].as_str().ok_or(StageFundingError::State)?)
                .map_err(|_| StageFundingError::State)?,
        ));
    }
    if state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
    {
        return Err(StageFundingError::State);
    }
    if load_peer_second_funding_outpoint(journal, agreement)?.is_none() {
        return Ok(SecondRedeemPreparationStatus::WaitingForPeerFunding);
    }
    let (
        RegtestRecoverySource::Electrum(first_service),
        RegtestRecoverySource::Electrum(second_service),
    ) = (first_backend, second_backend);
    if first_service.bound_runtime_profile_id() != terms.first().chain_profile
        || second_service.bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    let preimage = zeroize::Zeroizing::new(if state["secret_exposure_possible"] == true {
        hex::decode(
            state["secret_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?
        .try_into()
        .map_err(|_| StageFundingError::State)?
    } else {
        *secret
    });
    if sha256::Hash::hash(&*preimage).to_string() != terms.terms()["secret_hash"] {
        return Err(StageFundingError::Binding(Error::Contract));
    }
    if terms.first().amount > policy.reveal_policy.max_first_amount
        || terms.second().amount > policy.reveal_policy.max_second_amount
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let result = (|| {
        let proof = observe_recovered_regtest_reveal_proof(
            journal,
            agreement,
            [first_service, second_service],
            &policy.reveal_policy,
        )?;
        ensure_watch_caught_up(
            journal,
            terms.trade_id(),
            &proof.current_first,
            &proof.current_second,
        )?;
        let leg = terms.second();
        let quote_policy = LocalFirstRedeemFeeQuotePolicy {
            max_fee_sat: policy.quote_policy.max_fee_sat.min(leg.fee_cap),
            min_net_amount_sat: policy
                .quote_policy
                .min_net_amount_sat
                .max(leg.min_net_amount),
            ..policy.quote_policy
        };
        let existing = load_regtest_second_redeem_preparation(journal, agreement)?;
        let quote = if existing.is_none() {
            let observation =
                second_backend.funding_fee(quote_policy.target_blocks, &leg.chain_profile)?;
            if observation.estimate.is_none() {
                return Err(StageFundingError::LocalPolicy);
            }
            Some(observation)
        } else {
            None
        };
        let quote_request = |now_utc| -> Result<FirstRedeemFeeQuoteRequest<'_>, StageFundingError> {
            Ok(FirstRedeemFeeQuoteRequest {
                observation: quote.as_ref().ok_or(StageFundingError::State)?,
                current_tip: proof.current_second.tip_observation(),
                htlc: &leg.htlc,
                outpoint: proof.second_output.outpoint(),
                amount_sat: leg.amount,
                destination: &leg.payout_script,
                policy: quote_policy,
                now_utc,
            })
        };
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| StageFundingError::State)?
            .as_secs();
        let prepared = if let Some(prepared) = existing {
            prepared
        } else {
            let fee = quote_regtest_first_redeem_fee(quote_request(now)?)?;
            let unsigned = leg.htlc.spend(
                proof.second_output.outpoint(),
                leg.amount,
                leg.payout_script.clone(),
                fee,
                false,
            )?;
            let historical_at = ["ready_event", "peer_ready_event"]
                .into_iter()
                .map(|name| {
                    purity_wire::uint(&state[name]["created_at"])
                        .map_err(|_| StageFundingError::State)
                })
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .max()
                .ok_or(StageFundingError::State)?;
            let verify_ready = |name: &str| {
                purity_wire::verify(
                    &serde_json::to_vec(&state[name]).map_err(|_| StageFundingError::State)?,
                    purity_wire::VerifyTime {
                        now: historical_at,
                        future_tolerance: 0,
                    },
                )
                .map_err(|_| StageFundingError::State)
            };
            let local = verify_ready("ready_event")?;
            let peer = verify_ready("peer_ready_event")?;
            let ready = agreement.validate_ready_pair(&local, &peer, historical_at)?;
            let signature = sign_observed_regtest_htlc_spend_with(
                ObservedSpendRequest {
                    agreement,
                    ready: &ready,
                    first_leg: false,
                    refund: false,
                    output: &proof.second_output,
                    current_path: &proof.current_second,
                    local_identity: local.author(),
                    now_utc: now,
                    unsigned_tx: &unsigned,
                    local_fee_cap: quote_policy.max_fee_sat,
                },
                signer,
            )?;
            PreparedSecondRedeem {
                unsigned_tx: unsigned,
                signature,
            }
        };
        let fee = prepared
            .unsigned_tx
            .output
            .first()
            .and_then(|output| leg.amount.checked_sub(output.value.to_sat()))
            .ok_or(StageFundingError::State)?;
        if fee == 0
            || fee > quote_policy.max_fee_sat
            || leg
                .amount
                .checked_sub(fee)
                .is_none_or(|net| net < quote_policy.min_net_amount_sat.max(546))
            || prepared.unsigned_tx.input[0].previous_output != proof.second_output.outpoint()
        {
            return Err(StageFundingError::LocalPolicy);
        }
        recheck_regtest_reveal_outputs([first_backend, second_backend], &proof)?;
        let final_now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| StageFundingError::State)?
            .as_secs();
        check_live_reveal_time(&proof.evidence, final_now)?;
        if !proof.first_output.is_fresh(final_now) || !proof.second_output.is_fresh(final_now) {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        if quote.is_some() && quote_regtest_first_redeem_fee(quote_request(final_now)?)? != fee {
            return Err(StageFundingError::LocalPolicy);
        }
        let request = SecondRedeemDispatchRequest {
            agreement,
            first_output: &proof.first_output,
            second_output: &proof.second_output,
            current_first: &proof.current_first,
            current_second: &proof.current_second,
            evidence: &proof.evidence,
        };
        let revision = persist_regtest_second_redeem_preparation(
            journal,
            initial_revision,
            request,
            &prepared.unsigned_tx,
            &prepared.signature,
        )?;
        let revision = if state["secret_exposure_possible"] == true {
            revision
        } else {
            let request = ExposureRequest {
                agreement,
                first_output: &proof.first_output,
                second_output: &proof.second_output,
                current_first: &proof.current_first,
                current_second: &proof.current_second,
                first_capabilities: first_backend.funding_capabilities(&proof.current_first)?,
                second_capabilities: second_backend.funding_capabilities(&proof.current_second)?,
                evidence: &proof.evidence,
                unsigned_redeem: &prepared.unsigned_tx,
                secret: &preimage,
            };
            recheck_regtest_reveal_outputs([first_backend, second_backend], &proof)?;
            mark_regtest_secret_exposure(journal, revision, request)?
        };
        let txid = queue_regtest_second_redeem(
            journal,
            revision,
            agreement,
            &proof.second_output,
            &prepared.unsigned_tx,
            &prepared.signature,
        )?;
        Ok(SecondRedeemPreparationStatus::Queued(txid))
    })();
    if matches!(
        result,
        Err(StageFundingError::Backend | StageFundingError::Binding(Error::Risk))
    ) {
        for leg in [WatchLeg::First, WatchLeg::Second] {
            mark_watch_fault(journal, agreement, leg).map_err(|error| match error {
                WatchError::Journal(error) => StageFundingError::Journal(error),
                _ => StageFundingError::State,
            })?;
        }
    }
    result
}

pub fn load_regtest_second_redeem_preparation(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<Option<PreparedSecondRedeem>, StageFundingError> {
    ensure_signed_transcript(journal, agreement)?;
    let trade = agreement.validated().trade_id();
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    crate::validate_second_redeem_preparation_record(trade, &state)?;
    let Some(record) = state.get("second_redeem_preparation") else {
        return Ok(None);
    };
    Ok(Some(PreparedSecondRedeem {
        unsigned_tx: deserialize(
            &hex::decode(
                record["unsigned_tx"]
                    .as_str()
                    .ok_or(StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?,
        signature: bitcoin::ecdsa::Signature::from_slice(
            &hex::decode(
                record["signature"]
                    .as_str()
                    .ok_or(StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?,
    }))
}

/// Offline staging under the caller's verified two-chain proof. No preimage,
/// witness, exposure permission or broadcast action is introduced here.
pub fn persist_regtest_second_redeem_preparation(
    journal: &mut Journal,
    expected_revision: u64,
    request: SecondRedeemDispatchRequest<'_>,
    unsigned: &Transaction,
    signature: &bitcoin::ecdsa::Signature,
) -> Result<u64, StageFundingError> {
    let terms = request.agreement.validated();
    ensure_signed_transcript(journal, request.agreement)?;
    let (revision, mut state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state["secret_exposure_possible"] == true
            && state.get("second_redeem_preparation").is_none()
    {
        return Err(StageFundingError::State);
    }
    let proof = request.evidence;
    evaluate_reveal(
        &proof.policy,
        &proof.first,
        &proof.second,
        proof.utc_lower,
        proof.utc_upper,
    )?;
    if proof.policy.latest_reveal > terms.latest_reveal_utc()
        || proof.policy.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| StageFundingError::State)?
        || owned_frozen_regtest_htlc_outpoint(journal, request.agreement)?
            != request.first_output.outpoint()
        || load_peer_second_funding_outpoint(journal, request.agreement)?
            != Some(request.second_output.outpoint())
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    for (name, leg, output, path, evidence, policy) in [
        (
            "first",
            terms.first(),
            request.first_output,
            request.current_first,
            &proof.first,
            &proof.policy.first,
        ),
        (
            "second",
            terms.second(),
            request.second_output,
            request.current_second,
            &proof.second,
            &proof.policy.second,
        ),
    ] {
        check_reveal_chain(terms.terms(), name, leg, output, path, evidence, policy)?;
    }
    ensure_watch_caught_up(
        journal,
        terms.trade_id(),
        request.current_first,
        request.current_second,
    )?;
    let record = json!({"version":"1", "agreement_id":terms.agreement_id(),
        "second_outpoint":request.second_output.outpoint().to_string(),
        "unsigned_tx":hex::encode(serialize(unsigned)), "signature":hex::encode(signature.to_vec())});
    if let Some(previous) = state.get("second_redeem_preparation") {
        return if previous == &record {
            Ok(revision)
        } else {
            Err(StageFundingError::State)
        };
    }
    state["second_redeem_preparation"] = record;
    Ok(journal.commit(terms.trade_id(), revision, &state, &[])?)
}

/// Rebuilds only the redeem committed by the durable exposure transition.
/// The signer has already signed the secret-free transaction intent.
pub fn resume_regtest_second_redeem(
    journal: &Journal,
    agreement: &SignedAgreement,
    second_output: &VerifiedRegtestHtlcOutput,
    unsigned: &Transaction,
    signature: &bitcoin::ecdsa::Signature,
) -> Result<(u64, Transaction), StageFundingError> {
    let terms = agreement.validated();
    let (revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let record = &state["exposure_record"];
    let secret = hex::decode(
        state["secret_hex"]
            .as_str()
            .ok_or(StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?;
    let evidence: RevealEvidence = serde_json::from_value(record["risk_evidence"].clone())
        .map_err(|_| StageFundingError::State)?;
    let outpoint = second_output.outpoint();
    let leg = terms.second();
    let payout = unsigned.output.first().ok_or(StageFundingError::State)?;
    let fee = leg
        .amount
        .checked_sub(payout.value.to_sat())
        .ok_or(StageFundingError::State)?;
    if state["secret_exposure_possible"] != true
        || state["recovery_only"] == true
        || record["agreement_id"] != terms.agreement_id()
        || record["redeem_txid"] != unsigned.compute_txid().to_string()
        || record["secret_hash"] != terms.terms()["secret_hash"]
        || secret.len() != 32
        || sha256::Hash::hash(&secret).to_string() != terms.terms()["secret_hash"]
        || evidence.second.funding_txid != outpoint.txid.to_byte_array()
        || evidence.second.funding_vout != outpoint.vout
        || unsigned.input.len() != 1
        || unsigned.input[0].previous_output != outpoint
        || !unsigned.input[0].witness.is_empty()
        || unsigned.output.len() != 1
        || payout.script_pubkey != leg.payout_script
        || fee == 0
        || fee > leg.fee_cap
        || payout.value.to_sat() < leg.min_net_amount
    {
        return Err(StageFundingError::State);
    }
    let mut signed = unsigned.clone();
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        secret,
        vec![1u8],
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    leg.htlc
        .verify_signed_spend(&signed, outpoint, second_output.output(), false)?;
    Ok((revision, signed))
}

/// Persists the exact secret-bearing second-leg redeem and its broadcast
/// action before any caller can publish the raw transaction.
pub fn queue_regtest_second_redeem(
    journal: &mut Journal,
    expected_revision: u64,
    agreement: &SignedAgreement,
    second_output: &VerifiedRegtestHtlcOutput,
    unsigned: &Transaction,
    signature: &bitcoin::ecdsa::Signature,
) -> Result<Txid, StageFundingError> {
    let (revision, signed) =
        resume_regtest_second_redeem(journal, agreement, second_output, unsigned, signature)?;
    let trade_id = agreement.validated().trade_id();
    let (_, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if revision != expected_revision || state.get("queued_second_redeem").is_some() {
        return Err(StageFundingError::State);
    }
    let txid = signed.compute_txid();
    let raw = hex::encode(serialize(&signed));
    state["queued_second_redeem"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "second_outpoint":second_output.outpoint().to_string(),
        "txid":txid.to_string(),
        "raw_hex":raw,
    });
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("second-redeem:{txid}"),
            payload: json!({"type":"BROADCAST_SECOND_REDEEM","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

/// Learns the committed preimage from the exact second-leg input, independently
/// of the reference spend template. This does not authenticate settlement.
/// The caller must obtain `spending` from a trusted local chain backend.
pub fn observe_regtest_redeem_secret(
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    second_output: &TxOut,
    spending: &SpendingObservation,
) -> Result<[u8; 32], Error> {
    let leg = agreement.validated().second();
    if spending.outpoint != second_outpoint
        || spending.transaction.tip.profile != leg.chain_profile
        || matches!(
            spending.transaction.location,
            TransactionLocation::Orphaned { .. }
        )
        || second_output.value.to_sat() != leg.amount
        || second_output.script_pubkey != leg.htlc.script_pubkey()
    {
        return Err(Error::Risk);
    }
    leg.htlc
        .public_preimage(&spending.transaction.transaction, second_outpoint)
}

/// Persists the participant's observed secret before it can be used to redeem
/// the first leg. The source spend and agreement remain immutable in journal.
pub fn record_regtest_observed_secret(
    journal: &mut Journal,
    expected_revision: u64,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    second_output: &TxOut,
    spending: &SpendingObservation,
) -> Result<(u64, [u8; 32]), StageFundingError> {
    let secret =
        observe_regtest_redeem_secret(agreement, second_outpoint, second_output, spending)?;
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["peer_ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["ready_event"]["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != second_outpoint.txid.to_string()
        || state.get("observed_secret").is_some()
    {
        return Err(StageFundingError::State);
    }
    state["observed_secret"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "second_outpoint":second_outpoint.to_string(),
        "spending_txid":spending.transaction.transaction.compute_txid().to_string(),
        "secret_hex":hex::encode(secret),
        "secret_hash":sha256::Hash::hash(&secret).to_string(),
        "observed_tip":spending.transaction.tip.tip_hash,
        "location":if matches!(spending.transaction.location, TransactionLocation::Mempool) {
            "mempool"
        } else {
            "confirmed"
        },
    });
    if let TransactionLocation::Confirmed {
        block,
        confirmations,
    } = spending.transaction.location
    {
        state["observed_secret_source_confirmation"] = json!({
            "agreement_id":agreement.validated().agreement_id(),
            "txid":spending.transaction.transaction.compute_txid().to_string(),
            "block_hash":block.to_string(),
            "tip_hash":spending.transaction.tip.tip_hash,
            "tip_height":spending.transaction.tip.height.to_string(),
            "confirmations":confirmations.to_string(),
        });
    }
    if state["refund_attempts"]
        .as_array()
        .is_some_and(|attempts| !attempts.is_empty())
        || state["funding_cancel"].is_object()
    {
        state["watch_reorg_pending"]["second"] = true.into();
    }
    let next = journal.commit(trade_id, expected_revision, &state, &[])?;
    Ok((next, secret))
}

pub struct ObservedSecretRecovery {
    pub revision: u64,
    pub secret: [u8; 32],
    pub source_txid: Txid,
    pub location: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretSourceStatus {
    Confirmed,
    InMempool,
    Orphaned,
    NotFound,
}

/// Recovers a previously authenticated secret even if its source transaction
/// has since left the mempool or been reorganized.
pub fn load_regtest_observed_secret(
    journal: &Journal,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
) -> Result<ObservedSecretRecovery, StageFundingError> {
    let terms = agreement.validated();
    let (revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let record = &state["observed_secret"];
    let secret: [u8; 32] = hex::decode(
        record["secret_hex"]
            .as_str()
            .ok_or(StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?
    .try_into()
    .map_err(|_| StageFundingError::State)?;
    if state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["ready_event"]["payload"]["trade_id"] != terms.trade_id()
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != second_outpoint.txid.to_string()
        || record["agreement_id"] != terms.agreement_id()
        || record["second_outpoint"] != second_outpoint.to_string()
        || record["secret_hash"] != terms.terms()["secret_hash"]
        || sha256::Hash::hash(&secret).to_string() != terms.terms()["secret_hash"]
    {
        return Err(StageFundingError::State);
    }
    Ok(ObservedSecretRecovery {
        revision,
        secret,
        source_txid: Txid::from_str(
            record["spending_txid"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?,
        location: record["location"]
            .as_str()
            .ok_or(StageFundingError::State)?
            .to_owned(),
    })
}

/// Rechecks the exact transaction that exposed the Participant's secret.
/// Losing it pauses second-chain risk actions, without retracting the secret
/// or stopping protective first-chain redemption.
pub fn reconcile_regtest_observed_secret_source<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<SecretSourceStatus, StageFundingError> {
    let recovered = load_regtest_observed_secret(journal, agreement, second_outpoint)?;
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let leg = agreement.validated().second();
    let hint = state["observed_secret_source_confirmation"]["block_hash"]
        .as_str()
        .map(|hash| BlockHash::from_str(hash).map_err(|_| StageFundingError::State))
        .transpose()?;
    let poll = match backend.into() {
        RegtestRecoverySource::Electrum(electrum)
            if electrum.bound_runtime_profile_id() == leg.chain_profile =>
        {
            electrum.observe_script_transaction(recovered.source_txid, &leg.htlc.script_pubkey())
        }
        _ => Err(LookupFailure::WrongChain),
    };
    let poll = match poll {
        Ok(poll) => poll,
        Err(_) => {
            mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(
                |fault| match fault {
                    WatchError::Journal(error) => StageFundingError::Journal(error),
                    _ => StageFundingError::State,
                },
            )?;
            return Err(StageFundingError::Backend);
        }
    };
    let (status, pause) = match poll.state {
        TransactionPollState::Confirmed { observation, .. } => {
            let TransactionLocation::Confirmed {
                block,
                confirmations,
            } = observation.location
            else {
                return Err(StageFundingError::State);
            };
            if leg
                .htlc
                .public_preimage(&observation.transaction, second_outpoint)?
                != recovered.secret
            {
                return Err(StageFundingError::State);
            }
            let pause = hint.is_some_and(|known| known != block)
                || (hint.is_none() && state["observed_secret"]["location"] == "confirmed");
            if hint.is_none() {
                state["observed_secret_source_confirmation"] = json!({
                    "agreement_id":agreement.validated().agreement_id(),
                    "txid":recovered.source_txid.to_string(),
                    "block_hash":block.to_string(),
                    "tip_hash":poll.path.tip_observation().tip_hash,
                    "tip_height":poll.path.tip_observation().height.to_string(),
                    "confirmations":confirmations.to_string(),
                });
            }
            (SecretSourceStatus::Confirmed, pause)
        }
        TransactionPollState::Mempool(observation) => {
            if leg
                .htlc
                .public_preimage(&observation.transaction, second_outpoint)?
                != recovered.secret
            {
                return Err(StageFundingError::State);
            }
            (
                SecretSourceStatus::InMempool,
                hint.is_some() || state["observed_secret"]["location"] == "confirmed",
            )
        }
        TransactionPollState::Orphaned(observation) => {
            if leg
                .htlc
                .public_preimage(&observation.transaction, second_outpoint)?
                != recovered.secret
            {
                return Err(StageFundingError::State);
            }
            (SecretSourceStatus::Orphaned, true)
        }
        TransactionPollState::NotFound => (SecretSourceStatus::NotFound, true),
    };
    if pause {
        state["watch_reorg_pending"]["second"] = true.into();
    }
    if pause || (status == SecretSourceStatus::Confirmed && hint.is_none()) {
        journal.commit(trade_id, revision, &state, &[])?;
    }
    Ok(status)
}

/// Keeps reconciling the exact source of a durably observed secret until the
/// caller stops. Backend outages pause second-chain risk before retrying.
pub fn run_regtest_observed_secret_source_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
    interval: Duration,
    mut on_poll: F,
) -> Result<SecretSourceStatus, StageFundingError>
where
    F: FnMut(&Result<SecretSourceStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result =
            reconcile_regtest_observed_secret_source(journal, agreement, second_outpoint, backend);
        let stop = on_poll(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Reads the agreed second-leg output and its public redemption through Electrum.
pub fn observe_regtest_redeem_secret_with_backend<'a>(
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<([u8; 32], Txid), StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let leg = agreement.validated().second();
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let observation = backend
        .observe_script_outpoint(second_outpoint, &leg.htlc.script_pubkey())
        .map_err(|_| StageFundingError::Backend)?;
    let funding = observation
        .funding
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    if !matches!(funding.location, TransactionLocation::Confirmed { .. }) {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let output = funding
        .transaction
        .output
        .get(second_outpoint.vout as usize)
        .ok_or(StageFundingError::Binding(Error::Contract))?;
    let spending = observation.spender.ok_or(StageFundingError::State)?;
    let secret = observe_regtest_redeem_secret(agreement, second_outpoint, output, &spending)?;
    Ok((secret, spending.transaction.transaction.compute_txid()))
}

pub fn observe_and_record_regtest_secret_with_backend<'a>(
    journal: &mut Journal,
    expected_revision: u64,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<(u64, [u8; 32], Txid), StageFundingError> {
    let poll = poll_regtest_secret_scan_with_backend(
        journal,
        expected_revision,
        agreement,
        second_outpoint,
        backend,
        128,
    )?;
    poll.secret
        .zip(poll.source_txid)
        .map(|(secret, txid)| (poll.revision, secret, txid))
        .ok_or(StageFundingError::State)
}

#[derive(Debug)]
pub struct SecretScanPoll {
    pub revision: u64,
    pub next_height: u64,
    pub tip_height: u64,
    pub caught_up: bool,
    pub reorg_detected: bool,
    pub secret: Option<[u8; 32]>,
    pub source_txid: Option<Txid>,
}

#[derive(Debug)]
pub struct SecretWatchProgress {
    pub revision: u64,
    pub next_height: u64,
    pub tip_height: u64,
    pub caught_up: bool,
    pub reorg_detected: bool,
    pub secret_recorded: bool,
    pub source_txid: Option<Txid>,
}

/// Repeatedly watches the participant's second-leg spend in mempool and
/// confirmed blocks. Callbacks receive progress but never the preimage.
/// A backend failure durably pauses new risk actions, while secret recovery
/// keeps retrying. The caller can stop between polls without losing the cursor.
pub fn run_regtest_secret_watch_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
    max_blocks: u64,
    interval: Duration,
    mut on_poll: F,
) -> Result<bool, StageFundingError>
where
    F: FnMut(&Result<SecretWatchProgress, StageFundingError>) -> bool,
{
    if interval.is_zero() || !(1..=128).contains(&max_blocks) {
        return Err(StageFundingError::State);
    }
    let trade_id = agreement.validated().trade_id();
    let backend = backend.into();
    loop {
        let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
        if state.get("observed_secret").is_some() {
            load_regtest_observed_secret(journal, agreement, second_outpoint)?;
            match reconcile_regtest_observed_secret_source(
                journal,
                agreement,
                second_outpoint,
                backend,
            ) {
                Ok(_) => return Ok(true),
                Err(error) => {
                    let retry = matches!(error, StageFundingError::Backend);
                    let result = Err(error);
                    let stop = on_poll(&result);
                    if let Err(error) = result {
                        if stop || !retry {
                            return Err(error);
                        }
                    }
                    std::thread::sleep(interval);
                    continue;
                }
            }
        }
        match poll_regtest_secret_scan_with_backend(
            journal,
            revision,
            agreement,
            second_outpoint,
            backend,
            max_blocks,
        ) {
            Ok(poll) => {
                let progress = SecretWatchProgress {
                    revision: poll.revision,
                    next_height: poll.next_height,
                    tip_height: poll.tip_height,
                    caught_up: poll.caught_up,
                    reorg_detected: poll.reorg_detected,
                    secret_recorded: poll.secret.is_some(),
                    source_txid: poll.source_txid,
                };
                let stop = on_poll(&Ok(progress));
                if poll.secret.is_some() {
                    load_regtest_observed_secret(journal, agreement, second_outpoint)?;
                    return Ok(true);
                }
                if stop {
                    return Ok(false);
                }
                if poll.caught_up {
                    std::thread::sleep(interval);
                }
            }
            Err(error) => {
                if matches!(
                    error,
                    StageFundingError::Backend | StageFundingError::Binding(Error::Risk)
                ) {
                    mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(|fault| {
                        match fault {
                            WatchError::Journal(journal) => StageFundingError::Journal(journal),
                            _ => StageFundingError::State,
                        }
                    })?;
                }
                let retry = matches!(error, StageFundingError::Backend);
                let result = Err(error);
                let stop = on_poll(&result);
                if let Err(error) = result {
                    if stop || !retry {
                        return Err(error);
                    }
                }
                std::thread::sleep(interval);
            }
        }
    }
}

#[derive(Debug)]
pub enum RecoverySecretStatus {
    NotReady,
    NotParticipant,
    AwaitingFunding,
    AwaitingConfirmation,
    NeedsAgreement,
    NeedsFundingReview,
    BackendUnavailable,
    Scanning(SecretWatchProgress),
    Source(SecretSourceStatus),
    RefundObserved(crate::RegtestHtlcStatus),
}

#[derive(Debug)]
pub struct RecoverySecretOutcome {
    pub trade_id: String,
    pub status: RecoverySecretStatus,
}

/// Reopens Participant second-leg secret observation for each durable trade.
/// This bounded pass never returns the preimage or dispatches a spend.
pub fn poll_durable_regtest_secret_sources<'a>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [impl Into<RegtestRecoverySource<'a>>; 2],
    max_blocks: u64,
) -> Result<Vec<RecoverySecretOutcome>, JournalError> {
    if !(1..=128).contains(&max_blocks) {
        return Err(JournalError::Conflict);
    }
    let backends = backends.map(Into::into);
    let mut outcomes = Vec::new();
    for trade_id in journal.recovery_trade_ids()? {
        let (_, state) = journal.load(&trade_id)?.ok_or(JournalError::Conflict)?;
        let status = if state["ready_sent"] != true {
            RecoverySecretStatus::NotReady
        } else if state["watch_installed"] != true {
            journal.pause_both_watch_legs(&trade_id)?;
            RecoverySecretStatus::NeedsAgreement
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
                match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => RecoverySecretStatus::NotParticipant,
                    Some("Participant") if state["funding_released"] != true => {
                        RecoverySecretStatus::AwaitingFunding
                    }
                    Some("Participant") => {
                        let outpoint = load_peer_first_funding_outpoint(journal, &agreement)
                            .and_then(|_| owned_frozen_regtest_htlc_outpoint(journal, &agreement));
                        match outpoint {
                            Err(StageFundingError::Journal(error)) => return Err(error),
                            Err(_) => {
                                journal.pause_both_watch_legs(&trade_id)?;
                                RecoverySecretStatus::NeedsFundingReview
                            }
                            Ok(second_outpoint) => {
                                let profile = &agreement.validated().second().chain_profile;
                                let backend = if profile == assets.base_chain_profile {
                                    Some(backends[0])
                                } else if profile == assets.quote_chain_profile {
                                    Some(backends[1])
                                } else {
                                    None
                                };
                                if let Some(backend) = backend {
                                    if state.get("observed_secret").is_some() {
                                        match reconcile_regtest_observed_secret_source(
                                            journal,
                                            &agreement,
                                            second_outpoint,
                                            backend,
                                        ) {
                                            Ok(source) => RecoverySecretStatus::Source(source),
                                            Err(StageFundingError::Journal(error)) => {
                                                return Err(error)
                                            }
                                            Err(StageFundingError::Backend) => {
                                                RecoverySecretStatus::BackendUnavailable
                                            }
                                            Err(_) => {
                                                journal.pause_second_watch_leg(&trade_id)?;
                                                RecoverySecretStatus::NeedsFundingReview
                                            }
                                        }
                                    } else {
                                        let confirmed =
                                            crate::observe_and_record_regtest_htlc_resolution(
                                                &agreement,
                                                false,
                                                second_outpoint,
                                                backend,
                                                journal,
                                            );
                                        match confirmed {
                                            Err(StageFundingError::Journal(error)) => {
                                                return Err(error)
                                            }
                                            Err(StageFundingError::Backend) => {
                                                RecoverySecretStatus::BackendUnavailable
                                            }
                                            Err(_) => {
                                                journal.pause_second_watch_leg(&trade_id)?;
                                                RecoverySecretStatus::NeedsFundingReview
                                            }
                                            Ok(observed) if observed.funding_confirmations == 0 => {
                                                RecoverySecretStatus::AwaitingConfirmation
                                            }
                                            Ok(observed)
                                                if matches!(
                                                    observed.status,
                                                    crate::RegtestHtlcStatus::MempoolSpend {
                                                        refund: true,
                                                        ..
                                                    } | crate::RegtestHtlcStatus::ConfirmedSpend {
                                                        refund: true,
                                                        ..
                                                    }
                                                ) =>
                                            {
                                                RecoverySecretStatus::RefundObserved(
                                                    observed.status,
                                                )
                                            }
                                            Ok(observed) => {
                                                let (revision, _) = journal
                                                    .load(&trade_id)?
                                                    .ok_or(JournalError::Conflict)?;
                                                let poll = poll_indexed_regtest_secret(
                                                    journal,
                                                    revision,
                                                    &agreement,
                                                    second_outpoint,
                                                    backend.backend(),
                                                    &observed,
                                                );
                                                match poll {
                                                    Ok(poll) => RecoverySecretStatus::Scanning(
                                                        SecretWatchProgress {
                                                            revision: poll.revision,
                                                            next_height: poll.next_height,
                                                            tip_height: poll.tip_height,
                                                            caught_up: poll.caught_up,
                                                            reorg_detected: poll.reorg_detected,
                                                            secret_recorded: poll.secret.is_some(),
                                                            source_txid: poll.source_txid,
                                                        },
                                                    ),
                                                    Err(StageFundingError::Journal(error)) => {
                                                        return Err(error)
                                                    }
                                                    Err(StageFundingError::Backend) => {
                                                        mark_watch_fault(
                                                            journal,
                                                            &agreement,
                                                            WatchLeg::Second,
                                                        )
                                                        .map_err(|error| match error {
                                                            WatchError::Journal(error) => error,
                                                            _ => JournalError::Conflict,
                                                        })?;
                                                        RecoverySecretStatus::BackendUnavailable
                                                    }
                                                    Err(_) => {
                                                        journal
                                                            .pause_second_watch_leg(&trade_id)?;
                                                        RecoverySecretStatus::NeedsFundingReview
                                                    }
                                                }
                                            }
                                        }
                                    }
                                } else {
                                    journal.pause_both_watch_legs(&trade_id)?;
                                    RecoverySecretStatus::NeedsAgreement
                                }
                            }
                        }
                    }
                    _ => {
                        journal.pause_both_watch_legs(&trade_id)?;
                        RecoverySecretStatus::NeedsAgreement
                    }
                }
            } else {
                RecoverySecretStatus::NeedsAgreement
            }
        };
        outcomes.push(RecoverySecretOutcome { trade_id, status });
    }
    Ok(outcomes)
}

fn poll_indexed_regtest_secret(
    journal: &mut Journal,
    revision: u64,
    agreement: &SignedAgreement,
    outpoint: OutPoint,
    backend: &ElectrumBackend,
    observed: &crate::RegtestHtlcObservation,
) -> Result<SecretScanPoll, StageFundingError> {
    let mut poll = SecretScanPoll {
        revision,
        next_height: observed.tip.height + 1,
        tip_height: observed.tip.height,
        caught_up: true,
        reorg_detected: false,
        secret: None,
        source_txid: None,
    };
    let (expected, confirmed) = match observed.status {
        crate::RegtestHtlcStatus::MempoolSpend {
            txid,
            refund: false,
        } => (txid, None),
        crate::RegtestHtlcStatus::ConfirmedSpend {
            txid,
            block_hash,
            confirmations,
            refund: false,
        } => (txid, Some((block_hash, confirmations))),
        _ => return Ok(poll),
    };
    let leg = agreement.validated().second();
    let current = backend
        .observe_script_outpoint_at(
            outpoint,
            &leg.htlc.script_pubkey(),
            Some(
                observed
                    .tip
                    .tip_hash
                    .parse()
                    .map_err(|_| StageFundingError::State)?,
            ),
        )
        .map_err(|_| StageFundingError::Backend)?;
    let funding = current.funding.ok_or(StageFundingError::Backend)?;
    let spend = current.spender.ok_or(StageFundingError::Backend)?;
    let position = match spend.transaction.location {
        TransactionLocation::Confirmed {
            block,
            confirmations,
        } => Some((block, confirmations)),
        TransactionLocation::Mempool => None,
        TransactionLocation::Orphaned { .. } => return Err(StageFundingError::Backend),
    };
    if !crate::watch::same_tip(&observed.tip, current.path.tip_observation())
        || !matches!(funding.location,TransactionLocation::Confirmed {block,confirmations}
            if Some(block)==observed.funding_block && confirmations==observed.funding_confirmations)
        || spend.transaction.transaction.compute_txid() != expected
        || position != confirmed
    {
        return Err(StageFundingError::Backend);
    }
    let output = funding
        .transaction
        .output
        .get(outpoint.vout as usize)
        .ok_or(StageFundingError::State)?;
    if leg
        .htlc
        .spend_branch(&spend.transaction.transaction, outpoint, output)?
    {
        return Err(StageFundingError::State);
    }
    let (new_revision, secret) =
        record_regtest_observed_secret(journal, revision, agreement, outpoint, output, &spend)?;
    poll.revision = new_revision;
    poll.secret = Some(secret);
    poll.source_txid = Some(expected);
    Ok(poll)
}

/// Reconciles the indexed second-leg spend and durably records a revealed secret.
pub fn poll_regtest_secret_scan_with_backend<'a>(
    journal: &mut Journal,
    expected_revision: u64,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    backend: impl Into<RegtestRecoverySource<'a>>,
    max_blocks: u64,
) -> Result<SecretScanPoll, StageFundingError> {
    if !(1..=128).contains(&max_blocks) {
        return Err(StageFundingError::State);
    }
    let trade_id = agreement.validated().trade_id();
    let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["peer_ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["ready_event"]["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != second_outpoint.txid.to_string()
        || state.get("observed_secret").is_some()
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let observed = crate::observe_and_record_regtest_htlc_resolution(
        agreement,
        false,
        second_outpoint,
        backend,
        journal,
    )?;
    let Some(funding_block) = observed.funding_block else {
        return Err(StageFundingError::Binding(Error::Risk));
    };
    let (mut revision, updated) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let mut reorg_detected = state["watch_reorg_pending"]["second"] != true
        && updated["watch_reorg_pending"]["second"] == true;
    if let Some(cursor) = state.get("secret_scan_cursor") {
        let height =
            purity_wire::uint(&cursor["tip_height"]).map_err(|_| StageFundingError::State)?;
        let hash = cursor["tip_hash"]
            .as_str()
            .ok_or(StageFundingError::State)?;
        let profile = &agreement.validated().second().chain_profile;
        let path = backend
            .observe_regtest_headers_at(profile, &[height])
            .map_err(|_| StageFundingError::Backend)?;
        if !crate::watch::same_tip(path.tip_observation(), &observed.tip) {
            return Err(StageFundingError::Backend);
        }
        if path
            .block_hash_at(height)
            .is_none_or(|current| current.to_string() != hash)
            || cursor["funding_block_hash"] != funding_block.to_string()
        {
            mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(
                |fault| match fault {
                    WatchError::Journal(journal) => StageFundingError::Journal(journal),
                    _ => StageFundingError::State,
                },
            )?;
            revision = journal.load(trade_id)?.ok_or(StageFundingError::State)?.0;
            reorg_detected = true;
        }
    }
    let mut poll = poll_indexed_regtest_secret(
        journal,
        revision,
        agreement,
        second_outpoint,
        backend,
        &observed,
    )?;
    poll.reorg_detected = reorg_detected;
    Ok(poll)
}

pub(crate) fn check_signed_chain_risk(
    terms: &Value,
    profile: &str,
    policy: &ChainRisk,
) -> Result<(), StageFundingError> {
    purity_swap::check_signed_reveal_chain_risk(terms, profile, policy)
        .map_err(StageFundingError::Binding)
}

fn check_reveal_chain(
    terms: &Value,
    leg_name: &str,
    leg: &purity_swap::ValidatedLeg,
    output: &VerifiedRegtestHtlcOutput,
    path: &RegtestHeaderPath,
    evidence: &ChainEvidence,
    policy: &ChainRisk,
) -> Result<(), StageFundingError> {
    let profile = leg.chain_profile.as_str();
    check_signed_chain_risk(terms, profile, policy)?;
    let locktime = purity_wire::uint(&terms[leg_name]["refund_locktime"])
        .map_err(|_| StageFundingError::Binding(Error::Risk))?;
    let inclusion = output.inclusion();
    let tip = path.tip_observation();
    let work = path
        .accumulated_work_from(inclusion.height)
        .ok_or(StageFundingError::Binding(Error::Risk))?
        .to_be_bytes();
    let actual_work = u64::from_be_bytes(
        work[24..]
            .try_into()
            .map_err(|_| StageFundingError::Binding(Error::Risk))?,
    );
    let profile_bytes: [u8; 32] = hex::decode(profile)
        .map_err(|_| StageFundingError::Binding(Error::Risk))?
        .try_into()
        .map_err(|_| StageFundingError::Binding(Error::Risk))?;
    let tip_bytes: [u8; 32] = hex::decode(&tip.tip_hash)
        .map_err(|_| StageFundingError::Binding(Error::Risk))?
        .try_into()
        .map_err(|_| StageFundingError::Binding(Error::Risk))?;
    if work[..24].iter().any(|byte| *byte != 0)
        || evidence.profile != profile_bytes
        || evidence.tip != tip_bytes
        || evidence.funding_txid != output.outpoint().txid.to_byte_array()
        || evidence.funding_vout != output.outpoint().vout
        || evidence.observed_utc != output.checked_at_utc()
        || evidence.mtp != tip.mtp
        || evidence.refund_locktime != locktime
        || u64::from(evidence.confirmations) != inclusion.confirmations
        || evidence.chainwork_delta != u128::from(actual_work)
        || !evidence.unspent
        || output.output().script_pubkey != leg.htlc.script_pubkey()
        || output.output().value.to_sat() != leg.amount
        || !output.is_fresh(evidence.observed_utc)
        || inclusion.profile != profile
        || inclusion.tip_hash.to_string() != tip.tip_hash
        || inclusion.tip_height != tip.height
        || inclusion.tip_chainwork != tip.chainwork
        || path.block_hash_at(inclusion.height) != Some(inclusion.block_hash)
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    Ok(())
}

/// Signs a confirmed regtest HTLC spend from signed terms and the exact observed
/// output. It never receives the preimage or authorizes redeem publication.
pub fn sign_observed_regtest_htlc_spend(
    request: ObservedSpendRequest<'_>,
    key: &[u8; 32],
) -> Result<bitcoin::ecdsa::Signature, Error> {
    sign_observed_regtest_htlc_spend_with(request, |intent, unsigned, _context| {
        sign_htlc_spend(intent, unsigned, key)
    })
}

/// Binds an external signer to the already verified agreement and on-chain
/// output. The callback receives the signed agreement and read-only chain
/// evidence, but no preimage; its signature is checked after return.
pub fn sign_observed_regtest_htlc_spend_with<F>(
    request: ObservedSpendRequest<'_>,
    signer: F,
) -> Result<bitcoin::ecdsa::Signature, Error>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let terms = request.agreement.validated();
    if request.ready.agreement_id() != terms.agreement_id()
        || request.ready.trade_id() != terms.trade_id()
    {
        return Err(Error::Contract);
    }
    let leg = if request.first_leg {
        terms.first()
    } else {
        terms.second()
    };
    let initiator = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["maker_pubkey"].as_str()
    } else {
        terms.terms()["taker_pubkey"].as_str()
    }
    .ok_or(Error::Contract)?;
    let participant = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["taker_pubkey"].as_str()
    } else {
        terms.terms()["maker_pubkey"].as_str()
    }
    .ok_or(Error::Contract)?;
    let expected_identity = if request.first_leg == request.refund {
        initiator
    } else {
        participant
    };
    let inclusion = request.output.inclusion();
    let tip = request.current_path.tip_observation();
    if request.local_identity != expected_identity
        || request.local_fee_cap == 0
        || !request.output.is_fresh(request.now_utc)
        || !tip.is_fresh(request.now_utc, 30)
        || inclusion.profile != leg.chain_profile
        || inclusion.tip_hash.to_string() != tip.tip_hash
        || inclusion.tip_height != tip.height
        || inclusion.tip_chainwork != tip.chainwork
        || request.current_path.block_hash_at(inclusion.height) != Some(inclusion.block_hash)
        || request.output.output().script_pubkey != leg.htlc.script_pubkey()
        || request.output.output().value.to_sat() != leg.amount
        || request.refund && !leg.htlc.refund_available(tip.mtp)
    {
        return Err(Error::Risk);
    }
    sign_htlc_spend_with(
        &SpendIntent {
            contract: &leg.htlc,
            prevout: request.output.outpoint(),
            amount: leg.amount,
            destination: if request.refund {
                leg.refund_script.clone()
            } else {
                leg.payout_script.clone()
            },
            fee_cap: leg.fee_cap.min(request.local_fee_cap),
            min_net_amount: leg.min_net_amount,
            refund: request.refund,
        },
        &SignRequest {
            unsigned_tx: request.unsigned_tx.clone(),
        },
        |intent, unsigned| signer(intent, unsigned, request),
    )
}

/// Regtest recovery path: assemble the stored preimage only after signing,
/// then commit the exact redeem and broadcast action in one journal revision.
pub fn queue_observed_regtest_first_redeem(
    journal: &mut Journal,
    expected_revision: u64,
    second_outpoint: OutPoint,
    request: ObservedSpendRequest<'_>,
    key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    queue_observed_regtest_first_redeem_with(
        journal,
        expected_revision,
        second_outpoint,
        request,
        |intent, unsigned, _context| sign_htlc_spend(intent, unsigned, key),
    )
}

pub fn queue_observed_regtest_first_redeem_with_backend(
    journal: &mut Journal,
    expected_revision: u64,
    second_outpoint: OutPoint,
    request: ObservedSpendRequest<'_>,
    first_backend: &ElectrumBackend,
    key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    if !request.first_leg || request.refund {
        return Err(StageFundingError::State);
    }
    let profile = &request.agreement.validated().first().chain_profile;
    let tip = request.current_path.tip_observation();
    if first_backend.bound_runtime_profile_id() != profile
        || tip.profile != *profile
        || tip.source != purity_chain_backends::ObservationSource::Electrum
    {
        return Err(StageFundingError::Backend);
    }
    RegtestRecoverySource::Electrum(first_backend).recheck_funding_output(
        request.output,
        request.current_path,
        redeem_confirmation_floor(request.agreement, profile)?,
        30,
    )?;
    queue_observed_regtest_first_redeem(journal, expected_revision, second_outpoint, request, key)
}

pub fn queue_observed_regtest_first_redeem_with<F>(
    journal: &mut Journal,
    expected_revision: u64,
    second_outpoint: OutPoint,
    request: ObservedSpendRequest<'_>,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !request.first_leg || request.refund {
        return Err(StageFundingError::State);
    }
    let recovered = load_regtest_observed_secret(journal, request.agreement, second_outpoint)?;
    if recovered.revision != expected_revision {
        return Err(StageFundingError::State);
    }
    let trade_id = request.agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["recovery_only"] == true
        || state.get("queued_first_redeem").is_some()
    {
        return Err(StageFundingError::State);
    }
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    let leg = request.agreement.validated().first();
    let mut signed = request.unsigned_tx.clone();
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        recovered.secret.to_vec(),
        vec![1],
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    leg.htlc.verify_signed_spend(
        &signed,
        request.output.outpoint(),
        request.output.output(),
        false,
    )?;
    let txid = signed.compute_txid();
    let raw = hex::encode(serialize(&signed));
    state["queued_first_redeem"] = json!({
        "agreement_id":request.agreement.validated().agreement_id(),
        "first_outpoint":request.output.outpoint().to_string(),
        "source_txid":recovered.source_txid.to_string(),
        "txid":txid.to_string(),
        "raw_hex":raw,
    });
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("redeem:{txid}"),
            payload: json!({"type":"BROADCAST_REDEEM","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

#[derive(Debug, Clone, Copy)]
pub struct LocalRedeemReplacementPolicy {
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

#[cfg(test)]
mod first_redeem_dispatch_authorization_tests {
    use super::*;

    #[test]
    fn possible_exposure_is_not_proof_of_an_observed_public_second_redeem() {
        let mut state = json!({
            "secret_exposure_possible":true,
            "exposure_record":{"agreement_id":"agreement","redeem_txid":"queued"},
            "queued_second_redeem":{"agreement_id":"agreement","txid":"queued"}
        });
        assert!(!second_redeem_has_public_evidence(&state));
        state["second_redeem_publication"] = json!({"agreement_id":"other","txid":"queued"});
        assert!(!second_redeem_has_public_evidence(&state));
        state["second_redeem_publication"] = json!({"agreement_id":"agreement","txid":"other"});
        assert!(!second_redeem_has_public_evidence(&state));
        state["second_redeem_publication"] = json!({"agreement_id":"agreement","txid":"queued"});
        assert!(second_redeem_has_public_evidence(&state));
        state["secret_exposure_possible"] = false.into();
        assert!(!second_redeem_has_public_evidence(&state));
        state["secret_exposure_possible"] = true.into();
        state
            .as_object_mut()
            .unwrap()
            .remove("second_redeem_publication");
        for field in ["second_redeem_confirmation", "second_redeem_orphaned"] {
            state[field] = json!({"agreement_id":"agreement","txid":"queued"});
            assert!(second_redeem_has_public_evidence(&state));
            state.as_object_mut().unwrap().remove(field);
        }
    }
}

/// Appends a higher-fee candidate without changing or forgetting the original
/// secret-bearing transaction. Publication still requires lineage reconciliation.
pub fn queue_observed_regtest_first_redeem_replacement(
    journal: &mut Journal,
    expected_revision: u64,
    second_outpoint: OutPoint,
    request: ObservedSpendRequest<'_>,
    policy: LocalRedeemReplacementPolicy,
    key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    queue_observed_regtest_first_redeem_replacement_with(
        journal,
        expected_revision,
        second_outpoint,
        request,
        policy,
        |intent, unsigned, _| sign_htlc_spend(intent, unsigned, key),
    )
}

pub fn queue_observed_regtest_first_redeem_replacement_with<F>(
    journal: &mut Journal,
    expected_revision: u64,
    second_outpoint: OutPoint,
    request: ObservedSpendRequest<'_>,
    policy: LocalRedeemReplacementPolicy,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !request.first_leg || request.refund || policy.min_fee_increment_sat == 0 {
        return Err(StageFundingError::State);
    }
    let recovered = load_regtest_observed_secret(journal, request.agreement, second_outpoint)?;
    let terms = request.agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let initial = state
        .get("queued_first_redeem")
        .ok_or(StageFundingError::State)?;
    let latest = state["first_redeem_replacements"]
        .as_array()
        .and_then(|records| records.last())
        .unwrap_or(initial);
    let previous_txid = latest["txid"]
        .as_str()
        .ok_or(StageFundingError::State)?
        .to_owned();
    let previous_raw = hex::decode(latest["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let previous: Transaction = deserialize(&previous_raw).map_err(|_| StageFundingError::State)?;
    let leg = terms.first();
    let previous_fee = leg
        .amount
        .checked_sub(
            previous
                .output
                .first()
                .ok_or(StageFundingError::State)?
                .value
                .to_sat(),
        )
        .ok_or(StageFundingError::State)?;
    let fee = leg
        .amount
        .checked_sub(
            request
                .unsigned_tx
                .output
                .first()
                .ok_or(StageFundingError::State)?
                .value
                .to_sat(),
        )
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || recovered.revision != revision
        || state["recovery_only"] == true
        || state.get("first_redeem_confirmation").is_some()
        || state.get("first_redeem_confirmed_blocks").is_some()
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || initial["agreement_id"] != terms.agreement_id()
        || initial["source_txid"] != recovered.source_txid.to_string()
        || initial["first_outpoint"] != request.output.outpoint().to_string()
        || request.unsigned_tx.output.len() != 1
        || previous.output.len() != 1
        || request.unsigned_tx.output[0].script_pubkey != previous.output[0].script_pubkey
        || fee > policy.max_fee_sat
        || fee
            .checked_sub(previous_fee)
            .is_none_or(|increment| increment < policy.min_fee_increment_sat)
    {
        return Err(StageFundingError::State);
    }
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    let mut signed = request.unsigned_tx.clone();
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        recovered.secret.to_vec(),
        vec![1],
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    leg.htlc.verify_signed_spend(
        &signed,
        request.output.outpoint(),
        request.output.output(),
        false,
    )?;
    let txid = signed.compute_txid();
    let raw = hex::encode(serialize(&signed));
    if state.get("first_redeem_replacements").is_none() {
        state["first_redeem_replacements"] = json!([]);
    }
    state["first_redeem_replacements"]
        .as_array_mut()
        .ok_or(StageFundingError::State)?
        .push(json!({
            "agreement_id":terms.agreement_id(),
            "first_outpoint":request.output.outpoint().to_string(),
            "source_txid":recovered.source_txid.to_string(),
            "txid":txid.to_string(),
            "raw_hex":raw,
            "previous_txid":previous_txid,
        }));
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("redeem:{txid}"),
            payload: json!({"type":"BROADCAST_REDEEM","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

fn queue_observed_regtest_second_redeem_replacement_with<F>(
    journal: &mut Journal,
    expected_revision: u64,
    request: ObservedSpendRequest<'_>,
    policy: LocalRedeemReplacementPolicy,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if request.first_leg || request.refund || policy.min_fee_increment_sat == 0 {
        return Err(StageFundingError::State);
    }
    let terms = request.agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let initial = state
        .get("queued_second_redeem")
        .ok_or(StageFundingError::State)?;
    let latest = state["second_redeem_replacements"]
        .as_array()
        .and_then(|records| records.last())
        .unwrap_or(initial);
    let previous_txid = latest["txid"]
        .as_str()
        .ok_or(StageFundingError::State)?
        .to_owned();
    let previous_raw = hex::decode(latest["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let previous: Transaction = deserialize(&previous_raw).map_err(|_| StageFundingError::State)?;
    let leg = terms.second();
    let previous_fee = leg
        .amount
        .checked_sub(
            previous
                .output
                .first()
                .ok_or(StageFundingError::State)?
                .value
                .to_sat(),
        )
        .ok_or(StageFundingError::State)?;
    let fee = leg
        .amount
        .checked_sub(
            request
                .unsigned_tx
                .output
                .first()
                .ok_or(StageFundingError::State)?
                .value
                .to_sat(),
        )
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["recovery_only"] == true
        || state.get("second_redeem_confirmation").is_some()
        || state.get("second_redeem_confirmed_blocks").is_some()
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || initial["agreement_id"] != terms.agreement_id()
        || !second_redeem_has_public_evidence(&state)
        || initial["second_outpoint"] != request.output.outpoint().to_string()
        || request.unsigned_tx.output.len() != 1
        || previous.output.len() != 1
        || request.unsigned_tx.output[0].script_pubkey != previous.output[0].script_pubkey
        || fee > policy.max_fee_sat
        || fee
            .checked_sub(previous_fee)
            .is_none_or(|increment| increment < policy.min_fee_increment_sat)
    {
        return Err(StageFundingError::State);
    }
    let secret = zeroize::Zeroizing::new(
        hex::decode(
            state["secret_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?,
    );
    if secret.len() != 32 || sha256::Hash::hash(&secret).to_string() != terms.terms()["secret_hash"]
    {
        return Err(StageFundingError::State);
    }
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    let mut signed = request.unsigned_tx.clone();
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        secret.to_vec(),
        vec![1],
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    leg.htlc.verify_signed_spend(
        &signed,
        request.output.outpoint(),
        request.output.output(),
        false,
    )?;
    let txid = signed.compute_txid();
    let raw = hex::encode(serialize(&signed));
    if state.get("second_redeem_replacements").is_none() {
        state["second_redeem_replacements"] = json!([]);
    }
    state["second_redeem_replacements"]
        .as_array_mut()
        .ok_or(StageFundingError::State)?
        .push(json!({
            "agreement_id":terms.agreement_id(),
            "second_outpoint":request.output.outpoint().to_string(),
            "txid":txid.to_string(),
            "raw_hex":raw,
            "previous_txid":previous_txid,
        }));
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("second-redeem:{txid}"),
            payload: json!({"type":"BROADCAST_SECOND_REDEEM","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

/// Queue a locally owned HTLC refund only after the chain MTP makes it valid.
/// Each fee revision keeps its own immutable raw transaction and action.
pub fn queue_observed_regtest_refund(
    journal: &mut Journal,
    expected_revision: u64,
    request: ObservedSpendRequest<'_>,
    key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    queue_observed_regtest_refund_with(
        journal,
        expected_revision,
        request,
        |intent, unsigned, _| sign_htlc_spend(intent, unsigned, key),
    )
}

pub fn queue_observed_regtest_refund_with_backend(
    journal: &mut Journal,
    expected_revision: u64,
    request: ObservedSpendRequest<'_>,
    backend: &ElectrumBackend,
    key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    let terms = request.agreement.validated();
    let leg = if request.first_leg {
        terms.first()
    } else {
        terms.second()
    };
    let tip = request.current_path.tip_observation();
    if backend.bound_runtime_profile_id() != leg.chain_profile
        || tip.profile != leg.chain_profile
        || tip.source != purity_chain_backends::ObservationSource::Electrum
    {
        return Err(StageFundingError::Backend);
    }
    let (revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision || !request.refund {
        return Err(StageFundingError::State);
    }
    let previous = state["refund_attempts"]
        .as_array()
        .and_then(|attempts| attempts.last());
    let outpoint = request.output.outpoint();
    let tip_hash = request
        .current_path
        .block_hash_at(tip.height)
        .ok_or(StageFundingError::Backend)?;
    let observation = backend
        .observe_script_outpoint_at(
            outpoint,
            &request.output.output().script_pubkey,
            Some(tip_hash),
        )
        .map_err(|_| StageFundingError::Backend)?;
    let funding = observation.funding.ok_or(StageFundingError::Backend)?;
    let inclusion = request.output.inclusion();
    if !tip.same_chain_state(observation.path.tip_observation())
        || funding.transaction.compute_wtxid() != request.output.funding_wtxid()
        || funding.transaction.output.get(outpoint.vout as usize) != Some(request.output.output())
        || !matches!(funding.location, TransactionLocation::Confirmed { block, confirmations }
            if block == inclusion.block_hash && confirmations == inclusion.confirmations)
    {
        return Err(StageFundingError::Backend);
    }
    match observation.spender {
        None if observation.available => {}
        Some(spend) if matches!(spend.transaction.location, TransactionLocation::Mempool) => {
            let previous = previous.ok_or(StageFundingError::State)?;
            let previous_raw = hex::decode(
                previous["raw_hex"]
                    .as_str()
                    .ok_or(StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?;
            if previous["outpoint"] != outpoint.to_string()
                || previous["txid"] != spend.transaction.transaction.compute_txid().to_string()
                || previous_raw != serialize(&spend.transaction.transaction)
            {
                return Err(StageFundingError::State);
            }
        }
        _ => return Err(StageFundingError::Backend),
    }
    queue_observed_regtest_refund(journal, expected_revision, request, key)
}

pub fn queue_observed_regtest_refund_with<F>(
    journal: &mut Journal,
    expected_revision: u64,
    request: ObservedSpendRequest<'_>,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !request.refund {
        return Err(StageFundingError::State);
    }
    let terms = request.agreement.validated();
    let trade_id = terms.trade_id();
    let leg_name = if request.first_leg { "first" } else { "second" };
    let leg = if request.first_leg {
        terms.first()
    } else {
        terms.second()
    };
    let expected_role = if request.first_leg {
        "Initiator"
    } else {
        "Participant"
    };
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let frozen_raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?;
    let frozen: Transaction = deserialize(&frozen_raw).map_err(|_| StageFundingError::State)?;
    let outpoint = request.output.outpoint();
    if revision != expected_revision
        || state["recovery_only"] == true
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["ready_event"]["payload"]["sender_role"] != expected_role
        || state["funding_released"] != true
        || state["frozen_funding"]["txid"] != outpoint.txid.to_string()
        || frozen.output.get(outpoint.vout as usize) != Some(request.output.output())
        || state["watch_plan"][leg_name]["script_pubkey"]
            != hex::encode(leg.htlc.script_pubkey().as_bytes())
    {
        return Err(StageFundingError::State);
    }
    if expected_role == "Participant" && state.get("observed_secret").is_some() {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let fee = leg
        .amount
        .checked_sub(
            request
                .unsigned_tx
                .output
                .first()
                .ok_or(StageFundingError::State)?
                .value
                .to_sat(),
        )
        .ok_or(StageFundingError::State)?;
    let previous = match state.get("refund_attempts") {
        Some(value) => value
            .as_array()
            .ok_or(StageFundingError::State)?
            .last()
            .cloned(),
        None => None,
    };
    if fee == 0
        || previous.as_ref().is_some_and(|old| {
            purity_wire::uint(&old["fee_sat"])
                .ok()
                .is_none_or(|old_fee| fee <= old_fee)
                || old["outpoint"] != outpoint.to_string()
                || old["leg"] != leg_name
        })
    {
        return Err(StageFundingError::State);
    }
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    let mut signed = request.unsigned_tx.clone();
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        Vec::new(),
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    leg.htlc
        .verify_signed_spend(&signed, outpoint, request.output.output(), true)?;
    let txid = signed.compute_txid();
    let raw = hex::encode(serialize(&signed));
    let record = json!({
        "agreement_id":terms.agreement_id(),
        "leg":leg_name,
        "outpoint":outpoint.to_string(),
        "txid":txid.to_string(),
        "raw_hex":raw,
        "fee_sat":fee.to_string(),
        "previous_txid":previous.as_ref().map(|old| old["txid"].clone()),
    });
    if state.get("refund_attempts").is_none() {
        state["refund_attempts"] = json!([]);
    }
    state["refund_attempts"]
        .as_array_mut()
        .ok_or(StageFundingError::State)?
        .push(record);
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("refund:{txid}"),
            payload: json!({"type":"BROADCAST_REFUND","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefundDispatchStatus {
    NoPending,
    RevalidationRequired,
    BroadcastAccepted,
    InMempool,
    Confirmed,
    OlderCandidateInMempool,
    ReplacementPolicyBlocked,
    ReplacementBroadcastAccepted,
    ReplacementBroadcastUnknown,
    ConflictingMempoolSpend,
    CrossChainRedeemRequiresReview,
    Immature,
    AwaitingApproval,
    Rejected,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct LocalRefundReplacementPolicy {
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalRefundFeeQuotePolicy {
    pub target_blocks: u32,
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
    pub min_net_amount_sat: u64,
    pub max_quote_age_seconds: u64,
}

impl LocalRefundFeeQuotePolicy {
    pub fn is_valid_for_preparation(&self) -> bool {
        (1..=1008).contains(&self.target_blocks)
            && self.max_fee_sat > 0
            && self.max_fee_sat <= 2_100_000_000_000_000
            && self.min_fee_increment_sat <= self.max_fee_sat
            && self.min_net_amount_sat > 0
            && self.min_net_amount_sat <= 2_100_000_000_000_000
            && (1..=30).contains(&self.max_quote_age_seconds)
    }
}

pub struct RefundFeeQuoteRequest<'a> {
    pub observation: &'a FeeObservation,
    pub current_tip: &'a TipObservation,
    pub htlc: &'a Htlc,
    pub outpoint: OutPoint,
    pub amount_sat: u64,
    pub destination: &'a ScriptBuf,
    pub previous_fee_sat: Option<u64>,
    pub policy: LocalRefundFeeQuotePolicy,
    pub now_utc: u64,
}

/// Converts a same-tip fee estimate into a local, capped refund fee.
/// A missing estimate is never replaced with an implicit fixed fee.
pub fn quote_regtest_refund_fee(
    request: RefundFeeQuoteRequest<'_>,
) -> Result<u64, StageFundingError> {
    let policy = request.policy;
    let observation = request.observation;
    let tip = request.current_tip;
    let estimate = observation
        .estimate
        .as_ref()
        .ok_or(StageFundingError::Backend)?;
    if !(1..=1008).contains(&policy.target_blocks)
        || policy.max_fee_sat == 0
        || policy.max_quote_age_seconds == 0
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    if estimate.requested_blocks != policy.target_blocks
        || estimate.blocks == 0
        || estimate.blocks > policy.target_blocks
        || estimate.sat_per_kvb == 0
        || !tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !observation
            .tip
            .is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !observation.tip.same_chain_state(tip)
    {
        return Err(StageFundingError::Backend);
    }
    let mut max_spend = request.htlc.spend(
        request.outpoint,
        request.amount_sat,
        request.destination.clone(),
        1,
        true,
    )?;
    max_spend.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        Vec::new(),
        request.htlc.script().as_bytes().to_vec(),
    ]);
    let vsize = u128::try_from(max_spend.vsize()).map_err(|_| StageFundingError::State)?;
    let estimated = u128::from(estimate.sat_per_kvb)
        .checked_mul(vsize)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::Binding(Error::Risk))?
        / 1_000;
    let estimated =
        u64::try_from(estimated).map_err(|_| StageFundingError::Binding(Error::Risk))?;
    let minimum = match request.previous_fee_sat {
        Some(previous) => previous
            .checked_add(policy.min_fee_increment_sat.max(1))
            .ok_or(StageFundingError::Binding(Error::Risk))?,
        None => 1,
    };
    let fee = estimated.max(minimum);
    if fee > policy.max_fee_sat
        || request
            .amount_sat
            .checked_sub(fee)
            .is_none_or(|net| net < policy.min_net_amount_sat.max(546))
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    request.htlc.spend(
        request.outpoint,
        request.amount_sat,
        request.destination.clone(),
        fee,
        true,
    )?;
    Ok(fee)
}

#[cfg(test)]
mod refund_dispatch_tests {
    #[test]
    fn partial_refund_lineage_persistence_is_idempotent_and_writer_fenced() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("journal.sqlite");
        let mut journal = crate::Journal::open(&path, &[42; 32]).unwrap();
        let initial = serde_json::json!({"marker":"preserved"});
        journal.commit("trade", 0, &initial, &[]).unwrap();
        let empty = super::RefundLineageObservation::default();
        super::persist_refund_lineage(&mut journal, "trade", "first", &empty, false).unwrap();
        assert_eq!(journal.load("trade").unwrap().unwrap(), (1, initial));
        let lost = super::RefundLineageObservation {
            confirmation_lost: true,
            ..Default::default()
        };
        super::persist_refund_lineage(&mut journal, "trade", "first", &lost, false).unwrap();
        let recorded = journal.load("trade").unwrap().unwrap();
        assert_eq!(recorded.0, 2);
        assert_eq!(recorded.1["marker"], "preserved");
        assert_eq!(recorded.1["watch_reorg_pending"]["first"], true);
        super::persist_refund_lineage(&mut journal, "trade", "first", &lost, false).unwrap();
        assert_eq!(journal.load("trade").unwrap().unwrap(), recorded);
        let mut current = crate::Journal::open(&path, &[42; 32]).unwrap();
        assert!(
            super::persist_refund_lineage(&mut journal, "trade", "second", &lost, true).is_err()
        );
        assert_eq!(current.load("trade").unwrap().unwrap(), recorded);
        super::persist_refund_lineage(&mut current, "trade", "second", &empty, true).unwrap();
        let after = current.load("trade").unwrap().unwrap();
        assert_eq!(after.0, 3);
        assert_eq!(after.1["watch_reorg_pending"]["first"], true);
        assert_eq!(after.1["watch_reorg_pending"]["second"], true);
        assert_eq!(after.1["marker"], "preserved");
        assert!(current.pending("trade").unwrap().is_empty());
    }
}

#[cfg(test)]
mod funding_dispatch_clock_tests {
    use super::{checked_cancel_utc, cpfp_before_funding_cutoff};

    #[test]
    fn cancellation_requires_actual_host_cutoff_and_records_host_time() {
        assert!(checked_cancel_utc(2_000, 1_399, 1_400).is_err());
        assert!(checked_cancel_utc(1_399, 1_500, 1_400).is_err());
        assert_eq!(checked_cancel_utc(1_400, 1_500, 1_400).unwrap(), 1_500);
    }

    #[test]
    fn cpfp_cannot_accelerate_a_funding_after_its_signed_cutoff() {
        assert!(cpfp_before_funding_cutoff(1_399, 1_400));
        assert!(!cpfp_before_funding_cutoff(1_400, 1_400));
        assert!(!cpfp_before_funding_cutoff(1_401, 1_400));
    }
}

/// Reconciles an already signed refund lineage until the caller stops polling.
/// Wallet approval and submission run through the dedicated Electrum dispatcher.
pub fn run_regtest_refund_recovery_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    interval: Duration,
    mut on_poll: F,
) -> Result<RefundDispatchStatus, StageFundingError>
where
    F: FnMut(&Result<RefundDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    let latest = state["refund_attempts"]
        .as_array()
        .and_then(|attempts| attempts.last())
        .ok_or(StageFundingError::State)?;
    let expected_role = match latest["leg"].as_str() {
        Some("first") => "Initiator",
        Some("second") => "Participant",
        _ => return Err(StageFundingError::State),
    };
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != expected_role
    {
        return Err(StageFundingError::State);
    }
    let backend = source.into();
    let max_fee = replacement_policy.map_or(u64::MAX, |policy| policy.max_fee_sat);
    loop {
        let result = crate::electrum_refund::inspect_or_dispatch_refund(
            journal,
            agreement,
            backend.backend(),
            max_fee,
            None::<fn(&crate::ElectrumRefundDispatchReview) -> bool>,
        );
        let stop = on_poll(&result);
        match result {
            Ok(RefundDispatchStatus::NoPending) => return Err(StageFundingError::State),
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefundRecoveryStatus {
    Funding(FundingDispatchStatus),
    WaitingForLock,
    HtlcNotUnspent,
    HtlcSpendObserved {
        txid: Txid,
        block_hash: Option<BlockHash>,
        confirmations: u64,
        refund: bool,
    },
    CrossChainRedeemRequiresReview {
        secret_source_txid: Txid,
        first_redeem_txid: Option<Txid>,
    },
    Queued(Txid),
    Refund(RefundDispatchStatus),
}

/// Locates the local funding HTLC for watch and recovery setup; this does not
/// authorize a spend or establish that the output exists on the active chain.
pub fn owned_frozen_regtest_htlc_outpoint(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<OutPoint, StageFundingError> {
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let (leg, leg_name) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (terms.first(), "first"),
        Some("Participant") => (terms.second(), "second"),
        _ => return Err(StageFundingError::State),
    };
    if state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["watch_plan"][leg_name]["script_pubkey"]
            != hex::encode(leg.htlc.script_pubkey().as_bytes())
    {
        return Err(StageFundingError::State);
    }
    let raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?;
    let funding: Transaction = deserialize(&raw).map_err(|_| StageFundingError::State)?;
    let txid = funding.compute_txid();
    if serialize(&funding) != raw || state["frozen_funding"]["txid"] != txid.to_string() {
        return Err(StageFundingError::State);
    }
    let mut matches = funding.output.iter().enumerate().filter(|(_, output)| {
        output.value.to_sat() == leg.amount && output.script_pubkey == leg.htlc.script_pubkey()
    });
    let vout = u32::try_from(matches.next().ok_or(StageFundingError::State)?.0)
        .map_err(|_| StageFundingError::State)?;
    if matches.next().is_some() {
        return Err(StageFundingError::State);
    }
    Ok(OutPoint::new(txid, vout))
}

fn validate_peer_second_funding_notice(
    state: &Value,
    agreement: &SignedAgreement,
    notice: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<OutPoint, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let participant = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["taker_pubkey"].as_str()
    } else {
        terms.terms()["maker_pubkey"].as_str()
    }
    .ok_or(StageFundingError::State)?;
    let event = notice.value();
    let payload = &event["payload"];
    let txid = Txid::from_str(payload["txid"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let vout =
        u32::try_from(purity_wire::uint(&payload["vout"]).map_err(|_| StageFundingError::State)?)
            .map_err(|_| StageFundingError::State)?;
    let outpoint = OutPoint::new(txid, vout);
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["peer_ready_event"]["payload"]["sender_role"] != "Participant"
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["peer_ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["peer_ready_event"]["author_pubkey"] != participant
        || state["funding_released"] != true
        || state["frozen_funding"].as_object().is_none()
        || state["watch_plan"]["second"]["chain_profile"] != terms.second().chain_profile
        || state["watch_plan"]["second"]["script_pubkey"]
            != hex::encode(terms.second().htlc.script_pubkey().as_bytes())
        || notice.kind() != "FUNDING_NOTICE"
        || notice.author() != participant
        || event["network_context"] != state["ready_event"]["network_context"]
        || payload["trade_id"] != trade_id
        || payload["agreement_id"] != terms.agreement_id()
        || payload["leg"] != "second"
        || payload["txid"] != txid.to_string()
        || purity_wire::uint(&payload["amount"]).ok() != Some(terms.second().amount)
        || payload["script_hash"]
            != sha256::Hash::hash(terms.second().htlc.script().as_bytes()).to_string()
        || payload["ready_events"] != json!([state["ready_event"], state["peer_ready_event"]])
        || purity_wire::uint(&event["created_at"])
            .ok()
            .is_none_or(|created| created > now_utc)
    {
        return Err(StageFundingError::State);
    }
    Ok(outpoint)
}

/// Loads a signed peer claim after rechecking it against the agreement. The
/// returned outpoint is not chain proof and cannot authorize secret release.
pub fn load_peer_second_funding_outpoint(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<Option<OutPoint>, StageFundingError> {
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    let Some(event) = state.get("peer_second_funding_notice") else {
        return if state.get("peer_second_funding_notice_id").is_none()
            && state.get("peer_second_funding_outpoint").is_none()
        {
            Ok(None)
        } else {
            Err(StageFundingError::State)
        };
    };
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| StageFundingError::State)?;
    let notice = purity_wire::verify(
        &serde_json::to_vec(event).map_err(|_| StageFundingError::State)?,
        purity_wire::VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| StageFundingError::State)?;
    let outpoint = validate_peer_second_funding_notice(&state, agreement, &notice, created)?;
    if state["peer_second_funding_notice_id"] != notice.id()
        || state["peer_second_funding_outpoint"]["txid"] != outpoint.txid.to_string()
        || purity_wire::uint(&state["peer_second_funding_outpoint"]["vout"]).ok()
            != Some(u64::from(outpoint.vout))
    {
        return Err(StageFundingError::State);
    }
    Ok(Some(outpoint))
}

/// Persists the Participant's signed second-leg outpoint claim for Initiator
/// recovery. This does not prove that funding exists or authorize reveal.
pub fn record_peer_second_funding_notice(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    notice: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<OutPoint, StageFundingError> {
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let outpoint = validate_peer_second_funding_notice(&state, agreement, notice, now_utc)?;
    let txid = outpoint.txid;
    let vout = outpoint.vout;
    let event = notice.value();
    if let Some(existing) = state.get("peer_second_funding_notice") {
        return if existing == event
            && state["peer_second_funding_notice_id"] == notice.id()
            && state["peer_second_funding_outpoint"]["txid"] == txid.to_string()
            && purity_wire::uint(&state["peer_second_funding_outpoint"]["vout"]).ok()
                == Some(u64::from(vout))
        {
            Ok(outpoint)
        } else {
            Err(StageFundingError::State)
        };
    }
    if state["secret_exposure_possible"] == true {
        return Err(StageFundingError::State);
    }
    state["peer_second_funding_notice"] = event.clone();
    state["peer_second_funding_notice_id"] = notice.id().into();
    state["peer_second_funding_outpoint"] = json!({
        "txid":txid.to_string(),
        "vout":vout.to_string(),
    });
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(outpoint)
}

pub(crate) fn validate_peer_first_funding_notice(
    state: &Value,
    agreement: &SignedAgreement,
    notice: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<OutPoint, StageFundingError> {
    let terms = agreement.validated();
    let event = notice.value();
    let payload = &event["payload"];
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| StageFundingError::State)?;
    let pair = payload["ready_events"]
        .as_array()
        .filter(|events| events.len() == 2)
        .ok_or(StageFundingError::State)?;
    let pair_at = pair
        .iter()
        .map(|event| purity_wire::uint(&event["created_at"]))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| StageFundingError::State)?
        .into_iter()
        .max()
        .ok_or(StageFundingError::State)?;
    let verify_ready = |event: &Value| {
        purity_wire::verify(
            &serde_json::to_vec(event).map_err(|_| StageFundingError::State)?,
            purity_wire::VerifyTime {
                now: pair_at,
                future_tolerance: 0,
            },
        )
        .map_err(|_| StageFundingError::State)
    };
    let initiator_ready = verify_ready(&pair[0])?;
    let participant_ready = verify_ready(&pair[1])?;
    agreement
        .validate_ready_pair(&initiator_ready, &participant_ready, pair_at)
        .map_err(|_| StageFundingError::State)?;
    let txid = Txid::from_str(payload["txid"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let vout =
        u32::try_from(purity_wire::uint(&payload["vout"]).map_err(|_| StageFundingError::State)?)
            .map_err(|_| StageFundingError::State)?;
    let transcript = crate::validate_transcript_against_state(terms.trade_id(), state)?
        .ok_or(StageFundingError::State)?;
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["ready_event"] != pair[1]
        || state["ready_event_id"] != participant_ready.id()
        || transcript[2].id() != agreement.accept_event_id()
        || state
            .get("peer_ready_event")
            .is_some_and(|peer| peer != &pair[0])
        || state
            .get("peer_ready_event_id")
            .is_some_and(|id| id != initiator_ready.id())
        || state["watch_plan"]["first"]["chain_profile"] != terms.first().chain_profile
        || state["watch_plan"]["first"]["script_pubkey"]
            != hex::encode(terms.first().htlc.script_pubkey().as_bytes())
        || notice.kind() != "FUNDING_NOTICE"
        || notice.author() != initiator_ready.author()
        || event["network_context"] != state["ready_event"]["network_context"]
        || payload["trade_id"] != terms.trade_id()
        || payload["agreement_id"] != terms.agreement_id()
        || payload["leg"] != "first"
        || payload["txid"] != txid.to_string()
        || purity_wire::uint(&payload["amount"]).ok() != Some(terms.first().amount)
        || payload["script_hash"]
            != sha256::Hash::hash(terms.first().htlc.script().as_bytes()).to_string()
        || pair_at > created
        || created > now_utc
    {
        return Err(StageFundingError::State);
    }
    Ok(OutPoint::new(txid, vout))
}

/// Records the Initiator's signed first-leg claim before Participant funding.
/// Historical READY and notice signatures authorize observation only.
pub fn record_peer_first_funding_notice(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    notice: &purity_wire::VerifiedEvent,
    now_utc: u64,
) -> Result<OutPoint, StageFundingError> {
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let outpoint = validate_peer_first_funding_notice(&state, agreement, notice, now_utc)?;
    let persisted = json!({"txid":outpoint.txid.to_string(),"vout":outpoint.vout.to_string()});
    if let Some(existing) = state.get("first_funding_notice_event") {
        return if existing == notice.value()
            && state["first_funding_notice_event_id"] == notice.id()
            && state["first_funding_outpoint"] == persisted
        {
            Ok(outpoint)
        } else {
            Err(StageFundingError::State)
        };
    }
    if state.get("first_funding_notice_event_id").is_some()
        || state.get("first_funding_outpoint").is_some()
    {
        return Err(StageFundingError::State);
    }
    state["peer_ready_event"] = notice.value()["payload"]["ready_events"][0].clone();
    state["peer_ready_event_id"] = state["peer_ready_event"]["event_id"].clone();
    state["first_funding_notice_event"] = notice.value().clone();
    state["first_funding_notice_event_id"] = notice.id().into();
    state["first_funding_outpoint"] = persisted;
    journal.commit(trade_id, revision, &state, &[])?;
    Ok(outpoint)
}

/// Reads the authenticated, durably bound notice; not current chain evidence
/// or permission to sign, fund, expose a secret or publish a receipt.
pub fn load_peer_first_funding_outpoint(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<OutPoint, StageFundingError> {
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    let event = &state["first_funding_notice_event"];
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| StageFundingError::State)?;
    let notice = purity_wire::verify(
        &serde_json::to_vec(event).map_err(|_| StageFundingError::State)?,
        purity_wire::VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| StageFundingError::State)?;
    let outpoint = validate_peer_first_funding_notice(&state, agreement, &notice, created)?;
    if state["first_funding_notice_event_id"] != notice.id()
        || state["first_funding_outpoint"]
            != json!({"txid":outpoint.txid.to_string(),"vout":outpoint.vout.to_string()})
    {
        return Err(StageFundingError::State);
    }
    Ok(outpoint)
}

/// Rechecks the Participant's signed first-leg peer funding through Electrum.
/// The first confirmation stays immutable and a loss pauses first-chain
/// risk; a later reconfirmation never clears that pause automatically.
pub fn reconcile_peer_first_regtest_funding<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingDispatchStatus, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let outpoint = load_peer_first_funding_outpoint(journal, agreement)?;
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let historical = peer_first_funding_confirmation_baseline(&state).map(str::to_owned);
    let profile = &terms.first().chain_profile;
    let poll = poll_regtest_funding(
        backend.into(),
        outpoint.txid,
        &terms.first().htlc.script_pubkey(),
        profile,
    );
    let poll = match poll {
        Ok(poll) => poll,
        Err(_) => {
            mark_watch_fault(journal, agreement, WatchLeg::First).map_err(|fault| match fault {
                WatchError::Journal(journal) => StageFundingError::Journal(journal),
                _ => StageFundingError::State,
            })?;
            return Err(StageFundingError::Backend);
        }
    };
    let mut current_block = None;
    let status = match poll.state {
        TransactionPollState::NotFound => FundingDispatchStatus::NotFound,
        TransactionPollState::Mempool(observation) => {
            let output = observation.transaction.output.get(outpoint.vout as usize);
            if observation.transaction.compute_txid() != outpoint.txid
                || output.is_none_or(|output| {
                    output.value.to_sat() != terms.first().amount
                        || output.script_pubkey != terms.first().htlc.script_pubkey()
                })
            {
                mark_watch_fault(journal, agreement, WatchLeg::First)
                    .map_err(|_| StageFundingError::State)?;
                return Err(StageFundingError::State);
            }
            FundingDispatchStatus::InMempool
        }
        TransactionPollState::Orphaned(_) => {
            return Err(reject_inconsistent_funding_observation(
                journal,
                agreement,
                WatchLeg::First,
            ))
        }
        TransactionPollState::Confirmed {
            observation,
            inclusion,
        } => {
            let output = observation.transaction.output.get(outpoint.vout as usize);
            if observation.transaction.compute_txid() != outpoint.txid
                || inclusion.txid != outpoint.txid
                || output.is_none_or(|output| {
                    output.value.to_sat() != terms.first().amount
                        || output.script_pubkey != terms.first().htlc.script_pubkey()
                })
            {
                mark_watch_fault(journal, agreement, WatchLeg::First)
                    .map_err(|_| StageFundingError::State)?;
                return Err(StageFundingError::State);
            }
            current_block = Some(inclusion.block_hash.to_string());
            if state.get("peer_first_funding_confirmation").is_none() {
                let tip = poll.path.tip_observation();
                let (revision, mut latest) =
                    journal.load(trade_id)?.ok_or(StageFundingError::State)?;
                if latest.get("peer_first_funding_confirmation").is_none() {
                    latest["peer_first_funding_confirmation"] = json!({
                        "agreement_id":terms.agreement_id(),
                        "txid":outpoint.txid.to_string(),
                        "vout":outpoint.vout.to_string(),
                        "block_hash":inclusion.block_hash.to_string(),
                        "tip_hash":tip.tip_hash,
                        "tip_height":tip.height.to_string(),
                        "confirmations":inclusion.confirmations.to_string(),
                    });
                    journal.commit(trade_id, revision, &latest, &[])?;
                }
            }
            FundingDispatchStatus::Confirmed
        }
    };
    if historical
        .as_deref()
        .is_some_and(|block| current_block.as_deref() != Some(block))
    {
        mark_watch_fault(journal, agreement, WatchLeg::First).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })?;
        return Ok(FundingDispatchStatus::ReorgPending);
    }
    let (_, latest) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if latest["watch_reorg_pending"]["first"] == true {
        return Ok(FundingDispatchStatus::ReorgPending);
    }
    Ok(status)
}

/// Records the first verified confirmation of the peer's noticed second leg.
/// A later loss or change of that block pauses second-chain risk actions;
/// this observation never clears an existing pause or authorizes reveal.
pub fn reconcile_peer_second_regtest_funding<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingDispatchStatus, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let outpoint =
        load_peer_second_funding_outpoint(journal, agreement)?.ok_or(StageFundingError::State)?;
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let historical = peer_second_funding_confirmation_baseline(&state).map(str::to_owned);
    let profile = &terms.second().chain_profile;
    let poll = poll_regtest_funding(
        backend.into(),
        outpoint.txid,
        &terms.second().htlc.script_pubkey(),
        profile,
    );
    let poll = match poll {
        Ok(poll) => poll,
        Err(_) => {
            mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(
                |fault| match fault {
                    WatchError::Journal(journal) => StageFundingError::Journal(journal),
                    _ => StageFundingError::State,
                },
            )?;
            return Err(StageFundingError::Backend);
        }
    };
    let mut current_block = None;
    let status = match poll.state {
        TransactionPollState::NotFound => FundingDispatchStatus::NotFound,
        TransactionPollState::Mempool(observation) => {
            let output = observation.transaction.output.get(outpoint.vout as usize);
            if observation.transaction.compute_txid() != outpoint.txid
                || output.is_none_or(|output| {
                    output.value.to_sat() != terms.second().amount
                        || output.script_pubkey != terms.second().htlc.script_pubkey()
                })
            {
                mark_watch_fault(journal, agreement, WatchLeg::Second)
                    .map_err(|_| StageFundingError::State)?;
                return Err(StageFundingError::State);
            }
            FundingDispatchStatus::InMempool
        }
        TransactionPollState::Orphaned(_) => {
            return Err(reject_inconsistent_funding_observation(
                journal,
                agreement,
                WatchLeg::Second,
            ))
        }
        TransactionPollState::Confirmed {
            observation,
            inclusion,
        } => {
            let output = observation.transaction.output.get(outpoint.vout as usize);
            if observation.transaction.compute_txid() != outpoint.txid
                || inclusion.txid != outpoint.txid
                || output.is_none_or(|output| {
                    output.value.to_sat() != terms.second().amount
                        || output.script_pubkey != terms.second().htlc.script_pubkey()
                })
            {
                mark_watch_fault(journal, agreement, WatchLeg::Second)
                    .map_err(|_| StageFundingError::State)?;
                return Err(StageFundingError::State);
            }
            current_block = Some(inclusion.block_hash.to_string());
            if historical.is_none() {
                let tip = poll.path.tip_observation();
                let (revision, mut latest) =
                    journal.load(trade_id)?.ok_or(StageFundingError::State)?;
                if latest.get("peer_second_funding_confirmation").is_none() {
                    latest["peer_second_funding_confirmation"] = json!({
                        "agreement_id":terms.agreement_id(),
                        "txid":outpoint.txid.to_string(),
                        "vout":outpoint.vout.to_string(),
                        "block_hash":inclusion.block_hash.to_string(),
                        "tip_hash":tip.tip_hash,
                        "tip_height":tip.height.to_string(),
                        "confirmations":inclusion.confirmations.to_string(),
                    });
                    journal.commit(trade_id, revision, &latest, &[])?;
                }
            }
            FundingDispatchStatus::Confirmed
        }
    };
    if historical
        .as_deref()
        .is_some_and(|block| current_block.as_deref() != Some(block))
    {
        mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })?;
        return Ok(FundingDispatchStatus::ReorgPending);
    }
    let (_, latest) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if latest["watch_reorg_pending"]["second"] == true {
        return Ok(FundingDispatchStatus::ReorgPending);
    }
    Ok(status)
}

/// Advances the locally funded leg from observation to a durable refund.
/// Current output proofs and a capped fee quote precede the user-local signer
/// callback, which runs only after the chain MTP gate is met. On restart an
/// existing refund candidate is reconciled without invoking that callback.
pub fn advance_recovered_regtest_refund_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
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
    if !policy.is_valid_for_preparation() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true || state["funding_released"] != true {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = source.into();
    crate::prepare_regtest_refund_with_electrum(journal, agreement, backend, policy, signer)
}

/// Prepare a higher-fee candidate after the trusted Electrum index reports the HTLC unspent.
pub fn reprice_recovered_regtest_refund_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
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
    if !policy.is_valid_for_preparation() || policy.min_fee_increment_sat == 0 {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["funding_released"] != true
        || state.get("refund_attempts").is_none()
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = source.into();
    crate::electrum_refund::prepare_refund(
        journal,
        agreement,
        backend,
        crate::electrum_refund::RefundPricing::Estimate(policy),
        true,
        signer,
    )
}

pub fn advance_regtest_refund_recovery<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    prepare_refund: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    F: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let RegtestRecoverySource::Electrum(backend) = source.into();
    crate::electrum_refund::advance_refund_recovery(
        journal,
        agreement,
        backend,
        replacement_policy,
        false,
        |journal, revision, _| prepare_refund(journal, revision).map(Some),
    )
}

/// Prepares a refund candidate using current Electrum evidence. A replacement
/// callback receives the exact predecessor fee and runs only for an unspent output.
pub fn advance_regtest_refund_recovery_with_reprice<'a, P, R>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalRefundReplacementPolicy,
    prepare_initial: P,
    prepare_replacement: R,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    P: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnOnce(&mut Journal, u64, u64) -> Result<Option<Txid>, StageFundingError>,
{
    let RegtestRecoverySource::Electrum(backend) = source.into();
    crate::electrum_refund::advance_refund_recovery(
        journal,
        agreement,
        backend,
        Some(policy),
        true,
        |journal, revision, previous_fee| match previous_fee {
            None => prepare_initial(journal, revision).map(Some),
            Some(fee) => prepare_replacement(journal, revision, fee),
        },
    )
}

/// Repeats the owned-leg recovery step under the journal writer fence. The
/// application supplies a fresh locally approved refund only when the chain
/// lock is mature; an already queued candidate is never signed again.
pub fn run_regtest_refund_agent_loop<'a, P, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    interval: Duration,
    mut prepare_refund: P,
    mut on_step: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    P: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    F: FnMut(&Result<RefundRecoveryStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = source.into();
    loop {
        let result = advance_regtest_refund_recovery(
            journal,
            agreement,
            backend,
            replacement_policy,
            |journal, revision| prepare_refund(journal, revision),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

pub fn run_regtest_refund_agent_loop_with_reprice<'a, P, R, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalRefundReplacementPolicy,
    interval: Duration,
    mut prepare: (P, R),
    mut on_step: F,
) -> Result<RefundRecoveryStatus, StageFundingError>
where
    P: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnMut(&mut Journal, u64, u64) -> Result<Option<Txid>, StageFundingError>,
    F: FnMut(&Result<RefundRecoveryStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = source.into();
    loop {
        let result = advance_regtest_refund_recovery_with_reprice(
            journal,
            agreement,
            backend,
            policy,
            |journal, revision| prepare.0(journal, revision),
            |journal, revision, previous_fee| prepare.1(journal, revision, previous_fee),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

#[derive(Default)]
pub(super) struct RefundLineageObservation {
    pub(super) confirmed_candidate: Option<(Txid, BlockHash)>,
    pub(super) confirmation_lost: bool,
}

pub(super) fn persist_refund_lineage(
    journal: &mut Journal,
    trade_id: &str,
    leg_name: &str,
    lineage: &RefundLineageObservation,
    force_pause: bool,
) -> Result<(), StageFundingError> {
    journal.current_writer()?;
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let mut changed = false;
    let mut pause = force_pause || lineage.confirmation_lost;
    if let Some((txid, block)) = lineage.confirmed_candidate {
        let known = &state["refund_confirmed_blocks"][txid.to_string()];
        if known.is_null() {
            if !state["refund_confirmed_blocks"].is_object() {
                state["refund_confirmed_blocks"] = json!({});
            }
            state["refund_confirmed_blocks"][txid.to_string()] = block.to_string().into();
            changed = true;
        } else if known != &block.to_string() {
            pause = true;
        }
        if state["refund_confirmed_blocks"]
            .as_object()
            .is_some_and(|records| records.len() > 1)
        {
            pause = true;
        }
    }
    if pause && state["watch_reorg_pending"][leg_name] != true {
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = json!({});
        }
        state["watch_reorg_pending"][leg_name] = true.into();
        changed = true;
    }
    if changed {
        journal.commit(trade_id, revision, &state, &[])?;
    }
    journal.current_writer()?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RedeemDispatchStatus {
    NoPending,
    RevalidationRequired,
    NotFound,
    BroadcastAccepted,
    InMempool,
    Confirmed,
    Rejected,
    Unknown,
    Orphaned,
    OlderCandidateInMempool,
    ReplacementPolicyBlocked,
    ConflictingMempoolSpend,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticipantRecoveryStatus {
    Watching,
    SecretRecorded,
    Queued(Txid),
    Redeem(RedeemDispatchStatus),
}

#[derive(Clone, Copy)]
pub struct ParticipantRecoveryContext<'a> {
    pub agreement: &'a SignedAgreement,
    pub second_outpoint: OutPoint,
    pub second_backend: Option<&'a ElectrumBackend>,
    pub first_backend: &'a ElectrumBackend,
    pub max_blocks: u64,
    pub interval: Duration,
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFirstRedeemFeeQuotePolicy {
    pub target_blocks: u32,
    pub max_fee_sat: u64,
    pub min_net_amount_sat: u64,
    pub max_quote_age_seconds: u64,
}

impl LocalFirstRedeemFeeQuotePolicy {
    pub fn is_valid(&self) -> bool {
        (1..=1008).contains(&self.target_blocks)
            && (1..=2_100_000_000_000_000).contains(&self.max_fee_sat)
            && (1..=2_100_000_000_000_000).contains(&self.min_net_amount_sat)
            && (1..=30).contains(&self.max_quote_age_seconds)
    }
}

#[derive(Clone, Copy)]
pub struct FirstRedeemFeeQuoteRequest<'a> {
    pub observation: &'a FeeObservation,
    pub current_tip: &'a TipObservation,
    pub htlc: &'a Htlc,
    pub outpoint: OutPoint,
    pub amount_sat: u64,
    pub destination: &'a ScriptBuf,
    pub policy: LocalFirstRedeemFeeQuotePolicy,
    pub now_utc: u64,
}

pub fn quote_regtest_first_redeem_fee(
    request: FirstRedeemFeeQuoteRequest<'_>,
) -> Result<u64, StageFundingError> {
    let policy = request.policy;
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    let estimate = request
        .observation
        .estimate
        .as_ref()
        .ok_or(StageFundingError::Backend)?;
    let quoted_tip = &request.observation.tip;
    let tip = request.current_tip;
    if estimate.requested_blocks != policy.target_blocks
        || estimate.blocks == 0
        || estimate.blocks > policy.target_blocks
        || estimate.sat_per_kvb == 0
        || !tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !quoted_tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !quoted_tip.same_chain_state(tip)
    {
        return Err(StageFundingError::Backend);
    }
    let mut maximum = request.htlc.spend(
        request.outpoint,
        request.amount_sat,
        request.destination.clone(),
        1,
        false,
    )?;
    maximum.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        vec![0; 32],
        vec![1],
        request.htlc.script().as_bytes().to_vec(),
    ]);
    let fee = u128::from(estimate.sat_per_kvb)
        .checked_mul(maximum.vsize() as u128)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::LocalPolicy)?
        / 1000;
    let fee = u64::try_from(fee).map_err(|_| StageFundingError::LocalPolicy)?;
    if fee == 0
        || fee > policy.max_fee_sat
        || request
            .amount_sat
            .checked_sub(fee)
            .is_none_or(|net| net < policy.min_net_amount_sat.max(546))
    {
        return Err(StageFundingError::LocalPolicy);
    }
    request.htlc.spend(
        request.outpoint,
        request.amount_sat,
        request.destination.clone(),
        fee,
        false,
    )?;
    Ok(fee)
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFirstRedeemReplacementQuotePolicy {
    pub quote_policy: LocalFirstRedeemFeeQuotePolicy,
    pub min_fee_increment_sat: u64,
}
impl LocalFirstRedeemReplacementQuotePolicy {
    pub fn is_valid(&self) -> bool {
        self.quote_policy.is_valid()
            && self.min_fee_increment_sat > 0
            && self.min_fee_increment_sat <= self.quote_policy.max_fee_sat
    }
}
#[derive(Clone, Copy)]
pub struct FirstRedeemReplacementFeeQuoteRequest<'a> {
    pub quote: FirstRedeemFeeQuoteRequest<'a>,
    pub previous_fee_sat: u64,
    pub min_fee_increment_sat: u64,
    pub package: &'a MempoolPackageObservation,
}
pub fn quote_regtest_first_redeem_replacement_fee(
    request: FirstRedeemReplacementFeeQuoteRequest<'_>,
) -> Result<Option<u64>, StageFundingError> {
    let package = request.package;
    let tip = request.quote.current_tip;
    if package.tip.profile != tip.profile
        || package.tip.tip_hash != tip.tip_hash
        || package.tip.height != tip.height
        || package.tip.mtp != tip.mtp
        || package.tip.chainwork != tip.chainwork
        || !package.tip.is_fresh(
            request.quote.now_utc,
            request.quote.policy.max_quote_age_seconds,
        )
        || package.fee.base_fee_sat != request.previous_fee_sat
        || package.fee.descendant_count == 0
        || package.fee.descendant_fee_sat < package.fee.base_fee_sat
        || package.fee.descendant_fee_sat > 2_100_000_000_000_000
    {
        return Err(StageFundingError::Backend);
    }
    if request.previous_fee_sat == 0 || request.min_fee_increment_sat == 0 {
        return Err(StageFundingError::LocalPolicy);
    }
    let minimum = request
        .previous_fee_sat
        .checked_add(request.min_fee_increment_sat)
        .filter(|minimum| *minimum <= request.quote.policy.max_fee_sat)
        .ok_or(StageFundingError::LocalPolicy)?;
    let fee = quote_regtest_first_redeem_fee(request.quote)?;
    if fee < minimum {
        return Ok(None);
    }
    if !cancel_covers_mempool_package(
        fee,
        package
            .replacement_fee_floor_sat()
            .map_err(|_| StageFundingError::Backend)?,
        request.min_fee_increment_sat,
    ) {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(Some(fee))
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FirstRedeemReplacementPreparationStatus {
    NoCandidates,
    ExistingCandidate,
    Observed(RedeemDispatchStatus),
    NoBumpNeeded,
    Queued(Txid),
}

enum RedeemReplacementPricing {
    Fixed {
        fee_sat: u64,
        policy: LocalRedeemReplacementPolicy,
    },
    Estimate(LocalFirstRedeemReplacementQuotePolicy),
}

pub fn prepare_regtest_first_redeem_replacement_with_fee<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    fee_sat: u64,
    policy: LocalRedeemReplacementPolicy,
    signer: F,
) -> Result<FirstRedeemReplacementPreparationStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_recovered_regtest_redeem_replacement(
        journal,
        agreement,
        backend.into(),
        RedeemReplacementPricing::Fixed { fee_sat, policy },
        true,
        signer,
    )
}

pub fn reprice_recovered_regtest_first_redeem_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalFirstRedeemReplacementQuotePolicy,
    signer: F,
) -> Result<FirstRedeemReplacementPreparationStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_recovered_regtest_redeem_replacement(
        journal,
        agreement,
        backend.into(),
        RedeemReplacementPricing::Estimate(policy),
        true,
        signer,
    )
}

pub type LocalSecondRedeemReplacementQuotePolicy = LocalFirstRedeemReplacementQuotePolicy;
pub type SecondRedeemReplacementPreparationStatus = FirstRedeemReplacementPreparationStatus;

pub fn reprice_recovered_regtest_second_redeem_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalSecondRedeemReplacementQuotePolicy,
    signer: F,
) -> Result<SecondRedeemReplacementPreparationStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_recovered_regtest_redeem_replacement(
        journal,
        agreement,
        backend.into(),
        RedeemReplacementPricing::Estimate(policy),
        false,
        signer,
    )
}

/// Prepares only the Participant's protective first-chain spend after a verified
/// secret is durable. The signer never receives that secret, even on recovery.
pub fn advance_recovered_regtest_first_redeem_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalFirstRedeemFeeQuotePolicy,
    signer: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["funding_released"] != true
    {
        return Err(StageFundingError::State);
    }
    if state.get("observed_secret").is_none() {
        return Ok(ParticipantRecoveryStatus::Watching);
    }
    let RegtestRecoverySource::Electrum(backend) = source.into();
    prepare_regtest_first_redeem_with_electrum(journal, agreement, backend, policy, signer)
}

/// Prepare the Participant's first-chain redeem using the signed funding notice
/// and the already recorded second-chain preimage. Signing only queues the candidate.
pub fn prepare_regtest_first_redeem_with_electrum<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    policy: LocalFirstRedeemFeeQuotePolicy,
    signer: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_regtest_first_redeem(
        journal,
        agreement,
        backend,
        FirstRedeemPricing::Estimate(policy),
        signer,
    )
}

enum FirstRedeemPricing {
    Fixed { fee_sat: u64, max_fee_sat: u64 },
    Estimate(LocalFirstRedeemFeeQuotePolicy),
}

pub fn prepare_regtest_first_redeem_with_fee<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    fee_sat: u64,
    max_fee_sat: u64,
    signer: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_regtest_first_redeem(
        journal,
        agreement,
        backend,
        FirstRedeemPricing::Fixed {
            fee_sat,
            max_fee_sat,
        },
        signer,
    )
}

fn prepare_regtest_first_redeem<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    pricing: FirstRedeemPricing,
    signer: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let max_fee_sat = match pricing {
        FirstRedeemPricing::Fixed {
            fee_sat,
            max_fee_sat,
        } if (1..=2_100_000_000_000_000).contains(&max_fee_sat)
            && (1..=max_fee_sat).contains(&fee_sat) =>
        {
            max_fee_sat
        }
        FirstRedeemPricing::Estimate(policy) if policy.is_valid() => policy.max_fee_sat,
        _ => return Err(StageFundingError::LocalPolicy),
    };
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
        || state["funding_released"] != true
        || state["watch_installed"] != true
    {
        return Err(StageFundingError::State);
    }
    if state.get("observed_secret").is_none() {
        return Ok(ParticipantRecoveryStatus::Watching);
    }
    let second = owned_frozen_regtest_htlc_outpoint(journal, agreement)?;
    let recovered = load_regtest_observed_secret(journal, agreement, second)?;
    if recovered.revision != revision
        || state.get("emergency_first_redeem").is_some()
        || state.get("first_redeem_replacements").is_some()
        || crate::mixed_spend_history_needs_pause(&state)
    {
        return Err(StageFundingError::State);
    }
    if let Some(queued) = state.get("queued_first_redeem") {
        let txid = queued["txid"]
            .as_str()
            .ok_or(StageFundingError::State)?
            .parse()
            .map_err(|_| StageFundingError::State)?;
        return Ok(ParticipantRecoveryStatus::Queued(txid));
    }
    let leg = terms.first();
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let point = load_peer_first_funding_outpoint(journal, agreement)?;
    let depth = redeem_confirmation_floor(agreement, &leg.chain_profile)?;
    let local = crate::verify_ready_event(&state["ready_event"], trade)?;
    let peer = crate::verify_ready_event(&state["peer_ready_event"], trade)?;
    let created = |event: &purity_wire::VerifiedEvent| {
        purity_wire::uint(&event.value()["created_at"]).map_err(|_| StageFundingError::State)
    };
    let ready =
        agreement.validate_ready_pair(&peer, &local, created(&local)?.max(created(&peer)?))?;
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let confirm = |wtxid| {
        backend
            .observe_confirmed_htlc_output(point, wtxid, &expected, depth, 30)
            .map_err(|_| StageFundingError::Backend)
    };
    let (path, output) = confirm(None)?;
    if peer_first_funding_confirmation_baseline(&state)
        .is_some_and(|block| block != output.inclusion().block_hash.to_string())
    {
        pause_first_redeem(journal, agreement)?;
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let max_fee_sat = max_fee_sat.min(leg.fee_cap);
    let quote_fee = |observation: &FeeObservation, policy, now_utc| {
        quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
            observation,
            current_tip: path.tip_observation(),
            htlc: &leg.htlc,
            outpoint: point,
            amount_sat: leg.amount,
            destination: &leg.payout_script,
            policy,
            now_utc,
        })
    };
    let (fee, now_utc, estimate) = match pricing {
        FirstRedeemPricing::Fixed { fee_sat, .. } => (fee_sat, crate::control_utc(0)?, None),
        FirstRedeemPricing::Estimate(local) => {
            let policy = LocalFirstRedeemFeeQuotePolicy {
                max_fee_sat,
                min_net_amount_sat: local.min_net_amount_sat.max(leg.min_net_amount),
                ..local
            };
            let observation = backend
                .estimate_fee(policy.target_blocks, &leg.chain_profile)
                .map_err(|_| StageFundingError::Backend)?;
            let now_utc = crate::control_utc(0)?;
            let fee = quote_fee(&observation, policy, now_utc)?;
            (fee, now_utc, Some((observation, policy)))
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
    let unsigned = leg
        .htlc
        .spend(point, leg.amount, leg.payout_script.clone(), fee, false)?;
    let request = ObservedSpendRequest {
        agreement,
        ready: &ready,
        first_leg: true,
        refund: false,
        output: &output,
        current_path: &path,
        local_identity: local.author(),
        now_utc,
        unsigned_tx: &unsigned,
        local_fee_cap: max_fee_sat,
    };
    let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
    let (current_path, current_output) = match confirm(Some(output.funding_wtxid())) {
        Ok(current) => current,
        Err(error) => {
            pause_first_redeem(journal, agreement)?;
            return Err(error);
        }
    };
    let now_utc = crate::control_utc(0)?;
    if current_output.inclusion().block_hash != output.inclusion().block_hash
        || current_output.inclusion().height != output.inclusion().height
    {
        pause_first_redeem(journal, agreement)?;
        return Err(StageFundingError::Binding(Error::Risk));
    }
    if !current_path
        .tip_observation()
        .same_chain_state(path.tip_observation())
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    if let Some((observation, policy)) = estimate {
        let refreshed_fee = quote_fee(&observation, policy, now_utc);
        if matches!(refreshed_fee, Err(StageFundingError::Backend)) {
            pause_first_redeem(journal, agreement)?;
        }
        if refreshed_fee? != fee {
            return Err(StageFundingError::Binding(Error::Risk));
        }
    }
    queue_observed_regtest_first_redeem_with(
        journal,
        revision,
        second,
        ObservedSpendRequest { now_utc, ..request },
        |_, _, _| Ok(signature),
    )
    .map(ParticipantRecoveryStatus::Queued)
}

fn redeem_confirmation_floor(
    agreement: &SignedAgreement,
    profile: &str,
) -> Result<u64, StageFundingError> {
    let terms = agreement.validated();
    terms.terms()["risk"]["chains"]
        .as_array()
        .and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry["chain_profile"] == profile)
        })
        .and_then(|entry| purity_wire::uint(&entry["min_confirmations"]).ok())
        .ok_or(StageFundingError::State)
}

fn pause_first_redeem(
    journal: &mut Journal,
    agreement: &SignedAgreement,
) -> Result<(), StageFundingError> {
    mark_watch_fault(journal, agreement, WatchLeg::First).map_err(|fault| match fault {
        WatchError::Journal(error) => StageFundingError::Journal(error),
        _ => StageFundingError::State,
    })
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ElectrumFirstRedeemDispatchReview {
    pub trade_id: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub fee_sat: u64,
    pub tip_hash: BlockHash,
}

/// Reconcile the original protective redeem or submit it after separate approval.
pub fn dispatch_queued_regtest_first_redeem_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    max_fee_sat: u64,
    approve: impl FnOnce(&ElectrumFirstRedeemDispatchReview) -> bool,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    reconcile_or_dispatch_first_redeem_with_electrum(
        journal,
        agreement,
        backend,
        max_fee_sat,
        Some(approve),
    )
}

fn reconcile_or_dispatch_first_redeem_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    max_fee_sat: u64,
    approve: Option<impl FnOnce(&ElectrumFirstRedeemDispatchReview) -> bool>,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    if !(1..=2_100_000_000_000_000).contains(&max_fee_sat) {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true || state["watch_installed"] != true {
        return Ok(RedeemDispatchStatus::NoPending);
    }
    let Some(queued) = state.get("queued_first_redeem") else {
        return Ok(RedeemDispatchStatus::NoPending);
    };
    if state.get("emergency_first_redeem").is_some() {
        return Ok(RedeemDispatchStatus::ReplacementPolicyBlocked);
    }
    let leg = terms.first();
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    if state.get("first_redeem_replacements").is_some() {
        return dispatch_electrum_redeem_replacement(
            journal,
            agreement,
            backend,
            WatchLeg::First,
            if approve.is_some() {
                RedeemReplacementDispatch::First(max_fee_sat)
            } else {
                RedeemReplacementDispatch::Observe
            },
            |txid, wtxid, fee_sat, tip_hash, _| {
                approve.is_some_and(|approve| {
                    approve(&ElectrumFirstRedeemDispatchReview {
                        trade_id: trade.to_owned(),
                        txid,
                        wtxid,
                        fee_sat,
                        tip_hash,
                    })
                })
            },
        );
    }
    crate::validate_queued_first_redeem_record(trade, &state)?;
    let point = load_peer_first_funding_outpoint(journal, agreement)?;
    let raw = queued["raw_hex"].as_str().ok_or(StageFundingError::State)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let txid = signed.compute_txid();
    let payout = signed.output.first().ok_or(StageFundingError::State)?;
    let fee = leg
        .amount
        .checked_sub(payout.value.to_sat())
        .ok_or(StageFundingError::State)?;
    if queued["agreement_id"] != terms.agreement_id()
        || queued["first_outpoint"] != point.to_string()
        || hex::encode(serialize(&signed)) != raw
        || payout.script_pubkey != leg.payout_script
        || payout.value.to_sat() < leg.min_net_amount
        || !(1..=leg.fee_cap).contains(&fee)
    {
        return Err(StageFundingError::State);
    }
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    leg.htlc
        .verify_signed_spend(&signed, point, &expected, false)?;
    let observation = backend
        .observe_script_outpoint(point, &expected.script_pubkey)
        .map_err(|_| StageFundingError::Backend)?;
    let funding = observation.funding.as_ref().and_then(|row| {
        if let TransactionLocation::Confirmed {
            block,
            confirmations,
        } = row.location
        {
            (row.transaction.output.get(point.vout as usize) == Some(&expected)).then_some((
                row,
                block,
                confirmations,
            ))
        } else {
            None
        }
    });
    if peer_first_funding_confirmation_baseline(&state).is_some_and(|historical| {
        funding.is_none_or(|(_, block, _)| block.to_string() != historical)
    }) {
        pause_first_redeem(journal, agreement)?;
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    let tip = observation.path.tip_observation();
    let historic = state["first_redeem_confirmation"]["block_hash"].as_str();
    let depth = redeem_confirmation_floor(agreement, &leg.chain_profile)?;
    if let Some(spender) = observation.spender.as_ref() {
        let observed = &spender.transaction;
        if observed.transaction != signed {
            if historic.is_some()
                || matches!(observed.location, TransactionLocation::Confirmed { .. })
            {
                pause_first_redeem(journal, agreement)?;
                return Ok(RedeemDispatchStatus::RevalidationRequired);
            }
            return Ok(RedeemDispatchStatus::ConflictingMempoolSpend);
        }
        match observed.location {
            TransactionLocation::Confirmed {
                block,
                confirmations,
            } if funding.is_some_and(|(_, _, funding_depth)| {
                funding_depth >= depth && confirmations <= funding_depth
            }) =>
            {
                if historic.is_some_and(|previous| previous != block.to_string()) {
                    pause_first_redeem(journal, agreement)?;
                    return Ok(RedeemDispatchStatus::RevalidationRequired);
                }
                if historic.is_none() {
                    let mut latest = state;
                    latest["first_redeem_confirmation"] = json!({
                        "agreement_id":terms.agreement_id(),"txid":txid,"block_hash":block,
                        "tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),
                        "confirmations":confirmations.to_string(),
                    });
                    journal.commit(trade, revision, &latest, &[])?;
                }
                return Ok(RedeemDispatchStatus::Confirmed);
            }
            TransactionLocation::Mempool if historic.is_none() => {
                return Ok(RedeemDispatchStatus::InMempool)
            }
            _ => {}
        }
    }
    if historic.is_some() {
        pause_first_redeem(journal, agreement)?;
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    let action = ElectrumAction::FirstRedeem;
    if let Some(receipt) = action
        .blocking_receipt(&state, approve.is_some())?
        .or(ElectrumAction::EmergencyFirstRedeem.prior_receipt(&state)?)
    {
        return Ok(match receipt {
            ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
            ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        });
    }
    let Some(approve) = approve else {
        return Ok(RedeemDispatchStatus::NotFound);
    };
    let Some((original, _, funding_depth)) = funding else {
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    };
    if !observation.available
        || observation.spender.is_some()
        || funding_depth < depth
        || crate::mixed_spend_history_needs_pause(&state)
    {
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    if fee > max_fee_sat || journal.checkpoint.is_none() {
        return Err(StageFundingError::LocalPolicy);
    }
    let tip_hash = tip
        .tip_hash
        .parse()
        .map_err(|_| StageFundingError::Backend)?;
    if !approve(&ElectrumFirstRedeemDispatchReview {
        trade_id: trade.to_owned(),
        txid,
        wtxid: signed.compute_wtxid(),
        fee_sat: fee,
        tip_hash,
    }) {
        return Ok(RedeemDispatchStatus::Rejected);
    }
    let recheck = || {
        let checked = backend
            .observe_script_outpoint_at(point, &expected.script_pubkey, Some(tip_hash))
            .map_err(|_| StageFundingError::Backend)?;
        if !checked.path.tip_observation().same_chain_state(tip)
            || !checked.available
            || checked.spender.is_some()
            || !checked.funding.is_some_and(|row| {
                row.location == original.location && row.transaction == original.transaction
            })
            || !tip.is_fresh(crate::control_utc(0)?, 30)
        {
            return Err(StageFundingError::Backend);
        }
        Ok(())
    };
    recheck()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision,
            state: &state,
            backend,
            signed: &signed,
            tip,
            opposite_tip: None,
            now_utc: crate::control_utc(0)?,
        },
        recheck,
    )?;
    Ok(match receipt {
        ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
    })
}

enum RedeemReplacementDispatch<'a> {
    Observe,
    First(u64),
    Second {
        first: &'a ElectrumBackend,
        policy: &'a LocalRevealDispatchPolicy,
    },
}

fn dispatch_electrum_redeem_replacement(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    watch_leg: WatchLeg,
    dispatch: RedeemReplacementDispatch<'_>,
    approve: impl FnOnce(Txid, Wtxid, u64, BlockHash, Option<BlockHash>) -> bool,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let first_leg = matches!(watch_leg, WatchLeg::First);
    let (point, leg, leg_name, queued, replacements, confirmation, history, baseline, action) =
        if first_leg {
            crate::validate_queued_first_redeem_record(trade, &state)?;
            crate::validate_first_redeem_replacements_record(&state)?;
            (
                load_peer_first_funding_outpoint(journal, agreement)?,
                terms.first(),
                "first",
                "queued_first_redeem",
                "first_redeem_replacements",
                "first_redeem_confirmation",
                "first_redeem_confirmed_blocks",
                peer_first_funding_confirmation_baseline(&state),
                ElectrumAction::FirstRedeemReplacement,
            )
        } else {
            crate::validate_queued_second_redeem_record(trade, &state)?;
            crate::validate_second_redeem_replacements_record(trade, &state)?;
            (
                load_peer_second_funding_outpoint(journal, agreement)?
                    .ok_or(StageFundingError::State)?,
                terms.second(),
                "second",
                "queued_second_redeem",
                "second_redeem_replacements",
                "second_redeem_confirmation",
                "second_redeem_confirmed_blocks",
                peer_second_funding_confirmation_baseline(&state),
                ElectrumAction::SecondRedeemReplacement,
            )
        };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let pause = |journal: &mut Journal| {
        mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })
    };
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let candidates = std::iter::once(&state[queued])
        .chain(
            state[replacements]
                .as_array()
                .ok_or(StageFundingError::State)?,
        )
        .map(|record| {
            let raw = record["raw_hex"].as_str().ok_or(StageFundingError::State)?;
            let signed: Transaction =
                deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
                    .map_err(|_| StageFundingError::State)?;
            let payout = signed.output.first().ok_or(StageFundingError::State)?;
            let fee = leg
                .amount
                .checked_sub(payout.value.to_sat())
                .ok_or(StageFundingError::State)?;
            if hex::encode(serialize(&signed)) != raw
                || payout.script_pubkey != leg.payout_script
                || payout.value.to_sat() < leg.min_net_amount
                || !(1..=leg.fee_cap).contains(&fee)
            {
                return Err(StageFundingError::State);
            }
            leg.htlc
                .verify_signed_spend(&signed, point, &expected, false)?;
            Ok((signed, fee))
        })
        .collect::<Result<Vec<_>, StageFundingError>>()?;
    let [older @ .., (previous, previous_fee), (signed, fee)] = candidates.as_slice() else {
        return Err(StageFundingError::State);
    };
    let txid = signed.compute_txid();
    let observation = backend
        .observe_script_outpoint(point, &expected.script_pubkey)
        .map_err(|_| StageFundingError::Backend);
    let observation = match observation {
        Ok(observation) => observation,
        Err(error) => {
            pause(journal)?;
            return Err(error);
        }
    };
    let funding = observation.funding.as_ref().and_then(|row| {
        if let TransactionLocation::Confirmed {
            block,
            confirmations,
        } = row.location
        {
            (row.transaction.output.get(point.vout as usize) == Some(&expected)).then_some((
                row,
                block,
                confirmations,
            ))
        } else {
            None
        }
    });
    let depth = redeem_confirmation_floor(agreement, &leg.chain_profile)?;
    if baseline.is_some_and(|historical| {
        funding.is_none_or(|(_, block, _)| block.to_string() != historical)
    }) {
        pause(journal)?;
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    let seen = observation
        .spender
        .as_ref()
        .map(|spender| &spender.transaction);
    let same_candidate = |tx: &Transaction| candidates.iter().any(|(candidate, _)| candidate == tx);
    let confirmed = seen.and_then(|seen| {
        if let TransactionLocation::Confirmed {
            block,
            confirmations,
        } = seen.location
        {
            (same_candidate(&seen.transaction)
                && funding.is_some_and(|(_, _, funding_depth)| {
                    funding_depth >= depth && confirmations <= funding_depth
                }))
            .then_some((seen.transaction.compute_txid(), block))
        } else {
            None
        }
    });
    let matches_confirmation = |known_txid: &str, known_block: &Value| {
        confirmed.is_some_and(|(txid, block)| {
            txid.to_string() == known_txid && known_block == &block.to_string()
        })
    };
    let lost = state[history].as_object().is_some_and(|rows| {
        rows.iter()
            .any(|(txid, block)| !matches_confirmation(txid, block))
    }) || state[confirmation]["txid"]
        .as_str()
        .is_some_and(|txid| !matches_confirmation(txid, &state[confirmation]["block_hash"]))
        || (!first_leg && confirmed.is_none() && state.get("second_redeem_orphaned").is_some());
    if confirmed.is_some()
        || lost
        || seen.is_some_and(|row| matches!(row.location, TransactionLocation::Confirmed { .. }))
    {
        persist_redeem_lineage(
            journal,
            trade,
            leg_name,
            history,
            confirmed,
            lost || confirmed.is_none(),
        )?;
        return Ok(
            if lost || confirmed.is_none() || state["watch_reorg_pending"][leg_name] == true {
                RedeemDispatchStatus::RevalidationRequired
            } else {
                RedeemDispatchStatus::Confirmed
            },
        );
    }
    if seen.is_some_and(|row| row.transaction == *signed) {
        return Ok(RedeemDispatchStatus::InMempool);
    }
    if let Some(seen) = seen.filter(|row| row.transaction != *previous) {
        return Ok(if older.iter().any(|(tx, _)| *tx == seen.transaction) {
            RedeemDispatchStatus::OlderCandidateInMempool
        } else {
            RedeemDispatchStatus::ConflictingMempoolSpend
        });
    }
    if let Some(receipt) = action.blocking_receipt(
        &state,
        !matches!(dispatch, RedeemReplacementDispatch::Observe),
    )? {
        return Ok(match receipt {
            ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
            ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        });
    }
    if seen.is_none() {
        return Ok(RedeemDispatchStatus::NotFound);
    }
    let (max_fee_sat, min_depth, max_age, opposite) = match dispatch {
        RedeemReplacementDispatch::Observe => {
            return Ok(RedeemDispatchStatus::OlderCandidateInMempool)
        }
        RedeemReplacementDispatch::First(max_fee_sat) => (max_fee_sat, depth, 30, None),
        RedeemReplacementDispatch::Second { first, policy } => {
            if !second_redeem_has_public_evidence(&state)
                || terms.first().amount > policy.max_first_amount
                || leg.amount > policy.max_second_amount
            {
                return Err(StageFundingError::LocalPolicy);
            }
            (
                policy.max_redeem_fee_sat,
                depth.max(u64::from(policy.reveal.second.min_confirmations)),
                policy.reveal.second.max_age.min(30),
                Some(first),
            )
        }
    };
    let Some((original, funding_block, funding_depth)) = funding else {
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    };
    if funding_depth < min_depth
        || observation.available
        || state["recovery_only"] == true
        || ["first", "second"].into_iter().any(|name| {
            (!first_leg || name == leg_name)
                && (state["watch_reorg_pending"][name] == true
                    || state["settlement_observation_fault"][name] == true)
        })
        || (!first_leg
            && (state["funding_cancel_requested"] == true
                || state.get("local_abort_event").is_some()
                || state.get("peer_abort_event").is_some()))
        || crate::mixed_spend_history_needs_pause(&state)
    {
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    if *fee > max_fee_sat
        || journal.checkpoint.is_none()
        || u128::from(*fee) * previous.vsize() as u128
            <= u128::from(*previous_fee) * signed.vsize() as u128
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let tip = observation.path.tip_observation();
    let tip_hash = tip
        .tip_hash
        .parse()
        .map_err(|_| StageFundingError::Backend)?;
    let opposite = opposite
        .map(|source| {
            source
                .tip_position()
                .map(|tip| (source, tip))
                .map_err(|_| StageFundingError::Backend)
        })
        .transpose()?;
    let opposite_tip = opposite
        .as_ref()
        .map(|(_, (_, header))| header.block_hash());
    if !approve(txid, signed.compute_wtxid(), *fee, tip_hash, opposite_tip) {
        return Ok(RedeemDispatchStatus::Rejected);
    }
    let recheck = || {
        let (path, output) = backend
            .observe_confirmed_htlc_output_with_pending_spender(
                point,
                Some(original.transaction.compute_wtxid()),
                &expected,
                min_depth,
                max_age,
                previous,
            )
            .map_err(|_| StageFundingError::Backend)?;
        if !path.tip_observation().same_chain_state(tip)
            || output.inclusion().block_hash != funding_block
            || output.inclusion().confirmations != funding_depth
            || !tip.is_fresh(crate::control_utc(0)?, max_age)
        {
            return Err(StageFundingError::Backend);
        }
        if let Some((source, position)) = &opposite {
            if source
                .tip_position()
                .map_err(|_| StageFundingError::Backend)?
                != *position
            {
                return Err(StageFundingError::Backend);
            }
        }
        Ok(())
    };
    recheck()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision,
            state: &state,
            backend,
            signed,
            tip,
            opposite_tip,
            now_utc: crate::control_utc(0)?,
        },
        recheck,
    )?;
    Ok(match receipt {
        ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
    })
}

fn prepare_recovered_regtest_redeem_replacement<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: RegtestRecoverySource<'_>,
    pricing: RedeemReplacementPricing,
    first_leg: bool,
    signer: F,
) -> Result<FirstRedeemReplacementPreparationStatus, StageFundingError>
where
    F: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
        ObservedSpendRequest<'_>,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    use FirstRedeemReplacementPreparationStatus as Status;

    let (max_fee_sat, min_fee_increment_sat) = match pricing {
        RedeemReplacementPricing::Fixed { fee_sat, policy }
            if (1..=2_100_000_000_000_000).contains(&policy.max_fee_sat)
                && (1..=policy.max_fee_sat).contains(&policy.min_fee_increment_sat)
                && (1..=policy.max_fee_sat).contains(&fee_sat) =>
        {
            (policy.max_fee_sat, policy.min_fee_increment_sat)
        }
        RedeemReplacementPricing::Estimate(policy) if policy.is_valid() => (
            policy.quote_policy.max_fee_sat,
            policy.min_fee_increment_sat,
        ),
        _ => return Err(StageFundingError::LocalPolicy),
    };
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let (leg, watch_leg, name, role, queued, replacements, confirmation, confirmed_blocks) =
        if first_leg {
            (
                terms.first(),
                WatchLeg::First,
                "first",
                "Participant",
                "queued_first_redeem",
                "first_redeem_replacements",
                "first_redeem_confirmation",
                "first_redeem_confirmed_blocks",
            )
        } else {
            (
                terms.second(),
                WatchLeg::Second,
                "second",
                "Initiator",
                "queued_second_redeem",
                "second_redeem_replacements",
                "second_redeem_confirmation",
                "second_redeem_confirmed_blocks",
            )
        };
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != role
        || state["funding_released"] != true
        || if first_leg {
            state.get("observed_secret").is_none()
        } else {
            !second_redeem_has_public_evidence(&state)
        }
    {
        return Err(StageFundingError::State);
    }
    let Some(initial) = state.get(queued) else {
        return Ok(Status::NoCandidates);
    };
    if state["watch_reorg_pending"][name] == true
        || state["settlement_observation_fault"][name] == true
        || crate::mixed_spend_history_needs_pause(&state)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    if state.get(confirmation).is_some() || state.get(confirmed_blocks).is_some() {
        return Ok(Status::Observed(RedeemDispatchStatus::RevalidationRequired));
    }
    let RegtestRecoverySource::Electrum(backend) = source;
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let outcome = (|| {
        let outpoint = if first_leg {
            load_peer_first_funding_outpoint(journal, agreement)?
        } else {
            load_peer_second_funding_outpoint(journal, agreement)?
                .ok_or(StageFundingError::State)?
        };
        let previous = state[replacements]
            .as_array()
            .and_then(|items| items.last())
            .unwrap_or(initial);
        let previous_raw = previous["raw_hex"]
            .as_str()
            .ok_or(StageFundingError::State)?;
        let previous_tx: Transaction =
            deserialize(&hex::decode(previous_raw).map_err(|_| StageFundingError::State)?)
                .map_err(|_| StageFundingError::State)?;
        let previous_txid = previous_tx.compute_txid();
        let expected = TxOut {
            value: Amount::from_sat(leg.amount),
            script_pubkey: leg.htlc.script_pubkey(),
        };
        let payout = previous_tx.output.first().ok_or(StageFundingError::State)?;
        let previous_fee = leg
            .amount
            .checked_sub(payout.value.to_sat())
            .ok_or(StageFundingError::State)?;
        if previous["txid"] != previous_txid.to_string()
            || hex::encode(serialize(&previous_tx)) != previous_raw
            || payout.script_pubkey != leg.payout_script
            || payout.value.to_sat() < leg.min_net_amount
            || !(1..=leg.fee_cap).contains(&previous_fee)
        {
            return Err(StageFundingError::State);
        }
        leg.htlc
            .verify_signed_spend(&previous_tx, outpoint, &expected, false)?;

        let observed = backend
            .observe_script_transaction(previous_txid, &expected.script_pubkey)
            .map_err(|_| StageFundingError::Backend)?;
        match &observed.state {
            TransactionPollState::Mempool(row) if row.transaction == previous_tx => {}
            TransactionPollState::Confirmed { observation, .. }
                if observation.transaction == previous_tx =>
            {
                return Ok(Status::Observed(RedeemDispatchStatus::Confirmed));
            }
            TransactionPollState::NotFound => return Ok(Status::ExistingCandidate),
            _ => return Err(StageFundingError::Backend),
        }
        let minimum_depth = terms.terms()["risk"]["chains"]
            .as_array()
            .and_then(|rows| {
                rows.iter()
                    .find(|row| row["chain_profile"] == leg.chain_profile)
            })
            .and_then(|row| purity_wire::uint(&row["min_confirmations"]).ok())
            .ok_or(StageFundingError::State)?;
        let confirm = |wtxid| {
            backend
                .observe_confirmed_htlc_output_with_pending_spender(
                    outpoint,
                    wtxid,
                    &expected,
                    minimum_depth,
                    30,
                    &previous_tx,
                )
                .map_err(|_| StageFundingError::Backend)
        };
        let (path, output) = confirm(None)?;
        let historical = if first_leg {
            peer_first_funding_confirmation_baseline(&state)
        } else {
            peer_second_funding_confirmation_baseline(&state)
        };
        if !path
            .tip_observation()
            .same_chain_state(observed.path.tip_observation())
            || historical.is_some_and(|block| block != output.inclusion().block_hash.to_string())
        {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        let max_fee_sat = max_fee_sat.min(leg.fee_cap);
        let minimum_fee = previous_fee
            .checked_add(min_fee_increment_sat)
            .filter(|minimum| *minimum <= max_fee_sat)
            .ok_or(StageFundingError::LocalPolicy)?;
        let quote_fee = |observation: &FeeObservation, policy, now_utc| {
            quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
                observation,
                current_tip: path.tip_observation(),
                htlc: &leg.htlc,
                outpoint,
                amount_sat: leg.amount,
                destination: &leg.payout_script,
                policy,
                now_utc,
            })
        };
        let (fee, now_utc, estimate) = match pricing {
            RedeemReplacementPricing::Fixed { fee_sat, .. } => {
                (fee_sat, crate::control_utc(0)?, None)
            }
            RedeemReplacementPricing::Estimate(local) => {
                let policy = LocalFirstRedeemFeeQuotePolicy {
                    max_fee_sat,
                    min_net_amount_sat: local
                        .quote_policy
                        .min_net_amount_sat
                        .max(leg.min_net_amount),
                    ..local.quote_policy
                };
                let observation = backend
                    .estimate_fee(policy.target_blocks, &leg.chain_profile)
                    .map_err(|_| StageFundingError::Backend)?;
                if observation.estimate.is_none() {
                    return Err(StageFundingError::LocalPolicy);
                }
                let now_utc = crate::control_utc(0)?;
                let fee = quote_fee(&observation, policy, now_utc)?;
                (fee, now_utc, Some((observation, policy)))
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
        if fee < minimum_fee {
            return Ok(Status::NoBumpNeeded);
        }
        let local = crate::verify_ready_event(&state["ready_event"], trade)?;
        let peer = crate::verify_ready_event(&state["peer_ready_event"], trade)?;
        let created = |event: &purity_wire::VerifiedEvent| {
            purity_wire::uint(&event.value()["created_at"]).map_err(|_| StageFundingError::State)
        };
        let at = created(&local)?.max(created(&peer)?);
        let ready = if first_leg {
            agreement.validate_ready_pair(&peer, &local, at)?
        } else {
            agreement.validate_ready_pair(&local, &peer, at)?
        };
        let unsigned =
            leg.htlc
                .spend(outpoint, leg.amount, leg.payout_script.clone(), fee, false)?;
        let request = ObservedSpendRequest {
            agreement,
            ready: &ready,
            first_leg,
            refund: false,
            output: &output,
            current_path: &path,
            local_identity: local.author(),
            now_utc,
            unsigned_tx: &unsigned,
            local_fee_cap: max_fee_sat,
        };
        let signature = sign_observed_regtest_htlc_spend_with(request, signer)?;
        let mut sized = unsigned.clone();
        sized.input[0].witness = Witness::from_slice(&[
            signature.to_vec(),
            vec![0; 32],
            vec![1],
            leg.htlc.script().as_bytes().to_vec(),
        ]);
        if u128::from(fee) * previous_tx.vsize() as u128
            <= u128::from(previous_fee) * sized.vsize() as u128
        {
            return Err(StageFundingError::LocalPolicy);
        }
        let (current_path, current_output) = confirm(Some(output.funding_wtxid()))?;
        let now_utc = crate::control_utc(0)?;
        if !current_path
            .tip_observation()
            .same_chain_state(path.tip_observation())
            || current_output.inclusion() != output.inclusion()
            || !output.is_fresh(now_utc)
            || estimate
                .as_ref()
                .map(|(observation, policy)| quote_fee(observation, *policy, now_utc))
                .transpose()?
                .is_some_and(|current| current != fee)
        {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        let replacement = LocalRedeemReplacementPolicy {
            max_fee_sat,
            min_fee_increment_sat,
        };
        let request = ObservedSpendRequest { now_utc, ..request };
        if first_leg {
            let second_outpoint = owned_frozen_regtest_htlc_outpoint(journal, agreement)?;
            queue_observed_regtest_first_redeem_replacement_with(
                journal,
                revision,
                second_outpoint,
                request,
                replacement,
                |_, _, _| Ok(signature),
            )
        } else {
            queue_observed_regtest_second_redeem_replacement_with(
                journal,
                revision,
                request,
                replacement,
                |_, _, _| Ok(signature),
            )
        }
        .map(Status::Queued)
    })();
    if matches!(
        outcome,
        Err(StageFundingError::Backend | StageFundingError::Binding(Error::Risk))
    ) {
        mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })?;
    }
    outcome
}

/// Advances one durable participant recovery step. A newly observed secret is
/// committed before signing, and a queued redeem is reconciled without signing
/// again. The application must prepare a fresh, locally approved first-leg
/// spend through `queue_observed_regtest_first_redeem_with_backend`.
pub fn advance_regtest_participant_recovery<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    second_outpoint: OutPoint,
    second_backend: Option<&ElectrumBackend>,
    first_backend: &ElectrumBackend,
    max_blocks: u64,
    prepare_redeem: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    advance_regtest_participant_recovery_with_policy(
        journal,
        ParticipantRecoveryContext {
            agreement,
            second_outpoint,
            second_backend,
            first_backend,
            max_blocks,
            interval: Duration::from_millis(1),
        },
        prepare_redeem,
    )
}

fn advance_regtest_participant_recovery_with_policy<F>(
    journal: &mut Journal,
    context: ParticipantRecoveryContext<'_>,
    prepare_redeem: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    F: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let ParticipantRecoveryContext {
        agreement,
        second_outpoint,
        second_backend,
        first_backend,
        max_blocks,
        ..
    } = context;
    if !(1..=128).contains(&max_blocks) {
        return Err(StageFundingError::State);
    }
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    if first_backend.bound_runtime_profile_id() != terms.first().chain_profile
        || second_backend.is_some_and(|backend| {
            backend.bound_runtime_profile_id() != terms.second().chain_profile
        })
    {
        return Err(StageFundingError::Backend);
    }
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
    {
        return Err(StageFundingError::State);
    }
    if state.get("observed_secret").is_some() {
        if let Some(backend) = second_backend {
            match reconcile_regtest_observed_secret_source(
                journal,
                agreement,
                second_outpoint,
                backend,
            ) {
                Ok(_) | Err(StageFundingError::Backend) => {}
                Err(error) => return Err(error),
            }
        }
    }
    let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state.get("queued_first_redeem").is_some() {
        load_regtest_observed_secret(journal, agreement, second_outpoint)?;
        return reconcile_queued_regtest_first_redeem(journal, agreement, first_backend)
            .map(ParticipantRecoveryStatus::Redeem);
    }
    if state.get("observed_secret").is_some() {
        let recovered = load_regtest_observed_secret(journal, agreement, second_outpoint)?;
        let txid = match prepare_redeem(journal, revision) {
            Ok(txid) => txid,
            Err(error) => {
                if matches!(
                    error,
                    StageFundingError::Backend | StageFundingError::Binding(Error::Risk)
                ) {
                    mark_watch_fault(journal, agreement, WatchLeg::First).map_err(|fault| {
                        match fault {
                            WatchError::Journal(journal) => StageFundingError::Journal(journal),
                            _ => StageFundingError::State,
                        }
                    })?;
                }
                return Err(error);
            }
        };
        let (queued_revision, queued) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
        let action_id = format!("redeem:{txid}");
        let action = journal
            .pending(trade_id)?
            .into_iter()
            .find(|action| action.id == action_id)
            .ok_or(StageFundingError::State)?;
        if queued_revision <= revision
            || queued["queued_first_redeem"]["txid"] != txid.to_string()
            || queued["queued_first_redeem"]["source_txid"] != recovered.source_txid.to_string()
            || action.payload["type"] != "BROADCAST_REDEEM"
            || action.payload["txid"] != txid.to_string()
            || action.payload["raw_hex"] != queued["queued_first_redeem"]["raw_hex"]
        {
            return Err(StageFundingError::State);
        }
        return Ok(ParticipantRecoveryStatus::Queued(txid));
    }
    let second_backend = second_backend.ok_or(StageFundingError::State)?;
    let found = run_regtest_secret_watch_loop(
        journal,
        agreement,
        second_outpoint,
        second_backend,
        max_blocks,
        Duration::from_millis(1),
        |_| true,
    )?;
    Ok(if found {
        ParticipantRecoveryStatus::SecretRecorded
    } else {
        ParticipantRecoveryStatus::Watching
    })
}

/// Repeats durable participant recovery steps. The application supplies a
/// fresh first-leg spend approval when the secret has been recorded; backend
/// outages are retried. A first-leg risk failure after the secret is already
/// recorded is also retried without signing until fresh proof succeeds.
pub fn run_regtest_participant_recovery_loop<P, F>(
    journal: &mut Journal,
    context: ParticipantRecoveryContext<'_>,
    mut prepare_redeem: P,
    mut on_step: F,
) -> Result<ParticipantRecoveryStatus, StageFundingError>
where
    P: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    F: FnMut(&Result<ParticipantRecoveryStatus, StageFundingError>) -> bool,
{
    if context.interval.is_zero() {
        return Err(StageFundingError::State);
    }
    loop {
        let result = advance_regtest_participant_recovery_with_policy(
            journal,
            context,
            |journal, revision| prepare_redeem(journal, revision),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) => {
                if stop {
                    return Err(error);
                }
                let recoverable_first_risk =
                    if matches!(error, StageFundingError::Binding(Error::Risk)) {
                        let (_, state) = journal
                            .load(context.agreement.validated().trade_id())?
                            .ok_or(StageFundingError::State)?;
                        state.get("observed_secret").is_some()
                            && state["watch_reorg_pending"]["first"] == true
                    } else {
                        false
                    };
                if !matches!(error, StageFundingError::Backend) && !recoverable_first_risk {
                    return Err(error);
                }
                std::thread::sleep(context.interval);
            }
            _ => std::thread::sleep(context.interval),
        }
    }
}

pub fn reconcile_queued_regtest_first_redeem<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = source.into();
    reconcile_or_dispatch_first_redeem_with_electrum(
        journal,
        agreement,
        backend,
        2_100_000_000_000_000,
        None::<fn(&ElectrumFirstRedeemDispatchReview) -> bool>,
    )
}

fn persist_redeem_lineage(
    journal: &mut Journal,
    trade_id: &str,
    leg_name: &str,
    confirmed_key: &str,
    confirmation: Option<(Txid, BlockHash)>,
    mut pause: bool,
) -> Result<(), StageFundingError> {
    journal.current_writer()?;
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let mut changed = false;
    if let Some((txid, block)) = confirmation {
        let known = &state[confirmed_key][txid.to_string()];
        if known.is_null() {
            if !state[confirmed_key].is_object() {
                state[confirmed_key] = json!({});
            }
            state[confirmed_key][txid.to_string()] = block.to_string().into();
            changed = true;
        } else if known != &block.to_string() {
            pause = true;
        }
        let original_confirmation = state[if leg_name == "first" {
            "first_redeem_confirmation"
        } else {
            "second_redeem_confirmation"
        }]["txid"]
            .as_str();
        if state[confirmed_key]
            .as_object()
            .is_some_and(|records| records.len() > 1)
            || original_confirmation.is_some_and(|known| known != txid.to_string())
        {
            pause = true;
        }
    }
    if pause && state["watch_reorg_pending"][leg_name] != true {
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = json!({});
        }
        state["watch_reorg_pending"][leg_name] = true.into();
        changed = true;
    }
    if changed {
        journal.commit(trade_id, revision, &state, &[])?;
    }
    journal.current_writer()?;
    Ok(())
}

/// Stores the evaluation against the caller's UTC observation. This does not
/// publish a secret; the dispatcher separately rechecks the actual send clock.
pub fn record_regtest_reveal_dispatch_review(
    journal: &mut Journal,
    request: SecondRedeemDispatchRequest<'_>,
    now: u64,
) -> Result<Value, StageFundingError> {
    ensure_signed_transcript(journal, request.agreement)?;
    let terms = request.agreement.validated();
    let proof = request.evidence;
    if proof.first_tip != proof.first.tip
        || proof.second_tip != proof.second.tip
        || proof.policy.latest_reveal > terms.latest_reveal_utc()
        || proof.policy.max_clock_uncertainty == 0
        || proof.policy.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| StageFundingError::State)?
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    evaluate_reveal(
        &proof.policy,
        &proof.first,
        &proof.second,
        proof.utc_lower,
        proof.utc_upper,
    )?;
    check_live_reveal_time(proof, now)?;
    for (name, leg, output, path, evidence, policy) in [
        (
            "first",
            terms.first(),
            request.first_output,
            request.current_first,
            &proof.first,
            &proof.policy.first,
        ),
        (
            "second",
            terms.second(),
            request.second_output,
            request.current_second,
            &proof.second,
            &proof.policy.second,
        ),
    ] {
        check_reveal_chain(terms.terms(), name, leg, output, path, evidence, policy)?;
    }
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_first,
        request.current_second,
    )?;
    ensure_watch_caught_up(
        journal,
        terms.trade_id(),
        request.current_first,
        request.current_second,
    )?;
    let (revision, mut state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let txid = state["queued_second_redeem"]["txid"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let action_id = format!("second-redeem:{txid}");
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state["secret_exposure_possible"] != true
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || owned_frozen_regtest_htlc_outpoint(journal, request.agreement)?
            != request.first_output.outpoint()
        || state["queued_second_redeem"]["second_outpoint"]
            != request.second_output.outpoint().to_string()
        || !journal.has_unacked_action(terms.trade_id(), &action_id)?
    {
        return Err(StageFundingError::State);
    }
    let review = json!({"version":"1", "agreement_id":terms.agreement_id(),
        "action_id":action_id, "evaluated_at_utc":now.to_string(), "risk_evidence":proof});
    if state["reveal_dispatch_reviews"]
        .as_array()
        .and_then(|reviews| reviews.last())
        == Some(&review)
    {
        return Ok(review);
    }
    if state.get("reveal_dispatch_reviews").is_none() {
        state["reveal_dispatch_reviews"] = json!([]);
    }
    state["reveal_dispatch_reviews"]
        .as_array_mut()
        .ok_or(StageFundingError::State)?
        .push(review.clone());
    journal.commit(terms.trade_id(), revision, &state, &[])?;
    Ok(review)
}

pub fn reconcile_queued_regtest_second_redeem<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    second_backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let source = second_backend.into();
    if state.get("second_redeem_replacements").is_some() {
        return dispatch_electrum_redeem_replacement(
            journal,
            agreement,
            source.backend(),
            WatchLeg::Second,
            RedeemReplacementDispatch::Observe,
            |_, _, _, _, _| false,
        );
    }
    let queued = state
        .get("queued_second_redeem")
        .ok_or(StageFundingError::State)?;
    let txid = Txid::from_str(queued["txid"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let outpoint = OutPoint::from_str(
        queued["second_outpoint"]
            .as_str()
            .ok_or(StageFundingError::State)?,
    )
    .map_err(|_| StageFundingError::State)?;
    let raw = queued["raw_hex"].as_str().ok_or(StageFundingError::State)?;
    let bytes = hex::decode(raw).map_err(|_| StageFundingError::State)?;
    let signed: Transaction = deserialize(&bytes).map_err(|_| StageFundingError::State)?;
    let leg = terms.second();
    let output = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    if queued["agreement_id"] != terms.agreement_id()
        || state["secret_exposure_possible"] != true
        || state["exposure_record"]["redeem_txid"] != txid.to_string()
        || signed.compute_txid() != txid
    {
        return Err(StageFundingError::State);
    }
    leg.htlc
        .verify_signed_spend(&signed, outpoint, &output, false)?;
    let mark_fault = |journal: &mut Journal| {
        mark_watch_fault(journal, agreement, WatchLeg::Second).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })
    };
    let RegtestRecoverySource::Electrum(backend) = source;
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        mark_fault(journal)?;
        return Err(StageFundingError::Backend);
    }
    let action_id = format!("second-redeem:{txid}");
    let mut public_mempool_tip = None;
    let mut observe = |action: Option<&Action>| {
        if let Some(action) = action {
            if action.payload.as_object().map(|v| v.len()) != Some(3)
                || action.payload["type"] != "BROADCAST_SECOND_REDEEM"
                || action.payload["txid"] != txid.to_string()
                || action.payload["raw_hex"] != raw
            {
                return Err(StageFundingError::State);
            }
        }
        let poll = backend
            .observe_script_transaction(txid, &output.script_pubkey)
            .map_err(|_| StageFundingError::Backend)?;
        match poll.state {
            TransactionPollState::Confirmed { observation, .. } => {
                if serialize(&observation.transaction) != bytes {
                    return Err(StageFundingError::State);
                }
                let TransactionLocation::Confirmed {
                    block,
                    confirmations,
                } = observation.location
                else {
                    return Err(StageFundingError::State);
                };
                let tip = poll.path.tip_observation();
                Ok((
                    RedeemDispatchStatus::Confirmed,
                    Some((
                        block.to_string(),
                        tip.tip_hash.clone(),
                        tip.height,
                        confirmations,
                    )),
                ))
            }
            TransactionPollState::Mempool(observation) => {
                if serialize(&observation.transaction) != bytes {
                    return Err(StageFundingError::State);
                }
                public_mempool_tip = Some(poll.path.tip_observation().clone());
                Ok((RedeemDispatchStatus::InMempool, None))
            }
            TransactionPollState::Orphaned(_) => Err(StageFundingError::Backend),
            TransactionPollState::NotFound => Ok((RedeemDispatchStatus::NotFound, None)),
        }
    };
    journal.current_writer()?;
    let observed = if state["recovery_only"] == true {
        Some(observe(None))
    } else {
        journal
            .pending(trade_id)?
            .into_iter()
            .find(|action| action.id == action_id)
            .map(|action| observe(Some(&action)))
    };
    journal.current_writer()?;
    let (status, current_confirmation) = match observed {
        Some(Ok(observed)) => observed,
        Some(Err(error @ (StageFundingError::Backend | StageFundingError::State))) => {
            mark_fault(journal)?;
            return Err(error);
        }
        Some(Err(error)) => return Err(error),
        None => return Ok(RedeemDispatchStatus::NoPending),
    };
    if state["recovery_only"] != true {
        if let Some(tip) = public_mempool_tip {
            let (revision, _) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| StageFundingError::State)?
                .as_secs();
            journal.record_second_redeem_publication(trade_id, revision, &tip, now)?;
        }
    }
    if let Some((block, tip_hash, tip_height, confirmations)) = &current_confirmation {
        if state.get("second_redeem_confirmation").is_none() {
            let (revision, mut latest) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
            if latest.get("second_redeem_confirmation").is_none() {
                latest["second_redeem_confirmation"] = json!({
                    "agreement_id":terms.agreement_id(),
                    "txid":txid.to_string(),
                    "block_hash":block,
                    "tip_hash":tip_hash,
                    "tip_height":tip_height.to_string(),
                    "confirmations":confirmations.to_string(),
                });
                journal.commit(trade_id, revision, &latest, &[])?;
            }
        }
    }
    if state["second_redeem_confirmation"]["block_hash"]
        .as_str()
        .is_some_and(|historical| {
            current_confirmation
                .as_ref()
                .is_none_or(|(block, ..)| block != historical)
        })
        || (current_confirmation.is_none() && state.get("second_redeem_orphaned").is_some())
    {
        mark_fault(journal)?;
    }
    Ok(status)
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ElectrumSecondRedeemDispatchReview {
    pub trade_id: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub fee_sat: u64,
    pub first_tip: BlockHash,
    pub second_tip: BlockHash,
}

/// Reconciles an existing Initiator redeem and requires separate approval for
/// a first Electrum submission. The preimage stays local until that submission.
pub fn dispatch_queued_regtest_second_redeem_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    [first, second]: [&ElectrumBackend; 2],
    policy: &LocalRevealDispatchPolicy,
    approve: impl FnOnce(&ElectrumSecondRedeemDispatchReview) -> bool,
) -> Result<RedeemDispatchStatus, StageFundingError> {
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true || state.get("queued_second_redeem").is_none() {
        return Ok(RedeemDispatchStatus::NoPending);
    }
    if first.bound_runtime_profile_id() != terms.first().chain_profile
        || second.bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    if state.get("second_redeem_replacements").is_some() {
        return dispatch_electrum_redeem_replacement(
            journal,
            agreement,
            second,
            WatchLeg::Second,
            RedeemReplacementDispatch::Second { first, policy },
            |txid, wtxid, fee_sat, second_tip, first_tip| {
                first_tip.is_some_and(|first_tip| {
                    approve(&ElectrumSecondRedeemDispatchReview {
                        trade_id: trade.to_owned(),
                        txid,
                        wtxid,
                        fee_sat,
                        first_tip,
                        second_tip,
                    })
                })
            },
        );
    }
    let observed = reconcile_queued_regtest_second_redeem(journal, agreement, second)?;
    if observed != RedeemDispatchStatus::NotFound {
        return Ok(observed);
    }
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if ["first", "second"].into_iter().any(|leg| {
        state["watch_reorg_pending"][leg] == true
            || state["settlement_observation_fault"][leg] == true
    }) || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || crate::mixed_spend_history_needs_pause(&state)
    {
        return Ok(RedeemDispatchStatus::RevalidationRequired);
    }
    let action = ElectrumAction::SecondRedeem;
    if let Some(receipt) = action.blocking_receipt(&state, true)? {
        return Ok(match receipt {
            ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
            ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        });
    }
    let queued = &state["queued_second_redeem"];
    let raw = queued["raw_hex"].as_str().ok_or(StageFundingError::State)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let leg = terms.second();
    let payout = signed.output.first().ok_or(StageFundingError::State)?;
    let fee = leg
        .amount
        .checked_sub(payout.value.to_sat())
        .ok_or(StageFundingError::State)?;
    if journal.checkpoint.is_none()
        || terms.first().amount > policy.max_first_amount
        || leg.amount > policy.max_second_amount
        || !(1..=policy.max_redeem_fee_sat.min(leg.fee_cap)).contains(&fee)
        || payout.script_pubkey != leg.payout_script
        || payout.value.to_sat() < leg.min_net_amount
        || hex::encode(serialize(&signed)) != raw
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let targets = [first.into(), second.into()];
    let proof =
        observe_recovered_regtest_reveal_proof(journal, agreement, [first, second], policy)?;
    let request = SecondRedeemDispatchRequest {
        agreement,
        first_output: &proof.first_output,
        second_output: &proof.second_output,
        current_first: &proof.current_first,
        current_second: &proof.current_second,
        evidence: &proof.evidence,
    };
    leg.htlc.verify_signed_spend(
        &signed,
        proof.second_output.outpoint(),
        proof.second_output.output(),
        false,
    )?;
    let first_tip = proof.current_first.tip_observation();
    let second_tip = proof.current_second.tip_observation();
    let review = ElectrumSecondRedeemDispatchReview {
        trade_id: trade.to_owned(),
        txid: signed.compute_txid(),
        wtxid: signed.compute_wtxid(),
        fee_sat: fee,
        first_tip: first_tip
            .tip_hash
            .parse()
            .map_err(|_| StageFundingError::Backend)?,
        second_tip: second_tip
            .tip_hash
            .parse()
            .map_err(|_| StageFundingError::Backend)?,
    };
    if !approve(&review) {
        return Ok(RedeemDispatchStatus::Rejected);
    }
    recheck_regtest_reveal_outputs(targets, &proof)?;
    record_regtest_reveal_dispatch_review(journal, request, crate::control_utc(0)?)?;
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision,
            state: &state,
            backend: second,
            signed: &signed,
            tip: second_tip,
            opposite_tip: Some(review.first_tip),
            now_utc: crate::control_utc(0)?,
        },
        || recheck_regtest_reveal_outputs(targets, &proof),
    )?;
    Ok(match receipt {
        ElectrumReceipt::Accepted => RedeemDispatchStatus::BroadcastAccepted,
        ElectrumReceipt::Unknown => RedeemDispatchStatus::Unknown,
    })
}

fn observe_recovered_regtest_reveal_proof(
    journal: &Journal,
    agreement: &SignedAgreement,
    [first_backend, second_backend]: [&ElectrumBackend; 2],
    policy: &LocalRevealDispatchPolicy,
) -> Result<InitiatorRecoveryProof, StageFundingError> {
    let terms = agreement.validated();
    if policy.reveal.latest_reveal > terms.latest_reveal_utc()
        || policy.reveal.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| StageFundingError::State)?
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let first_outpoint = owned_frozen_regtest_htlc_outpoint(journal, agreement)?;
    let second_outpoint =
        load_peer_second_funding_outpoint(journal, agreement)?.ok_or(StageFundingError::State)?;
    let mut observations = Vec::new();
    for (leg_name, leg, outpoint, service, risk, fee_budget) in [
        (
            "first",
            terms.first(),
            first_outpoint,
            first_backend,
            &policy.reveal.first,
            policy.first_fee_budget_sat,
        ),
        (
            "second",
            terms.second(),
            second_outpoint,
            second_backend,
            &policy.reveal.second,
            policy.second_fee_budget_sat,
        ),
    ] {
        if fee_budget > leg.fee_cap
            || leg
                .amount
                .checked_sub(leg.min_net_amount)
                .is_none_or(|available| available < fee_budget)
        {
            return Err(StageFundingError::LocalPolicy);
        }
        if service.bound_runtime_profile_id() != leg.chain_profile {
            return Err(StageFundingError::Backend);
        }
        let (expected_witness, known_block) = if leg_name == "first" {
            let raw = state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?;
            let funding: Transaction =
                deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
                    .map_err(|_| StageFundingError::State)?;
            (
                Some(funding.compute_wtxid()),
                funding_confirmation_baseline(&state),
            )
        } else {
            (None, peer_second_funding_confirmation_baseline(&state))
        };
        let expected = TxOut {
            value: Amount::from_sat(leg.amount),
            script_pubkey: leg.htlc.script_pubkey(),
        };
        let (observed, output) = service
            .observe_confirmed_htlc_output(
                outpoint,
                expected_witness,
                &expected,
                u64::from(risk.min_confirmations),
                risk.max_age,
            )
            .map_err(|error| match error {
                LookupFailure::NotFound => StageFundingError::Binding(Error::Risk),
                _ => StageFundingError::Backend,
            })?;
        let inclusion = output.inclusion();
        if known_block.is_some_and(|hash| hash != inclusion.block_hash.to_string()) {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        let backend = RegtestRecoverySource::Electrum(service);
        let path = backend.funding_path(
            &leg.chain_profile,
            &state["watch_plan"][leg_name],
            Some(inclusion.height),
        )?;
        if !path
            .tip_observation()
            .same_chain_state(observed.tip_observation())
            || path.block_hash_at(inclusion.height) != Some(inclusion.block_hash)
        {
            return Err(StageFundingError::Backend);
        }
        let capabilities = backend.funding_capabilities(&path)?;
        let work = path
            .accumulated_work_from(inclusion.height)
            .ok_or(StageFundingError::Binding(Error::Risk))?
            .to_be_bytes();
        if work[..24].iter().any(|byte| *byte != 0) {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        let evidence = ChainEvidence {
            profile: hex::decode(&leg.chain_profile)
                .map_err(|_| StageFundingError::State)?
                .try_into()
                .map_err(|_| StageFundingError::State)?,
            tip: hex::decode(&path.tip_observation().tip_hash)
                .map_err(|_| StageFundingError::State)?
                .try_into()
                .map_err(|_| StageFundingError::State)?,
            funding_txid: outpoint.txid.to_byte_array(),
            funding_vout: outpoint.vout,
            observed_utc: output.checked_at_utc(),
            mtp: path.tip_observation().mtp,
            refund_locktime: purity_wire::uint(&terms.terms()[leg_name]["refund_locktime"])
                .map_err(|_| StageFundingError::State)?,
            confirmations: u32::try_from(inclusion.confirmations)
                .map_err(|_| StageFundingError::State)?,
            chainwork_delta: u64::from_be_bytes(
                work[24..]
                    .try_into()
                    .map_err(|_| StageFundingError::State)?,
            )
            .into(),
            unspent: true,
            mempool: capabilities.mempool_query,
            replacement_reliable: capabilities.rbf == RbfPolicy::Always,
            fee_reserve_sufficient: true,
        };
        check_reveal_chain(
            terms.terms(),
            leg_name,
            leg,
            &output,
            &path,
            &evidence,
            risk,
        )?;
        observations.push((path, output, evidence));
    }
    let (current_second, second_output, second_evidence) =
        observations.pop().ok_or(StageFundingError::State)?;
    let (current_first, first_output, first_evidence) =
        observations.pop().ok_or(StageFundingError::State)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    // The configured uncertainty contributes to both deadline and lock-gap budgets.
    let lower = now
        .checked_sub(policy.reveal.max_clock_uncertainty / 2)
        .ok_or(StageFundingError::LocalPolicy)?;
    let upper = lower
        .checked_add(policy.reveal.max_clock_uncertainty)
        .ok_or(StageFundingError::LocalPolicy)?;
    let evidence = evaluate_reveal(
        &policy.reveal,
        &first_evidence,
        &second_evidence,
        lower,
        upper,
    )?;
    Ok(InitiatorRecoveryProof {
        first_output,
        second_output,
        current_first,
        current_second,
        evidence,
    })
}

fn recheck_regtest_reveal_outputs(
    backends: [RegtestRecoverySource<'_>; 2],
    proof: &InitiatorRecoveryProof,
) -> Result<(), StageFundingError> {
    for (backend, output, path, risk) in [
        (
            backends[0],
            &proof.first_output,
            &proof.current_first,
            &proof.evidence.policy.first,
        ),
        (
            backends[1],
            &proof.second_output,
            &proof.current_second,
            &proof.evidence.policy.second,
        ),
    ] {
        backend.recheck_funding_output(
            output,
            path,
            u64::from(risk.min_confirmations),
            risk.max_age,
        )?;
    }
    backends[0].recheck_funding_tip(
        &proof.current_first.tip_observation().profile,
        &proof.current_first,
    )?;
    let now = crate::control_utc(0)?;
    check_live_reveal_time(&proof.evidence, now)?;
    if !proof.first_output.is_fresh(now) || !proof.second_output.is_fresh(now) {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    Ok(())
}

pub(super) fn second_redeem_has_public_evidence(state: &serde_json::Value) -> bool {
    let Some(queued) = state.get("queued_second_redeem") else {
        return false;
    };
    state["secret_exposure_possible"] == true
        && queued["agreement_id"].is_string()
        && queued["txid"].is_string()
        && state["exposure_record"]["agreement_id"] == queued["agreement_id"]
        && state["exposure_record"]["redeem_txid"] == queued["txid"]
        && [
            "second_redeem_confirmation",
            "second_redeem_orphaned",
            "second_redeem_publication",
        ]
        .iter()
        .any(|name| {
            state[*name]["agreement_id"] == queued["agreement_id"]
                && state[*name]["txid"] == queued["txid"]
        })
}

/// Observe the queued Initiator redeem or submit it after separate approval.
/// An existing submission receipt is reconciled without sending the candidate again.
pub fn run_regtest_initiator_recovery_loop<A, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backends: [&ElectrumBackend; 2],
    policy: Option<&LocalRevealDispatchPolicy>,
    interval: Duration,
    mut approve: A,
    mut on_step: F,
) -> Result<RedeemDispatchStatus, StageFundingError>
where
    A: FnMut(&ElectrumSecondRedeemDispatchReview) -> bool,
    F: FnMut(&Result<RedeemDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let terms = agreement.validated();
    let [first, second] = backends;
    if first.bound_runtime_profile_id() != terms.first().chain_profile
        || second.bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_event"]["payload"]["sender_role"] != "Initiator"
        || state.get("queued_second_redeem").is_none()
    {
        return Err(StageFundingError::State);
    }
    loop {
        let result = match policy {
            Some(policy) => dispatch_queued_regtest_second_redeem_with_electrum(
                journal,
                agreement,
                backends,
                policy,
                &mut approve,
            ),
            None => reconcile_queued_regtest_second_redeem(journal, agreement, second),
        };
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Rechecks the exact queued redeem using the selected Electrum service.
pub fn run_regtest_redeem_recovery_loop<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    interval: Duration,
    mut on_poll: F,
) -> Result<RedeemDispatchStatus, StageFundingError>
where
    F: FnMut(&Result<RedeemDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true {
        return Err(StageFundingError::State);
    }
    let (first_leg, leg) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") if state.get("queued_second_redeem").is_some() => (false, terms.second()),
        Some("Participant") if state.get("queued_first_redeem").is_some() => (true, terms.first()),
        _ => return Err(StageFundingError::State),
    };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    loop {
        let result = if first_leg {
            reconcile_queued_regtest_first_redeem(journal, agreement, backend)
        } else {
            reconcile_queued_regtest_second_redeem(journal, agreement, backend)
        };
        let stop = on_poll(&result);
        match result {
            Ok(RedeemDispatchStatus::NoPending) => return Err(StageFundingError::State),
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

impl SecondFundingBinding {
    pub fn funding_txid(&self) -> Txid {
        self.funding_txid
    }

    pub fn htlc_vout(&self) -> u32 {
        self.htlc_vout
    }

    pub fn first_outpoint(&self) -> OutPoint {
        self.first_outpoint
    }

    pub fn agreement_id(&self) -> &str {
        &self.agreement_id
    }
}

#[derive(Clone, Copy)]
pub struct SecondFundingRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub ready: &'a ReadyPair,
    pub first_notice: &'a purity_wire::VerifiedEvent,
    pub first_output: &'a VerifiedRegtestHtlcOutput,
    pub inputs: &'a CheckedFundingInputs,
    pub funding: &'a Transaction,
    pub owned_change: &'a ScriptBuf,
    pub local_identity: &'a str,
    pub now_utc: u64,
    pub current_first: &'a RegtestHeaderPath,
    pub current_second: &'a RegtestHeaderPath,
    pub required_root_depth: u64,
    pub min_first_confirmations: u64,
    pub local_fee_cap: u64,
    pub local_policy: &'a LocalFundingRiskPolicy,
    pub first_capabilities: CoreCapabilities,
    pub second_capabilities: CoreCapabilities,
}

fn observed_capabilities(value: CoreCapabilities) -> ObservedChainCapabilities {
    ObservedChainCapabilities {
        confirmed_scan: value.confirmed_script_scan,
        mempool_query: value.mempool_query,
        full_rbf: value.rbf == RbfPolicy::Always,
    }
}

/// Minimum application-owned limits for a regtest funding attempt. The caller
/// must source these from trusted local configuration, never a peer message.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFundingRiskPolicy {
    pub max_own_amount: u64,
    pub min_root_depth: u64,
    pub min_first_confirmations: u64,
    pub min_first_chainwork_delta: u64,
    pub max_fee_sat: u64,
    pub max_tip_age_seconds: u64,
    pub min_refund_headroom_seconds: u64,
}

impl LocalFundingRiskPolicy {
    pub fn is_valid(&self) -> bool {
        (1..=2_100_000_000_000_000).contains(&self.max_own_amount)
            && (1..=2_100_000_000_000_000).contains(&self.max_fee_sat)
            && self.min_root_depth > 0
            && self.min_first_confirmations > 0
            && self.min_first_chainwork_delta > 0
            && self.max_tip_age_seconds > 0
            && self.min_refund_headroom_seconds > 0
    }
}

/// Reads immutable query locations. The returned metadata is not a chain proof.
pub fn load_regtest_funding_input_locators(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<Vec<FundingInputLocator>, StageFundingError> {
    journal.current_writer()?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    let record = &state["funding_input_locators"];
    let (own, other) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (
            &agreement.validated().first().chain_profile,
            &agreement.validated().second().chain_profile,
        ),
        Some("Participant") => (
            &agreement.validated().second().chain_profile,
            &agreement.validated().first().chain_profile,
        ),
        _ => return Err(StageFundingError::State),
    };
    if record["version"] != "1"
        || record["funding_txid"] != state["frozen_funding"]["txid"]
        || record["intended_profile"] != *own
        || record["opposite_profile"] != *other
        || state["ready_event"]["payload"]["agreement_id"] != agreement.validated().agreement_id()
    {
        return Err(StageFundingError::State);
    }
    record["inputs"]
        .as_array()
        .ok_or(StageFundingError::State)?
        .iter()
        .map(|input| {
            Ok(FundingInputLocator {
                outpoint: OutPoint::from_str(
                    input["outpoint"].as_str().ok_or(StageFundingError::State)?,
                )
                .map_err(|_| StageFundingError::State)?,
                root_txid: Txid::from_str(
                    input["root_txid"]
                        .as_str()
                        .ok_or(StageFundingError::State)?,
                )
                .map_err(|_| StageFundingError::State)?,
                root_height: purity_wire::uint(&input["root_height"])
                    .map_err(|_| StageFundingError::State)?,
                root_vout: u32::try_from(
                    purity_wire::uint(&input["root_vout"]).map_err(|_| StageFundingError::State)?,
                )
                .map_err(|_| StageFundingError::State)?,
                intended_root_block: BlockHash::from_str(
                    input["intended_root_block"]
                        .as_str()
                        .ok_or(StageFundingError::State)?,
                )
                .map_err(|_| StageFundingError::State)?,
                opposite_root_block: BlockHash::from_str(
                    input["opposite_root_block"]
                        .as_str()
                        .ok_or(StageFundingError::State)?,
                )
                .map_err(|_| StageFundingError::State)?,
                steps: input["steps"]
                    .as_array()
                    .ok_or(StageFundingError::State)?
                    .iter()
                    .map(|step| {
                        Ok(FundingAncestorLocator {
                            txid: Txid::from_str(
                                step["txid"].as_str().ok_or(StageFundingError::State)?,
                            )
                            .map_err(|_| StageFundingError::State)?,
                            block_hash: BlockHash::from_str(
                                step["block_hash"]
                                    .as_str()
                                    .ok_or(StageFundingError::State)?,
                            )
                            .map_err(|_| StageFundingError::State)?,
                            height: purity_wire::uint(&step["height"])
                                .map_err(|_| StageFundingError::State)?,
                            next_output_vout: u32::try_from(
                                purity_wire::uint(&step["next_output_vout"])
                                    .map_err(|_| StageFundingError::State)?,
                            )
                            .map_err(|_| StageFundingError::State)?,
                        })
                    })
                    .collect::<Result<Vec<_>, StageFundingError>>()?,
            })
        })
        .collect()
}

struct LocalFundingCheck<'a> {
    agreement: &'a SignedAgreement,
    own_amount: u64,
    required_root_depth: u64,
    first_confirmations: Option<u64>,
    first_chainwork: Option<Work>,
    local_fee_cap: u64,
    first_path: &'a RegtestHeaderPath,
    second_path: &'a RegtestHeaderPath,
    first_capabilities: CoreCapabilities,
    second_capabilities: CoreCapabilities,
    now_utc: u64,
}

fn check_local_funding_policy(
    policy: &LocalFundingRiskPolicy,
    check: LocalFundingCheck<'_>,
) -> Result<(), Error> {
    let host_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::Risk)?
        .as_secs();
    let mut required_work = [0u8; 32];
    required_work[24..].copy_from_slice(&policy.min_first_chainwork_delta.to_be_bytes());
    let capabilities_match = |capabilities: CoreCapabilities, path: &RegtestHeaderPath| {
        let tip = path.tip_observation();
        capabilities.tip_hash.to_string() == tip.tip_hash
            && capabilities.tip_height == tip.height
            && hex::encode(capabilities.tip_chainwork.to_be_bytes()) == tip.chainwork
            && host_now
                .checked_sub(capabilities.observed_at_utc)
                .is_some_and(|age| age <= policy.max_tip_age_seconds)
    };
    if policy.max_own_amount == 0
        || policy.min_root_depth == 0
        || policy.min_first_confirmations == 0
        || policy.min_first_chainwork_delta == 0
        || policy.max_fee_sat == 0
        || policy.max_tip_age_seconds == 0
        || !capabilities_match(check.first_capabilities, check.first_path)
        || !capabilities_match(check.second_capabilities, check.second_path)
        || check.own_amount > policy.max_own_amount
        || check.required_root_depth < policy.min_root_depth
        || check
            .first_confirmations
            .is_some_and(|depth| depth < policy.min_first_confirmations)
        || check
            .first_chainwork
            .is_some_and(|work| work < Work::from_be_bytes(required_work))
        || check.local_fee_cap == 0
        || check.local_fee_cap > policy.max_fee_sat
        || !check
            .first_path
            .tip_observation()
            .is_fresh(check.now_utc, policy.max_tip_age_seconds)
        || !check
            .second_path
            .tip_observation()
            .is_fresh(check.now_utc, policy.max_tip_age_seconds)
    {
        return Err(Error::Risk);
    }
    check
        .agreement
        .validated()
        .check_funding_utc_headroom(check.now_utc, policy.min_refund_headroom_seconds)
}

#[derive(Clone, Copy)]
pub struct FirstFundingRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub ready: &'a ReadyPair,
    pub inputs: &'a CheckedFundingInputs,
    pub funding: &'a Transaction,
    pub owned_change: &'a ScriptBuf,
    pub local_identity: &'a str,
    pub now_utc: u64,
    pub current_intended: &'a RegtestHeaderPath,
    pub current_opposite: &'a RegtestHeaderPath,
    pub required_root_depth: u64,
    pub local_fee_cap: u64,
    pub local_policy: &'a LocalFundingRiskPolicy,
    pub first_capabilities: CoreCapabilities,
    pub second_capabilities: CoreCapabilities,
}

#[derive(Debug, thiserror::Error)]
pub enum StageFundingError {
    #[error("first funding binding or signer rejected the request")]
    Binding(#[from] Error),
    #[error("funding state is not ready for staging")]
    State,
    #[error("funding journal rejected the staged transaction")]
    Journal(#[from] JournalError),
    #[error("local chain backend capability probe unavailable")]
    Backend,
    #[error("local fee policy rejected the candidate")]
    LocalPolicy,
}

fn check_live_funding_inputs(
    backend: RegtestRecoverySource<'_>,
    opposite: RegtestRecoverySource<'_>,
    funding: &Transaction,
    inputs: &CheckedFundingInputs,
    policy: &FundingInputPolicy<'_>,
) -> Result<(), StageFundingError> {
    let current = backend.funding_inputs(opposite, funding, inputs.recovery_locators(), policy)?;
    if current.prevouts() != inputs.prevouts() {
        return Err(StageFundingError::Backend);
    }
    Ok(())
}

fn recheck_live_first_funding(
    request: &mut FirstFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
) -> Result<(), StageFundingError> {
    let first = RegtestRecoverySource::Electrum(first_backend);
    let second = RegtestRecoverySource::Electrum(second_backend);
    request.first_capabilities = first.funding_capabilities(request.current_intended)?;
    request.second_capabilities = second.funding_capabilities(request.current_opposite)?;
    let now = crate::control_utc(request.now_utc)?;
    bind_first_regtest_funding(FirstFundingRequest {
        now_utc: now,
        ..*request
    })?;
    check_live_funding_inputs(
        first,
        second,
        request.funding,
        request.inputs,
        &FundingInputPolicy {
            intended_path: request.current_intended,
            opposite_path: request.current_opposite,
            min_root_height: 0,
            min_root_depth: request.required_root_depth,
            now_utc: now,
            max_age_seconds: request.local_policy.max_tip_age_seconds,
        },
    )?;
    bind_first_regtest_funding(FirstFundingRequest {
        now_utc: crate::control_utc(request.now_utc)?,
        ..*request
    })?;
    Ok(())
}

fn recheck_live_second_funding(
    request: &mut SecondFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
) -> Result<(), StageFundingError> {
    let first = RegtestRecoverySource::Electrum(first_backend);
    let second = RegtestRecoverySource::Electrum(second_backend);
    request.first_capabilities = first.funding_capabilities(request.current_first)?;
    request.second_capabilities = second.funding_capabilities(request.current_second)?;
    let now = crate::control_utc(request.now_utc)?;
    bind_second_regtest_funding(SecondFundingRequest {
        now_utc: now,
        ..*request
    })?;
    first.recheck_funding_output(
        request.first_output,
        request.current_first,
        request.min_first_confirmations,
        request.local_policy.max_tip_age_seconds,
    )?;
    check_live_funding_inputs(
        second,
        first,
        request.funding,
        request.inputs,
        &FundingInputPolicy {
            intended_path: request.current_second,
            opposite_path: request.current_first,
            min_root_height: 0,
            min_root_depth: request.required_root_depth,
            now_utc: now,
            max_age_seconds: request.local_policy.max_tip_age_seconds,
        },
    )?;
    bind_second_regtest_funding(SecondFundingRequest {
        now_utc: crate::control_utc(request.now_utc)?,
        ..*request
    })?;
    Ok(())
}

impl FirstFundingBinding {
    pub fn funding_txid(&self) -> Txid {
        self.funding_txid
    }
    pub fn htlc_vout(&self) -> u32 {
        self.htlc_vout
    }
    pub fn agreement_id(&self) -> &str {
        &self.agreement_id
    }
    pub fn intended_tip(&self) -> BlockHash {
        self.intended_tip
    }
    pub fn opposite_tip(&self) -> BlockHash {
        self.opposite_tip
    }
}

pub fn bind_first_regtest_funding(
    request: FirstFundingRequest<'_>,
) -> Result<FirstFundingBinding, Error> {
    let FirstFundingRequest {
        agreement,
        ready,
        inputs,
        funding,
        owned_change,
        local_identity,
        now_utc,
        current_intended,
        current_opposite,
        required_root_depth,
        local_fee_cap,
        local_policy,
        first_capabilities,
        second_capabilities,
    } = request;
    let terms = agreement.validated();
    terms.check_funding_backend_capabilities(
        observed_capabilities(first_capabilities),
        observed_capabilities(second_capabilities),
    )?;
    let initiator = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["maker_pubkey"].as_str()
    } else {
        terms.terms()["taker_pubkey"].as_str()
    }
    .ok_or(Error::Contract)?;
    let first = terms.first();
    let second = terms.second();
    let intended_tip = current_intended.tip_observation();
    let opposite_tip = current_opposite.tip_observation();
    terms.check_funding_mtp_headroom(intended_tip.mtp, opposite_tip.mtp)?;
    check_local_funding_policy(
        local_policy,
        LocalFundingCheck {
            agreement,
            own_amount: first.amount,
            required_root_depth,
            first_confirmations: None,
            first_chainwork: None,
            local_fee_cap,
            first_path: current_intended,
            second_path: current_opposite,
            first_capabilities,
            second_capabilities,
            now_utc,
        },
    )?;
    if local_identity != initiator
        || ready.trade_id() != terms.trade_id()
        || ready.agreement_id() != terms.agreement_id()
        || !ready.is_fresh(now_utc)
        || !inputs.is_fresh(now_utc)
        || now_utc >= terms.first_funding_utc()
        || inputs.profile() != first.chain_profile
        || intended_tip.profile != first.chain_profile
        || opposite_tip.profile != second.chain_profile
        || intended_tip.tip_hash != inputs.intended_tip().to_string()
        || opposite_tip.tip_hash != inputs.opposite_tip().to_string()
        || funding.compute_txid() != inputs.funding_txid()
        || required_root_depth == 0
        || inputs.verified_root_depth() < required_root_depth
        || local_fee_cap == 0
    {
        return Err(Error::Risk);
    }
    let htlc_vout = validate_funding(
        funding,
        inputs.prevouts(),
        &first.htlc,
        first.amount,
        owned_change,
        first.cpfp_reserve,
        first.fee_cap.min(local_fee_cap),
    )?;
    Ok(FirstFundingBinding {
        funding_txid: inputs.funding_txid(),
        htlc_vout,
        agreement_id: terms.agreement_id().into(),
        intended_tip: inputs.intended_tip(),
        opposite_tip: inputs.opposite_tip(),
    })
}

/// Checks the participant's second funding candidate against a confirmed first
/// HTLC, a signed notice and isolated second-chain inputs. Not broadcast permission.
pub fn bind_second_regtest_funding(
    request: SecondFundingRequest<'_>,
) -> Result<SecondFundingBinding, Error> {
    let terms = request.agreement.validated();
    terms.check_funding_backend_capabilities(
        observed_capabilities(request.first_capabilities),
        observed_capabilities(request.second_capabilities),
    )?;
    let initiator = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["maker_pubkey"].as_str()
    } else {
        terms.terms()["taker_pubkey"].as_str()
    }
    .ok_or(Error::Contract)?;
    let participant = if terms.terms()["initiator_party"] == "maker" {
        terms.terms()["taker_pubkey"].as_str()
    } else {
        terms.terms()["maker_pubkey"].as_str()
    }
    .ok_or(Error::Contract)?;
    let first = terms.first();
    let second = terms.second();
    let first_tip = request.current_first.tip_observation();
    let second_tip = request.current_second.tip_observation();
    terms.check_funding_mtp_headroom(first_tip.mtp, second_tip.mtp)?;
    let first_inclusion = request.first_output.inclusion();
    let first_work = request
        .current_first
        .accumulated_work_from(first_inclusion.height)
        .ok_or(Error::Risk)?;
    terms.check_first_funding_confirmations(
        request.min_first_confirmations,
        first_inclusion.confirmations,
    )?;
    terms.check_first_funding_chainwork(first_work)?;
    check_local_funding_policy(
        request.local_policy,
        LocalFundingCheck {
            agreement: request.agreement,
            own_amount: second.amount,
            required_root_depth: request.required_root_depth,
            first_confirmations: Some(request.min_first_confirmations),
            first_chainwork: Some(first_work),
            local_fee_cap: request.local_fee_cap,
            first_path: request.current_first,
            second_path: request.current_second,
            first_capabilities: request.first_capabilities,
            second_capabilities: request.second_capabilities,
            now_utc: request.now_utc,
        },
    )?;
    let notice = request.first_notice.value();
    let payload = &notice["payload"];
    let first_outpoint = request.first_output.outpoint();
    let script_hash = bitcoin::hashes::sha256::Hash::hash(first.htlc.script().as_bytes());
    if request.local_identity != participant
        || request.first_notice.kind() != "FUNDING_NOTICE"
        || request.first_notice.author() != initiator
        || notice["network_context"] != request.ready.initiator_event()["network_context"]
        || payload["trade_id"] != terms.trade_id()
        || payload["agreement_id"] != terms.agreement_id()
        || payload["leg"] != "first"
        || payload["txid"] != first_outpoint.txid.to_string()
        || purity_wire::uint(&payload["vout"]).ok() != Some(u64::from(first_outpoint.vout))
        || purity_wire::uint(&payload["amount"]).ok() != Some(first.amount)
        || payload["script_hash"] != script_hash.to_string()
        || payload["ready_events"]
            != serde_json::json!([
                request.ready.initiator_event(),
                request.ready.participant_event()
            ])
        || purity_wire::uint(&notice["created_at"])
            .ok()
            .is_none_or(|t| t > request.now_utc)
        || purity_wire::uint(&notice["expires_at"])
            .ok()
            .is_none_or(|t| request.now_utc >= t)
        || request.ready.trade_id() != terms.trade_id()
        || request.ready.agreement_id() != terms.agreement_id()
        || !request.ready.is_fresh(request.now_utc)
        || !request.first_output.is_fresh(request.now_utc)
        || !request.inputs.is_fresh(request.now_utc)
        || request.now_utc >= terms.second_funding_utc()
        || request.local_fee_cap == 0
        || request.first_output.output().script_pubkey != first.htlc.script_pubkey()
        || request.first_output.output().value.to_sat() != first.amount
        || first_inclusion.profile != first.chain_profile
        || first_inclusion.tip_hash.to_string() != first_tip.tip_hash
        || first_inclusion.tip_height != first_tip.height
        || first_inclusion.tip_chainwork != first_tip.chainwork
        || request.current_first.block_hash_at(first_inclusion.height)
            != Some(first_inclusion.block_hash)
        || request.inputs.profile() != second.chain_profile
        || first_tip.profile != first.chain_profile
        || second_tip.profile != second.chain_profile
        || first_tip.tip_hash != request.inputs.opposite_tip().to_string()
        || second_tip.tip_hash != request.inputs.intended_tip().to_string()
        || request.funding.compute_txid() != request.inputs.funding_txid()
        || request.required_root_depth == 0
        || request.inputs.verified_root_depth() < request.required_root_depth
    {
        return Err(Error::Risk);
    }
    let htlc_vout = validate_funding(
        request.funding,
        request.inputs.prevouts(),
        &second.htlc,
        second.amount,
        request.owned_change,
        second.cpfp_reserve,
        second.fee_cap.min(request.local_fee_cap),
    )?;
    Ok(SecondFundingBinding {
        funding_txid: request.inputs.funding_txid(),
        htlc_vout,
        first_outpoint,
        agreement_id: terms.agreement_id().into(),
    })
}

/// Signs in memory, then atomically freezes the complete signed transaction.
/// Only the txid is returned; this does not grant publication or prove watch liveness.
pub fn stage_first_regtest_funding(
    journal: &mut Journal,
    expected_revision: u64,
    request: FirstFundingRequest<'_>,
    input_keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    let secp = Secp256k1::new();
    let public = |key: &[u8; 32]| {
        SecretKey::from_slice(key)
            .map(|secret| PublicKey::new(secret.public_key(&secp)))
            .map_err(|_| StageFundingError::Binding(Error::Contract))
    };
    let inputs = input_keys
        .iter()
        .map(public)
        .collect::<Result<Vec<_>, _>>()?;
    let change = public(change_key)?;
    let mut signatures = None;
    stage_first_regtest_funding_with_signer(
        journal,
        expected_revision,
        request,
        &inputs,
        change,
        |intent, unsigned, index| {
            if signatures.is_none() {
                signatures = Some(sign_funding(intent, unsigned, input_keys, change_key)?);
            }
            signatures
                .as_ref()
                .and_then(|values| values.get(index))
                .copied()
                .ok_or(Error::Contract)
        },
        |_| Ok(request.now_utc),
    )
}

/// Freezes a signed candidate only after signature validation and a final local evidence guard.
/// The guard must refresh chain/fee observations; this boundary grants no publication permission.
pub fn stage_first_regtest_funding_with_signer<F, G>(
    journal: &mut Journal,
    expected_revision: u64,
    request: FirstFundingRequest<'_>,
    input_pubkeys: &[PublicKey],
    change_pubkey: PublicKey,
    signer: F,
    final_guard: G,
) -> Result<Txid, StageFundingError>
where
    F: FnMut(
        &FundingIntent<'_>,
        &FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
    G: FnOnce(&Transaction) -> Result<u64, StageFundingError>,
{
    ensure_signed_transcript(journal, request.agreement)?;
    let bound = bind_first_regtest_funding(request)?;
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_intended,
        request.current_opposite,
    )?;
    let first = request.agreement.validated().first();
    stage_bound_funding_with(
        journal,
        expected_revision,
        StageBoundFunding {
            trade_id: request.agreement.validated().trade_id(),
            local_ready_id: request.ready.initiator_event_id(),
            peer_ready_id: request.ready.participant_event_id(),
            peer_ready_event: request.ready.participant_event(),
            inputs: request.inputs,
            funding: request.funding,
            owned_change: request.owned_change,
            htlc: &first.htlc,
            amount: first.amount,
            cpfp_reserve: first.cpfp_reserve,
            fee_cap: first.fee_cap.min(request.local_fee_cap),
            funding_txid: bound.funding_txid(),
            first_notice: None,
        },
        input_pubkeys,
        change_pubkey,
        signer,
        |signed| {
            let now_utc = final_guard(signed)?;
            if now_utc < request.now_utc {
                return Err(StageFundingError::Binding(Error::Risk));
            }
            bind_first_regtest_funding(FirstFundingRequest { now_utc, ..request })?;
            Ok(now_utc)
        },
    )
}

pub fn stage_first_regtest_funding_with_backends(
    journal: &mut Journal,
    expected_revision: u64,
    mut request: FirstFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
    input_keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    recheck_live_first_funding(&mut request, first_backend, second_backend)?;
    stage_first_regtest_funding(journal, expected_revision, request, input_keys, change_key)
}

/// Stages the participant's second funding only after binding the first leg's
/// signed notice and confirmed output. It does not release or broadcast funds.
pub fn stage_second_regtest_funding(
    journal: &mut Journal,
    expected_revision: u64,
    request: SecondFundingRequest<'_>,
    input_keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    let secp = Secp256k1::new();
    let public = |key: &[u8; 32]| {
        SecretKey::from_slice(key)
            .map(|secret| PublicKey::new(secret.public_key(&secp)))
            .map_err(|_| StageFundingError::Binding(Error::Contract))
    };
    let inputs = input_keys
        .iter()
        .map(public)
        .collect::<Result<Vec<_>, _>>()?;
    let change = public(change_key)?;
    let mut signatures = None;
    stage_second_regtest_funding_with_signer(
        journal,
        expected_revision,
        request,
        &inputs,
        change,
        |intent, unsigned, index| {
            if signatures.is_none() {
                signatures = Some(sign_funding(intent, unsigned, input_keys, change_key)?);
            }
            signatures
                .as_ref()
                .and_then(|values| values.get(index))
                .copied()
                .ok_or(Error::Contract)
        },
        |_| Ok(request.now_utc),
    )
}

/// Freezes a signed candidate only after signature validation and a final local evidence guard.
/// The guard must refresh chain/fee observations; this boundary grants no publication permission.
pub fn stage_second_regtest_funding_with_signer<F, G>(
    journal: &mut Journal,
    expected_revision: u64,
    request: SecondFundingRequest<'_>,
    input_pubkeys: &[PublicKey],
    change_pubkey: PublicKey,
    signer: F,
    final_guard: G,
) -> Result<Txid, StageFundingError>
where
    F: FnMut(
        &FundingIntent<'_>,
        &FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
    G: FnOnce(&Transaction) -> Result<u64, StageFundingError>,
{
    ensure_signed_transcript(journal, request.agreement)?;
    let bound = bind_second_regtest_funding(request)?;
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_first,
        request.current_second,
    )?;
    let second = request.agreement.validated().second();
    stage_bound_funding_with(
        journal,
        expected_revision,
        StageBoundFunding {
            trade_id: request.agreement.validated().trade_id(),
            local_ready_id: request.ready.participant_event_id(),
            peer_ready_id: request.ready.initiator_event_id(),
            peer_ready_event: request.ready.initiator_event(),
            inputs: request.inputs,
            funding: request.funding,
            owned_change: request.owned_change,
            htlc: &second.htlc,
            amount: second.amount,
            cpfp_reserve: second.cpfp_reserve,
            fee_cap: second.fee_cap.min(request.local_fee_cap),
            funding_txid: bound.funding_txid(),
            first_notice: Some((
                request.first_notice,
                bound.first_outpoint(),
                request.first_output,
            )),
        },
        input_pubkeys,
        change_pubkey,
        signer,
        |signed| {
            let now_utc = final_guard(signed)?;
            if now_utc < request.now_utc {
                return Err(StageFundingError::Binding(Error::Risk));
            }
            bind_second_regtest_funding(SecondFundingRequest { now_utc, ..request })?;
            Ok(now_utc)
        },
    )
}

pub fn stage_second_regtest_funding_with_backends(
    journal: &mut Journal,
    expected_revision: u64,
    mut request: SecondFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
    input_keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Txid, StageFundingError> {
    recheck_live_second_funding(&mut request, first_backend, second_backend)?;
    stage_second_regtest_funding(journal, expected_revision, request, input_keys, change_key)
}

/// Regtest-only fixture path: revalidates current evidence, then atomically
/// queues the frozen transaction. No production watch or risk approval here.
pub fn queue_first_regtest_funding(
    journal: &mut Journal,
    expected_revision: u64,
    request: FirstFundingRequest<'_>,
) -> Result<Txid, StageFundingError> {
    ensure_signed_transcript(journal, request.agreement)?;
    let bound = bind_first_regtest_funding(request)?;
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_intended,
        request.current_opposite,
    )?;
    ensure_watch_caught_up(
        journal,
        request.agreement.validated().trade_id(),
        request.current_intended,
        request.current_opposite,
    )?;
    if request.inputs.checked_at_utc() != request.now_utc
        || request.current_intended.tip_observation().observed_at_utc != request.now_utc
        || request.current_opposite.tip_observation().observed_at_utc != request.now_utc
    {
        return Err(StageFundingError::State);
    }
    queue_bound_funding(
        journal,
        expected_revision,
        request.agreement.validated().trade_id(),
        bound.funding_txid(),
        (
            request.ready.initiator_event_id(),
            request.ready.participant_event_id(),
        ),
        None,
        request.now_utc,
    )
}

pub fn queue_first_regtest_funding_with_backends(
    journal: &mut Journal,
    expected_revision: u64,
    mut request: FirstFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
) -> Result<Txid, StageFundingError> {
    recheck_live_first_funding(&mut request, first_backend, second_backend)?;
    queue_first_regtest_funding(journal, expected_revision, request)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingDispatchStatus {
    NoPending,
    Cancelled,
    ReorgPending,
    NotFound,
    Orphaned,
    Confirmed,
    InMempool,
    LocalPolicyRejected,
    BroadcastAccepted,
    BroadcastRejected,
    BroadcastUnknown,
}

fn reviewed_funding_block(state: &Value) -> Option<&str> {
    state["watch_risk_reviews"]
        .as_array()?
        .iter()
        .rev()
        .find(|review| {
            review["kind"] == "first-funded-watch-v1"
                || review["kind"] == "both-funded-watch-v1"
                || review["kind"] == "participant-both-funded-watch-v1"
        })?["funding"]["block_hash"]
        .as_str()
}

pub(crate) fn peer_second_funding_confirmation_baseline(state: &Value) -> Option<&str> {
    state["watch_risk_reviews"]
        .as_array()
        .and_then(|reviews| {
            reviews
                .iter()
                .rev()
                .find(|review| review["kind"] == "both-funded-watch-v1")
        })
        .and_then(|review| review["peer_funding"]["block_hash"].as_str())
        .or_else(|| state["peer_second_funding_confirmation"]["block_hash"].as_str())
}

pub(crate) fn peer_first_funding_confirmation_baseline(state: &Value) -> Option<&str> {
    state["watch_risk_reviews"]
        .as_array()
        .and_then(|reviews| {
            reviews.iter().rev().find(|review| {
                matches!(
                    review["kind"].as_str(),
                    Some("participant-both-funded-watch-v1" | "participant-first-funded-watch-v1")
                )
            })
        })
        .and_then(|review| review["peer_funding"]["block_hash"].as_str())
        .or_else(|| state["peer_first_funding_confirmation"]["block_hash"].as_str())
}

pub(crate) fn funding_confirmation_baseline(state: &Value) -> Option<&str> {
    reviewed_funding_block(state).or_else(|| state["funding_confirmation"]["block_hash"].as_str())
}

fn funding_poll_lost_confirmation(state: &Value, poll: &TransactionPollState) -> bool {
    let current_block = match poll {
        TransactionPollState::Confirmed { observation, .. } => {
            let TransactionLocation::Confirmed { block, .. } = observation.location else {
                return true;
            };
            Some(block.to_string())
        }
        _ => None,
    };
    [
        funding_confirmation_baseline(state),
        state["funding_cancel_original_confirmed"]["block_hash"].as_str(),
    ]
    .into_iter()
    .flatten()
    .any(|historical| current_block.as_deref() != Some(historical))
}

fn record_initial_funding_confirmation(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    txid: Txid,
    poll: &purity_chain_backends::TransactionPoll,
    watch_leg: WatchLeg,
) -> Result<(), StageFundingError> {
    let TransactionPollState::Confirmed { observation, .. } = &poll.state else {
        return Ok(());
    };
    let TransactionLocation::Confirmed {
        block,
        confirmations,
    } = observation.location
    else {
        return Err(StageFundingError::State);
    };
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state.get("funding_confirmation").is_none() {
        let tip = poll.path.tip_observation();
        state["funding_confirmation"] = json!({
            "agreement_id":agreement.validated().agreement_id(),
            "txid":txid.to_string(),
            "block_hash":block.to_string(),
            "tip_hash":tip.tip_hash,
            "tip_height":tip.height.to_string(),
            "confirmations":confirmations.to_string(),
        });
        if state["funding_cancel_confirmed_blocks"]
            .as_object()
            .is_some_and(|blocks| !blocks.is_empty())
            || state["funding_cancel_original_confirmed"]["block_hash"]
                .as_str()
                .is_some_and(|historical| historical != block.to_string())
        {
            if !state["watch_reorg_pending"].is_object() {
                state["watch_reorg_pending"] = json!({});
            }
            let leg = match watch_leg {
                WatchLeg::First => "first",
                WatchLeg::Second => "second",
            };
            state["watch_reorg_pending"][leg] = true.into();
        }
        journal.commit(trade_id, revision, &state, &[])?;
    }
    Ok(())
}

fn reject_inconsistent_funding_observation(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    watch_leg: WatchLeg,
) -> StageFundingError {
    match mark_watch_fault(journal, agreement, watch_leg) {
        Err(WatchError::Journal(error)) => StageFundingError::Journal(error),
        _ => StageFundingError::State,
    }
}

fn poll_regtest_funding(
    source: RegtestRecoverySource<'_>,
    txid: Txid,
    script: &bitcoin::Script,
    profile: &str,
) -> Result<purity_chain_backends::TransactionPoll, LookupFailure> {
    let RegtestRecoverySource::Electrum(backend) = source;
    if backend.bound_runtime_profile_id() != profile {
        return Err(LookupFailure::WrongChain);
    }
    backend.observe_script_transaction(txid, script)
}

/// Reconciles a frozen funding transaction through Electrum and durably records
/// the first observed confirmation as the baseline for later reorg checks.
pub fn reconcile_queued_regtest_funding<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingDispatchStatus, StageFundingError> {
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let (leg, watch_leg) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (terms.first(), WatchLeg::First),
        Some("Participant") => (terms.second(), WatchLeg::Second),
        _ => return Err(StageFundingError::State),
    };
    let frozen = &state["frozen_funding"];
    let raw = hex::decode(frozen["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let signed: Transaction = deserialize(&raw).map_err(|_| StageFundingError::State)?;
    let txid = signed.compute_txid();
    if state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_released"] != true
        || frozen["txid"] != txid.to_string()
    {
        return Err(StageFundingError::State);
    }
    let funding_history = funding_confirmation_baseline(&state);
    let cancel_history = state["funding_cancel_original_confirmed"]["block_hash"].as_str();
    let poll = poll_regtest_funding(
        backend.into(),
        txid,
        &leg.htlc.script_pubkey(),
        &leg.chain_profile,
    );
    let poll = match poll {
        Ok(poll) => poll,
        Err(_) => {
            mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
                WatchError::Journal(journal) => StageFundingError::Journal(journal),
                _ => StageFundingError::State,
            })?;
            return Err(StageFundingError::Backend);
        }
    };
    let mut current_block = None;
    let status = match &poll.state {
        TransactionPollState::NotFound => FundingDispatchStatus::NotFound,
        TransactionPollState::Mempool(observation) => {
            if serialize(&observation.transaction) != raw {
                return Err(reject_inconsistent_funding_observation(
                    journal, agreement, watch_leg,
                ));
            }
            FundingDispatchStatus::InMempool
        }
        TransactionPollState::Confirmed { observation, .. } => {
            if serialize(&observation.transaction) != raw {
                return Err(reject_inconsistent_funding_observation(
                    journal, agreement, watch_leg,
                ));
            }
            let TransactionLocation::Confirmed { block, .. } = observation.location else {
                return Err(StageFundingError::State);
            };
            current_block = Some(block.to_string());
            record_initial_funding_confirmation(journal, agreement, txid, &poll, watch_leg)?;
            FundingDispatchStatus::Confirmed
        }
        TransactionPollState::Orphaned(_) => {
            return Err(reject_inconsistent_funding_observation(
                journal, agreement, watch_leg,
            ))
        }
    };
    if [funding_history, cancel_history]
        .into_iter()
        .flatten()
        .any(|historical| current_block.as_deref() != Some(historical))
    {
        mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })?;
    }
    Ok(status)
}

/// Reconciles a frozen funding tx until the caller stops. It never broadcasts
/// and retries transient backend failures without treating NotFound as final.
pub fn run_regtest_funding_reconcile_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    interval: Duration,
    mut on_poll: F,
) -> Result<FundingDispatchStatus, StageFundingError>
where
    F: FnMut(&Result<FundingDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = source.into();
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => terms.first(),
        Some("Participant") => terms.second(),
        _ => return Err(StageFundingError::State),
    };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    loop {
        let result = reconcile_queued_regtest_funding(journal, agreement, backend);
        let stop = on_poll(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Rechecks the confirmed first output and fresh second-chain inputs before
/// queuing the participant's exact frozen transaction.
pub fn queue_second_regtest_funding(
    journal: &mut Journal,
    expected_revision: u64,
    request: SecondFundingRequest<'_>,
) -> Result<Txid, StageFundingError> {
    ensure_signed_transcript(journal, request.agreement)?;
    let bound = bind_second_regtest_funding(request)?;
    ensure_watch_plan(
        journal,
        request.agreement,
        request.current_first,
        request.current_second,
    )?;
    ensure_watch_caught_up(
        journal,
        request.agreement.validated().trade_id(),
        request.current_first,
        request.current_second,
    )?;
    if request.inputs.checked_at_utc() != request.now_utc
        || request.first_output.checked_at_utc() != request.now_utc
        || request.current_first.tip_observation().observed_at_utc != request.now_utc
        || request.current_second.tip_observation().observed_at_utc != request.now_utc
    {
        return Err(StageFundingError::State);
    }
    queue_bound_funding(
        journal,
        expected_revision,
        request.agreement.validated().trade_id(),
        bound.funding_txid(),
        (
            request.ready.participant_event_id(),
            request.ready.initiator_event_id(),
        ),
        Some((request.first_notice.id(), bound.first_outpoint())),
        request.now_utc,
    )
}

pub fn queue_second_regtest_funding_with_backends(
    journal: &mut Journal,
    expected_revision: u64,
    mut request: SecondFundingRequest<'_>,
    first_backend: &ElectrumBackend,
    second_backend: &ElectrumBackend,
) -> Result<Txid, StageFundingError> {
    recheck_live_second_funding(&mut request, first_backend, second_backend)?;
    queue_second_regtest_funding(journal, expected_revision, request)
}

/// Ends cooperative funding after the signed UTC cutoff. This is a durable
/// recovery gate, not evidence that either funding or its inputs are safe.
fn checked_cancel_utc(
    request_utc: u64,
    host_utc: u64,
    cutoff_utc: u64,
) -> Result<u64, StageFundingError> {
    if request_utc < cutoff_utc || host_utc < cutoff_utc {
        return Err(StageFundingError::State);
    }
    Ok(host_utc)
}

fn cpfp_before_funding_cutoff(host_utc: u64, cutoff_utc: u64) -> bool {
    host_utc < cutoff_utc
}

pub fn begin_regtest_funding_cancel_after_cutoff(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    expected_revision: u64,
    now_utc: u64,
) -> Result<u64, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let role = state["ready_event"]["payload"]["sender_role"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let cutoff = match role {
        "Initiator" => terms.first_funding_utc(),
        "Participant" => terms.second_funding_utc(),
        _ => return Err(StageFundingError::State),
    };
    let funding_txid = state["frozen_funding"]["txid"]
        .as_str()
        .ok_or(StageFundingError::State)?
        .to_owned();
    let host_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    let recorded_utc = checked_cancel_utc(now_utc, host_utc, cutoff)?;
    if revision != expected_revision
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state["recovery_only"] == true
    {
        return Err(StageFundingError::State);
    }
    state["funding_cancel_requested"] = true.into();
    state["funding_cancel_record"] = json!({
        "agreement_id":terms.agreement_id(),
        "funding_txid":funding_txid,
        "requested_at_utc":recorded_utc.to_string(),
        "cutoff_utc":cutoff.to_string(),
    });
    Ok(journal.commit(trade_id, expected_revision, &state, &[])?)
}

/// Requests owner-input cancellation after a signed ABORT, before the funding
/// cutoff if necessary. This only fences cooperation; it does not prove that
/// the original funding is absent or that cancellation will confirm.
pub fn begin_regtest_funding_cancel_after_abort(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    expected_revision: u64,
) -> Result<u64, StageFundingError> {
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let role = state["ready_event"]["payload"]["sender_role"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let cutoff = match role {
        "Initiator" => terms.first_funding_utc(),
        "Participant" => terms.second_funding_utc(),
        _ => return Err(StageFundingError::State),
    };
    let abort_id = state
        .get("local_abort_event_id")
        .or_else(|| state.get("peer_abort_event_id"))
        .and_then(Value::as_str)
        .ok_or(StageFundingError::State)?
        .to_owned();
    let funding_txid = state["frozen_funding"]["txid"]
        .as_str()
        .ok_or(StageFundingError::State)?
        .to_owned();
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state["recovery_only"] == true
        || funding_confirmation_baseline(&state).is_some()
        || state.get("funding_cancel_original_confirmed").is_some()
    {
        return Err(StageFundingError::State);
    }
    let host_utc = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    state["funding_cancel_requested"] = true.into();
    state["funding_cancel_record"] = json!({
        "agreement_id":terms.agreement_id(),
        "funding_txid":funding_txid,
        "requested_at_utc":host_utc.to_string(),
        "cutoff_utc":cutoff.to_string(),
        "abort_event_id":abort_id,
    });
    Ok(journal.commit(trade_id, expected_revision, &state, &[])?)
}

#[derive(Debug, Clone, Copy)]
pub struct LocalCancelFeePolicy {
    pub fee_sat: u64,
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalCancelFeeQuotePolicy {
    pub target_blocks: u32,
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
    pub min_net_amount_sat: u64,
    pub max_quote_age_seconds: u64,
}

impl LocalCancelFeeQuotePolicy {
    pub fn is_valid(&self) -> bool {
        (1..=1008).contains(&self.target_blocks)
            && self.max_fee_sat > 0
            && self.max_fee_sat <= 2_100_000_000_000_000
            && self.min_fee_increment_sat > 0
            && self.min_fee_increment_sat <= self.max_fee_sat
            && self.min_net_amount_sat > 0
            && self.min_net_amount_sat <= 2_100_000_000_000_000
            && (1..=30).contains(&self.max_quote_age_seconds)
    }
}

/// Prepares the first cancellation from a fresh fee estimate after durable termination.
pub fn advance_recovered_regtest_cancel_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    policy: LocalCancelFeeQuotePolicy,
    signer: F,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    F: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>,
{
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["ready_sent"] != true
        || state["funding_released"] != true
        || state["recovery_only"] == true
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let terms = agreement.validated();
    let leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => terms.first(),
        Some("Participant") => terms.second(),
        _ => return Err(StageFundingError::State),
    };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    advance_regtest_funding_cancel_agent(journal, agreement, backend, |journal, revision| {
        let (current, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or(StageFundingError::State)?;
        if current != revision
            || state.get("funding_cancel").is_some()
            || state["secret_exposure_possible"] == true
            || state.get("observed_secret").is_some()
            || state.get("queued_first_redeem").is_some()
            || state.get("queued_second_redeem").is_some()
        {
            return Err(StageFundingError::State);
        }
        let first = state["ready_event"]["payload"]["sender_role"] == "Initiator";
        let name = if first { "first" } else { "second" };
        if state["watch_reorg_pending"][name] == true
            || state["settlement_observation_fault"][name] == true
        {
            return Err(StageFundingError::LocalPolicy);
        }
        let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
        let (observation, current_tip) = crate::emergency_funding_cancel::observe_electrum_cancel(
            agreement, first, &funding, &prevouts, backend, None,
        )?;
        if observation["status"]["state"] != "unspent" {
            return Err(StageFundingError::LocalPolicy);
        }
        let quote = backend
            .estimate_fee(policy.target_blocks, &leg.chain_profile)
            .map_err(|_| StageFundingError::Backend)?;
        if quote.estimate.is_none() {
            return Err(StageFundingError::LocalPolicy);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| StageFundingError::State)?
            .as_secs();
        let quoted = quote_regtest_funding_cancel_fee(CancelFeeQuoteRequest {
            observation: &quote,
            current_tip: &current_tip,
            funding: &funding,
            prevouts: &prevouts,
            return_script: &return_script,
            package: None,
            previous_cancel: None,
            policy,
            now_utc: now,
        })?;
        queue_regtest_funding_cancel_with_signer_and_guard(
            journal,
            agreement,
            revision,
            backend,
            return_script,
            quoted,
            |intent, request| {
                let tip = RegtestRecoverySource::from(backend)
                    .observe_tip(&leg.chain_profile)
                    .map_err(|_| Error::Risk)?;
                if !crate::watch::same_tip(&tip, &quote.tip) {
                    return Err(Error::Risk);
                }
                let signatures = signer(intent, request)?;
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| Error::Risk)?
                    .as_secs();
                if !quote.tip.is_fresh(now, policy.max_quote_age_seconds) {
                    return Err(Error::Risk);
                }
                Ok(signatures)
            },
            || {
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| StageFundingError::State)?
                    .as_secs();
                if !quote.tip.is_fresh(now, policy.max_quote_age_seconds) {
                    return Err(StageFundingError::Binding(Error::Risk));
                }
                Ok(())
            },
        )
    })
}

/// Reprices a queued cancellation while the original inputs remain available.
pub fn reprice_recovered_regtest_cancel_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    policy: LocalCancelFeeQuotePolicy,
    signer: F,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    F: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>,
{
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let trade_id = agreement.validated().trade_id();
    let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state["ready_sent"] != true
        || state["funding_released"] != true
        || state["funding_cancel_requested"] != true
        || state.get("funding_cancel").is_none()
        || state["recovery_only"] == true
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    let (leg, name) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (agreement.validated().first(), "first"),
        Some("Participant") => (agreement.validated().second(), "second"),
        _ => return Err(StageFundingError::State),
    };
    let recovery =
        |status| FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(status));
    let status = inspect_or_dispatch_electrum_cancel(
        journal,
        agreement,
        backend,
        None::<fn(&ElectrumCancelDispatchReview) -> bool>,
    )?;
    if status != FundingCancelDispatchStatus::CancelNotFound
        || crate::emergency_funding_cancel::has_cancel_submission(&state)
    {
        return Ok(recovery(status));
    }
    if state["secret_exposure_possible"] == true
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state.get("queued_second_redeem").is_some()
        || state["watch_reorg_pending"][name] == true
        || state["settlement_observation_fault"][name] == true
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let previous = state["funding_cancel_replacements"]
        .as_array()
        .and_then(|attempts| attempts.last())
        .unwrap_or(&state["funding_cancel"]);
    let previous_fee =
        purity_wire::uint(&previous["fee_sat"]).map_err(|_| StageFundingError::State)?;
    let increment = policy.min_fee_increment_sat.max(
        purity_wire::uint(&previous["min_fee_increment_sat"])
            .map_err(|_| StageFundingError::State)?,
    );
    let minimum = previous_fee
        .checked_add(increment)
        .filter(|minimum| *minimum <= policy.max_fee_sat)
        .ok_or(StageFundingError::LocalPolicy)?;
    let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
    let (observation, tip) = crate::emergency_funding_cancel::observe_electrum_cancel(
        agreement,
        name == "first",
        &funding,
        &prevouts,
        backend,
        Some((&return_script, previous)),
    )?;
    if observation["status"]["state"] != "unspent" {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let quote = backend
        .estimate_fee(policy.target_blocks, &leg.chain_profile)
        .map_err(|_| StageFundingError::Backend)?;
    if quote.estimate.is_none() {
        return Err(StageFundingError::LocalPolicy);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    let quoted = quote_regtest_funding_cancel_fee(CancelFeeQuoteRequest {
        observation: &quote,
        current_tip: &tip,
        funding: &funding,
        prevouts: &prevouts,
        return_script: &return_script,
        package: None,
        previous_cancel: None,
        policy,
        now_utc: now,
    })?;
    if quoted.fee_sat < minimum {
        return Ok(recovery(status));
    }
    let result = queue_regtest_funding_cancel_with_signer_and_guard(
        journal,
        agreement,
        revision,
        backend,
        return_script,
        quoted,
        |intent, request| {
            let current = RegtestRecoverySource::from(backend)
                .observe_tip(&leg.chain_profile)
                .map_err(|_| Error::Risk)?;
            if !crate::watch::same_tip(&current, &quote.tip) {
                return Err(Error::Risk);
            }
            signer(intent, request)
        },
        || {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| StageFundingError::State)?
                .as_secs();
            if !quote.tip.is_fresh(now, policy.max_quote_age_seconds) {
                return Err(StageFundingError::Binding(Error::Risk));
            }
            Ok(())
        },
    );
    if matches!(
        result,
        Err(StageFundingError::Backend | StageFundingError::Binding(Error::Risk))
    ) {
        let watch_leg = if name == "first" {
            WatchLeg::First
        } else {
            WatchLeg::Second
        };
        mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
            WatchError::Journal(journal) => StageFundingError::Journal(journal),
            _ => StageFundingError::State,
        })?;
    }
    result.map(FundingCancelAgentStatus::Queued)
}

pub(crate) fn decode_frozen_funding_inputs(
    state: &Value,
) -> Result<(Transaction, Vec<u8>, Vec<TxOut>), StageFundingError> {
    let frozen = &state["frozen_funding"];
    let raw = hex::decode(frozen["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let funding: Transaction = deserialize(&raw).map_err(|_| StageFundingError::State)?;
    let records = frozen["prevouts"]
        .as_array()
        .ok_or(StageFundingError::State)?;
    if serialize(&funding) != raw
        || frozen["txid"] != funding.compute_txid().to_string()
        || records.len() != funding.input.len()
    {
        return Err(StageFundingError::State);
    }
    let prevouts = funding
        .input
        .iter()
        .zip(records)
        .map(|(input, record)| {
            if record["txid"] != input.previous_output.txid.to_string()
                || purity_wire::uint(&record["vout"]).ok()
                    != Some(u64::from(input.previous_output.vout))
            {
                return Err(StageFundingError::State);
            }
            Ok(TxOut {
                value: Amount::from_sat(
                    purity_wire::uint(&record["amount_sat"])
                        .map_err(|_| StageFundingError::State)?,
                ),
                script_pubkey: ScriptBuf::from_bytes(
                    hex::decode(
                        record["script_pubkey"]
                            .as_str()
                            .ok_or(StageFundingError::State)?,
                    )
                    .map_err(|_| StageFundingError::State)?,
                ),
            })
        })
        .collect::<Result<Vec<_>, StageFundingError>>()?;
    Ok((funding, raw, prevouts))
}

#[derive(Debug, Clone, Copy)]
pub struct PreviousCancelFee {
    pub fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

pub struct CancelFeeQuoteRequest<'a> {
    pub observation: &'a FeeObservation,
    pub current_tip: &'a TipObservation,
    pub funding: &'a Transaction,
    pub prevouts: &'a [TxOut],
    pub return_script: &'a ScriptBuf,
    pub package: Option<&'a MempoolPackageObservation>,
    pub previous_cancel: Option<PreviousCancelFee>,
    pub policy: LocalCancelFeeQuotePolicy,
    pub now_utc: u64,
}

/// Quotes a fee for the exact owner-return shape. Queueing rechecks the
/// funding inputs and current mempool package before any signature is made.
pub fn quote_regtest_funding_cancel_fee(
    request: CancelFeeQuoteRequest<'_>,
) -> Result<LocalCancelFeePolicy, StageFundingError> {
    let policy = request.policy;
    let estimate = request
        .observation
        .estimate
        .as_ref()
        .ok_or(StageFundingError::Backend)?;
    if !(1..=1008).contains(&policy.target_blocks)
        || policy.max_fee_sat == 0
        || policy.min_fee_increment_sat == 0
        || policy.max_quote_age_seconds == 0
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let tip = request.current_tip;
    let quote_tip = &request.observation.tip;
    if estimate.requested_blocks != policy.target_blocks
        || estimate.blocks == 0
        || estimate.blocks > policy.target_blocks
        || estimate.sat_per_kvb == 0
        || !tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !quote_tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || quote_tip.profile != tip.profile
        || quote_tip.tip_hash != tip.tip_hash
        || quote_tip.height != tip.height
        || quote_tip.mtp != tip.mtp
        || quote_tip.chainwork != tip.chainwork
    {
        return Err(StageFundingError::Backend);
    }
    let funding = request.funding;
    if funding.version != transaction::Version::TWO
        || funding.lock_time != absolute::LockTime::ZERO
        || funding.input.is_empty()
        || funding.input.len() != request.prevouts.len()
        || !request.return_script.is_p2wpkh()
        || funding.input.iter().any(|input| {
            !input.script_sig.is_empty() || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        })
        || request
            .prevouts
            .iter()
            .any(|output| !output.script_pubkey.is_p2wpkh())
    {
        return Err(StageFundingError::State);
    }
    let total_in = request
        .prevouts
        .iter()
        .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
        .ok_or(StageFundingError::State)?;
    let total_out = funding
        .output
        .iter()
        .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
        .ok_or(StageFundingError::State)?;
    let original_fee = total_in
        .checked_sub(total_out)
        .ok_or(StageFundingError::State)?;
    let package_fee = match request.package {
        Some(package) => {
            if !package
                .tip
                .is_fresh(request.now_utc, policy.max_quote_age_seconds)
                || package.tip.profile != tip.profile
                || package.tip.tip_hash != tip.tip_hash
                || package.tip.height != tip.height
                || package.tip.mtp != tip.mtp
                || package.tip.chainwork != tip.chainwork
                || package.fee.base_fee_sat != original_fee
                || package.fee.descendant_fee_sat < original_fee
                || package.fee.descendant_count == 0
            {
                return Err(StageFundingError::Backend);
            }
            package
                .replacement_fee_floor_sat()
                .map_err(|_| StageFundingError::Backend)?
        }
        None => original_fee,
    };
    let max_cancel = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: funding
            .input
            .iter()
            .map(|input| TxIn {
                previous_output: input.previous_output,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::from_slice(&[vec![0; 73], vec![0; 33]]),
            })
            .collect(),
        output: vec![TxOut {
            value: Amount::from_sat(546),
            script_pubkey: request.return_script.clone(),
        }],
    };
    let vsize = u128::try_from(max_cancel.vsize()).map_err(|_| StageFundingError::State)?;
    let estimated = u128::from(estimate.sat_per_kvb)
        .checked_mul(vsize)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::LocalPolicy)?
        / 1_000;
    let estimated = u64::try_from(estimated).map_err(|_| StageFundingError::LocalPolicy)?;
    let mut fee = estimated.max(
        package_fee
            .checked_add(policy.min_fee_increment_sat)
            .ok_or(StageFundingError::LocalPolicy)?,
    );
    if let Some(previous) = request.previous_cancel {
        fee = fee.max(
            previous
                .fee_sat
                .checked_add(
                    previous
                        .min_fee_increment_sat
                        .max(policy.min_fee_increment_sat),
                )
                .ok_or(StageFundingError::LocalPolicy)?,
        );
    }
    if fee > policy.max_fee_sat
        || total_in
            .checked_sub(fee)
            .is_none_or(|net| net < policy.min_net_amount_sat.max(546))
    {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(LocalCancelFeePolicy {
        fee_sat: fee,
        max_fee_sat: policy.max_fee_sat,
        min_fee_increment_sat: policy.min_fee_increment_sat,
    })
}

fn cancel_covers_mempool_package(cancel_fee: u64, package_fee: u64, increment: u64) -> bool {
    package_fee
        .checked_add(increment)
        .is_some_and(|minimum| cancel_fee >= minimum)
}

#[cfg(test)]
mod cancel_package_tests {
    use super::cancel_covers_mempool_package;

    #[test]
    fn cancel_must_outbid_the_whole_descendant_package() {
        assert!(!cancel_covers_mempool_package(5_499, 4_500, 1_000));
        assert!(cancel_covers_mempool_package(5_500, 4_500, 1_000));
        assert!(!cancel_covers_mempool_package(u64::MAX, u64::MAX, 1));
    }
}

fn cpfp_replacement_fee_authorized(
    policy: LocalCpfpDispatchPolicy,
    fee: u64,
    previous_fee: u64,
    previous_step: u64,
    candidate_step: u64,
) -> bool {
    let increment = policy
        .min_fee_increment_sat
        .max(previous_step)
        .max(candidate_step);
    fee <= policy.max_fee_sat
        && previous_fee
            .checked_add(increment)
            .is_some_and(|minimum| fee >= minimum)
}

#[cfg(test)]
mod cpfp_replacement_dispatch_tests {
    use super::*;

    #[test]
    fn replacement_requires_current_cap_and_strongest_increment() {
        let policy = LocalCpfpDispatchPolicy {
            max_fee_sat: 6_000,
            min_fee_increment_sat: 500,
        };
        assert!(cpfp_replacement_fee_authorized(
            policy, 6_000, 4_000, 500, 2_000
        ));
        for (policy, previous_fee, previous_step, candidate_step) in [
            (
                LocalCpfpDispatchPolicy {
                    max_fee_sat: 5_999,
                    ..policy
                },
                4_000,
                500,
                500,
            ),
            (
                LocalCpfpDispatchPolicy {
                    min_fee_increment_sat: 2_001,
                    ..policy
                },
                4_000,
                500,
                500,
            ),
            (policy, 4_000, 2_001, 500),
            (policy, 4_000, 500, 2_001),
            (policy, u64::MAX, 500, 500),
        ] {
            assert!(!cpfp_replacement_fee_authorized(
                policy,
                6_000,
                previous_fee,
                previous_step,
                candidate_step
            ));
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingCpfpPreparationStatus {
    NoCandidates,
    Observed(FundingCpfpObservationStatus),
    ExistingCandidate,
    ParentConfirmed,
    ParentUnavailable,
    NoBumpNeeded,
    Queued(Txid),
}

fn observe_electrum_cpfp_inputs(
    backend: &ElectrumBackend,
    funding: &Transaction,
    prevouts: &[TxOut],
    tip: &TipObservation,
) -> Result<u64, StageFundingError> {
    let tip_hash = tip
        .tip_hash
        .parse()
        .map_err(|_| StageFundingError::Backend)?;
    let mut total = 0u64;
    for (input, expected) in funding.input.iter().zip(prevouts) {
        let input = input.previous_output;
        let indexed = backend
            .observe_script_outpoint_at(input, &expected.script_pubkey, Some(tip_hash))
            .map_err(|_| StageFundingError::Backend)?;
        if !tip.same_chain_state(indexed.path.tip_observation())
            || indexed.available
            || !indexed.funding.is_some_and(|row| {
                matches!(row.location, TransactionLocation::Confirmed { .. })
                    && row.transaction.output.get(input.vout as usize) == Some(expected)
            })
            || !indexed.spender.is_some_and(|seen| {
                matches!(seen.transaction.location, TransactionLocation::Mempool)
                    && seen.transaction.transaction == *funding
            })
        {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        total = total
            .checked_add(expected.value.to_sat())
            .ok_or(StageFundingError::State)?;
    }
    Ok(total)
}

pub fn advance_recovered_regtest_cpfp_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    change_pubkey: &PublicKey,
    policy: LocalCpfpFeeQuotePolicy,
    signer: F,
) -> Result<FundingCpfpPreparationStatus, StageFundingError>
where
    F: FnOnce(&CpfpIntent<'_>, &CpfpSignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_regtest_cpfp_with_quote(
        journal,
        agreement,
        source.into(),
        change_pubkey,
        policy,
        signer,
        false,
    )
}

pub fn reprice_recovered_regtest_cpfp_with_quote<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    change_pubkey: &PublicKey,
    policy: LocalCpfpFeeQuotePolicy,
    signer: F,
) -> Result<FundingCpfpPreparationStatus, StageFundingError>
where
    F: FnOnce(&CpfpIntent<'_>, &CpfpSignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    prepare_regtest_cpfp_with_quote(
        journal,
        agreement,
        source.into(),
        change_pubkey,
        policy,
        signer,
        true,
    )
}

#[allow(clippy::too_many_arguments)]
fn prepare_regtest_cpfp_with_quote<F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: RegtestRecoverySource<'_>,
    change_pubkey: &PublicKey,
    policy: LocalCpfpFeeQuotePolicy,
    signer: F,
    replacement: bool,
) -> Result<FundingCpfpPreparationStatus, StageFundingError>
where
    F: FnOnce(&CpfpIntent<'_>, &CpfpSignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (mut revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_sent"] != true
        || state["funding_released"] != true
    {
        return Err(StageFundingError::State);
    }
    validate_funding_cpfp_attempts_record(trade_id, &state)?;
    let previous = state["funding_cpfp_attempts"]
        .as_array()
        .and_then(|attempts| attempts.last())
        .cloned();
    if !replacement && previous.is_some() {
        return Ok(FundingCpfpPreparationStatus::ExistingCandidate);
    }
    if replacement && previous.is_none() {
        return Ok(FundingCpfpPreparationStatus::NoCandidates);
    }
    let previous = previous.filter(|_| replacement);
    let (leg, own_leg, cutoff) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (terms.first(), WatchLeg::First, terms.first_funding_utc()),
        Some("Participant") => (terms.second(), WatchLeg::Second, terms.second_funding_utc()),
        _ => return Err(StageFundingError::State),
    };
    if state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event_id").is_some()
        || state.get("peer_abort_event_id").is_some()
        || state["secret_exposure_possible"] == true
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state.get("queued_second_redeem").is_some()
        || ["first", "second"].iter().any(|name| {
            state["watch_reorg_pending"][name] == true
                || state["settlement_observation_fault"][name] == true
        })
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    if !cpfp_before_funding_cutoff(now, cutoff) {
        return Err(StageFundingError::LocalPolicy);
    }
    let RegtestRecoverySource::Electrum(backend) = source;
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let result = (|| {
        if replacement {
            let observed = reconcile_queued_regtest_funding_cpfp(journal, agreement, backend)?;
            if observed != FundingCpfpObservationStatus::InMempool {
                return Ok(match observed {
                    FundingCpfpObservationStatus::NotFound
                    | FundingCpfpObservationStatus::OlderInMempool => {
                        FundingCpfpPreparationStatus::ExistingCandidate
                    }
                    _ => FundingCpfpPreparationStatus::Observed(observed),
                });
            }
            (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
            if ["first", "second"]
                .iter()
                .any(|name| state["watch_reorg_pending"][name] == true)
            {
                return Err(StageFundingError::LocalPolicy);
            }
        }
        let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
        let change_vout = u32::try_from(
            funding
                .output
                .iter()
                .position(|out| out.script_pubkey.is_p2wpkh())
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        let change = &funding.output[change_vout as usize];
        if !change_pubkey.compressed
            || ScriptBuf::new_p2wpkh(
                &change_pubkey
                    .wpubkey_hash()
                    .map_err(|_| StageFundingError::State)?,
            ) != change.script_pubkey
        {
            return Err(StageFundingError::Binding(Error::Contract));
        }
        let point = OutPoint::new(funding.compute_txid(), change_vout);
        let current = backend
            .observe_script_outpoint(point, &change.script_pubkey)
            .map_err(|_| StageFundingError::Backend)?;
        let Some(parent) = current.funding.as_ref() else {
            return Ok(FundingCpfpPreparationStatus::ParentUnavailable);
        };
        if parent.transaction != funding {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        if matches!(parent.location, TransactionLocation::Confirmed { .. }) {
            if reconcile_queued_regtest_funding(journal, agreement, backend)?
                != FundingDispatchStatus::Confirmed
            {
                return Err(StageFundingError::Binding(Error::Risk));
            }
            return Ok(FundingCpfpPreparationStatus::ParentConfirmed);
        }
        if !matches!(parent.location, TransactionLocation::Mempool)
            || funding_confirmation_baseline(&state).is_some()
        {
            return Err(StageFundingError::Binding(Error::Risk));
        }
        let previous_tx: Option<Transaction> = previous
            .as_ref()
            .map(|record| {
                let raw = record["raw_hex"].as_str().ok_or(StageFundingError::State)?;
                deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
                    .map_err(|_| StageFundingError::State)
            })
            .transpose()?;
        let change_matches =
            |view: &ElectrumOutpointObservation| match (&previous_tx, &view.spender) {
                (None, None) => view.available,
                (Some(previous), Some(seen)) => {
                    !view.available
                        && matches!(seen.transaction.location, TransactionLocation::Mempool)
                        && seen.transaction.transaction == *previous
                }
                _ => false,
            };
        if !change_matches(&current) {
            return Err(StageFundingError::LocalPolicy);
        }
        let tip = current.path.tip_observation();
        let tip_hash = tip
            .tip_hash
            .parse()
            .map_err(|_| StageFundingError::Backend)?;
        let inputs = observe_electrum_cpfp_inputs(backend, &funding, &prevouts, tip)?;
        let outputs = funding
            .output
            .iter()
            .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
            .ok_or(StageFundingError::State)?;
        let parent_fee = inputs
            .checked_sub(outputs)
            .ok_or(StageFundingError::State)?;
        let parent_size = funding.vsize() as u64;
        let package = MempoolAncestorPackageObservation {
            fee: MempoolAncestorPackageFee {
                base_fee_sat: parent_fee,
                base_vsize: parent_size,
                ancestor_fee_sat: parent_fee,
                ancestor_vsize: parent_size,
                ancestor_count: 1,
            },
            tip: tip.clone(),
        };
        let quote = backend
            .estimate_fee(policy.target_blocks, &leg.chain_profile)
            .map_err(|_| StageFundingError::Backend)?;
        let quote_now = crate::control_utc(0)?;
        if !cpfp_before_funding_cutoff(quote_now, cutoff) {
            return Err(StageFundingError::LocalPolicy);
        }
        let Some(mut quoted) = quote_regtest_funding_cpfp_fee(CpfpFeeQuoteRequest {
            observation: &quote,
            current_tip: tip,
            funding: &funding,
            change_vout,
            package: &package,
            policy,
            now_utc: quote_now,
        })?
        else {
            return Ok(FundingCpfpPreparationStatus::NoBumpNeeded);
        };
        let previous_fee = previous
            .as_ref()
            .map(|record| {
                let fee =
                    purity_wire::uint(&record["fee_sat"]).map_err(|_| StageFundingError::State)?;
                let step = purity_wire::uint(&record["min_fee_increment_sat"])
                    .map_err(|_| StageFundingError::State)?;
                quoted.min_fee_increment_sat = quoted.min_fee_increment_sat.max(step);
                Ok::<_, StageFundingError>(fee)
            })
            .transpose()?;
        if let Some(fee) = previous_fee {
            let minimum = fee
                .checked_add(quoted.min_fee_increment_sat)
                .filter(|minimum| *minimum <= quoted.max_fee_sat)
                .ok_or(StageFundingError::LocalPolicy)?;
            if quoted.fee_sat < minimum {
                return Ok(FundingCpfpPreparationStatus::NoBumpNeeded);
            }
        }
        let txid = queue_regtest_funding_cpfp_with_signer(
            journal,
            trade_id,
            revision,
            change_pubkey,
            quoted,
            |intent, request| {
                let signature = signer(intent, request)?;
                if let (Some(previous), Some(previous_fee)) = (&previous_tx, previous_fee) {
                    let mut signed = request.unsigned_tx.clone();
                    signed.input[0].witness =
                        Witness::from_slice(&[signature.to_vec(), change_pubkey.to_bytes()]);
                    if u128::from(quoted.fee_sat) * previous.vsize() as u128
                        <= u128::from(previous_fee) * signed.vsize() as u128
                    {
                        return Err(Error::Contract);
                    }
                }
                let checked = backend
                    .observe_script_outpoint_at(point, &change.script_pubkey, Some(tip_hash))
                    .map_err(|_| Error::Risk)?;
                if !checked.path.tip_observation().same_chain_state(tip)
                    || !change_matches(&checked)
                    || !checked.funding.is_some_and(|row| {
                        matches!(row.location, TransactionLocation::Mempool)
                            && row.transaction == funding
                    })
                    || observe_electrum_cpfp_inputs(backend, &funding, &prevouts, tip)
                        .map_err(|_| Error::Risk)?
                        != inputs
                {
                    return Err(Error::Risk);
                }
                let now = crate::control_utc(0).map_err(|_| Error::Risk)?;
                if !tip.is_fresh(now, policy.max_quote_age_seconds)
                    || !quote.tip.is_fresh(now, policy.max_quote_age_seconds)
                    || !cpfp_before_funding_cutoff(now, cutoff)
                {
                    return Err(Error::Risk);
                }
                Ok(signature)
            },
        )?;
        Ok(FundingCpfpPreparationStatus::Queued(txid))
    })();
    if matches!(
        result,
        Err(StageFundingError::Backend | StageFundingError::Binding(Error::Risk))
    ) {
        mark_watch_fault(journal, agreement, own_leg).map_err(|error| match error {
            WatchError::Journal(error) => StageFundingError::Journal(error),
            _ => StageFundingError::State,
        })?;
    }
    result
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalCpfpFeeQuotePolicy {
    pub target_blocks: u32,
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
    pub min_net_amount: u64,
    pub max_quote_age_seconds: u64,
}
impl LocalCpfpFeeQuotePolicy {
    pub fn is_valid(&self) -> bool {
        (1..=1008).contains(&self.target_blocks)
            && self.max_fee_sat > 0
            && self.max_fee_sat <= 2_100_000_000_000_000
            && self.min_fee_increment_sat > 0
            && self.min_fee_increment_sat <= self.max_fee_sat
            && self.min_net_amount > 0
            && self.min_net_amount <= 2_100_000_000_000_000
            && (1..=30).contains(&self.max_quote_age_seconds)
    }
}
pub struct CpfpFeeQuoteRequest<'a> {
    pub observation: &'a FeeObservation,
    pub current_tip: &'a TipObservation,
    pub funding: &'a Transaction,
    pub change_vout: u32,
    pub package: &'a MempoolAncestorPackageObservation,
    pub policy: LocalCpfpFeeQuotePolicy,
    pub now_utc: u64,
}

pub struct CpfpReplacementFeeQuoteRequest<'a> {
    pub quote: CpfpFeeQuoteRequest<'a>,
    pub previous_fee_sat: u64,
    pub previous_min_fee_increment_sat: u64,
    pub descendants: &'a MempoolPackageObservation,
}

pub fn quote_regtest_funding_cpfp_replacement_fee(
    request: CpfpReplacementFeeQuoteRequest<'_>,
) -> Result<Option<LocalCpfpFeePolicy>, StageFundingError> {
    let tip = request.quote.current_tip;
    let observed = &request.descendants.tip;
    let package = &request.descendants.fee;
    if observed.profile != tip.profile
        || observed.tip_hash != tip.tip_hash
        || observed.height != tip.height
        || observed.mtp != tip.mtp
        || observed.chainwork != tip.chainwork
        || !observed.is_fresh(
            request.quote.now_utc,
            request.quote.policy.max_quote_age_seconds,
        )
        || package.base_fee_sat != request.previous_fee_sat
        || package.descendant_count == 0
        || package.descendant_fee_sat < request.previous_fee_sat
        || package.descendant_fee_sat > 2_100_000_000_000_000
    {
        return Err(StageFundingError::Backend);
    }
    if request.previous_fee_sat == 0 || request.previous_min_fee_increment_sat == 0 {
        return Err(StageFundingError::LocalPolicy);
    }
    let increment = request
        .previous_min_fee_increment_sat
        .max(request.quote.policy.min_fee_increment_sat);
    let minimum = request
        .previous_fee_sat
        .checked_add(increment)
        .ok_or(StageFundingError::LocalPolicy)?;
    let Some(mut quoted) = quote_regtest_funding_cpfp_fee(request.quote)? else {
        return Ok(None);
    };
    // A replacement threshold does not bid higher than the current target.
    if quoted.fee_sat < minimum {
        return Ok(None);
    }
    if !cancel_covers_mempool_package(
        quoted.fee_sat,
        request
            .descendants
            .replacement_fee_floor_sat()
            .map_err(|_| StageFundingError::Backend)?,
        increment,
    ) {
        return Err(StageFundingError::LocalPolicy);
    }
    quoted.min_fee_increment_sat = increment;
    Ok(Some(quoted))
}

pub fn quote_regtest_funding_cpfp_fee(
    request: CpfpFeeQuoteRequest<'_>,
) -> Result<Option<LocalCpfpFeePolicy>, StageFundingError> {
    let policy = request.policy;
    if !policy.is_valid() {
        return Err(StageFundingError::LocalPolicy);
    }
    let estimate = request
        .observation
        .estimate
        .as_ref()
        .ok_or(StageFundingError::LocalPolicy)?;
    let tip = request.current_tip;
    for observed in [tip, &request.observation.tip, &request.package.tip] {
        if !observed.is_fresh(request.now_utc, policy.max_quote_age_seconds)
            || observed.profile != tip.profile
            || observed.tip_hash != tip.tip_hash
            || observed.height != tip.height
            || observed.mtp != tip.mtp
            || observed.chainwork != tip.chainwork
        {
            return Err(StageFundingError::Backend);
        }
    }
    if estimate.requested_blocks != policy.target_blocks
        || estimate.blocks == 0
        || estimate.blocks > policy.target_blocks
        || estimate.sat_per_kvb == 0
    {
        return Err(StageFundingError::Backend);
    }
    let funding = request.funding;
    let change = funding
        .output
        .get(request.change_vout as usize)
        .ok_or(StageFundingError::State)?;
    let other = funding
        .output
        .get(
            1usize
                .checked_sub(request.change_vout as usize)
                .ok_or(StageFundingError::State)?,
        )
        .ok_or(StageFundingError::State)?;
    let package = &request.package.fee;
    if funding.version != transaction::Version::TWO
        || funding.lock_time != absolute::LockTime::ZERO
        || funding.input.is_empty()
        || funding.output.len() != 2
        || !change.script_pubkey.is_p2wpkh()
        || !other.script_pubkey.is_p2wsh()
        || funding.input.iter().any(|input| {
            !input.script_sig.is_empty() || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        })
        || package.base_vsize != funding.vsize() as u64
        || package.base_fee_sat == 0
        || package.ancestor_count == 0
        || package.ancestor_vsize < package.base_vsize
        || package.ancestor_fee_sat < package.base_fee_sat
        || package.ancestor_fee_sat > 2_100_000_000_000_000
        || package.ancestor_count == 1
            && (package.ancestor_vsize != package.base_vsize
                || package.ancestor_fee_sat != package.base_fee_sat)
    {
        return Err(StageFundingError::State);
    }
    let rate = u128::from(estimate.sat_per_kvb);
    let ancestor_size = u128::from(package.ancestor_vsize);
    let ancestor_target = rate
        .checked_mul(ancestor_size)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::LocalPolicy)?
        / 1000;
    if u128::from(package.ancestor_fee_sat) >= ancestor_target {
        return Ok(None);
    }
    let child = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(funding.compute_txid(), request.change_vout),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::from_slice(&[vec![0; 73], vec![0; 33]]),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(546),
            script_pubkey: change.script_pubkey.clone(),
        }],
    };
    let child_size = child.vsize() as u128;
    let size = ancestor_size
        .checked_add(child_size)
        .ok_or(StageFundingError::LocalPolicy)?;
    let target = rate
        .checked_mul(size)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::LocalPolicy)?
        / 1000;
    let own_target = rate
        .checked_mul(child_size)
        .and_then(|value| value.checked_add(999))
        .ok_or(StageFundingError::LocalPolicy)?
        / 1000;
    let fee = target
        .checked_sub(u128::from(package.ancestor_fee_sat))
        .ok_or(StageFundingError::LocalPolicy)?
        .max(own_target);
    let fee = u64::try_from(fee).map_err(|_| StageFundingError::LocalPolicy)?;
    if fee == 0
        || fee > policy.max_fee_sat
        || change
            .value
            .to_sat()
            .checked_sub(fee)
            .is_none_or(|net| net < policy.min_net_amount.max(546))
    {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(Some(LocalCpfpFeePolicy {
        fee_sat: fee,
        max_fee_sat: policy.max_fee_sat,
        min_net_amount: policy.min_net_amount,
        min_fee_increment_sat: policy.min_fee_increment_sat,
    }))
}

#[derive(Debug, Clone, Copy)]
pub struct LocalCpfpFeePolicy {
    pub fee_sat: u64,
    pub max_fee_sat: u64,
    pub min_net_amount: u64,
    pub min_fee_increment_sat: u64,
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalCpfpDispatchPolicy {
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingCpfpDispatchStatus {
    NoPending,
    RevalidationRequired,
    ParentUnavailable,
    ParentConfirmed,
    Confirmed,
    OlderConfirmed,
    ReorgPending,
    InMempool,
    LocalPolicyRejected,
    BroadcastAccepted,
    BroadcastRejected,
    BroadcastUnknown,
}

/// Creates an immutable owned-change child and its exact outbox action. The
/// chain state and package acceptability are checked again by the dispatcher.
pub fn queue_regtest_funding_cpfp(
    journal: &mut Journal,
    trade_id: &str,
    expected_revision: u64,
    change_key: &[u8; 32],
    policy: LocalCpfpFeePolicy,
) -> Result<Txid, StageFundingError> {
    let secret = SecretKey::from_slice(change_key).map_err(|_| StageFundingError::State)?;
    let public = PublicKey::new(secret.public_key(&Secp256k1::new()));
    queue_regtest_funding_cpfp_with_signer(
        journal,
        trade_id,
        expected_revision,
        &public,
        policy,
        |intent, request| purity_swap::sign_cpfp(intent, request, change_key),
    )
}

pub fn queue_regtest_funding_cpfp_with_signer<F>(
    journal: &mut Journal,
    trade_id: &str,
    expected_revision: u64,
    change_pubkey: &PublicKey,
    policy: LocalCpfpFeePolicy,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(&CpfpIntent<'_>, &CpfpSignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["funding_released"] != true
        || state["funding_cancel_requested"] == true
        || state["recovery_only"] == true
        || state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state.get("funding_confirmation").is_some()
        || state["funding_cpfp_confirmed_blocks"]
            .as_object()
            .is_some_and(|blocks| !blocks.is_empty())
        || policy.fee_sat == 0
        || policy.min_fee_increment_sat == 0
        || policy.fee_sat > policy.max_fee_sat
    {
        return Err(StageFundingError::State);
    }
    let frozen = &state["frozen_funding"];
    let funding_raw = hex::decode(frozen["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let funding: Transaction = deserialize(&funding_raw).map_err(|_| StageFundingError::State)?;
    if serialize(&funding) != funding_raw || frozen["txid"] != funding.compute_txid().to_string() {
        return Err(StageFundingError::State);
    }
    let change_vout = funding
        .output
        .iter()
        .position(|output| output.script_pubkey.is_p2wpkh())
        .ok_or(StageFundingError::State)?;
    let change = &funding.output[change_vout];
    let net = change
        .value
        .to_sat()
        .checked_sub(policy.fee_sat)
        .ok_or(StageFundingError::State)?;
    if net < policy.min_net_amount.max(546) {
        return Err(StageFundingError::State);
    }
    let previous = state.get("funding_cpfp_attempts").and_then(Value::as_array);
    let previous_txid = previous
        .and_then(|attempts| attempts.last())
        .map(|record| record["txid"].as_str().ok_or(StageFundingError::State))
        .transpose()?
        .map(str::to_owned);
    if let Some(record) = previous.and_then(|attempts| attempts.last()) {
        let old_fee =
            purity_wire::uint(&record["fee_sat"]).map_err(|_| StageFundingError::State)?;
        if policy.fee_sat
            < old_fee
                .checked_add(policy.min_fee_increment_sat)
                .ok_or(StageFundingError::State)?
        {
            return Err(StageFundingError::State);
        }
    }
    let mut child = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(
                funding.compute_txid(),
                u32::try_from(change_vout).map_err(|_| StageFundingError::State)?,
            ),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(net),
            script_pubkey: change.script_pubkey.clone(),
        }],
    };
    let signature = sign_cpfp_with(
        &CpfpIntent {
            funding: &funding,
            change_vout: u32::try_from(change_vout).map_err(|_| StageFundingError::State)?,
            fee_cap: policy.max_fee_sat,
            min_net_amount: policy.min_net_amount,
        },
        &CpfpSignRequest {
            unsigned_tx: child.clone(),
        },
        change_pubkey,
        signer,
    )?;
    child.input[0].witness = Witness::from_slice(&[signature.to_vec(), change_pubkey.to_bytes()]);
    let txid = child.compute_txid();
    let raw = hex::encode(serialize(&child));
    let record = json!({
        "agreement_id":state["ready_event"]["payload"]["agreement_id"],
        "funding_txid":funding.compute_txid().to_string(),
        "txid":txid.to_string(),
        "raw_hex":raw,
        "change_vout":change_vout.to_string(),
        "fee_sat":policy.fee_sat.to_string(),
        "max_fee_sat":policy.max_fee_sat.to_string(),
        "min_net_amount":policy.min_net_amount.to_string(),
        "min_fee_increment_sat":policy.min_fee_increment_sat.to_string(),
        "previous_txid":previous_txid,
    });
    if let Some(attempts) = state.get_mut("funding_cpfp_attempts") {
        attempts
            .as_array_mut()
            .ok_or(StageFundingError::State)?
            .push(record);
    } else {
        state["funding_cpfp_attempts"] = json!([record]);
    }
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("cpfp:{txid}"),
            payload: json!({"type":"BROADCAST_CPFP","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

fn persist_cpfp_lineage(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    watch_leg: WatchLeg,
    confirmed_candidate: Option<(Txid, BlockHash)>,
    mut confirmation_lost: bool,
) -> Result<(), StageFundingError> {
    journal.current_writer()?;
    let trade_id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let mut changed = false;
    if let Some((txid, block)) = confirmed_candidate {
        let known = &state["funding_cpfp_confirmed_blocks"][txid.to_string()];
        if known.is_null() {
            if !state["funding_cpfp_confirmed_blocks"].is_object() {
                state["funding_cpfp_confirmed_blocks"] = json!({});
            }
            state["funding_cpfp_confirmed_blocks"][txid.to_string()] = block.to_string().into();
            changed = true;
        } else if known != &block.to_string() {
            confirmation_lost = true;
        }
    }
    let leg = if watch_leg == WatchLeg::First {
        "first"
    } else {
        "second"
    };
    if confirmation_lost && state["watch_reorg_pending"][leg] != true {
        if !state["watch_reorg_pending"].is_object() {
            state["watch_reorg_pending"] = json!({});
        }
        state["watch_reorg_pending"][leg] = true.into();
        changed = true;
    }
    if changed {
        journal.commit(trade_id, revision, &state, &[])?;
    }
    journal.current_writer()?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingCpfpObservationStatus {
    NoCandidates,
    NotFound,
    InMempool,
    OlderInMempool,
    Confirmed,
    OlderConfirmed,
    ReorgPending,
}

impl From<FundingCpfpObservationStatus> for FundingCpfpDispatchStatus {
    fn from(observed: FundingCpfpObservationStatus) -> Self {
        match observed {
            FundingCpfpObservationStatus::NoCandidates => Self::NoPending,
            FundingCpfpObservationStatus::Confirmed => Self::Confirmed,
            FundingCpfpObservationStatus::OlderConfirmed => Self::OlderConfirmed,
            FundingCpfpObservationStatus::ReorgPending => Self::ReorgPending,
            FundingCpfpObservationStatus::InMempool => Self::InMempool,
            FundingCpfpObservationStatus::NotFound
            | FundingCpfpObservationStatus::OlderInMempool => Self::LocalPolicyRejected,
        }
    }
}

/// Observes all immutable CPFP candidates even after cancellation or recovery
/// import. It never reads a sendable outbox or invokes a broadcast callback.
pub fn reconcile_queued_regtest_funding_cpfp<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingCpfpObservationStatus, StageFundingError> {
    use FundingCpfpObservationStatus as Status;

    journal.current_writer()?;
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    validate_funding_cpfp_attempts_record(terms.trade_id(), &state)?;
    let Some(attempts) = state["funding_cpfp_attempts"].as_array() else {
        return Ok(Status::NoCandidates);
    };
    let (leg, watch_leg) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (terms.first(), WatchLeg::First),
        Some("Participant") => (terms.second(), WatchLeg::Second),
        _ => return Err(StageFundingError::State),
    };
    if state["funding_released"] != true
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = source.into();
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let result = (|| {
        let raw = hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        let funding: Transaction = deserialize(&raw).map_err(|_| StageFundingError::State)?;
        let txid = funding.compute_txid();
        let latest = attempts.last().ok_or(StageFundingError::State)?;
        let change_vout = u32::try_from(
            purity_wire::uint(&latest["change_vout"]).map_err(|_| StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        let change = funding
            .output
            .get(change_vout as usize)
            .ok_or(StageFundingError::State)?;
        let parent = backend
            .observe_script_transaction(txid, &leg.htlc.script_pubkey())
            .map_err(|_| StageFundingError::Backend)?;
        let parent_observation = match &parent.state {
            TransactionPollState::Mempool(row)
            | TransactionPollState::Confirmed {
                observation: row, ..
            } if row.transaction == funding => Some(row),
            TransactionPollState::NotFound => None,
            _ => return Err(StageFundingError::State),
        };
        let parent_lost = funding_poll_lost_confirmation(&state, &parent.state);
        record_initial_funding_confirmation(journal, agreement, txid, &parent, watch_leg)?;
        let tip = parent.path.tip_observation();
        let change_view = backend
            .observe_script_outpoint_at(
                OutPoint::new(txid, change_vout),
                &change.script_pubkey,
                Some(
                    tip.tip_hash
                        .parse()
                        .map_err(|_| StageFundingError::Backend)?,
                ),
            )
            .map_err(|_| StageFundingError::Backend)?;
        if !tip.same_chain_state(change_view.path.tip_observation())
            || !tip.is_fresh(crate::control_utc(0)?, 30)
            || parent_observation.map(|row| (&row.transaction, &row.location))
                != change_view
                    .funding
                    .as_ref()
                    .map(|row| (&row.transaction, &row.location))
        {
            return Err(StageFundingError::Backend);
        }
        let mut confirmed = None;
        let mut status = Status::NotFound;
        if let Some(spender) = change_view.spender {
            let child = spender.transaction;
            let id = child.transaction.compute_txid();
            if let Some(candidate) = attempts
                .iter()
                .find(|candidate| candidate["txid"] == id.to_string())
            {
                if hex::encode(serialize(&child.transaction)) != candidate["raw_hex"] {
                    return Err(StageFundingError::State);
                }
                let latest = candidate == latest;
                status = match child.location {
                    TransactionLocation::Confirmed {
                        block,
                        confirmations,
                    } => {
                        if !parent_observation.is_some_and(|row| {
                            matches!(row.location, TransactionLocation::Confirmed {
                                confirmations: parent_depth, ..
                            } if parent_depth >= confirmations)
                        }) {
                            return Err(StageFundingError::Backend);
                        }
                        confirmed = Some((id, block));
                        if latest {
                            Status::Confirmed
                        } else {
                            Status::OlderConfirmed
                        }
                    }
                    TransactionLocation::Mempool => {
                        if latest {
                            Status::InMempool
                        } else {
                            Status::OlderInMempool
                        }
                    }
                    TransactionLocation::Orphaned { .. } => return Err(StageFundingError::Backend),
                };
            }
        }
        let child_lost = state["funding_cpfp_confirmed_blocks"]
            .as_object()
            .is_some_and(|blocks| {
                blocks.iter().any(|(id, hash)| {
                    confirmed.is_none_or(|(txid, block)| {
                        id != &txid.to_string() || hash != &block.to_string()
                    })
                })
            });
        let reorg = parent_lost || child_lost;
        persist_cpfp_lineage(journal, agreement, watch_leg, confirmed, reorg)?;
        Ok(if reorg { Status::ReorgPending } else { status })
    })();
    if matches!(
        result,
        Err(StageFundingError::Backend | StageFundingError::State)
    ) {
        persist_cpfp_lineage(journal, agreement, watch_leg, None, true)?;
    }
    result
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ElectrumCpfpDispatchReview {
    pub trade_id: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub fee_sat: u64,
    pub tip_hash: BlockHash,
}

/// Submits the exact retained child after local verification and approval.
pub fn dispatch_queued_regtest_funding_cpfp_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    policy: LocalCpfpDispatchPolicy,
    approve: impl FnOnce(&ElectrumCpfpDispatchReview) -> bool,
) -> Result<FundingCpfpDispatchStatus, StageFundingError> {
    use FundingCpfpDispatchStatus as Dispatch;
    use FundingCpfpObservationStatus as Observed;

    if policy.max_fee_sat == 0 || policy.min_fee_increment_sat == 0 {
        return Err(StageFundingError::LocalPolicy);
    }
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true || state.get("funding_cpfp_attempts").is_none() {
        return Ok(Dispatch::NoPending);
    }
    match reconcile_queued_regtest_funding_cpfp(journal, agreement, backend)? {
        Observed::NotFound | Observed::OlderInMempool => {}
        observed => return Ok(observed.into()),
    }
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let action = ElectrumAction::FundingCpfp;
    if let Some(receipt) = action.blocking_receipt(&state, true)? {
        return Ok(match receipt {
            ElectrumReceipt::Unknown => Dispatch::BroadcastUnknown,
            ElectrumReceipt::Accepted => Dispatch::BroadcastAccepted,
        });
    }
    let cutoff = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => terms.first_funding_utc(),
        Some("Participant") => terms.second_funding_utc(),
        _ => return Err(StageFundingError::State),
    };
    if state.get("funding_confirmation").is_some() {
        return Ok(Dispatch::ParentConfirmed);
    }
    if state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || state.get("local_abort_event_id").is_some()
        || state.get("peer_abort_event_id").is_some()
        || state.get("observed_secret").is_some()
        || ["first", "second"].iter().any(|name| {
            state["watch_reorg_pending"][name] == true
                || state["settlement_observation_fault"][name] == true
        })
        || !cpfp_before_funding_cutoff(crate::control_utc(0)?, cutoff)
    {
        return Ok(Dispatch::LocalPolicyRejected);
    }
    let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
    let attempts = state["funding_cpfp_attempts"]
        .as_array()
        .ok_or(StageFundingError::State)?;
    let (latest, older) = attempts.split_last().ok_or(StageFundingError::State)?;
    let amount =
        |record: &Value, key| purity_wire::uint(&record[key]).map_err(|_| StageFundingError::State);
    let decode = |record: &Value| -> Result<Transaction, StageFundingError> {
        let raw = record["raw_hex"].as_str().ok_or(StageFundingError::State)?;
        deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
            .map_err(|_| StageFundingError::State)
    };
    let signed = decode(latest)?;
    let previous = older.last().map(decode).transpose()?;
    let fee = amount(latest, "fee_sat")?;
    if fee > policy.max_fee_sat || journal.checkpoint.is_none() {
        return Ok(Dispatch::LocalPolicyRejected);
    }
    if let Some((record, previous)) = older.last().zip(previous.as_ref()) {
        let previous_fee = amount(record, "fee_sat")?;
        if !cpfp_replacement_fee_authorized(
            policy,
            fee,
            previous_fee,
            amount(record, "min_fee_increment_sat")?,
            amount(latest, "min_fee_increment_sat")?,
        ) || u128::from(fee) * previous.vsize() as u128
            <= u128::from(previous_fee) * signed.vsize() as u128
        {
            return Ok(Dispatch::LocalPolicyRejected);
        }
    }
    let point = signed.input[0].previous_output;
    let change = funding
        .output
        .get(point.vout as usize)
        .ok_or(StageFundingError::State)?;
    let current = backend
        .observe_script_outpoint(point, &change.script_pubkey)
        .map_err(|_| StageFundingError::Backend)?;
    let Some(parent) = &current.funding else {
        return Ok(Dispatch::ParentUnavailable);
    };
    if parent.transaction != funding {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    if matches!(parent.location, TransactionLocation::Confirmed { .. }) {
        return Ok(Dispatch::ParentConfirmed);
    }
    if !matches!(parent.location, TransactionLocation::Mempool) {
        return Ok(Dispatch::ParentUnavailable);
    }
    let check_change =
        |view: &ElectrumOutpointObservation| match (previous.as_ref(), view.spender.as_ref()) {
            (_, None) => view.available,
            (Some(previous), Some(seen)) => {
                !view.available
                    && matches!(seen.transaction.location, TransactionLocation::Mempool)
                    && seen.transaction.transaction == *previous
            }
            _ => false,
        };
    if !check_change(&current) {
        return Ok(Dispatch::LocalPolicyRejected);
    }
    let tip = current.path.tip_observation();
    let tip_hash = tip
        .tip_hash
        .parse()
        .map_err(|_| StageFundingError::Backend)?;
    observe_electrum_cpfp_inputs(backend, &funding, &prevouts, tip)?;
    let observed_spend = current
        .spender
        .as_ref()
        .map(|spend| &spend.transaction.transaction);
    let review = ElectrumCpfpDispatchReview {
        trade_id: trade.to_owned(),
        txid: signed.compute_txid(),
        wtxid: signed.compute_wtxid(),
        fee_sat: fee,
        tip_hash,
    };
    if !approve(&review) {
        return Ok(Dispatch::LocalPolicyRejected);
    }
    let recheck = || {
        let current = backend
            .observe_script_outpoint_at(point, &change.script_pubkey, Some(tip_hash))
            .map_err(|_| StageFundingError::Backend)?;
        if !tip.same_chain_state(current.path.tip_observation())
            || !check_change(&current)
            || current
                .spender
                .as_ref()
                .map(|spend| &spend.transaction.transaction)
                != observed_spend
            || !current.funding.is_some_and(|row| {
                matches!(row.location, TransactionLocation::Mempool) && row.transaction == funding
            })
        {
            return Err(StageFundingError::Backend);
        }
        observe_electrum_cpfp_inputs(backend, &funding, &prevouts, tip)?;
        let now = crate::control_utc(0)?;
        if !tip.is_fresh(now, 30) || !cpfp_before_funding_cutoff(now, cutoff) {
            return Err(StageFundingError::LocalPolicy);
        }
        Ok(())
    };
    recheck()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision,
            state: &state,
            backend,
            signed: &signed,
            tip,
            opposite_tip: None,
            now_utc: crate::control_utc(0)?,
        },
        recheck,
    )?;
    Ok(match receipt {
        ElectrumReceipt::Unknown => Dispatch::BroadcastUnknown,
        ElectrumReceipt::Accepted => Dispatch::BroadcastAccepted,
    })
}

/// Observes the signed CPFP candidates. Sending requires separate approval.
pub fn run_regtest_funding_cpfp_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalCpfpDispatchPolicy,
    interval: Duration,
    mut on_poll: F,
) -> Result<FundingCpfpDispatchStatus, StageFundingError>
where
    F: FnMut(&Result<FundingCpfpDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["funding_released"] != true
        || state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id()
        || state["funding_cpfp_attempts"]
            .as_array()
            .is_none_or(Vec::is_empty)
    {
        return Err(StageFundingError::State);
    }
    let source = source.into();
    if policy.max_fee_sat == 0 || policy.min_fee_increment_sat == 0 {
        return Err(StageFundingError::LocalPolicy);
    }
    loop {
        let result = reconcile_queued_regtest_funding_cpfp(journal, agreement, source)
            .map(FundingCpfpDispatchStatus::from);
        let stop = on_poll(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Signs an owner-return conflict from the immutable funding inputs only after
/// local chain observation. The original funding remains watched afterward.
pub fn queue_regtest_funding_cancel<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    expected_revision: u64,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    keys: &[[u8; 32]],
    fee_policy: LocalCancelFeePolicy,
) -> Result<Txid, StageFundingError> {
    queue_regtest_funding_cancel_with_signer(
        journal,
        agreement,
        expected_revision,
        backend,
        return_script,
        fee_policy,
        |intent, request| sign_funding_cancel(intent, request, keys),
    )
}

pub fn queue_regtest_funding_cancel_with_signer<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    expected_revision: u64,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    fee_policy: LocalCancelFeePolicy,
    signer: F,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>,
{
    queue_regtest_funding_cancel_with_signer_and_guard(
        journal,
        agreement,
        expected_revision,
        backend,
        return_script,
        fee_policy,
        signer,
        || Ok(()),
    )
}

#[allow(clippy::too_many_arguments)]
fn queue_regtest_funding_cancel_with_signer_and_guard<'a, F, G>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    expected_revision: u64,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    fee_policy: LocalCancelFeePolicy,
    signer: F,
    final_guard: G,
) -> Result<Txid, StageFundingError>
where
    F: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>,
    G: FnOnce() -> Result<(), StageFundingError>,
{
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
    let funding_txid = funding.compute_txid();
    let previous_cancel = state["funding_cancel_replacements"]
        .as_array()
        .and_then(|attempts| attempts.last())
        .or_else(|| state.get("funding_cancel"));
    let previous_txid = previous_cancel
        .map(|candidate| {
            candidate["txid"]
                .as_str()
                .ok_or(StageFundingError::State)
                .map(str::to_owned)
        })
        .transpose()?;
    let mut previous_fee_rate = None;
    if let Some(candidate) = previous_cancel {
        let previous_fee =
            purity_wire::uint(&candidate["fee_sat"]).map_err(|_| StageFundingError::State)?;
        let previous_increment = purity_wire::uint(&candidate["min_fee_increment_sat"])
            .map_err(|_| StageFundingError::State)?;
        let previous_raw = hex::decode(
            candidate["raw_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?,
        )
        .map_err(|_| StageFundingError::State)?;
        let previous: Transaction =
            deserialize(&previous_raw).map_err(|_| StageFundingError::State)?;
        if fee_policy.fee_sat
            < previous_fee
                .checked_add(previous_increment.max(fee_policy.min_fee_increment_sat))
                .ok_or(StageFundingError::State)?
            || previous.output.len() != 1
            || previous.output[0].script_pubkey != return_script
        {
            return Err(StageFundingError::State);
        }
        previous_fee_rate = Some((previous_fee, previous.vsize()));
    }
    if revision != expected_revision
        || state["funding_cancel_requested"] != true
        || state["funding_cancel_record"]["agreement_id"] != terms.agreement_id()
        || state["funding_cancel_record"]["funding_txid"] != funding_txid.to_string()
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state.get("queued_second_redeem").is_some()
        || state["recovery_only"] == true
        || state.get("funding_confirmation").is_some()
        || state.get("funding_cancel_original_confirmed").is_some()
        || state["funding_cancel_confirmed_blocks"]
            .as_object()
            .is_some_and(|blocks| !blocks.is_empty())
        || fee_policy.fee_sat == 0
        || fee_policy.max_fee_sat == 0
        || fee_policy.min_fee_increment_sat == 0
        || fee_policy.fee_sat > fee_policy.max_fee_sat
        || !return_script.is_p2wpkh()
    {
        return Err(StageFundingError::State);
    }
    let RegtestRecoverySource::Electrum(backend) = backend.into();
    if crate::emergency_funding_cancel::has_cancel_submission(&state) {
        return Err(StageFundingError::LocalPolicy);
    }
    let inspect = || {
        crate::emergency_funding_cancel::observe_electrum_cancel(
            agreement,
            first,
            &funding,
            &prevouts,
            backend,
            previous_cancel.map(|candidate| (&return_script, candidate)),
        )
    };
    let (observation, tip) = inspect()?;
    if observation["status"]["state"] != "unspent" {
        return Err(StageFundingError::LocalPolicy);
    }
    let total_in = prevouts
        .iter()
        .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
        .ok_or(StageFundingError::State)?;
    let net = total_in
        .checked_sub(fee_policy.fee_sat)
        .ok_or(StageFundingError::State)?;
    let mut unsigned = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: funding
            .input
            .iter()
            .map(|input| TxIn {
                previous_output: input.previous_output,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            })
            .collect(),
        output: vec![TxOut {
            value: Amount::from_sat(net),
            script_pubkey: return_script.clone(),
        }],
    };
    let pubkeys = funding
        .input
        .iter()
        .map(|input| {
            let witness = input.witness.to_vec();
            if witness.len() != 2 || witness[1].len() != 33 {
                return Err(StageFundingError::State);
            }
            PublicKey::from_slice(&witness[1]).map_err(|_| StageFundingError::State)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let signatures = sign_funding_cancel_with(
        &CancelIntent {
            funding: &funding,
            prevouts: &prevouts,
            return_script: return_script.clone(),
            min_fee_increment: fee_policy.min_fee_increment_sat,
            fee_cap: fee_policy.max_fee_sat,
        },
        &CancelSignRequest {
            unsigned_tx: unsigned.clone(),
        },
        &pubkeys,
        signer,
    )?;
    for ((input, signature), pubkey) in unsigned.input.iter_mut().zip(signatures).zip(&pubkeys) {
        input.witness =
            Witness::from_slice(&[signature.to_vec(), pubkey.inner.serialize().to_vec()]);
    }
    let (after, current_tip) = inspect()?;
    if after != observation
        || !crate::watch::same_tip(&tip, &current_tip)
        || previous_fee_rate.is_some_and(|(fee, vsize)| {
            u128::from(fee_policy.fee_sat) * vsize as u128
                <= u128::from(fee) * unsigned.vsize() as u128
        })
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    final_guard()?;
    let txid = unsigned.compute_txid();
    let raw = hex::encode(serialize(&unsigned));
    let mut record = json!({
        "agreement_id":terms.agreement_id(),
        "original_txid":funding_txid.to_string(),
        "txid":txid.to_string(),
        "raw_hex":raw,
        "fee_sat":fee_policy.fee_sat.to_string(),
        "max_fee_sat":fee_policy.max_fee_sat.to_string(),
        "min_fee_increment_sat":fee_policy.min_fee_increment_sat.to_string(),
    });
    if let Some(previous_txid) = previous_txid {
        record["previous_txid"] = previous_txid.into();
        if let Some(replacements) = state.get_mut("funding_cancel_replacements") {
            replacements
                .as_array_mut()
                .ok_or(StageFundingError::State)?
                .push(record);
        } else {
            state["funding_cancel_replacements"] = json!([record]);
        }
    } else {
        state["funding_cancel"] = record;
    }
    journal.commit(
        trade_id,
        expected_revision,
        &state,
        &[Action {
            id: format!("cancel:{txid}"),
            payload: json!({"type":"BROADCAST_CANCEL","txid":txid.to_string(),"raw_hex":raw}),
        }],
    )?;
    Ok(txid)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingCancelDispatchStatus {
    NoPending,
    CancelNotFound,
    OriginalConfirmedNeedsRefund,
    CancelConfirmed,
    CancelInMempool,
    ReorgPending,
    LocalPolicyRejected,
    BroadcastAccepted,
    BroadcastRejected,
    BroadcastUnknown,
}

#[derive(Debug, Clone)]
pub struct ElectrumCancelDispatchReview {
    pub trade_id: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub fee_sat: u64,
    pub tip: TipObservation,
}

pub fn dispatch_queued_regtest_funding_cancel_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    approve: impl FnOnce(&ElectrumCancelDispatchReview) -> bool,
) -> Result<FundingCancelDispatchStatus, StageFundingError> {
    inspect_or_dispatch_electrum_cancel(journal, agreement, backend, Some(approve))
}

fn inspect_or_dispatch_electrum_cancel(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: &ElectrumBackend,
    approve: Option<impl FnOnce(&ElectrumCancelDispatchReview) -> bool>,
) -> Result<FundingCancelDispatchStatus, StageFundingError> {
    use FundingCancelDispatchStatus as Status;
    journal.current_writer()?;
    ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let trade = terms.trade_id();
    let (revision, mut state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    let chain = if first { terms.first() } else { terms.second() };
    if backend.bound_runtime_profile_id() != chain.chain_profile {
        return Err(StageFundingError::Backend);
    }
    if state["recovery_only"] == true
        || state["funding_cancel_requested"] != true
        || journal.checkpoint.is_none()
    {
        return Err(StageFundingError::State);
    }
    let Some(root) = state.get("funding_cancel") else {
        return Ok(Status::NoPending);
    };
    let replacements = state["funding_cancel_replacements"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let (action, candidate) = replacements
        .last()
        .map_or((ElectrumAction::Cancel, root), |last| {
            (ElectrumAction::CancelReplacement, last)
        });
    let (leg, key) = if first {
        (WatchLeg::First, "first")
    } else {
        (WatchLeg::Second, "second")
    };
    let (funding, _, prevouts) = decode_frozen_funding_inputs(&state)?;
    let raw = candidate["raw_hex"]
        .as_str()
        .ok_or(StageFundingError::State)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let txid = signed.compute_txid();
    let wtxid = signed.compute_wtxid();
    let fee_sat = purity_wire::uint(&candidate["fee_sat"]).map_err(|_| StageFundingError::State)?;
    let script = &signed
        .output
        .first()
        .ok_or(StageFundingError::State)?
        .script_pubkey;
    if candidate["txid"] != txid.to_string()
        || candidate["original_txid"] != funding.compute_txid().to_string()
        || candidate["agreement_id"] != terms.agreement_id()
        || hex::encode(serialize(&signed)) != raw
    {
        return Err(StageFundingError::State);
    }
    let inspect = || {
        let observe = |record| {
            crate::emergency_funding_cancel::observe_electrum_cancel(
                agreement,
                first,
                &funding,
                &prevouts,
                backend,
                Some((script, record)),
            )
        };
        let (observation, tip) = observe(candidate)?;
        let status = &observation["status"];
        if status["state"] == "unknown_spend" {
            if let Some(older) = std::iter::once(root).chain(replacements).find(|record| {
                record["txid"] != candidate["txid"] && record["txid"] == status["txid"]
            }) {
                let (older_observation, older_tip) = observe(older)?;
                if !crate::watch::same_tip(&tip, &older_tip)
                    || !matches!(
                        older_observation["status"]["state"].as_str(),
                        Some("cancel_mempool" | "cancel_confirmed")
                    )
                {
                    return Err(StageFundingError::Binding(Error::Risk));
                }
                return Ok((older_observation, older_tip));
            }
        }
        Ok((observation, tip))
    };
    let (observation, tip) = inspect()?;
    let status = &observation["status"];
    let current = status["state"].as_str();
    let anchor = &status["block_hash"];
    let original_anchors = [
        state["funding_cancel_original_confirmed"]["block_hash"].as_str(),
        funding_confirmation_baseline(&state),
    ];
    let known_cancels = state["funding_cancel_confirmed_blocks"].as_object();
    let observed_cancel = status["txid"].as_str();
    let confirmation_lost = original_anchors
        .into_iter()
        .flatten()
        .any(|known| current != Some("funding_confirmed") || anchor != known)
        || known_cancels.is_some_and(|known| {
            known.iter().any(|(id, block)| {
                current != Some("cancel_confirmed")
                    || observed_cancel != Some(id.as_str())
                    || anchor != block
            })
        });
    if matches!(current, Some("funding_confirmed" | "cancel_confirmed")) {
        let mut changed = false;
        let outcome = if current == Some("funding_confirmed") {
            if state.get("funding_cancel_original_confirmed").is_none() {
                state["funding_cancel_original_confirmed"] = json!({"agreement_id":terms.agreement_id(),
                    "original_txid":funding.compute_txid(),"block_hash":anchor,"tip_hash":tip.tip_hash,
                    "tip_height":tip.height.to_string(),"confirmations":status["confirmations"]});
                changed = true;
            }
            Status::OriginalConfirmedNeedsRefund
        } else {
            let txid = observed_cancel.ok_or(StageFundingError::State)?;
            if known_cancels.is_none_or(|known| !known.contains_key(txid)) {
                if !state["funding_cancel_confirmed_blocks"].is_object() {
                    state["funding_cancel_confirmed_blocks"] = json!({});
                }
                state["funding_cancel_confirmed_blocks"][txid] = anchor.clone();
                changed = true;
            }
            if confirmation_lost {
                Status::ReorgPending
            } else {
                Status::CancelConfirmed
            }
        };
        if confirmation_lost && state["watch_reorg_pending"][key] != true {
            state["watch_reorg_pending"][key] = true.into();
            changed = true;
        }
        if changed {
            journal.commit(trade, revision, &state, &[])?;
        }
        return Ok(outcome);
    }
    if confirmation_lost {
        mark_watch_fault(journal, agreement, leg).map_err(|error| match error {
            WatchError::Journal(error) => StageFundingError::Journal(error),
            _ => StageFundingError::State,
        })?;
        return Ok(Status::ReorgPending);
    }
    match current {
        Some("cancel_mempool") => return Ok(Status::CancelInMempool),
        Some("unspent") => {}
        _ => return Ok(Status::LocalPolicyRejected),
    }
    // Only an unknown upload of this same candidate may be sent again.
    if crate::emergency_funding_cancel::has_cancel_submission(&state)
        && action
            .attempt(&state, &json!(txid))
            .is_none_or(|attempt| attempt["state"] != "unknown")
    {
        return Ok(Status::CancelNotFound);
    }
    if state["watch_reorg_pending"][key] == true
        || state["settlement_observation_fault"][key] == true
        || state["secret_exposure_possible"] == true
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state.get("queued_second_redeem").is_some()
        || !journal.has_unacked_action(trade, &action.action_id(txid))?
    {
        return Ok(Status::LocalPolicyRejected);
    }
    let Some(approve) = approve else {
        return Ok(Status::CancelNotFound);
    };
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    if !approve(&ElectrumCancelDispatchReview {
        trade_id: trade.into(),
        txid,
        wtxid,
        fee_sat,
        tip: tip.clone(),
    }) {
        return Ok(Status::LocalPolicyRejected);
    }
    let recheck = || {
        let (current, current_tip) = inspect()?;
        if current != observation
            || !crate::watch::same_tip(&tip, &current_tip)
            || SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| StageFundingError::State)?
                .as_secs()
                .checked_sub(at)
                .is_none_or(|elapsed| elapsed > 30)
        {
            return Err(StageFundingError::State);
        }
        Ok(())
    };
    recheck()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision,
            state: &state,
            backend,
            signed: &signed,
            tip: &tip,
            opposite_tip: None,
            now_utc: at,
        },
        recheck,
    )?;
    Ok(if receipt == ElectrumReceipt::Accepted {
        Status::BroadcastAccepted
    } else {
        Status::BroadcastUnknown
    })
}

/// Reconciles cancellation candidates using their indexed transaction history.
pub fn reconcile_queued_regtest_funding_cancel<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    source: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingCancelDispatchStatus, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = source.into();
    inspect_or_dispatch_electrum_cancel(
        journal,
        agreement,
        backend,
        None::<fn(&ElectrumCancelDispatchReview) -> bool>,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingRecoveryStatus {
    Funding(FundingDispatchStatus),
    Cancel(FundingCancelDispatchStatus),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingCancelAgentStatus {
    Recovery(FundingRecoveryStatus),
    CancelRequested,
    Queued(Txid),
}

#[derive(Debug, Clone, Copy)]
pub struct LocalCancelReplacementPolicy {
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct CancelRefundReplacementPolicy {
    pub cancel: LocalCancelReplacementPolicy,
    pub refund: Option<LocalRefundReplacementPolicy>,
}

/// Observes the original funding before starting or signing a cancellation.
/// The application supplies its own fee policy and local signer only after a
/// signed ABORT or cutoff has been persisted; an existing candidate is never signed again.
pub fn advance_regtest_funding_cancel_agent<'a, P>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    prepare_cancel: P,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    P: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let terms = agreement.validated();
    let trade_id = terms.trade_id();
    let (_, initial) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if initial["recovery_only"] == true {
        return Err(StageFundingError::State);
    }
    let status = advance_regtest_funding_recovery(journal, agreement, backend)?;
    if status != FundingRecoveryStatus::Funding(FundingDispatchStatus::NotFound) {
        return Ok(FundingCancelAgentStatus::Recovery(status));
    }
    let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state.get("observed_secret").is_some() || state.get("queued_first_redeem").is_some() {
        return Ok(FundingCancelAgentStatus::Recovery(status));
    }
    let (cutoff, watch_leg) = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => (terms.first_funding_utc(), WatchLeg::First),
        Some("Participant") => (terms.second_funding_utc(), WatchLeg::Second),
        _ => return Err(StageFundingError::State),
    };
    if state["ready_event"]["payload"]["agreement_id"] != terms.agreement_id() {
        return Err(StageFundingError::State);
    }
    if state["funding_cancel_requested"] != true {
        if state["funding_released"] == true
            && (state.get("local_abort_event_id").is_some()
                || state.get("peer_abort_event_id").is_some())
            && state["secret_exposure_possible"] != true
            && state.get("observed_secret").is_none()
            && state.get("queued_first_redeem").is_none()
        {
            begin_regtest_funding_cancel_after_abort(journal, agreement, revision)?;
            return Ok(FundingCancelAgentStatus::CancelRequested);
        }
        let host_utc = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| StageFundingError::State)?
            .as_secs();
        if host_utc < cutoff {
            return Ok(FundingCancelAgentStatus::Recovery(status));
        }
        begin_regtest_funding_cancel_after_cutoff(journal, agreement, revision, host_utc)?;
        return Ok(FundingCancelAgentStatus::CancelRequested);
    }
    let txid = match prepare_cancel(journal, revision) {
        Ok(txid) => txid,
        Err(error) => {
            if matches!(
                error,
                StageFundingError::Backend | StageFundingError::Binding(Error::Risk)
            ) {
                mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
                    WatchError::Journal(journal) => StageFundingError::Journal(journal),
                    _ => StageFundingError::State,
                })?;
            }
            return Err(error);
        }
    };
    let (queued_revision, queued) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let cancel = &queued["funding_cancel"];
    let action = journal
        .pending(trade_id)?
        .into_iter()
        .find(|action| action.id == format!("cancel:{txid}"))
        .ok_or(StageFundingError::State)?;
    if queued_revision <= revision
        || queued["funding_cancel_requested"] != true
        || cancel["agreement_id"] != terms.agreement_id()
        || cancel["original_txid"] != queued["frozen_funding"]["txid"]
        || cancel["txid"] != txid.to_string()
        || queued["funding_cancel_replacements"]
            .as_array()
            .is_some_and(|attempts| !attempts.is_empty())
        || action.payload["type"] != "BROADCAST_CANCEL"
        || action.payload["txid"] != txid.to_string()
        || action.payload["raw_hex"] != cancel["raw_hex"]
    {
        return Err(StageFundingError::State);
    }
    Ok(FundingCancelAgentStatus::Queued(txid))
}

/// Reprices an unsubmitted cancellation when its original inputs remain available.
pub fn advance_regtest_funding_cancel_agent_with_reprice<'a, P, R>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalCancelReplacementPolicy,
    prepare_initial: P,
    prepare_replacement: R,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    P: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnOnce(&mut Journal, u64, PreviousCancelFee) -> Result<Option<Txid>, StageFundingError>,
{
    let status =
        advance_regtest_funding_cancel_agent(journal, agreement, backend, prepare_initial)?;
    if status
        != FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(
            FundingCancelDispatchStatus::CancelNotFound,
        ))
    {
        return Ok(status);
    }
    let trade_id = agreement.validated().trade_id();
    let (revision, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if crate::emergency_funding_cancel::has_cancel_submission(&state)
        || state.get("observed_secret").is_some()
        || state.get("queued_first_redeem").is_some()
        || state.get("queued_second_redeem").is_some()
    {
        return Ok(status);
    }
    let replacements = state["funding_cancel_replacements"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let previous = replacements
        .last()
        .or_else(|| state.get("funding_cancel"))
        .ok_or(StageFundingError::State)?;
    let previous_txid = previous["txid"].as_str().ok_or(StageFundingError::State)?;
    let previous_fee = PreviousCancelFee {
        fee_sat: purity_wire::uint(&previous["fee_sat"]).map_err(|_| StageFundingError::State)?,
        min_fee_increment_sat: purity_wire::uint(&previous["min_fee_increment_sat"])
            .map_err(|_| StageFundingError::State)?,
    };
    let minimum = previous_fee.fee_sat.checked_add(
        previous_fee
            .min_fee_increment_sat
            .max(policy.min_fee_increment_sat),
    );
    if policy.max_fee_sat == 0
        || policy.min_fee_increment_sat == 0
        || minimum.is_none_or(|minimum| minimum > policy.max_fee_sat)
    {
        return Ok(FundingCancelAgentStatus::Recovery(
            FundingRecoveryStatus::Cancel(FundingCancelDispatchStatus::LocalPolicyRejected),
        ));
    }
    let watch_leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => WatchLeg::First,
        Some("Participant") => WatchLeg::Second,
        _ => return Err(StageFundingError::State),
    };
    let txid = match prepare_replacement(journal, revision, previous_fee) {
        Ok(txid) => txid,
        Err(error) => {
            if matches!(
                error,
                StageFundingError::Backend | StageFundingError::Binding(Error::Risk)
            ) {
                mark_watch_fault(journal, agreement, watch_leg).map_err(|fault| match fault {
                    WatchError::Journal(journal) => StageFundingError::Journal(journal),
                    _ => StageFundingError::State,
                })?;
            }
            return Err(error);
        }
    };
    let (next_revision, next_state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let Some(txid) = txid else {
        if next_revision != revision {
            return Err(StageFundingError::State);
        }
        return Ok(status);
    };
    let next_replacements = next_state["funding_cancel_replacements"]
        .as_array()
        .ok_or(StageFundingError::State)?;
    let next = next_replacements.last().ok_or(StageFundingError::State)?;
    let next_fee = purity_wire::uint(&next["fee_sat"]).map_err(|_| StageFundingError::State)?;
    let next_cap = purity_wire::uint(&next["max_fee_sat"]).map_err(|_| StageFundingError::State)?;
    let next_increment =
        purity_wire::uint(&next["min_fee_increment_sat"]).map_err(|_| StageFundingError::State)?;
    let action = journal
        .pending(trade_id)?
        .into_iter()
        .find(|action| action.id == format!("cancel:{txid}"))
        .ok_or(StageFundingError::State)?;
    if next_revision <= revision
        || next_replacements.len() != replacements.len() + 1
        || next["agreement_id"] != agreement.validated().agreement_id()
        || next["txid"] != txid.to_string()
        || next["previous_txid"] != previous_txid
        || next_fee < minimum.ok_or(StageFundingError::State)?
        || next_fee > policy.max_fee_sat
        || next_cap > policy.max_fee_sat
        || next_increment < policy.min_fee_increment_sat
        || action.payload["type"] != "BROADCAST_CANCEL"
        || action.payload["txid"] != txid.to_string()
        || action.payload["raw_hex"] != next["raw_hex"]
    {
        return Err(StageFundingError::State);
    }
    Ok(FundingCancelAgentStatus::Queued(txid))
}

pub fn run_regtest_funding_cancel_agent_loop_with_reprice<'a, P, R, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalCancelReplacementPolicy,
    interval: Duration,
    mut prepare: (P, R),
    mut on_step: F,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    P: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnMut(&mut Journal, u64, PreviousCancelFee) -> Result<Option<Txid>, StageFundingError>,
    F: FnMut(&Result<FundingCancelAgentStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = advance_regtest_funding_cancel_agent_with_reprice(
            journal,
            agreement,
            backend,
            policy,
            |journal, revision| prepare.0(journal, revision),
            |journal, revision, previous| prepare.1(journal, revision, previous),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

pub fn run_regtest_funding_cancel_agent_loop<'a, P, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    interval: Duration,
    mut prepare_cancel: P,
    mut on_step: F,
) -> Result<FundingCancelAgentStatus, StageFundingError>
where
    P: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    F: FnMut(&Result<FundingCancelAgentStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = advance_regtest_funding_cancel_agent(
            journal,
            agreement,
            backend,
            |journal, revision| prepare_cancel(journal, revision),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CancelRefundRecoveryStatus {
    Cancellation(FundingCancelAgentStatus),
    Refund(RefundRecoveryStatus),
}

fn advance_cancel_refund_with_cancel_step<C, R>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: RegtestRecoverySource<'_>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    advance_cancel: C,
    prepare_refund: R,
) -> Result<CancelRefundRecoveryStatus, StageFundingError>
where
    C: FnOnce(&mut Journal) -> Result<FundingCancelAgentStatus, StageFundingError>,
    R: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let trade_id = agreement.validated().trade_id();
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true {
        return Err(StageFundingError::State);
    }
    if state["refund_attempts"]
        .as_array()
        .is_some_and(|attempts| !attempts.is_empty())
    {
        let funding = reconcile_queued_regtest_funding(journal, agreement, backend)?;
        if funding != FundingDispatchStatus::Confirmed {
            return Ok(CancelRefundRecoveryStatus::Refund(
                RefundRecoveryStatus::Funding(funding),
            ));
        }
        return advance_regtest_refund_recovery(
            journal,
            agreement,
            backend,
            replacement_policy,
            prepare_refund,
        )
        .map(CancelRefundRecoveryStatus::Refund);
    }
    let cancellation = advance_cancel(journal)?;
    let (_, latest) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    if latest["funding_cancel_requested"] == true
        && reconcile_queued_regtest_funding(journal, agreement, backend)?
            == FundingDispatchStatus::Confirmed
    {
        return advance_regtest_refund_recovery(
            journal,
            agreement,
            backend,
            replacement_policy,
            prepare_refund,
        )
        .map(CancelRefundRecoveryStatus::Refund);
    }
    Ok(CancelRefundRecoveryStatus::Cancellation(cancellation))
}

/// Keeps observing both conflicting funding outcomes after cancellation and
/// switches to the owned HTLC refund only when the original is confirmed.
pub fn advance_regtest_cancel_refund_recovery<'a, C, R>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    prepare_cancel: C,
    prepare_refund: R,
) -> Result<CancelRefundRecoveryStatus, StageFundingError>
where
    C: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let backend = backend.into();
    advance_cancel_refund_with_cancel_step(
        journal,
        agreement,
        backend,
        replacement_policy,
        |journal| advance_regtest_funding_cancel_agent(journal, agreement, backend, prepare_cancel),
        prepare_refund,
    )
}

pub fn advance_regtest_cancel_refund_recovery_with_reprice<'a, C, P, R>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: CancelRefundReplacementPolicy,
    prepare: (C, P, R),
) -> Result<CancelRefundRecoveryStatus, StageFundingError>
where
    C: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    P: FnOnce(&mut Journal, u64, PreviousCancelFee) -> Result<Option<Txid>, StageFundingError>,
    R: FnOnce(&mut Journal, u64) -> Result<Txid, StageFundingError>,
{
    let backend = backend.into();
    advance_cancel_refund_with_cancel_step(
        journal,
        agreement,
        backend,
        policy.refund,
        |journal| {
            advance_regtest_funding_cancel_agent_with_reprice(
                journal,
                agreement,
                backend,
                policy.cancel,
                prepare.0,
                prepare.1,
            )
        },
        prepare.2,
    )
}

pub fn run_regtest_cancel_refund_agent_loop<'a, C, R, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    replacement_policy: Option<LocalRefundReplacementPolicy>,
    interval: Duration,
    mut prepare: (C, R),
    mut on_step: F,
) -> Result<CancelRefundRecoveryStatus, StageFundingError>
where
    C: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    R: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    F: FnMut(&Result<CancelRefundRecoveryStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = advance_regtest_cancel_refund_recovery(
            journal,
            agreement,
            backend,
            replacement_policy,
            |journal, revision| prepare.0(journal, revision),
            |journal, revision| prepare.1(journal, revision),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

pub fn run_regtest_cancel_refund_agent_loop_with_reprice<'a, C, P, R, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: CancelRefundReplacementPolicy,
    interval: Duration,
    mut prepare: (C, P, R),
    mut on_step: F,
) -> Result<CancelRefundRecoveryStatus, StageFundingError>
where
    C: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    P: FnMut(&mut Journal, u64, PreviousCancelFee) -> Result<Option<Txid>, StageFundingError>,
    R: FnMut(&mut Journal, u64) -> Result<Txid, StageFundingError>,
    F: FnMut(&Result<CancelRefundRecoveryStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = advance_regtest_cancel_refund_recovery_with_reprice(
            journal,
            agreement,
            backend,
            policy,
            (
                |journal, revision| prepare.0(journal, revision),
                |journal, revision, previous| prepare.1(journal, revision, previous),
                |journal, revision| prepare.2(journal, revision),
            ),
        );
        let stop = on_step(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Resumes Electrum observation of the saved cancellation or original funding.
pub fn advance_regtest_funding_recovery<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
) -> Result<FundingRecoveryStatus, StageFundingError> {
    let backend = backend.into();
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or(StageFundingError::State)?;
    if state.get("funding_cancel").is_some() && state["recovery_only"] != true {
        reconcile_queued_regtest_funding_cancel(journal, agreement, backend)
            .map(FundingRecoveryStatus::Cancel)
    } else {
        reconcile_queued_regtest_funding(journal, agreement, backend)
            .map(FundingRecoveryStatus::Funding)
    }
}

pub fn run_regtest_funding_recovery_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    interval: Duration,
    mut on_poll: F,
) -> Result<FundingRecoveryStatus, StageFundingError>
where
    F: FnMut(&Result<FundingRecoveryStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = advance_regtest_funding_recovery(journal, agreement, backend);
        let stop = on_poll(&result);
        match result {
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

/// Reconciles both conflicting funding candidates until the caller stops.
/// Backend failures are retried; a local confirmation is only an observation
/// and never ACKs or removes the durable cancel action.
pub fn run_regtest_funding_cancel_loop<'a, F>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backend: impl Into<RegtestRecoverySource<'a>>,
    interval: Duration,
    mut on_poll: F,
) -> Result<FundingCancelDispatchStatus, StageFundingError>
where
    F: FnMut(&Result<FundingCancelDispatchStatus, StageFundingError>) -> bool,
{
    if interval.is_zero() {
        return Err(StageFundingError::State);
    }
    let backend = backend.into();
    loop {
        let result = reconcile_queued_regtest_funding_cancel(journal, agreement, backend);
        let stop = on_poll(&result);
        match result {
            Ok(FundingCancelDispatchStatus::NoPending) => return Err(StageFundingError::State),
            Ok(status) if stop => return Ok(status),
            Err(error) if stop || !matches!(error, StageFundingError::Backend) => {
                return Err(error);
            }
            _ => std::thread::sleep(interval),
        }
    }
}

pub(super) fn queue_bound_funding(
    journal: &mut Journal,
    expected_revision: u64,
    trade_id: &str,
    txid: Txid,
    ready_ids: (&str, &str),
    first_notice: Option<(&str, OutPoint)>,
    now_utc: u64,
) -> Result<Txid, StageFundingError> {
    let (local_ready_id, peer_ready_id) = ready_ids;
    let (revision, mut state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let staged_at =
        purity_wire::uint(&state["staged_at_utc"]).map_err(|_| StageFundingError::State)?;
    let frozen = &state["frozen_funding"];
    let raw = frozen["raw_hex"].as_str().ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || now_utc <= staged_at
        || state["ready_sent"] != true
        || state["ready_event_id"] != local_ready_id
        || state["peer_ready_event_id"] != peer_ready_id
        || state["watch_installed"] != true
        || state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state["recovery_only"] == true
        || state["funding_cancel_requested"] == true
        || state.get("peer_abort_event").is_some()
        || state.get("local_abort_event").is_some()
        || state["funding_released"] == true
        || frozen["txid"] != txid.to_string()
        || first_notice.is_some_and(|(notice_id, outpoint)| {
            state["first_funding_notice_event_id"] != notice_id
                || state["first_funding_outpoint"]["txid"] != outpoint.txid.to_string()
                || purity_wire::uint(&state["first_funding_outpoint"]["vout"]).ok()
                    != Some(u64::from(outpoint.vout))
        })
    {
        return Err(StageFundingError::State);
    }
    let action = Action {
        id: format!("funding:{txid}"),
        payload: json!({
            "type":"BROADCAST_FUNDING",
            "txid":txid.to_string(),
            "raw_hex":raw,
        }),
    };
    state["funding_released"] = true.into();
    journal.commit(trade_id, expected_revision, &state, &[action])?;
    Ok(txid)
}

pub(super) fn ensure_watch_plan(
    journal: &Journal,
    agreement: &SignedAgreement,
    first_path: &RegtestHeaderPath,
    second_path: &RegtestHeaderPath,
) -> Result<(), StageFundingError> {
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let plan = &state["watch_plan"];
    if state["watch_installed"] != true || plan["agreement_id"] != terms.agreement_id() {
        return Err(StageFundingError::State);
    }
    for (name, leg, path) in [
        ("first", terms.first(), first_path),
        ("second", terms.second(), second_path),
    ] {
        let entry = &plan[name];
        let from_height =
            purity_wire::uint(&entry["from_height"]).map_err(|_| StageFundingError::State)?;
        if entry["chain_profile"] != leg.chain_profile
            || entry["script_pubkey"] != hex::encode(leg.htlc.script_pubkey().as_bytes())
            || path.tip_observation().profile != leg.chain_profile
            || path.block_hash_at(from_height).map(|hash| hash.to_string())
                != entry["from_block_hash"].as_str().map(str::to_owned)
        {
            return Err(StageFundingError::State);
        }
    }
    Ok(())
}

pub(super) fn ensure_signed_transcript(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<(), StageFundingError> {
    let terms = agreement.validated();
    let (_, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let accept = &state["signed_agreement_transcript"]["accept"];
    if accept["event_id"] != agreement.accept_event_id()
        || accept["payload"]["trade_id"] != terms.trade_id()
        || accept["payload"]["agreement_id"] != terms.agreement_id()
    {
        return Err(StageFundingError::State);
    }
    Ok(())
}

pub(super) fn ensure_watch_caught_up(
    journal: &Journal,
    trade_id: &str,
    first_path: &RegtestHeaderPath,
    second_path: &RegtestHeaderPath,
) -> Result<(), StageFundingError> {
    let (_, state) = journal.load(trade_id)?.ok_or(StageFundingError::State)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs();
    for (name, path) in [("first", first_path), ("second", second_path)] {
        let tip = path.tip_observation();
        let cursor = &state["watch_cursors"][name];
        let next_height =
            purity_wire::uint(&cursor["next_height"]).map_err(|_| StageFundingError::State)?;
        let scanned_height =
            purity_wire::uint(&cursor["tip_height"]).map_err(|_| StageFundingError::State)?;
        let observed_at =
            purity_wire::uint(&cursor["observed_at_utc"]).map_err(|_| StageFundingError::State)?;
        if state["watch_reorg_pending"][name] == true
            || scanned_height != tip.height
            || cursor["tip_hash"] != tip.tip_hash
            || next_height != tip.height.checked_add(1).ok_or(StageFundingError::State)?
            || observed_at > now
            || now - observed_at > 30
        {
            return Err(StageFundingError::State);
        }
    }
    Ok(())
}

struct StageBoundFunding<'a> {
    trade_id: &'a str,
    local_ready_id: &'a str,
    peer_ready_id: &'a str,
    peer_ready_event: &'a Value,
    inputs: &'a CheckedFundingInputs,
    funding: &'a Transaction,
    owned_change: &'a ScriptBuf,
    htlc: &'a Htlc,
    amount: u64,
    cpfp_reserve: u64,
    fee_cap: u64,
    funding_txid: Txid,
    first_notice: Option<(
        &'a purity_wire::VerifiedEvent,
        OutPoint,
        &'a VerifiedRegtestHtlcOutput,
    )>,
}

fn stage_bound_funding_with<F, G>(
    journal: &mut Journal,
    expected_revision: u64,
    bound: StageBoundFunding<'_>,
    input_pubkeys: &[PublicKey],
    change_pubkey: PublicKey,
    signer: F,
    final_guard: G,
) -> Result<Txid, StageFundingError>
where
    F: FnMut(
        &FundingIntent<'_>,
        &FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
    G: FnOnce(&Transaction) -> Result<u64, StageFundingError>,
{
    let (revision, mut state) = journal
        .load(bound.trade_id)?
        .ok_or(StageFundingError::State)?;
    if revision != expected_revision
        || state["ready_sent"] != true
        || state["ready_event_id"] != bound.local_ready_id
        || state["watch_installed"] != true
        || state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state["recovery_only"] == true
        || state["funding_cancel_requested"] == true
        || state.get("peer_abort_event").is_some()
        || state.get("local_abort_event").is_some()
        || state.get("frozen_funding").is_some()
        || state["funding_released"] == true
    {
        return Err(StageFundingError::State);
    }
    if state
        .get("peer_ready_event_id")
        .is_some_and(|id| id != bound.peer_ready_id)
        || state
            .get("peer_ready_event")
            .is_some_and(|peer| peer != bound.peer_ready_event)
    {
        return Err(StageFundingError::State);
    }
    if let Some((notice, outpoint, output)) = bound.first_notice {
        if state
            .get("first_funding_notice_event")
            .is_some_and(|event| event != notice.value())
            || state
                .get("first_funding_notice_event_id")
                .is_some_and(|id| id != notice.id())
            || state.get("first_funding_outpoint").is_some_and(|point| {
                point != &json!({"txid":outpoint.txid.to_string(),"vout":outpoint.vout.to_string()})
            })
            || peer_first_funding_confirmation_baseline(&state)
                .is_some_and(|block| block != output.inclusion().block_hash.to_string())
        {
            return Err(StageFundingError::State);
        }
    }
    let signatures = sign_funding_with(
        &FundingIntent {
            contract: bound.htlc,
            amount: bound.amount,
            prevouts: bound.inputs.prevouts(),
            owned_change: bound.owned_change.clone(),
            cpfp_reserve: bound.cpfp_reserve,
            fee_cap: bound.fee_cap,
        },
        &FundingSignRequest {
            unsigned_tx: bound.funding.clone(),
        },
        input_pubkeys,
        change_pubkey,
        signer,
    )?;
    let mut signed = bound.funding.clone();
    for ((input, signature), pubkey) in signed.input.iter_mut().zip(signatures).zip(input_pubkeys) {
        input.witness =
            Witness::from_slice(&[signature.to_vec(), pubkey.inner.serialize().to_vec()]);
    }
    if signed.compute_txid() != bound.funding_txid {
        return Err(StageFundingError::State);
    }
    let staged_at_utc = final_guard(&signed)?;
    let prevouts = signed
        .input
        .iter()
        .zip(bound.inputs.prevouts())
        .map(|(input, prevout)| {
            json!({
                "txid": input.previous_output.txid.to_string(),
                "vout": input.previous_output.vout.to_string(),
                "amount_sat": prevout.value.to_sat().to_string(),
                "script_pubkey": hex::encode(prevout.script_pubkey.as_bytes()),
            })
        })
        .collect::<Vec<_>>();
    state["frozen_funding"] = json!({
        "txid": bound.funding_txid.to_string(),
        "raw_hex": hex::encode(serialize(&signed)),
        "prevouts": prevouts,
    });
    state["funding_input_locators"] = json!({
        "version":"1",
        "funding_txid":bound.funding_txid.to_string(),
        "intended_profile":bound.inputs.profile(),
        "opposite_profile":bound.inputs.opposite_profile(),
        "inputs":bound.inputs.recovery_locators().iter().map(|locator| json!({
            "outpoint":locator.outpoint.to_string(),
            "root_txid":locator.root_txid.to_string(),
            "root_height":locator.root_height.to_string(),
            "root_vout":locator.root_vout.to_string(),
            "intended_root_block":locator.intended_root_block.to_string(),
            "opposite_root_block":locator.opposite_root_block.to_string(),
            "steps":locator.steps.iter().map(|step| json!({
                "txid":step.txid.to_string(),
                "block_hash":step.block_hash.to_string(),
                "height":step.height.to_string(),
                "next_output_vout":step.next_output_vout.to_string(),
            })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
    });
    state["staged_at_utc"] = staged_at_utc.to_string().into();
    state["peer_ready_event_id"] = bound.peer_ready_id.into();
    state["peer_ready_event"] = bound.peer_ready_event.clone();
    if let Some((notice, outpoint, output)) = bound.first_notice {
        let inclusion = output.inclusion();
        state["first_funding_notice_event_id"] = notice.id().into();
        state["first_funding_notice_event"] = notice.value().clone();
        state["first_funding_outpoint"] = json!({
            "txid": outpoint.txid.to_string(),
            "vout": outpoint.vout.to_string(),
        });
        if state.get("peer_first_funding_confirmation").is_none() {
            state["peer_first_funding_confirmation"] = json!({
                "agreement_id":notice.value()["payload"]["agreement_id"],
                "txid":outpoint.txid.to_string(),
                "vout":outpoint.vout.to_string(),
                "block_hash":inclusion.block_hash.to_string(),
                "tip_hash":inclusion.tip_hash.to_string(),
                "tip_height":inclusion.tip_height.to_string(),
                "confirmations":inclusion.confirmations.to_string(),
            });
        }
    }
    state["funding_released"] = false.into();
    journal.commit(bound.trade_id, expected_revision, &state, &[])?;
    Ok(bound.funding_txid)
}
