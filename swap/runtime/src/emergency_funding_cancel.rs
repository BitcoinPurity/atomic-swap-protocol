use crate::{
    electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission},
    emergency_refund::{digest, now},
    CommitAuthority, Error, Journal, LocalCancelFeePolicy, RegtestRecoverySource,
    StageFundingError,
};
use bitcoin::{
    absolute,
    consensus::{deserialize, serialize},
    transaction, Amount, PublicKey, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness,
};
use purity_chain_backends::{
    BroadcastOutcome, ElectrumBackend, TipObservation, TransactionLocation, TransactionPollState,
};
use purity_swap::{ApprovedAssetLimits, CancelIntent, CancelSignRequest, SignedAgreement};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize)]
pub struct EmergencyFundingCancelReview {
    body: Value,
    context: String,
}
impl EmergencyFundingCancelReview {
    pub fn body(&self) -> &Value {
        &self.body
    }
    pub fn context(&self) -> &str {
        &self.context
    }
}
#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum EmergencyFundingCancelDispatch {
    NotApproved,
    Observed { status: Value },
    Broadcast { outcome: BroadcastOutcome },
}
struct Context {
    agreement: SignedAgreement,
    state: Value,
    revision: u64,
    funding: Transaction,
    prevouts: Vec<TxOut>,
    first: bool,
}
fn load(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
) -> Result<Context, StageFundingError> {
    journal.current_writer()?;
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if journal.checkpoint.is_none()
        || state["recovery_only"] != true
        || state["restored_revision"].as_u64().is_none_or(|n| n == 0)
        || state["ready_sent"] != true
        || state["watch_installed"] != true
        || state["funding_released"] != true
    {
        return Err(StageFundingError::State);
    }
    let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    crate::owned_frozen_regtest_htlc_outpoint(journal, &agreement)?;
    let (funding, _, prevouts) = crate::funding::decode_frozen_funding_inputs(&state)?;
    validate_state(trade, &state)?;
    Ok(Context {
        agreement,
        state,
        revision,
        funding,
        prevouts,
        first,
    })
}
fn request(ctx: &Context, at: u64) -> Result<Value, StageFundingError> {
    let terms = ctx.agreement.validated();
    let cutoff = if ctx.first {
        terms.first_funding_utc()
    } else {
        terms.second_funding_utc()
    };
    if ctx.state["secret_exposure_possible"] == true
        || ctx.state.get("observed_secret").is_some()
        || ctx.state.get("queued_first_redeem").is_some()
        || ctx.state.get("queued_second_redeem").is_some()
        || ctx.state.get("funding_confirmation").is_some()
        || ctx.state.get("funding_cancel_original_confirmed").is_some()
        || ctx.state["funding_cancel_confirmed_blocks"]
            .as_object()
            .is_some_and(|m| !m.is_empty())
    {
        return Err(StageFundingError::Binding(purity_swap::Error::Risk));
    }
    if ctx.state["funding_cancel_requested"] == true {
        validate_request(
            &ctx.state,
            &ctx.state["funding_cancel_record"],
            terms.agreement_id(),
            &ctx.funding.compute_txid().to_string(),
            cutoff,
            at,
        )?;
        return Ok(ctx.state["funding_cancel_record"].clone());
    }
    let mut r = json!({"agreement_id":terms.agreement_id(),"funding_txid":ctx.funding.compute_txid().to_string(),
        "requested_at_utc":at.to_string(),"cutoff_utc":cutoff.to_string()});
    if at < cutoff {
        let abort = ctx
            .state
            .get("local_abort_event")
            .or_else(|| ctx.state.get("peer_abort_event"))
            .ok_or(StageFundingError::State)?;
        if purity_wire::uint(&abort["created_at"]).map_err(|_| Error::Conflict)? > at {
            return Err(StageFundingError::State);
        }
        r["abort_event_id"] = abort["event_id"].clone();
    }
    validate_request(
        &ctx.state,
        &r,
        terms.agreement_id(),
        &ctx.funding.compute_txid().to_string(),
        cutoff,
        at,
    )?;
    Ok(r)
}
fn validate_request(
    state: &Value,
    r: &Value,
    agreement: &str,
    funding: &str,
    cutoff: u64,
    at: u64,
) -> Result<(), Error> {
    let fields = r.as_object().ok_or(Error::Conflict)?;
    let requested = purity_wire::uint(&r["requested_at_utc"]).map_err(|_| Error::Conflict)?;
    if r["agreement_id"] != agreement
        || r["funding_txid"] != funding
        || purity_wire::uint(&r["cutoff_utc"]).map_err(|_| Error::Conflict)? != cutoff
        || requested > at
    {
        return Err(Error::Conflict);
    }
    if fields.len() == 4 {
        return if requested >= cutoff {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    if fields.len() != 5 {
        return Err(Error::Conflict);
    }
    let id = r["abort_event_id"].as_str().ok_or(Error::Conflict)?;
    let event = ["local_abort_event", "peer_abort_event"]
        .iter()
        .filter_map(|f| state.get(*f))
        .find(|e| e["event_id"] == id)
        .ok_or(Error::Conflict)?;
    if event["payload"]["agreement_id"] != agreement
        || purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)? > requested
    {
        return Err(Error::Conflict);
    }
    Ok(())
}
fn unsigned(
    ctx: &Context,
    script: ScriptBuf,
    policy: LocalCancelFeePolicy,
) -> Result<Transaction, StageFundingError> {
    if policy.fee_sat == 0
        || policy.min_fee_increment_sat == 0
        || policy.fee_sat > policy.max_fee_sat
        || !script.is_p2wpkh()
        || !ctx.prevouts.iter().any(|p| p.script_pubkey == script)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let total = ctx
        .prevouts
        .iter()
        .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
        .ok_or(StageFundingError::State)?;
    let funding_out = ctx
        .funding
        .output
        .iter()
        .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
        .ok_or(StageFundingError::State)?;
    let original_fee = total
        .checked_sub(funding_out)
        .ok_or(StageFundingError::State)?;
    let net = total
        .checked_sub(policy.fee_sat)
        .filter(|n| *n >= 546)
        .ok_or(StageFundingError::LocalPolicy)?;
    if original_fee
        .checked_add(policy.min_fee_increment_sat)
        .is_none_or(|n| policy.fee_sat < n)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: ctx
            .funding
            .input
            .iter()
            .map(|i| TxIn {
                previous_output: i.previous_output,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            })
            .collect(),
        output: vec![TxOut {
            value: Amount::from_sat(net),
            script_pubkey: script,
        }],
    })
}
fn known_cancels(state: &Value) -> Result<Vec<&Value>, Error> {
    let mut records = state.get("funding_cancel").into_iter().collect::<Vec<_>>();
    if let Some(value) = state.get("funding_cancel_replacements") {
        records.extend(value.as_array().ok_or(Error::Conflict)?);
    }
    Ok(records)
}
fn replacement_terms(
    previous: &Value,
    policy: LocalCancelFeePolicy,
) -> Result<(ScriptBuf, Value), StageFundingError> {
    let fee = purity_wire::uint(&previous["fee_sat"]).map_err(|_| Error::Conflict)?;
    let minimum =
        purity_wire::uint(&previous["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?;
    if fee == 0
        || minimum == 0
        || policy.min_fee_increment_sat == 0
        || policy.fee_sat > policy.max_fee_sat
        || fee
            .checked_add(minimum.max(policy.min_fee_increment_sat))
            .is_none_or(|n| policy.fee_sat < n)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let tx: Transaction = deserialize(
        &hex::decode(previous["raw_hex"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    if tx.output.len() != 1 || !tx.output[0].script_pubkey.is_p2wpkh() {
        return Err(StageFundingError::State);
    }
    Ok((
        tx.output[0].script_pubkey.clone(),
        json!({"previous_txid":previous["txid"],"previous_fee_sat":fee.to_string(),"previous_min_fee_increment_sat":minimum.to_string()}),
    ))
}
fn review_domain(body: &Value) -> Result<&'static str, Error> {
    match body["kind"].as_str() {
        Some("regtest-emergency-funding-cancel-v1") => Ok("Purity/LocalEmergencyFundingCancel/v1"),
        Some("regtest-emergency-funding-cancel-replacement-v1") => {
            Ok("Purity/LocalEmergencyFundingCancelReplacement/v1")
        }
        _ => Err(Error::Conflict),
    }
}
fn eligible_replacement(chain: &Value, fee: u64, increment: u64) -> Result<(), StageFundingError> {
    let mut evidence = chain.clone();
    if evidence["status"]["state"] == "cancel_mempool" {
        evidence["status"] = json!({"state":"funding_mempool"});
    }
    eligible(&evidence, fee, increment)
}
pub(crate) fn observe_electrum_cancel(
    agreement: &SignedAgreement,
    first: bool,
    funding: &Transaction,
    prevouts: &[TxOut],
    backend: &ElectrumBackend,
    candidate: Option<(&ScriptBuf, &Value)>,
) -> Result<(Value, TipObservation), StageFundingError> {
    let terms = agreement.validated();
    let leg = if first { terms.first() } else { terms.second() };
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err(StageFundingError::Backend);
    }
    let funding_txid = funding.compute_txid();
    let poll = backend
        .observe_script_transaction(funding_txid, &leg.htlc.script_pubkey())
        .map_err(|_| StageFundingError::Backend)?;
    let tip = poll.path.tip_observation();
    if tip.profile != leg.chain_profile || !tip.is_fresh(now()?, 30) {
        return Err(StageFundingError::State);
    }
    let mut status = match poll.state {
        TransactionPollState::Confirmed { observation, .. }
            if &observation.transaction == funding =>
        {
            let TransactionLocation::Confirmed {
                block,
                confirmations,
            } = observation.location
            else {
                return Err(StageFundingError::State);
            };
            json!({"state":"funding_confirmed","txid":funding_txid,"block_hash":block,"confirmations":confirmations.to_string()})
        }
        TransactionPollState::Mempool(observation) if &observation.transaction == funding => {
            json!({"state":"funding_mempool"})
        }
        TransactionPollState::NotFound => json!({"state":"unspent"}),
        _ => return Err(StageFundingError::State),
    };
    if let Some((return_script, record)) = candidate {
        let txid: Txid = record["txid"]
            .as_str()
            .ok_or(Error::Conflict)?
            .parse()
            .map_err(|_| Error::Conflict)?;
        let poll = backend
            .observe_script_transaction(txid, return_script)
            .map_err(|_| StageFundingError::Backend)?;
        if !crate::watch::same_tip(tip, poll.path.tip_observation()) {
            return Err(StageFundingError::State);
        }
        let (observation, state) = match poll.state {
            TransactionPollState::Mempool(row) => (Some(row), "cancel_mempool"),
            TransactionPollState::Confirmed { observation, .. } => {
                (Some(observation), "cancel_confirmed")
            }
            TransactionPollState::NotFound => (None, "unspent"),
            TransactionPollState::Orphaned(_) => return Err(StageFundingError::State),
        };
        if let Some(row) = observation {
            if status["state"] != "unspent"
                || hex::encode(serialize(&row.transaction)) != record["raw_hex"]
            {
                return Err(StageFundingError::State);
            }
            status = json!({"state":state,"txid":txid});
            if let TransactionLocation::Confirmed { block, .. } = row.location {
                status["block_hash"] = json!(block);
            }
        }
    }
    let mut inputs = Vec::new();
    if status["state"] == "unspent" {
        let tip_hash = tip.tip_hash.parse().map_err(|_| StageFundingError::State)?;
        for (input, prevout) in funding.input.iter().zip(prevouts) {
            let point = input.previous_output;
            let observed = backend
                .observe_script_outpoint_at(point, &prevout.script_pubkey, Some(tip_hash))
                .map_err(|_| StageFundingError::Backend)?;
            if !crate::watch::same_tip(tip, observed.path.tip_observation())
                || observed.funding.as_ref().is_none_or(|row| {
                    !matches!(row.location, TransactionLocation::Confirmed { .. })
                        || row.transaction.output.get(point.vout as usize) != Some(prevout)
                })
            {
                return Err(StageFundingError::State);
            }
            if let Some(spender) = observed.spender {
                status = json!({"state":"unknown_spend","txid":spender.transaction.transaction.compute_txid()});
                break;
            }
            if !observed.available {
                return Err(StageFundingError::State);
            }
            inputs.push(json!({"outpoint":point.to_string(),"amount_sat":prevout.value.to_sat().to_string(),
                "script_pubkey":hex::encode(prevout.script_pubkey.as_bytes()),"confirmed_unspent":true}));
        }
    }
    if !crate::watch::same_tip(
        tip,
        &RegtestRecoverySource::from(backend).observe_tip(&leg.chain_profile)?,
    ) || !tip.is_fresh(now()?, 30)
    {
        return Err(StageFundingError::State);
    }
    Ok((
        json!({"source":"electrum","status":status,"tip":{"chain_profile":tip.profile,"hash":tip.tip_hash,
        "height":tip.height.to_string(),"mtp":tip.mtp.to_string(),"chainwork":tip.chainwork},
        "mempool_sequence":null,"inputs":inputs,"package":null,"rbf":"not_required"}),
        tip.clone(),
    ))
}

fn observe_inner(
    ctx: &Context,
    backend: &ElectrumBackend,
    script: &ScriptBuf,
    candidate: Option<&Value>,
) -> Result<(Value, TipObservation), StageFundingError> {
    let observe = |record: Option<&Value>| {
        observe_electrum_cancel(
            &ctx.agreement,
            ctx.first,
            &ctx.funding,
            &ctx.prevouts,
            backend,
            record.map(|record| (script, record)),
        )
    };
    let (chain, tip) = observe(candidate)?;
    if chain["status"]["state"] == "unknown_spend" {
        if let Some(older) = known_cancels(&ctx.state)?
            .into_iter()
            .find(|record| Some(*record) != candidate && record["txid"] == chain["status"]["txid"])
        {
            let (observed, observed_tip) = observe(Some(older))?;
            if !crate::watch::same_tip(&tip, &observed_tip)
                || !matches!(
                    observed["status"]["state"].as_str(),
                    Some("cancel_mempool" | "cancel_confirmed")
                )
            {
                return Err(StageFundingError::Binding(purity_swap::Error::Risk));
            }
            return Ok((observed, observed_tip));
        }
    }
    Ok((chain, tip))
}

pub(crate) fn has_cancel_submission(state: &Value) -> bool {
    state.get(ElectrumAction::Cancel.marker()).is_some()
        || state
            .get(ElectrumAction::CancelReplacement.marker())
            .is_some()
}

fn eligible(chain: &Value, fee: u64, increment: u64) -> Result<(), StageFundingError> {
    if !matches!(
        chain["status"]["state"].as_str(),
        Some("unspent" | "funding_mempool")
    ) || (chain["source"] == "electrum" && chain["status"]["state"] != "unspent")
    {
        return Err(StageFundingError::State);
    }
    if !chain["package"].is_null()
        && purity_wire::uint(&chain["package"]["fee_sat"])
            .map_err(|_| Error::Conflict)?
            .checked_add(increment)
            .is_none_or(|n| fee < n)
    {
        return Err(StageFundingError::LocalPolicy);
    }
    Ok(())
}
pub fn prepare_regtest_emergency_funding_cancel<'a>(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    return_script: ScriptBuf,
    policy: LocalCancelFeePolicy,
) -> Result<EmergencyFundingCancelReview, StageFundingError> {
    prepare(
        journal,
        trade,
        assets,
        backend.into(),
        Some(return_script),
        policy,
        false,
    )
}
pub fn prepare_regtest_emergency_funding_cancel_with_replacement<'a>(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: LocalCancelFeePolicy,
) -> Result<EmergencyFundingCancelReview, StageFundingError> {
    prepare(journal, trade, assets, backend.into(), None, policy, true)
}
fn prepare(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    return_script: Option<ScriptBuf>,
    policy: LocalCancelFeePolicy,
    replacement: bool,
) -> Result<EmergencyFundingCancelReview, StageFundingError> {
    let RegtestRecoverySource::Electrum(backend) = backend;
    let ctx = load(journal, trade, assets)?;
    if !replacement
        && (ctx.state.get("funding_cancel").is_some()
            || ctx.state.get("emergency_funding_cancel").is_some())
    {
        return Err(StageFundingError::State);
    }
    let records = known_cancels(&ctx.state)?;
    let candidate = records.last().copied();
    let (return_script, previous) = if replacement {
        if has_cancel_submission(&ctx.state) {
            return Err(StageFundingError::LocalPolicy);
        }
        let (script, previous) =
            replacement_terms(candidate.ok_or(StageFundingError::State)?, policy)?;
        (script, Some(previous))
    } else {
        (return_script.ok_or(StageFundingError::LocalPolicy)?, None)
    };
    let cancel_request = request(&ctx, now()?)?;
    let unsigned = unsigned(&ctx, return_script.clone(), policy)?;
    let (chain, _) = observe_inner(&ctx, backend, &return_script, candidate)?;
    if chain["status"]["state"] != "unspent" {
        return Err(StageFundingError::State);
    }
    let mut body = json!({"kind":"regtest-emergency-funding-cancel-v1","trade_id":trade,"agreement_id":ctx.agreement.validated().agreement_id(),"leg":if ctx.first {"first"} else {"second"},
        "funding_txid":ctx.funding.compute_txid().to_string(),"journal_revision":ctx.revision.to_string(),"writer_epoch":journal.writer_epoch.to_string(),"restored_revision":ctx.state["restored_revision"].as_u64().ok_or(Error::Conflict)?.to_string(),
        "state_digest":digest(&ctx.state)?,"chain":chain,"fee_sat":policy.fee_sat.to_string(),"max_fee_sat":policy.max_fee_sat.to_string(),"min_fee_increment_sat":policy.min_fee_increment_sat.to_string(),
        "unsigned_tx":hex::encode(serialize(&unsigned)),"cancel_request":cancel_request,"reviewed_at_utc":now()?.to_string(),"other_chain_checked":false,"new_trades_allowed":false});
    if let Some(previous) = previous {
        body["kind"] = "regtest-emergency-funding-cancel-replacement-v1".into();
        body["replacement"] = previous;
    }
    Ok(EmergencyFundingCancelReview {
        context: purity_wire::digest(review_domain(&body)?, &body).map_err(|_| Error::Conflict)?,
        body,
    })
}
pub fn stage_regtest_emergency_funding_cancel<'a, A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    review: &EmergencyFundingCancelReview,
    approve: A,
    signer: S,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyFundingCancelReview) -> bool,
    S: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    stage(
        journal,
        trade,
        assets,
        backend.into(),
        review,
        (approve, signer),
        false,
    )
}
pub fn stage_regtest_emergency_funding_cancel_with_replacement<'a, A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    review: &EmergencyFundingCancelReview,
    approve: A,
    signer: S,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyFundingCancelReview) -> bool,
    S: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    stage(
        journal,
        trade,
        assets,
        backend.into(),
        review,
        (approve, signer),
        true,
    )
}
fn stage<A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    review: &EmergencyFundingCancelReview,
    callbacks: (A, S),
    replacement: bool,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyFundingCancelReview) -> bool,
    S: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, purity_swap::Error>,
{
    let (approve, signer) = callbacks;
    let b = &review.body;
    let kind = if replacement {
        "regtest-emergency-funding-cancel-replacement-v1"
    } else {
        "regtest-emergency-funding-cancel-v1"
    };
    if b["kind"] != kind {
        return Err(StageFundingError::State);
    }

    let at = purity_wire::uint(&b["reviewed_at_utc"]).map_err(|_| Error::Conflict)?;
    let policy = LocalCancelFeePolicy {
        fee_sat: purity_wire::uint(&b["fee_sat"]).map_err(|_| Error::Conflict)?,
        max_fee_sat: purity_wire::uint(&b["max_fee_sat"]).map_err(|_| Error::Conflict)?,
        min_fee_increment_sat: purity_wire::uint(&b["min_fee_increment_sat"])
            .map_err(|_| Error::Conflict)?,
    };
    let mut signed: Transaction = deserialize(
        &hex::decode(b["unsigned_tx"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let script = signed
        .output
        .first()
        .ok_or(Error::Conflict)?
        .script_pubkey
        .clone();
    let check = |journal: &Journal| -> Result<(), StageFundingError> {
        if now()?.checked_sub(at).is_none_or(|age| age > 30) {
            return Err(StageFundingError::State);
        }
        let mut current = prepare(
            journal,
            trade,
            assets,
            backend,
            Some(script.clone()),
            policy,
            replacement,
        )?
        .body;
        current["reviewed_at_utc"] = b["reviewed_at_utc"].clone();
        // The initial request timestamp is part of this exact approval, not a new termination decision.
        if current["cancel_request"]["requested_at_utc"] != b["cancel_request"]["requested_at_utc"]
        {
            current["cancel_request"]["requested_at_utc"] =
                b["cancel_request"]["requested_at_utc"].clone();
        }
        if current != *b
            || now()?.checked_sub(at).is_none_or(|age| age > 30)
            || purity_wire::digest(review_domain(b)?, b).map_err(|_| Error::Conflict)?
                != review.context
        {
            return Err(StageFundingError::State);
        }
        Ok(())
    };
    check(journal)?;
    if !approve(review) {
        return Ok(None);
    }
    check(journal)?;
    let mut ctx = load(journal, trade, assets)?;
    let pubkeys = ctx
        .funding
        .input
        .iter()
        .map(|i| {
            PublicKey::from_slice(i.witness.iter().nth(1).ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let signatures = purity_swap::sign_funding_cancel_with(
        &CancelIntent {
            funding: &ctx.funding,
            prevouts: &ctx.prevouts,
            return_script: script.clone(),
            min_fee_increment: policy.min_fee_increment_sat,
            fee_cap: policy.max_fee_sat,
        },
        &CancelSignRequest {
            unsigned_tx: signed.clone(),
        },
        &pubkeys,
        signer,
    )?;
    check(journal)?;
    for ((input, signature), key) in signed.input.iter_mut().zip(signatures).zip(pubkeys) {
        input.witness = Witness::from_slice(&[signature.to_vec(), key.inner.serialize().to_vec()]);
    }
    let txid = signed.compute_txid();
    let mut record = json!({"agreement_id":ctx.agreement.validated().agreement_id(),"original_txid":ctx.funding.compute_txid().to_string(),"txid":txid.to_string(),"raw_hex":hex::encode(serialize(&signed)),"fee_sat":policy.fee_sat.to_string(),"max_fee_sat":policy.max_fee_sat.to_string(),"min_fee_increment_sat":policy.min_fee_increment_sat.to_string()});
    if replacement {
        record["previous_txid"] = b["replacement"]["previous_txid"].clone();
        let object = ctx.state.as_object_mut().ok_or(Error::Conflict)?;
        object
            .entry("funding_cancel_replacements")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or(Error::Conflict)?
            .push(record);
        object
            .entry("emergency_funding_cancel_replacements")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or(Error::Conflict)?
            .push(json!({"txid":txid.to_string(),"body":b,"context":review.context}));
    } else {
        ctx.state["funding_cancel_requested"] = true.into();
        ctx.state["funding_cancel_record"] = b["cancel_request"].clone();
        ctx.state["funding_cancel"] = record;
        ctx.state["emergency_funding_cancel"] = json!({"body":b,"context":review.context});
    }
    journal.commit_inner(
        trade,
        ctx.revision,
        &ctx.state,
        &[],
        if replacement {
            CommitAuthority::EmergencyFundingCancelReplacement
        } else {
            CommitAuthority::EmergencyFundingCancel
        },
    )?;
    Ok(Some(txid))
}

#[derive(Clone, Copy, Debug)]
pub struct EmergencyFundingCancelDispatchPolicy {
    pub max_fee_sat: u64,
    pub min_fee_increment_sat: u64,
}
pub fn dispatch_regtest_emergency_funding_cancel<'a, A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: EmergencyFundingCancelDispatchPolicy,
    approve: A,
) -> Result<EmergencyFundingCancelDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    dispatch(
        journal,
        trade,
        assets,
        backend.into(),
        policy,
        approve,
        false,
    )
}
pub fn dispatch_regtest_emergency_funding_cancel_with_replacement<'a, A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: EmergencyFundingCancelDispatchPolicy,
    approve: A,
) -> Result<EmergencyFundingCancelDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    dispatch(
        journal,
        trade,
        assets,
        backend.into(),
        policy,
        approve,
        true,
    )
}
fn dispatch<A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    policy: EmergencyFundingCancelDispatchPolicy,
    approve: A,
    replacement: bool,
) -> Result<EmergencyFundingCancelDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    let RegtestRecoverySource::Electrum(backend) = backend;
    let ctx = load(journal, trade, assets)?;
    if !replacement
        && ctx
            .state
            .get("emergency_funding_cancel_replacements")
            .is_some()
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let candidates = known_cancels(&ctx.state)?;
    if replacement && candidates.len() < 2 {
        return Err(StageFundingError::LocalPolicy);
    }
    let record = *candidates.last().ok_or(StageFundingError::State)?;
    let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let script = signed
        .output
        .first()
        .ok_or(Error::Conflict)?
        .script_pubkey
        .clone();
    let fee = purity_wire::uint(&record["fee_sat"]).map_err(|_| Error::Conflict)?;
    let mut increment = policy
        .min_fee_increment_sat
        .max(purity_wire::uint(&record["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?);
    if replacement {
        increment = increment.max(
            purity_wire::uint(&candidates[candidates.len() - 2]["min_fee_increment_sat"])
                .map_err(|_| Error::Conflict)?,
        );
    }
    if policy.min_fee_increment_sat == 0 || fee > policy.max_fee_sat {
        return Err(StageFundingError::LocalPolicy);
    }
    let mut bare = signed.clone();
    for i in &mut bare.input {
        i.witness = Witness::new();
    }
    if bare
        != unsigned(
            &ctx,
            script.clone(),
            LocalCancelFeePolicy {
                fee_sat: fee,
                max_fee_sat: policy.max_fee_sat,
                min_fee_increment_sat: increment,
            },
        )?
    {
        return Err(StageFundingError::State);
    }
    if candidates.len() > 1 {
        let previous = candidates[candidates.len() - 2];
        let old_fee = purity_wire::uint(&previous["fee_sat"]).map_err(|_| Error::Conflict)?;
        let old_step =
            purity_wire::uint(&previous["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?;
        if old_fee
            .checked_add(old_step.max(increment))
            .is_none_or(|n| fee < n)
        {
            return Err(StageFundingError::LocalPolicy);
        }
    }
    let action = if replacement {
        ElectrumAction::CancelReplacement
    } else {
        ElectrumAction::Cancel
    };
    let (chain, tip) = observe_inner(&ctx, backend, &script, Some(record))?;
    if chain["status"]["state"] != "unspent"
        || has_cancel_submission(&ctx.state)
            && action
                .attempt(&ctx.state, &record["txid"])
                .is_none_or(|attempt| attempt["state"] != "unknown")
    {
        let mut chain = chain;
        if let Some(receipt) = action.prior_receipt(&ctx.state)? {
            chain["submission"] = json!(receipt);
        }
        return Ok(EmergencyFundingCancelDispatch::Observed { status: chain });
    }
    request(&ctx, now()?)?;
    let at = now()?;
    let mut public = json!({"trade_id":trade,"agreement_id":ctx.agreement.validated().agreement_id(),"txid":record["txid"],"wtxid":signed.compute_wtxid(),"funding_txid":ctx.funding.compute_txid().to_string(),
        "fee_sat":fee.to_string(),"max_fee_sat":policy.max_fee_sat.to_string(),"min_fee_increment_sat":increment.to_string(),"return_script":hex::encode(script.as_bytes()),
        "chain":chain,"journal_revision":ctx.revision.to_string(),"writer_epoch":journal.writer_epoch.to_string(),"state_digest":digest(&ctx.state)?,"other_chain_checked":false,"new_trades_allowed":false});
    if replacement {
        public["kind"] = "regtest-emergency-funding-cancel-replacement-dispatch-v1".into();
        let previous = candidates[candidates.len() - 2];
        public["replacement"] = json!({"previous_txid":previous["txid"],"previous_fee_sat":previous["fee_sat"],"previous_min_fee_increment_sat":previous["min_fee_increment_sat"]});
    }
    if !approve(&public) {
        return Ok(EmergencyFundingCancelDispatch::NotApproved);
    }
    let check = || -> Result<(), StageFundingError> {
        let (current, current_tip) = observe_inner(&ctx, backend, &script, Some(record))?;
        if current != chain
            || !crate::watch::same_tip(&tip, &current_tip)
            || now()?.checked_sub(at).is_none_or(|age| age > 30)
        {
            return Err(StageFundingError::State);
        }
        Ok(())
    };
    check()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision: ctx.revision,
            state: &ctx.state,
            backend,
            signed: &signed,
            tip: &tip,
            opposite_tip: None,
            now_utc: at,
        },
        check,
    )?;
    let txid = signed.compute_txid();
    let outcome = match receipt {
        ElectrumReceipt::Accepted => BroadcastOutcome::Accepted { txid },
        ElectrumReceipt::Unknown => BroadcastOutcome::Unknown { txid },
    };
    Ok(EmergencyFundingCancelDispatch::Broadcast { outcome })
}

pub(crate) fn validate_state(trade: &str, state: &Value) -> Result<(), Error> {
    if let Some(record) = state.get("emergency_funding_cancel") {
        validate_review(trade, state, record, &state["funding_cancel"], None)?;
    }
    if let Some(value) = state.get("emergency_funding_cancel_replacements") {
        let records = value
            .as_array()
            .filter(|r| !r.is_empty())
            .ok_or(Error::Conflict)?;
        let candidates = known_cancels(state)?;
        let mut previous_index = 0;
        for record in records {
            let index = candidates
                .iter()
                .position(|candidate| candidate["txid"] == record["txid"])
                .ok_or(Error::Conflict)?;
            if index <= previous_index {
                return Err(Error::Conflict);
            }
            validate_review(
                trade,
                state,
                record,
                candidates[index],
                Some(candidates[index - 1]),
            )?;
            previous_index = index;
        }
    }
    Ok(())
}
fn validate_review(
    trade: &str,
    state: &Value,
    record: &Value,
    cancel: &Value,
    previous: Option<&Value>,
) -> Result<(), Error> {
    let b = &record["body"];
    let mut fields = vec![
        "kind",
        "trade_id",
        "agreement_id",
        "leg",
        "funding_txid",
        "journal_revision",
        "writer_epoch",
        "restored_revision",
        "state_digest",
        "chain",
        "fee_sat",
        "max_fee_sat",
        "min_fee_increment_sat",
        "unsigned_tx",
        "cancel_request",
        "reviewed_at_utc",
        "other_chain_checked",
        "new_trades_allowed",
    ];
    if previous.is_some() {
        fields.push("replacement");
    }
    if record.as_object().is_none_or(|o| {
        o.len() != if previous.is_some() { 3 } else { 2 }
            || !o.contains_key("body")
            || !o.contains_key("context")
    }) || b
        .as_object()
        .is_none_or(|o| o.len() != fields.len() || fields.iter().any(|f| !o.contains_key(*f)))
        || b["kind"]
            != if previous.is_some() {
                "regtest-emergency-funding-cancel-replacement-v1"
            } else {
                "regtest-emergency-funding-cancel-v1"
            }
        || b["trade_id"] != trade
        || b["other_chain_checked"] != false
        || b["new_trades_allowed"] != false
        || record["context"]
            != purity_wire::digest(review_domain(b)?, b).map_err(|_| Error::Conflict)?
    {
        return Err(Error::Conflict);
    }
    let events = crate::validate_transcript_against_state(trade, state)?.ok_or(Error::Conflict)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => "first",
        Some("Participant") => "second",
        _ => return Err(Error::Conflict),
    };
    let (funding, _, prevouts) =
        crate::funding::decode_frozen_funding_inputs(state).map_err(|_| Error::Conflict)?;
    let mut signed: Transaction = deserialize(
        &hex::decode(cancel["raw_hex"].as_str().ok_or(Error::Conflict)?)
            .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    for i in &mut signed.input {
        i.witness = Witness::new();
    }
    if b["agreement_id"] != events[2].value()["payload"]["agreement_id"]
        || b["leg"] != leg
        || b["funding_txid"] != funding.compute_txid().to_string()
        || state["funding_cancel_requested"] != true
        || b["cancel_request"] != state["funding_cancel_record"]
        || b["unsigned_tx"] != hex::encode(serialize(&signed))
        || cancel["txid"] != signed.compute_txid().to_string()
        || cancel["agreement_id"] != b["agreement_id"]
        || cancel["original_txid"] != b["funding_txid"]
        || ["fee_sat", "max_fee_sat", "min_fee_increment_sat"]
            .iter()
            .any(|f| b[*f] != cancel[*f])
    {
        return Err(Error::Conflict);
    }
    if let Some(previous) = previous {
        let policy = LocalCancelFeePolicy {
            fee_sat: purity_wire::uint(&b["fee_sat"]).map_err(|_| Error::Conflict)?,
            max_fee_sat: purity_wire::uint(&b["max_fee_sat"]).map_err(|_| Error::Conflict)?,
            min_fee_increment_sat: purity_wire::uint(&b["min_fee_increment_sat"])
                .map_err(|_| Error::Conflict)?,
        };
        let (script, evidence) =
            replacement_terms(previous, policy).map_err(|_| Error::Conflict)?;
        if record["txid"] != cancel["txid"]
            || cancel["previous_txid"] != previous["txid"]
            || b["replacement"] != evidence
            || signed.output.len() != 1
            || signed.output[0].script_pubkey != script
        {
            return Err(Error::Conflict);
        }
    }
    for f in [
        "journal_revision",
        "writer_epoch",
        "restored_revision",
        "fee_sat",
        "max_fee_sat",
        "min_fee_increment_sat",
        "reviewed_at_utc",
    ] {
        if purity_wire::uint(&b[f]).map_err(|_| Error::Conflict)? == 0 {
            return Err(Error::Conflict);
        }
    }
    let hash = |v: &Value| {
        v.as_str().is_some_and(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        })
    };
    if !hash(&b["state_digest"]) {
        return Err(Error::Conflict);
    }
    let chain = &b["chain"];
    let tip = &chain["tip"];
    let indexed = chain["source"] == "electrum";
    if chain
        .as_object()
        .is_none_or(|o| o.len() != if indexed { 7 } else { 6 })
        || (indexed && chain["status"]["state"] != "unspent")
        || !(matches!(
            chain["status"]["state"].as_str(),
            Some("unspent" | "funding_mempool")
        ) || (previous.is_some() && chain["status"]["state"] == "cancel_mempool"))
        || chain["status"].as_object().is_none_or(|o| {
            o.len()
                != if chain["status"]["state"] == "cancel_mempool" {
                    2
                } else {
                    1
                }
        })
        || tip.as_object().is_none_or(|o| o.len() != 5)
        || tip["chain_profile"] != terms[leg]["chain_profile"]
        || !hash(&tip["hash"])
        || !hash(&tip["chainwork"])
    {
        return Err(Error::Conflict);
    }
    for f in ["height", "mtp"] {
        purity_wire::uint(&tip[f]).map_err(|_| Error::Conflict)?;
    }
    if indexed {
        if chain.get("mempool_sequence") != Some(&Value::Null) {
            return Err(Error::Conflict);
        }
    } else {
        if chain.get("source").is_some() {
            return Err(Error::Conflict);
        }
        purity_wire::uint(&chain["mempool_sequence"]).map_err(|_| Error::Conflict)?;
    }
    let inputs = chain["inputs"]
        .as_array()
        .filter(|p| p.len() == funding.input.len())
        .ok_or(Error::Conflict)?;
    for ((proof, input), prevout) in inputs.iter().zip(&funding.input).zip(prevouts) {
        if proof.as_object().is_none_or(|o| o.len() != 4)
            || proof["outpoint"] != input.previous_output.to_string()
            || purity_wire::uint(&proof["amount_sat"]).map_err(|_| Error::Conflict)?
                != prevout.value.to_sat()
            || proof["script_pubkey"] != hex::encode(prevout.script_pubkey.as_bytes())
            || proof["confirmed_unspent"] != true
        {
            return Err(Error::Conflict);
        }
    }
    if chain["status"]["state"] == "funding_mempool" || chain["status"]["state"] == "cancel_mempool"
    {
        if chain["rbf"] != "always" {
            return Err(Error::Conflict);
        }
        let p = &chain["package"];
        if p.as_object().is_none_or(|o| o.len() != 3)
            || (if chain["status"]["state"] == "cancel_mempool" {
                p["txid"] != chain["status"]["txid"]
                    || !known_cancels(state)?
                        .iter()
                        .take_while(|c| c["txid"] != cancel["txid"])
                        .any(|c| c["txid"] == p["txid"])
            } else {
                p["txid"] != b["funding_txid"]
            })
            || purity_wire::uint(&p["count"]).map_err(|_| Error::Conflict)? == 0
        {
            return Err(Error::Conflict);
        }
    } else if !chain["package"].is_null() || chain["rbf"] != "not_required" {
        return Err(Error::Conflict);
    }
    let fee = purity_wire::uint(&b["fee_sat"]).map_err(|_| Error::Conflict)?;
    let minimum = purity_wire::uint(&b["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?;
    if let Some(previous) = previous {
        eligible_replacement(
            chain,
            fee,
            minimum.max(
                purity_wire::uint(&previous["min_fee_increment_sat"])
                    .map_err(|_| Error::Conflict)?,
            ),
        )
        .map_err(|_| Error::Conflict)?;
    } else {
        eligible(chain, fee, minimum).map_err(|_| Error::Conflict)?;
    }
    let at = purity_wire::uint(&b["reviewed_at_utc"]).map_err(|_| Error::Conflict)?;
    let request = &b["cancel_request"];
    let cutoff = &terms["deadlines"][if leg == "first" {
        "first_funding_utc"
    } else {
        "second_funding_utc"
    }];
    validate_request(
        state,
        request,
        b["agreement_id"].as_str().ok_or(Error::Conflict)?,
        b["funding_txid"].as_str().ok_or(Error::Conflict)?,
        purity_wire::uint(cutoff).map_err(|_| Error::Conflict)?,
        at,
    )?;
    Ok(())
}
pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let Some(previous) = previous else {
        return if !restoring && state.get("emergency_funding_cancel").is_some() {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    };
    if !authorized {
        return if previous.get("emergency_funding_cancel") == state.get("emergency_funding_cancel")
        {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let b = &state["emergency_funding_cancel"]["body"];
    let mut expected = previous.clone();
    for f in [
        "emergency_funding_cancel",
        "funding_cancel_requested",
        "funding_cancel_record",
        "funding_cancel",
    ] {
        expected[f] = state[f].clone();
    }
    if previous["recovery_only"] != true
        || previous.get("emergency_funding_cancel").is_some()
        || previous.get("funding_cancel").is_some()
        || expected != *state
        || b["state_digest"] != digest(previous)?
        || (previous["funding_cancel_requested"] == true
            && previous.get("funding_cancel_record") != state.get("funding_cancel_record"))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn validate_replacement_transition(
    previous: Option<&Value>,
    state: &Value,
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let Some(previous) = previous else {
        return if !restoring && state.get("emergency_funding_cancel_replacements").is_some() {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    };
    if !authorized {
        return if previous.get("emergency_funding_cancel_replacements")
            == state.get("emergency_funding_cancel_replacements")
        {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let before = previous
        .get("funding_cancel_replacements")
        .map(|v| v.as_array().ok_or(Error::Conflict))
        .transpose()?
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let after = state["funding_cancel_replacements"]
        .as_array()
        .ok_or(Error::Conflict)?;
    let old_reviews = previous
        .get("emergency_funding_cancel_replacements")
        .map(|v| v.as_array().ok_or(Error::Conflict))
        .transpose()?
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let reviews = state["emergency_funding_cancel_replacements"]
        .as_array()
        .ok_or(Error::Conflict)?;
    if previous["recovery_only"] != true
        || after.len() != before.len() + 1
        || !after.starts_with(before)
        || reviews.len() != old_reviews.len() + 1
        || !reviews.starts_with(old_reviews)
    {
        return Err(Error::Conflict);
    }
    let predecessor = before.last().unwrap_or(&previous["funding_cancel"]);
    let added = after.last().ok_or(Error::Conflict)?;
    let review = reviews.last().ok_or(Error::Conflict)?;
    let mut expected = previous.clone();
    expected["funding_cancel_replacements"] = state["funding_cancel_replacements"].clone();
    expected["emergency_funding_cancel_replacements"] =
        state["emergency_funding_cancel_replacements"].clone();
    if expected != *state
        || review["body"]["state_digest"] != digest(previous)?
        || review["txid"] != added["txid"]
        || added["previous_txid"] != predecessor["txid"]
        || review["body"]["replacement"]["previous_txid"] != predecessor["txid"]
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn termination_request_uses_the_signed_cutoff_actual_utc_and_existing_abort() {
        let mut state = json!({});
        let mut r = json!({"agreement_id":"agreement","funding_txid":"funding","requested_at_utc":"60","cutoff_utc":"50"});
        validate_request(&state, &r, "agreement", "funding", 50, 60).unwrap();
        for (field, value) in [
            ("cutoff_utc", "51"),
            ("requested_at_utc", "61"),
            ("requested_at_utc", "49"),
            ("agreement_id", "other"),
        ] {
            let mut bad = r.clone();
            bad[field] = value.into();
            assert!(validate_request(&state, &bad, "agreement", "funding", 50, 60).is_err());
        }
        state["peer_abort_event"] =
            json!({"event_id":"abort","created_at":"30","payload":{"agreement_id":"agreement"}});
        r["requested_at_utc"] = "40".into();
        r["abort_event_id"] = "abort".into();
        validate_request(&state, &r, "agreement", "funding", 50, 40).unwrap();
        r["abort_event_id"] = "unknown".into();
        assert!(validate_request(&state, &r, "agreement", "funding", 50, 40).is_err());
        r["abort_event_id"] = "abort".into();
        state["peer_abort_event"]["created_at"] = "41".into();
        assert!(validate_request(&state, &r, "agreement", "funding", 50, 40).is_err());
    }
    #[test]
    fn cancel_budget_covers_all_descendants_and_never_wraps() {
        let chain = json!({"status":{"state":"funding_mempool"},"package":{"fee_sat":"5000"}});
        eligible(&chain, 6000, 1000).unwrap();
        assert!(eligible(&chain, 5999, 1000).is_err());
        let maximum = json!({"status":{"state":"funding_mempool"},"package":{"fee_sat":u64::MAX.to_string()}});
        assert!(eligible(&maximum, u64::MAX, 1).is_err());
        for state in [
            "unknown_spend",
            "funding_confirmed",
            "funding_orphaned",
            "cancel_confirmed",
            "cancel_mempool",
        ] {
            assert!(eligible(
                &json!({"status":{"state":state},"package":null}),
                6000,
                1000
            )
            .is_err());
        }
        eligible(
            &json!({"status":{"state":"unspent"},"package":null}),
            6000,
            1000,
        )
        .unwrap();
    }
    #[test]
    fn dedicated_authority_cannot_change_isolation_risk_inventory_or_old_cancel_request() {
        let before = json!({"recovery_only":true,"watch_reorg_pending":{"first":true},"inventory":{"reserved":"10"}});
        let mut after = before.clone();
        after["emergency_funding_cancel"] =
            json!({"body":{"state_digest":digest(&before).unwrap()}});
        after["funding_cancel_requested"] = true.into();
        after["funding_cancel_record"] = json!({"old":true});
        after["funding_cancel"] = json!({"txid":"cancel"});
        validate_transition(Some(&before), &after, false, true).unwrap();
        assert!(validate_transition(Some(&before), &after, false, false).is_err());
        for (field, value) in [
            ("recovery_only", json!(false)),
            ("watch_reorg_pending", json!({"first":false})),
            ("inventory", json!({"reserved":"0"})),
        ] {
            let mut bad = after.clone();
            bad[field] = value;
            assert!(validate_transition(Some(&before), &bad, false, true).is_err());
        }
        let mut old = before.clone();
        old["funding_cancel_requested"] = true.into();
        old["funding_cancel_record"] = json!({"old":"immutable"});
        after["emergency_funding_cancel"]["body"]["state_digest"] = digest(&old).unwrap().into();
        assert!(validate_transition(Some(&old), &after, false, true).is_err());
    }
    #[test]
    fn replacement_fees_bind_the_direct_predecessor_and_both_minimums() {
        let script = ScriptBuf::from_bytes([vec![0, 20], vec![1; 20]].concat());
        let tx = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![],
            output: vec![TxOut {
                value: Amount::from_sat(10000),
                script_pubkey: script.clone(),
            }],
        };
        let previous = json!({"txid":"old","fee_sat":"1000","min_fee_increment_sat":"2000","raw_hex":hex::encode(serialize(&tx))});
        let policy = LocalCancelFeePolicy {
            fee_sat: 3000,
            max_fee_sat: 4000,
            min_fee_increment_sat: 1000,
        };
        let (fixed, evidence) = replacement_terms(&previous, policy).unwrap();
        assert_eq!(fixed, script);
        assert_eq!(
            evidence,
            json!({"previous_txid":"old","previous_fee_sat":"1000","previous_min_fee_increment_sat":"2000"})
        );
        for p in [
            LocalCancelFeePolicy {
                fee_sat: 2999,
                ..policy
            },
            LocalCancelFeePolicy {
                max_fee_sat: 2999,
                ..policy
            },
            LocalCancelFeePolicy {
                min_fee_increment_sat: 0,
                ..policy
            },
            LocalCancelFeePolicy {
                min_fee_increment_sat: 3000,
                ..policy
            },
        ] {
            assert!(replacement_terms(&previous, p).is_err());
        }
        let mut bad = previous.clone();
        bad["fee_sat"] = u64::MAX.to_string().into();
        assert!(replacement_terms(&bad, policy).is_err());
    }

    #[test]
    fn replacement_authority_allows_only_one_matched_append_and_keeps_old_state() {
        let before = json!({"recovery_only":true,"funding_cancel":{"txid":"base"},"watch_reorg_pending":{"first":true}});
        let record = json!({"txid":"next","previous_txid":"base"});
        let review = json!({"txid":"next","body":{"state_digest":digest(&before).unwrap(),"replacement":{"previous_txid":"base"}}});
        let mut after = before.clone();
        after["funding_cancel_replacements"] = json!([record.clone()]);
        after["emergency_funding_cancel_replacements"] = json!([review.clone()]);
        validate_replacement_transition(Some(&before), &after, false, true).unwrap();
        assert!(validate_replacement_transition(Some(&before), &after, false, false).is_err());
        assert!(validate_replacement_transition(None, &after, false, true).is_err());
        for (field, value) in [
            ("recovery_only", json!(false)),
            ("watch_reorg_pending", json!({"first":false})),
            ("funding_cancel", json!({"txid":"other"})),
            (
                "funding_cancel_replacements",
                json!([record.clone(), record.clone()]),
            ),
            (
                "emergency_funding_cancel_replacements",
                json!([review.clone(), review.clone()]),
            ),
        ] {
            let mut bad = after.clone();
            bad[field] = value;
            assert!(validate_replacement_transition(Some(&before), &bad, false, true).is_err());
        }
        let mut bad = after.clone();
        bad["emergency_funding_cancel_replacements"][0]["body"]["replacement"]["previous_txid"] =
            "other".into();
        assert!(validate_replacement_transition(Some(&before), &bad, false, true).is_err());
    }
}
