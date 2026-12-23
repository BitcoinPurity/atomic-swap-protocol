use crate::electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission};
use crate::{
    FundingDispatchStatus, Journal, LocalFundingRiskPolicy, RegtestRecoverySource,
    StageFundingError,
};
use bitcoin::{
    consensus::deserialize, Amount, BlockHash, OutPoint, PublicKey, ScriptBuf, Transaction, TxOut,
    Txid, Witness, Wtxid,
};
use purity_chain_backends::{CheckedFundingInputs, ElectrumBackend, FundingInputPolicy};
use purity_swap::{FundingIntent, FundingSignRequest, SignedAgreement};
use std::{
    collections::BTreeSet,
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OwnedFundingInput {
    pub outpoint: OutPoint,
    pub pubkey: PublicKey,
}

#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalFundingQueuePolicy {
    pub inputs: Vec<OwnedFundingInput>,
    pub change_pubkey: PublicKey,
    pub risk: LocalFundingRiskPolicy,
}

impl LocalFundingQueuePolicy {
    pub fn is_valid(&self) -> bool {
        let mut seen = BTreeSet::new();
        (1..=16).contains(&self.inputs.len())
            && self
                .inputs
                .iter()
                .all(|input| input.pubkey.compressed && seen.insert(input.outpoint))
            && self.change_pubkey.compressed
            && self.risk.is_valid()
            && self.risk.max_tip_age_seconds <= 30
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum FundingQueueStatus {
    NotReady,
    Blocked,
    AwaitPeerReady,
    AwaitFirstFunding,
    AwaitWatch,
    AlreadyQueued { txid: Txid },
    Queued { txid: Txid },
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ElectrumFundingDispatchReview {
    pub trade_id: String,
    pub chain_profile: String,
    pub txid: Txid,
    pub wtxid: Wtxid,
    pub amount_sat: u64,
    pub fee_sat: u64,
    pub tip_hash: BlockHash,
    pub opposite_tip_hash: BlockHash,
}

enum FrozenFundingOutcome {
    Queue(FundingQueueStatus),
    Dispatch(FundingDispatchStatus),
}

impl From<FundingQueueStatus> for FrozenFundingOutcome {
    fn from(status: FundingQueueStatus) -> Self {
        Self::Queue(status)
    }
}

/// Queues the original frozen bytes under a separate local grant. Does not
/// estimate fees, sign, export or broadcast. Evidence retains its collection time.
pub fn queue_regtest_frozen_funding<'a, B: Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backends: (B, B),
    policy: &LocalFundingQueuePolicy,
) -> Result<FundingQueueStatus, StageFundingError> {
    match process_frozen_funding(
        journal,
        agreement,
        (backends.0.into(), backends.1.into()),
        policy,
        None,
    )? {
        FrozenFundingOutcome::Queue(status) => Ok(status),
        FrozenFundingOutcome::Dispatch(_) => Err(StageFundingError::State),
    }
}

/// Reviews the original queued funding before independent approval and persists
/// a disclosure record before submitting it to the selected Electrum service.
pub fn dispatch_queued_regtest_funding_with_electrum(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backends: (&ElectrumBackend, &ElectrumBackend),
    policy: &LocalFundingQueuePolicy,
    mut approve: impl FnMut(&ElectrumFundingDispatchReview) -> bool,
) -> Result<FundingDispatchStatus, StageFundingError> {
    match process_frozen_funding(
        journal,
        agreement,
        (backends.0.into(), backends.1.into()),
        policy,
        Some(&mut approve),
    )? {
        FrozenFundingOutcome::Dispatch(status) => Ok(status),
        FrozenFundingOutcome::Queue(FundingQueueStatus::Blocked) => {
            Ok(FundingDispatchStatus::LocalPolicyRejected)
        }
        FrozenFundingOutcome::Queue(_) => Ok(FundingDispatchStatus::NoPending),
    }
}

fn process_frozen_funding<'a>(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    backends: (RegtestRecoverySource<'a>, RegtestRecoverySource<'a>),
    policy: &LocalFundingQueuePolicy,
    approve: Option<&mut dyn FnMut(&ElectrumFundingDispatchReview) -> bool>,
) -> Result<FrozenFundingOutcome, StageFundingError> {
    if !policy.is_valid() {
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
        || state.get("frozen_funding").is_none()
    {
        return Ok(FundingQueueStatus::NotReady.into());
    }
    if state["watch_reorg_pending"]["first"] == true
        || state["watch_reorg_pending"]["second"] == true
        || state["settlement_observation_fault"]["first"] == true
        || state["settlement_observation_fault"]["second"] == true
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || state["secret_exposure_possible"] == true
    {
        return Ok(FundingQueueStatus::Blocked.into());
    }
    let initiator = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    let own = if initiator {
        terms.first()
    } else {
        terms.second()
    };
    let frozen = &state["frozen_funding"];
    let raw = hex::decode(frozen["raw_hex"].as_str().ok_or(StageFundingError::State)?)
        .map_err(|_| StageFundingError::State)?;
    let signed: Transaction = deserialize(&raw).map_err(|_| StageFundingError::State)?;
    let txid = signed.compute_txid();
    if frozen["txid"] != txid.to_string() {
        return Err(StageFundingError::State);
    }
    let change = ScriptBuf::new_p2wpkh(
        &policy
            .change_pubkey
            .wpubkey_hash()
            .map_err(|_| StageFundingError::LocalPolicy)?,
    );
    if signed.input.len() != policy.inputs.len()
        || signed.output.len() != 2
        || signed.output[1].script_pubkey != change
        || own.amount > policy.risk.max_own_amount
        || signed
            .input
            .iter()
            .zip(&policy.inputs)
            .any(|(input, grant)| {
                input.previous_output != grant.outpoint
                    || input.witness.len() != 2
                    || input.witness.iter().nth(1) != Some(grant.pubkey.to_bytes().as_slice())
            })
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let records = frozen["prevouts"]
        .as_array()
        .ok_or(StageFundingError::State)?;
    if records.len() != signed.input.len() {
        return Err(StageFundingError::State);
    }
    let prevouts = records
        .iter()
        .zip(&signed.input)
        .map(|(record, input)| {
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
    let mut unsigned = signed.clone();
    for input in &mut unsigned.input {
        input.witness = Witness::new();
    }
    let pubs = policy
        .inputs
        .iter()
        .map(|input| input.pubkey)
        .collect::<Vec<_>>();
    // The callback returns existing witness signatures; it has no signer or key.
    purity_swap::sign_funding_with(
        &FundingIntent {
            contract: &own.htlc,
            amount: own.amount,
            prevouts: &prevouts,
            owned_change: change.clone(),
            cpfp_reserve: own.cpfp_reserve,
            fee_cap: own.fee_cap.min(policy.risk.max_fee_sat),
        },
        &FundingSignRequest {
            unsigned_tx: unsigned.clone(),
        },
        &pubs,
        policy.change_pubkey,
        |_, _, index| {
            bitcoin::ecdsa::Signature::from_slice(
                signed.input[index]
                    .witness
                    .iter()
                    .next()
                    .ok_or(purity_swap::Error::Contract)?,
            )
            .map_err(|_| purity_swap::Error::Contract)
        },
    )
    .map_err(|_| StageFundingError::LocalPolicy)?;
    // A read-only idempotence result does not authorize retransmission.
    let released = state["funding_released"] == true;
    if approve.is_none() && released {
        return Ok(FundingQueueStatus::AlreadyQueued { txid }.into());
    }
    if approve.is_some() {
        if !released {
            return Ok(FrozenFundingOutcome::Dispatch(
                FundingDispatchStatus::NoPending,
            ));
        }
        let RegtestRecoverySource::Electrum(backend) =
            if initiator { backends.0 } else { backends.1 };
        let observed = crate::reconcile_queued_regtest_funding(journal, agreement, backend)?;
        if observed != FundingDispatchStatus::NotFound {
            return Ok(FrozenFundingOutcome::Dispatch(observed));
        }
        if journal
            .load(terms.trade_id())?
            .map(|(revision, _)| revision)
            != Some(revision)
        {
            return Ok(FrozenFundingOutcome::Dispatch(
                FundingDispatchStatus::ReorgPending,
            ));
        }
        if let Some(receipt) =
            ElectrumAction::Funding.blocking_receipt(&state, approve.is_some())?
        {
            let status = match receipt {
                ElectrumReceipt::Unknown => FundingDispatchStatus::BroadcastUnknown,
                ElectrumReceipt::Accepted => FundingDispatchStatus::BroadcastAccepted,
            };
            return Ok(FrozenFundingOutcome::Dispatch(status));
        }
        if !journal.has_unacked_action(terms.trade_id(), &format!("funding:{txid}"))? {
            return Ok(FrozenFundingOutcome::Dispatch(
                FundingDispatchStatus::NoPending,
            ));
        }
    }
    if state.get("peer_ready_event").is_none() {
        return Ok(FundingQueueStatus::AwaitPeerReady.into());
    }
    if !initiator && state.get("first_funding_notice_event").is_none() {
        return Ok(FundingQueueStatus::AwaitFirstFunding.into());
    }
    let locators = crate::load_regtest_funding_input_locators(journal, agreement)?;
    let (first_backend, second_backend) = backends;
    if first_backend.backend().bound_runtime_profile_id() != terms.first().chain_profile
        || second_backend.backend().bound_runtime_profile_id() != terms.second().chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    let result = (|| {
        let now = queue_now()?;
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
        crate::funding::ensure_watch_plan(journal, agreement, &first_path, &second_path)?;
        match crate::funding::ensure_watch_caught_up(
            journal,
            terms.trade_id(),
            &first_path,
            &second_path,
        ) {
            Ok(()) => {}
            Err(StageFundingError::State) => return Ok(FundingQueueStatus::AwaitWatch.into()),
            Err(error) => return Err(error),
        }
        let notice = if initiator {
            None
        } else {
            Some(verify(&state["first_funding_notice_event"])?)
        };
        let first_output = if let Some(notice) = &notice {
            let payload = &notice.value()["payload"];
            let outpoint = OutPoint::new(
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
                return Ok(FundingQueueStatus::AwaitFirstFunding.into());
            };
            if crate::funding::peer_first_funding_confirmation_baseline(&state)
                .is_some_and(|hash| hash != output.inclusion().block_hash.to_string())
            {
                return Err(StageFundingError::Backend);
            }
            if output.inclusion().confirmations < policy.risk.min_first_confirmations {
                return Ok(FundingQueueStatus::AwaitFirstFunding.into());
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
        let input_policy = |now_utc| FundingInputPolicy {
            intended_path: own_path,
            opposite_path: other_path,
            min_root_height: 0,
            min_root_depth: policy.risk.min_root_depth,
            now_utc,
            max_age_seconds: policy.risk.max_tip_age_seconds,
        };
        let inputs = own_backend.funding_inputs(
            other_backend,
            &unsigned,
            &locators,
            &input_policy(queue_now()?),
        )?;
        if inputs.prevouts() != prevouts.as_slice() {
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
        let first_capabilities = first_backend.funding_capabilities(&first_path)?;
        let second_capabilities = second_backend.funding_capabilities(&second_path)?;
        for (backend, path, profile) in [
            (first_backend, &first_path, &terms.first().chain_profile),
            (second_backend, &second_path, &terms.second().chain_profile),
        ] {
            backend.recheck_funding_tip(profile, path)?;
        }
        let now = queue_now()?;
        let bind = |inputs: &CheckedFundingInputs, now| -> Result<_, StageFundingError> {
            if initiator {
                crate::bind_first_regtest_funding(crate::FirstFundingRequest {
                    agreement,
                    ready: &ready,
                    inputs,
                    funding: &unsigned,
                    owned_change: &change,
                    local_identity: local.author(),
                    now_utc: now,
                    current_intended: &first_path,
                    current_opposite: &second_path,
                    required_root_depth: policy.risk.min_root_depth,
                    local_fee_cap: policy.risk.max_fee_sat,
                    local_policy: &policy.risk,
                    first_capabilities,
                    second_capabilities,
                })?;
                Ok(None)
            } else {
                let notice = notice.as_ref().ok_or(StageFundingError::State)?;
                let bound = crate::bind_second_regtest_funding(crate::SecondFundingRequest {
                    agreement,
                    ready: &ready,
                    first_notice: notice,
                    first_output: first_output.as_ref().ok_or(StageFundingError::State)?,
                    inputs,
                    funding: &unsigned,
                    owned_change: &change,
                    local_identity: local.author(),
                    now_utc: now,
                    current_first: &first_path,
                    current_second: &second_path,
                    required_root_depth: policy.risk.min_root_depth,
                    min_first_confirmations: policy.risk.min_first_confirmations,
                    local_fee_cap: policy.risk.max_fee_sat,
                    local_policy: &policy.risk,
                    first_capabilities,
                    second_capabilities,
                })?;
                Ok(Some((notice.id(), bound.first_outpoint())))
            }
        };
        let first_notice = bind(&inputs, now)?;
        if now
            <= purity_wire::uint(&state["staged_at_utc"]).map_err(|_| StageFundingError::State)?
        {
            return Ok(FundingQueueStatus::NotReady.into());
        }
        crate::funding::ensure_watch_caught_up(
            journal,
            terms.trade_id(),
            &first_path,
            &second_path,
        )?;
        if let Some(approve) = approve {
            let RegtestRecoverySource::Electrum(backend) = own_backend;
            let fee_sat = prevouts
                .iter()
                .try_fold(0u64, |total, output| {
                    total.checked_add(output.value.to_sat())
                })
                .and_then(|total| {
                    signed.output.iter().try_fold(total, |remaining, output| {
                        remaining.checked_sub(output.value.to_sat())
                    })
                })
                .ok_or(StageFundingError::State)?;
            let review = ElectrumFundingDispatchReview {
                trade_id: terms.trade_id().into(),
                chain_profile: own.chain_profile.clone(),
                txid,
                wtxid: signed.compute_wtxid(),
                amount_sat: own.amount,
                fee_sat,
                tip_hash: inputs.intended_tip(),
                opposite_tip_hash: inputs.opposite_tip(),
            };
            if !approve(&review) {
                return Ok(FrozenFundingOutcome::Dispatch(
                    FundingDispatchStatus::LocalPolicyRejected,
                ));
            }
            let rechecked = own_backend.funding_inputs(
                other_backend,
                &unsigned,
                &locators,
                &input_policy(queue_now()?),
            )?;
            if rechecked.prevouts() != prevouts.as_slice() {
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
            let authorized_at = queue_now()?;
            bind(&rechecked, authorized_at)?;
            crate::funding::ensure_watch_caught_up(
                journal,
                terms.trade_id(),
                &first_path,
                &second_path,
            )?;
            let receipt = electrum_submission::submit(
                journal,
                ElectrumSubmission {
                    action: ElectrumAction::Funding,
                    trade: terms.trade_id(),
                    revision,
                    state: &state,
                    backend,
                    signed: &signed,
                    tip: own_path.tip_observation(),
                    opposite_tip: Some(review.opposite_tip_hash),
                    now_utc: authorized_at,
                },
                || {
                    other_backend
                        .recheck_funding_tip(&other_path.tip_observation().profile, other_path)?;
                    bind(&rechecked, queue_now()?).map(|_| ())
                },
            )?;
            let status = match receipt {
                ElectrumReceipt::Unknown => FundingDispatchStatus::BroadcastUnknown,
                ElectrumReceipt::Accepted => FundingDispatchStatus::BroadcastAccepted,
            };
            return Ok(FrozenFundingOutcome::Dispatch(status));
        }
        crate::funding::queue_bound_funding(
            journal,
            revision,
            terms.trade_id(),
            txid,
            (local.id(), peer.id()),
            first_notice,
            now,
        )?;
        Ok(FundingQueueStatus::Queued { txid }.into())
    })();
    if matches!(result, Err(StageFundingError::Backend)) {
        for leg in [crate::WatchLeg::First, crate::WatchLeg::Second] {
            crate::watch::mark_watch_fault(journal, agreement, leg)
                .map_err(|_| StageFundingError::State)?;
        }
    }
    result
}

fn queue_now() -> Result<u64, StageFundingError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| StageFundingError::State)
}
