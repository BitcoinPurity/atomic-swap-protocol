use crate::{LocalFundingRiskPolicy, RegtestRecoverySource, StageFundingError};
use bitcoin::{Amount, OutPoint, ScriptBuf, Transaction, TxOut, Witness};
use purity_chain_backends::{
    CheckedFundingInputs, CoreCapabilities, FeeObservation, FundingInputLocator,
    FundingInputPolicy, LookupFailure, ObservationSource, RegtestHeaderPath, RegtestScriptSource,
    TipObservation, VerifiedRegtestHtlcOutput,
};
use purity_swap::{validate_funding, Error, Htlc};

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFundingFeeQuotePolicy {
    pub target_blocks: u32,
    pub max_fee_sat: u64,
    pub max_quote_age_seconds: u64,
}

impl LocalFundingFeeQuotePolicy {
    pub fn is_valid(&self) -> bool {
        (1..=1008).contains(&self.target_blocks)
            && (1..=2_100_000_000_000_000).contains(&self.max_fee_sat)
            && (1..=30).contains(&self.max_quote_age_seconds)
    }
}

#[derive(Clone, Copy)]
pub struct FundingFeeQuoteRequest<'a> {
    pub contract: &'a Htlc,
    pub amount_sat: u64,
    pub cpfp_reserve_sat: u64,
    /// Two-output template with the minimum reserved change as a placeholder.
    pub unsigned_tx: &'a Transaction,
    pub prevouts: &'a [TxOut],
    pub owned_change: &'a ScriptBuf,
    pub observation: &'a FeeObservation,
    pub current_tip: &'a TipObservation,
    pub now_utc: u64,
    pub signed_fee_cap_sat: u64,
}

/// Quotes a bounded native P2WPKH funding template, not permission to sign or send.
/// The caller must rebuild the change output and bind proofs to the resulting txid.
pub fn quote_regtest_funding_fee(
    request: FundingFeeQuoteRequest<'_>,
    policy: LocalFundingFeeQuotePolicy,
) -> Result<u64, StageFundingError> {
    const MAX_MONEY: u64 = 2_100_000_000_000_000;
    if !policy.is_valid()
        || !(546..=MAX_MONEY).contains(&request.amount_sat)
        || !(1..=MAX_MONEY).contains(&request.signed_fee_cap_sat)
        || request.cpfp_reserve_sat > MAX_MONEY - 546
    {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let minimum_change = request.cpfp_reserve_sat + 546;
    let tx = request.unsigned_tx;
    if !(1..=16).contains(&tx.input.len())
        || tx.input.len() != request.prevouts.len()
        || tx.input.iter().any(|input| !input.witness.is_empty())
        || tx.output.len() != 2
        || tx.output[0].value.to_sat() != request.amount_sat
        || tx.output[0].script_pubkey != request.contract.script_pubkey()
        || tx.output[1].value.to_sat() != minimum_change
        || tx.output[1].script_pubkey != *request.owned_change
    {
        return Err(StageFundingError::Binding(Error::Contract));
    }
    let total_in = request
        .prevouts
        .iter()
        .try_fold(0u64, |sum, prevout| {
            sum.checked_add(prevout.value.to_sat())
                .filter(|total| *total <= MAX_MONEY)
        })
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    let tip = request.current_tip;
    let observation = request.observation;
    let estimate = observation
        .estimate
        .as_ref()
        .ok_or(StageFundingError::Backend)?;
    if estimate.requested_blocks != policy.target_blocks
        || estimate.blocks == 0
        || estimate.blocks > policy.target_blocks
        || estimate.sat_per_kvb == 0
        || !tip.is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || !observation
            .tip
            .is_fresh(request.now_utc, policy.max_quote_age_seconds)
        || tip.source != ObservationSource::Electrum
        || !observation.tip.same_chain_state(tip)
    {
        return Err(StageFundingError::Backend);
    }
    let mut candidate = tx.clone();
    for input in &mut candidate.input {
        input.witness = Witness::from_slice(&[vec![0; 73], vec![0; 33]]);
    }
    let fee = u128::from(estimate.sat_per_kvb)
        .checked_mul(candidate.vsize() as u128)
        .ok_or(StageFundingError::Binding(Error::Risk))?
        .div_ceil(1000);
    let fee = u64::try_from(fee).map_err(|_| StageFundingError::Binding(Error::Risk))?;
    if fee == 0 || fee > policy.max_fee_sat.min(request.signed_fee_cap_sat) {
        return Err(StageFundingError::Binding(Error::Risk));
    }
    let change = total_in
        .checked_sub(request.amount_sat)
        .and_then(|value| value.checked_sub(fee))
        .filter(|value| *value >= minimum_change)
        .ok_or(StageFundingError::Binding(Error::Risk))?;
    candidate.output[1].value = Amount::from_sat(change);
    validate_funding(
        &candidate,
        request.prevouts,
        request.contract,
        request.amount_sat,
        request.owned_change,
        request.cpfp_reserve_sat,
        policy.max_fee_sat.min(request.signed_fee_cap_sat),
    )?;
    Ok(fee)
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFundingPreparationPolicy {
    pub risk: crate::LocalFundingRiskPolicy,
    pub quote: LocalFundingFeeQuotePolicy,
}
impl LocalFundingPreparationPolicy {
    pub fn is_valid(&self) -> bool {
        self.risk.is_valid()
            && self.risk.max_tip_age_seconds <= 30
            && self.quote.is_valid()
            && self.quote.max_fee_sat <= self.risk.max_fee_sat
    }
}

#[derive(Clone, Copy)]
pub struct FundingPreparationRequest<'a> {
    pub locators: &'a [purity_chain_backends::FundingInputLocator],
    pub input_pubkeys: &'a [bitcoin::PublicKey],
    pub change_pubkey: bitcoin::PublicKey,
    pub policy: LocalFundingPreparationPolicy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum FundingPreparationStatus {
    NotReady,
    Blocked,
    AwaitPeerReady,
    AwaitFirstFunding,
    SecretNotBound,
    AlreadyFrozen { txid: bitcoin::Txid },
    Frozen { txid: bitcoin::Txid },
}

fn valid_preparation_request(request: FundingPreparationRequest<'_>) -> bool {
    let policy = request.policy;
    let mut seen = std::collections::BTreeSet::new();
    policy.is_valid()
        && (1..=16).contains(&request.locators.len())
        && request.locators.len() == request.input_pubkeys.len()
        && request
            .locators
            .iter()
            .all(|locator| seen.insert(locator.outpoint) && locator.steps.len() <= 128)
        && request.input_pubkeys.iter().all(|public| public.compressed)
        && request.change_pubkey.compressed
}

/// Native agent boundary: a new Initiator funding requires its recoverable,
/// hash-bound local secret before querying any chain or invoking the signer.
pub fn prepare_native_regtest_funding<'a, F, B>(
    journal: &mut crate::Journal,
    agreement: &purity_swap::SignedAgreement,
    backends: (B, B),
    request: FundingPreparationRequest<'_>,
    signer: F,
) -> Result<FundingPreparationStatus, StageFundingError>
where
    B: Into<RegtestRecoverySource<'a>>,
    F: FnMut(
        &purity_swap::FundingIntent<'_>,
        &purity_swap::FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    if !valid_preparation_request(request) {
        return Err(StageFundingError::LocalPolicy);
    }
    journal.current_writer()?;
    crate::funding::ensure_signed_transcript(journal, agreement)?;
    let trade = agreement.validated().trade_id();
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_sent"] != true
        || state["watch_installed"] != true
    {
        return Ok(FundingPreparationStatus::NotReady);
    }
    if state.get("frozen_funding").is_none()
        && state["ready_event"]["payload"]["sender_role"] == "Initiator"
    {
        match crate::load_initiator_secret(journal, agreement) {
            Ok(_) => {}
            Err(crate::Error::Storage) => {
                return Err(StageFundingError::Journal(crate::Error::Storage))
            }
            Err(_) => return Ok(FundingPreparationStatus::SecretNotBound),
        }
    }
    let result = prepare_regtest_funding_with_quote(journal, agreement, backends, request, signer);
    if matches!(result, Err(StageFundingError::Backend)) {
        journal.pause_both_watch_legs(trade)?;
    }
    result
}

/// Constructs and freezes one local candidate from current chain observations and a
/// separately granted signer. Does not queue, export or broadcast the candidate.
/// An Initiator's recoverable secret remains a caller precondition, not signer data.
pub fn prepare_regtest_funding_with_quote<'a, F, B>(
    journal: &mut crate::Journal,
    agreement: &purity_swap::SignedAgreement,
    backends: (B, B),
    request: FundingPreparationRequest<'_>,
    signer: F,
) -> Result<FundingPreparationStatus, StageFundingError>
where
    B: Into<RegtestRecoverySource<'a>>,
    F: FnMut(
        &purity_swap::FundingIntent<'_>,
        &purity_swap::FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    use bitcoin::{absolute, transaction, Sequence, TxIn, Txid};
    use std::str::FromStr;
    let policy = request.policy;
    if !valid_preparation_request(request) {
        return Err(StageFundingError::LocalPolicy);
    }
    journal.current_writer()?;
    crate::funding::ensure_signed_transcript(journal, agreement)?;
    let terms = agreement.validated();
    let (revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    if state["recovery_only"] == true
        || state["ready_sent"] != true
        || state["watch_installed"] != true
    {
        return Ok(FundingPreparationStatus::NotReady);
    }
    if let Some(txid) = state["frozen_funding"]["txid"].as_str() {
        return Ok(FundingPreparationStatus::AlreadyFrozen {
            txid: Txid::from_str(txid).map_err(|_| StageFundingError::State)?,
        });
    }
    if state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || state["funding_released"] == true
        || state["secret_exposure_possible"] == true
    {
        return Ok(FundingPreparationStatus::Blocked);
    }
    if state.get("peer_ready_event").is_none() {
        return Ok(FundingPreparationStatus::AwaitPeerReady);
    }
    let initiator = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    if !initiator && state.get("first_funding_notice_event").is_none() {
        return Ok(FundingPreparationStatus::AwaitFirstFunding);
    }
    let (first_backend, second_backend) = (backends.0.into(), backends.1.into());
    if first_backend.backend().bound_runtime_profile_id() != terms.first().chain_profile
        || second_backend.backend().bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    let own = if initiator {
        terms.first()
    } else {
        terms.second()
    };
    let now = funding_now()?;
    let verify = |value: &serde_json::Value| {
        purity_wire::verify(
            &serde_json::to_vec(value).map_err(|_| StageFundingError::State)?,
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| StageFundingError::State)
    };
    let local = verify(&state["ready_event"])?;
    let peer = verify(&state["peer_ready_event"])?;
    let ready = if initiator {
        agreement.validate_ready_pair(&local, &peer, now)?
    } else {
        agreement.validate_ready_pair(&peer, &local, now)?
    };
    let first_watch = &state["watch_plan"]["first"];
    let mut first_path =
        first_backend.funding_path(&terms.first().chain_profile, first_watch, None)?;
    let second_path = second_backend.funding_path(
        &terms.second().chain_profile,
        &state["watch_plan"]["second"],
        None,
    )?;
    let notice = if initiator {
        None
    } else {
        Some(verify(&state["first_funding_notice_event"])?)
    };
    let first_output = if let Some(notice) = &notice {
        let payload = &notice.value()["payload"];
        let outpoint = bitcoin::OutPoint::new(
            Txid::from_str(payload["txid"].as_str().ok_or(StageFundingError::State)?)
                .map_err(|_| StageFundingError::State)?,
            u32::try_from(
                purity_wire::uint(&payload["vout"]).map_err(|_| StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?,
        );
        let expected = TxOut {
            value: Amount::from_sat(terms.first().amount),
            script_pubkey: terms.first().htlc.script_pubkey(),
        };
        let Some(output) = first_backend.funding_output(
            &mut first_path,
            first_watch,
            outpoint,
            &expected,
            policy.risk,
        )?
        else {
            if crate::funding::peer_first_funding_confirmation_baseline(&state).is_some() {
                return Err(StageFundingError::Backend);
            }
            return Ok(FundingPreparationStatus::AwaitFirstFunding);
        };
        if crate::funding::peer_first_funding_confirmation_baseline(&state)
            .is_some_and(|hash| hash != output.inclusion().block_hash.to_string())
        {
            return Err(StageFundingError::Backend);
        }
        if output.inclusion().confirmations < policy.risk.min_first_confirmations {
            return Ok(FundingPreparationStatus::AwaitFirstFunding);
        }
        Some(output)
    } else {
        None
    };
    let (own_backend, other_backend, own_path, other_path) = if initiator {
        (first_backend, second_backend, &first_path, &second_path)
    } else {
        (second_backend, first_backend, &second_path, &first_path)
    };
    let change = ScriptBuf::new_p2wpkh(
        &request
            .change_pubkey
            .wpubkey_hash()
            .map_err(|_| Error::Contract)?,
    );
    let minimum = own
        .cpfp_reserve
        .checked_add(546)
        .ok_or(StageFundingError::LocalPolicy)?;
    let mut funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: request
            .locators
            .iter()
            .map(|locator| TxIn {
                previous_output: locator.outpoint,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            })
            .collect(),
        output: vec![
            TxOut {
                value: Amount::from_sat(own.amount),
                script_pubkey: own.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(minimum),
                script_pubkey: change.clone(),
            },
        ],
    };
    let input_policy = |now_utc| FundingInputPolicy {
        intended_path: own_path,
        opposite_path: other_path,
        min_root_height: 0,
        min_root_depth: policy.risk.min_root_depth,
        now_utc,
        max_age_seconds: policy.risk.max_tip_age_seconds,
    };
    let preview = own_backend.funding_inputs(
        other_backend,
        &funding,
        request.locators,
        &input_policy(funding_now()?),
    )?;
    let quote = own_backend.funding_fee(policy.quote.target_blocks, &own.chain_profile)?;
    let template = funding.clone();
    let quoted_request = FundingFeeQuoteRequest {
        contract: &own.htlc,
        amount_sat: own.amount,
        cpfp_reserve_sat: own.cpfp_reserve,
        unsigned_tx: &template,
        prevouts: preview.prevouts(),
        owned_change: &change,
        observation: &quote,
        current_tip: own_path.tip_observation(),
        now_utc: funding_now()?,
        signed_fee_cap_sat: own.fee_cap.min(policy.risk.max_fee_sat),
    };
    let fee = quote_regtest_funding_fee(quoted_request, policy.quote)?;
    let total = preview
        .prevouts()
        .iter()
        .try_fold(0u64, |sum, prev| sum.checked_add(prev.value.to_sat()))
        .ok_or(StageFundingError::LocalPolicy)?;
    funding.output[1].value = Amount::from_sat(
        total
            .checked_sub(own.amount)
            .and_then(|n| n.checked_sub(fee))
            .ok_or(StageFundingError::LocalPolicy)?,
    );
    // Output changes alter txid: bind fresh positive proofs to the actual candidate.
    let inputs = own_backend.funding_inputs(
        other_backend,
        &funding,
        request.locators,
        &input_policy(funding_now()?),
    )?;
    let first_capabilities = first_backend.funding_capabilities(&first_path)?;
    let second_capabilities = second_backend.funding_capabilities(&second_path)?;
    let final_guard = |_: &Transaction| -> Result<u64, StageFundingError> {
        for (backend, path, profile) in [
            (first_backend, &first_path, &terms.first().chain_profile),
            (second_backend, &second_path, &terms.second().chain_profile),
        ] {
            backend.recheck_funding_tip(profile, path)?;
        }
        let current = own_backend.funding_inputs(
            other_backend,
            &funding,
            request.locators,
            &input_policy(funding_now()?),
        )?;
        if current.prevouts() != inputs.prevouts() {
            return Err(StageFundingError::Backend);
        }
        if let Some(output) = &first_output {
            first_backend.recheck_funding_output(
                output,
                &first_path,
                policy.risk.min_first_confirmations,
                policy.risk.max_tip_age_seconds,
            )?;
        }
        let new_first = first_backend.funding_capabilities(&first_path)?;
        let new_second = second_backend.funding_capabilities(&second_path)?;
        let mut initial_first = first_capabilities;
        let mut initial_second = second_capabilities;
        initial_first.observed_at_utc = new_first.observed_at_utc;
        initial_second.observed_at_utc = new_second.observed_at_utc;
        if new_first != initial_first || new_second != initial_second {
            return Err(StageFundingError::Backend);
        }
        let final_now = funding_now()?;
        if quote_regtest_funding_fee(
            FundingFeeQuoteRequest {
                now_utc: final_now,
                ..quoted_request
            },
            policy.quote,
        )? != fee
        {
            return Err(StageFundingError::Backend);
        }
        Ok(final_now)
    };
    let now = funding_now()?;
    let staged = if initiator {
        crate::stage_first_regtest_funding_with_signer(
            journal,
            revision,
            crate::FirstFundingRequest {
                agreement,
                ready: &ready,
                inputs: &inputs,
                funding: &funding,
                owned_change: &change,
                local_identity: local.author(),
                now_utc: now,
                current_intended: &first_path,
                current_opposite: &second_path,
                required_root_depth: policy.risk.min_root_depth,
                local_fee_cap: policy.quote.max_fee_sat,
                local_policy: &policy.risk,
                first_capabilities,
                second_capabilities,
            },
            request.input_pubkeys,
            request.change_pubkey,
            signer,
            final_guard,
        )
    } else {
        crate::stage_second_regtest_funding_with_signer(
            journal,
            revision,
            crate::SecondFundingRequest {
                agreement,
                ready: &ready,
                first_notice: notice.as_ref().ok_or(StageFundingError::State)?,
                first_output: first_output.as_ref().ok_or(StageFundingError::State)?,
                inputs: &inputs,
                funding: &funding,
                owned_change: &change,
                local_identity: local.author(),
                now_utc: now,
                current_first: &first_path,
                current_second: &second_path,
                required_root_depth: policy.risk.min_root_depth,
                min_first_confirmations: policy.risk.min_first_confirmations,
                local_fee_cap: policy.quote.max_fee_sat,
                local_policy: &policy.risk,
                first_capabilities,
                second_capabilities,
            },
            request.input_pubkeys,
            request.change_pubkey,
            signer,
            final_guard,
        )
    };
    let txid = match staged {
        Ok(txid) => txid,
        Err(StageFundingError::Backend) => {
            for leg in [crate::WatchLeg::First, crate::WatchLeg::Second] {
                crate::watch::mark_watch_fault(journal, agreement, leg)
                    .map_err(|_| StageFundingError::State)?;
            }
            return Err(StageFundingError::Backend);
        }
        Err(error) => return Err(error),
    };
    Ok(FundingPreparationStatus::Frozen { txid })
}

impl RegtestRecoverySource<'_> {
    pub(super) fn funding_path(
        self,
        profile: &str,
        watch: &serde_json::Value,
        inclusion: Option<u64>,
    ) -> Result<RegtestHeaderPath, StageFundingError> {
        let Self::Electrum(backend) = self;
        let mut heights =
            vec![purity_wire::uint(&watch["from_height"]).map_err(|_| StageFundingError::State)?];
        heights.extend(inclusion);
        backend
            .observe_regtest_headers_at(profile, &heights)
            .map_err(|_| StageFundingError::Backend)
    }

    pub(super) fn funding_output(
        self,
        path: &mut RegtestHeaderPath,
        watch: &serde_json::Value,
        outpoint: OutPoint,
        expected: &TxOut,
        policy: LocalFundingRiskPolicy,
    ) -> Result<Option<VerifiedRegtestHtlcOutput>, StageFundingError> {
        let profile = &path.tip_observation().profile;
        let Self::Electrum(backend) = self;
        let (observed, output) = match backend.observe_confirmed_htlc_output(
            outpoint,
            None,
            expected,
            1,
            policy.max_tip_age_seconds,
        ) {
            Ok(observation) => observation,
            Err(LookupFailure::NotFound) => return Ok(None),
            Err(_) => return Err(StageFundingError::Backend),
        };
        let indexed = self.funding_path(profile, watch, Some(output.inclusion().height))?;
        if !indexed
            .tip_observation()
            .same_chain_state(observed.tip_observation())
            || !indexed
                .tip_observation()
                .same_chain_state(path.tip_observation())
        {
            return Err(StageFundingError::Backend);
        }
        *path = indexed;
        Ok(Some(output))
    }

    pub(super) fn funding_inputs(
        self,
        opposite: Self,
        funding: &Transaction,
        locators: &[FundingInputLocator],
        policy: &FundingInputPolicy<'_>,
    ) -> Result<CheckedFundingInputs, StageFundingError> {
        let (Self::Electrum(own), Self::Electrum(other)) = (self, opposite);
        own.recheck_regtest_funding_inputs(other, funding, locators, policy)
            .map_err(|_| StageFundingError::Backend)
    }

    pub(super) fn funding_fee(
        self,
        blocks: u32,
        profile: &str,
    ) -> Result<FeeObservation, StageFundingError> {
        let Self::Electrum(backend) = self;
        backend
            .estimate_fee(blocks, profile)
            .map_err(|_| StageFundingError::Backend)
    }

    pub(super) fn funding_capabilities(
        self,
        path: &RegtestHeaderPath,
    ) -> Result<CoreCapabilities, StageFundingError> {
        let Self::Electrum(backend) = self;
        backend
            .funding_capabilities(path)
            .map_err(|_| StageFundingError::Backend)
    }

    pub(super) fn recheck_funding_tip(
        self,
        profile: &str,
        path: &RegtestHeaderPath,
    ) -> Result<(), StageFundingError> {
        let Self::Electrum(backend) = self;
        if backend.bound_runtime_profile_id() != profile
            || path.tip_observation().source != ObservationSource::Electrum
        {
            return Err(StageFundingError::Backend);
        }
        let (height, header) = backend
            .tip_position()
            .map_err(|_| StageFundingError::Backend)?;
        if height != path.tip_observation().height
            || path.block_hash_at(height) != Some(header.block_hash())
        {
            return Err(StageFundingError::Backend);
        }
        Ok(())
    }

    pub(super) fn recheck_funding_output(
        self,
        output: &VerifiedRegtestHtlcOutput,
        path: &RegtestHeaderPath,
        min_confirmations: u64,
        max_age_seconds: u64,
    ) -> Result<(), StageFundingError> {
        let Self::Electrum(backend) = self;
        let (observed, confirmed) = backend
            .observe_confirmed_htlc_output(
                output.outpoint(),
                output.funding_wtxid(),
                output.output(),
                min_confirmations,
                max_age_seconds,
            )
            .map_err(|_| StageFundingError::Backend)?;
        if !observed
            .tip_observation()
            .same_chain_state(path.tip_observation())
            || confirmed.inclusion() != output.inclusion()
        {
            return Err(StageFundingError::Backend);
        }
        Ok(())
    }
}

fn funding_now() -> Result<u64, StageFundingError> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| StageFundingError::State)
}
