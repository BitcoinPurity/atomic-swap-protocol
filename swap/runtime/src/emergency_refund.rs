use crate::{
    electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission},
    CommitAuthority, Error, Journal, RegtestHtlcStatus, RegtestRecoverySource, StageFundingError,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    Amount, OutPoint, Transaction, TxOut, Txid, Witness,
};
use purity_chain_backends::{BroadcastOutcome, TipObservation};
use purity_swap::{ApprovedAssetLimits, SignRequest, SignedAgreement, SpendIntent};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Serialize)]
pub struct EmergencyRefundReview {
    body: Value,
    context: String,
}
impl EmergencyRefundReview {
    pub fn body(&self) -> &Value {
        &self.body
    }
    pub fn context(&self) -> &str {
        &self.context
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum EmergencyRefundDispatch {
    NotApproved,
    Observed { status: RegtestHtlcStatus },
    RecordedSubmission { outcome: BroadcastOutcome },
    Broadcast { outcome: BroadcastOutcome },
}

struct Context {
    agreement: SignedAgreement,
    state: Value,
    revision: u64,
    point: OutPoint,
    first: bool,
}

pub(crate) fn now() -> Result<u64, Error> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_secs())
        .map_err(|_| Error::Conflict)
}
pub(crate) fn digest(state: &Value) -> Result<String, Error> {
    let bytes =
        zeroize::Zeroizing::new(purity_wire::canonical(state).map_err(|_| Error::Conflict)?);
    Ok(hex::encode(purity_wire::tagged(
        "Purity/LocalRecoveryState/v1",
        &bytes,
    )))
}
fn review_digest(body: &Value) -> Result<String, Error> {
    let tag = match body["kind"].as_str() {
        Some("regtest-emergency-refund-v1") => "Purity/LocalEmergencyRefund/v1",
        Some("regtest-emergency-refund-replacement-v1") => {
            "Purity/LocalEmergencyRefundReplacement/v1"
        }
        _ => return Err(Error::Conflict),
    };
    purity_wire::digest(tag, body).map_err(|_| Error::Conflict)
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
        || state["funding_released"] != true
    {
        return Err(StageFundingError::State);
    }
    let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(StageFundingError::State),
    };
    if !first && state.get("observed_secret").is_some() {
        return Err(StageFundingError::Binding(purity_swap::Error::Risk));
    }
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let point = crate::owned_frozen_regtest_htlc_outpoint(journal, &agreement)?;
    Ok(Context {
        agreement,
        state,
        revision,
        point,
        first,
    })
}
fn observe(
    context: &Context,
    backend: RegtestRecoverySource<'_>,
) -> Result<(Value, TipObservation), StageFundingError> {
    observe_contract(&context.agreement, context.first, context.point, backend)
}

pub(crate) fn observe_contract(
    agreement: &SignedAgreement,
    first: bool,
    point: OutPoint,
    backend: RegtestRecoverySource<'_>,
) -> Result<(Value, TipObservation), StageFundingError> {
    let terms = agreement.validated();
    let leg = if first { terms.first() } else { terms.second() };
    let script = leg.htlc.script_pubkey();
    let before = backend.mempool(&script, &leg.chain_profile)?;
    let observed = crate::observe_regtest_htlc_resolution(agreement, first, point, backend)?;
    let after = backend.mempool(&script, &leg.chain_profile)?;
    if before.marker != after.marker
        || !crate::watch::same_tip(&before.tip, &observed.tip)
        || !crate::watch::same_tip(&after.tip, &observed.tip)
        || !observed.tip.is_fresh(now()?, 30)
    {
        return Err(StageFundingError::State);
    }
    let mut chain = before.marker;
    let tip = observed.tip;
    chain["tip"] = json!({"chain_profile":tip.profile,"hash":tip.tip_hash,
        "height":tip.height.to_string(),"mtp":tip.mtp.to_string(),"chainwork":tip.chainwork});
    chain["funding_block"] = json!(observed.funding_block);
    chain["funding_confirmations"] = observed.funding_confirmations.to_string().into();
    chain["status"] = json!(observed.status);
    chain["refund_mature"] = leg.htlc.refund_available(tip.mtp).into();
    Ok((chain, tip))
}

fn replacement_evidence(
    context: &Context,
    backend: RegtestRecoverySource<'_>,
    chain: &Value,
    previous: &Value,
    fee: u64,
    increment: u64,
) -> Result<Value, StageFundingError> {
    let previous_fee = purity_wire::uint(&previous["fee_sat"]).map_err(|_| Error::Conflict)?;
    if increment == 0
        || previous_fee.checked_add(increment).is_none_or(|n| fee < n)
        || chain["refund_mature"] != true
        || chain["status"] != json!({"state":"unspent"})
    {
        return Err(StageFundingError::LocalPolicy);
    }
    if observe(context, backend)?.0 != *chain {
        return Err(StageFundingError::State);
    }
    Ok(
        json!({"previous_txid":previous["txid"],"previous_fee_sat":previous_fee.to_string(),
        "min_fee_increment_sat":increment.to_string(),"package_fee_sat":"0","package_count":"0","rbf":"not_checked"}),
    )
}

/// Reports an unknown refund upload other than one of `resend`.
fn unresolved_refund_submission(state: &Value, resend: Option<&Value>) -> bool {
    let other = |attempt: &Value| {
        attempt["state"] == "unknown" && resend.is_none_or(|txid| attempt["txid"] != *txid)
    };
    other(&state[ElectrumAction::Refund.marker()])
        || [
            ElectrumAction::RefundReplacement,
            ElectrumAction::EmergencyRefund,
        ]
        .iter()
        .any(|action| {
            state[action.marker()]
                .as_array()
                .is_some_and(|attempts| attempts.iter().any(other))
        })
}

/// Replacement preparation has its own local fee authority and never broadcasts.
pub fn prepare_regtest_emergency_refund_with_replacement<'a>(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    fee_sat: u64,
    policy: crate::LocalRefundReplacementPolicy,
) -> Result<EmergencyRefundReview, StageFundingError> {
    prepare_refund(
        journal,
        trade,
        assets,
        backend.into(),
        fee_sat,
        policy.max_fee_sat,
        Some(policy),
    )
}

/// Reviews only the owner's mature refund on its chain. It does not reactivate
/// the imported trade or infer anything about the unavailable counterparty chain.
pub fn prepare_regtest_emergency_refund<'a>(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    fee_sat: u64,
    max_fee_sat: u64,
) -> Result<EmergencyRefundReview, StageFundingError> {
    prepare_refund(
        journal,
        trade,
        assets,
        backend.into(),
        fee_sat,
        max_fee_sat,
        None,
    )
}

fn prepare_refund(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    fee_sat: u64,
    max_fee_sat: u64,
    replacement: Option<crate::LocalRefundReplacementPolicy>,
) -> Result<EmergencyRefundReview, StageFundingError> {
    let context = load(journal, trade, assets)?;
    validate_state(trade, &context.state)?;
    if unresolved_refund_submission(&context.state, None) {
        return Err(StageFundingError::LocalPolicy);
    }
    if replacement.is_none()
        && context.state["emergency_refunds"]
            .as_array()
            .is_some_and(|a| {
                a.iter()
                    .any(|r| r["body"]["kind"] == "regtest-emergency-refund-replacement-v1")
            })
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let terms = context.agreement.validated();
    let leg = if context.first {
        terms.first()
    } else {
        terms.second()
    };
    if fee_sat == 0
        || fee_sat > max_fee_sat
        || max_fee_sat > leg.fee_cap
        || leg
            .amount
            .checked_sub(fee_sat)
            .is_none_or(|n| n < leg.min_net_amount.max(546))
    {
        return Err(StageFundingError::LocalPolicy);
    }
    for field in ["refund_attempts", "emergency_refunds"] {
        if let Some(last) = context.state[field].as_array().and_then(|a| a.last()) {
            let fee = if field == "refund_attempts" {
                &last["fee_sat"]
            } else {
                &last["body"]["fee_sat"]
            };
            if fee_sat <= purity_wire::uint(fee).map_err(|_| Error::Conflict)? {
                return Err(StageFundingError::LocalPolicy);
            }
        }
    }
    let (chain, _) = observe(&context, backend)?;
    let evidence = if let Some(policy) = replacement {
        let merged = merged_refund_state(&context.state)?;
        let previous = merged["refund_attempts"]
            .as_array()
            .and_then(|a| a.last())
            .ok_or(StageFundingError::State)?;
        Some(replacement_evidence(
            &context,
            backend,
            &chain,
            previous,
            fee_sat,
            policy.min_fee_increment_sat,
        )?)
    } else {
        if chain["status"]["state"] != "unspent" || chain["refund_mature"] != true {
            return Err(StageFundingError::State);
        }
        None
    };
    let unsigned = leg.htlc.spend(
        context.point,
        leg.amount,
        leg.refund_script.clone(),
        fee_sat,
        true,
    )?;
    let mut body = json!({"kind":"regtest-emergency-refund-v1","trade_id":trade,
        "agreement_id":terms.agreement_id(),"leg":if context.first {"first"} else {"second"},
        "outpoint":context.point.to_string(),"journal_revision":context.revision.to_string(),
        "writer_epoch":journal.writer_epoch.to_string(),"restored_revision":context.state["restored_revision"].as_u64().ok_or(Error::Conflict)?.to_string(),
        "state_digest":digest(&context.state)?,"chain":chain,"fee_sat":fee_sat.to_string(),
        "max_fee_sat":max_fee_sat.to_string(),"unsigned_tx":hex::encode(serialize(&unsigned)),
        "reviewed_at_utc":now()?.to_string(),"other_chain_checked":false,"new_trades_allowed":false});
    if let Some(evidence) = evidence {
        body["kind"] = "regtest-emergency-refund-replacement-v1".into();
        body["replacement"] = evidence;
    }
    if journal.load(trade)? != Some((context.revision, context.state)) {
        return Err(StageFundingError::State);
    }
    journal.current_writer()?;
    Ok(EmergencyRefundReview {
        context: review_digest(&body)?,
        body,
    })
}

pub fn stage_regtest_emergency_refund_with_replacement<'a, A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    review: &EmergencyRefundReview,
    approve: A,
    signer: S,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyRefundReview) -> bool,
    S: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    stage_refund(
        journal,
        trade,
        assets,
        backend.into(),
        review,
        approve,
        signer,
        true,
    )
}

/// Saves a validated refund before any publication. The signer receives only
/// the contractual refund template, never the swap secret or journal plaintext.
pub fn stage_regtest_emergency_refund<'a, A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    review: &EmergencyRefundReview,
    approve: A,
    signer: S,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyRefundReview) -> bool,
    S: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    stage_refund(
        journal,
        trade,
        assets,
        backend.into(),
        review,
        approve,
        signer,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
fn stage_refund<A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    review: &EmergencyRefundReview,
    approve: A,
    signer: S,
    replacement: bool,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyRefundReview) -> bool,
    S: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    let kind = if replacement {
        "regtest-emergency-refund-replacement-v1"
    } else {
        "regtest-emergency-refund-v1"
    };
    if review.body["kind"] != kind {
        return Err(StageFundingError::State);
    }
    let fee = purity_wire::uint(&review.body["fee_sat"]).map_err(|_| Error::Conflict)?;
    let cap = purity_wire::uint(&review.body["max_fee_sat"]).map_err(|_| Error::Conflict)?;
    let check = |journal: &Journal| -> Result<(), StageFundingError> {
        let at = purity_wire::uint(&review.body["reviewed_at_utc"]).map_err(|_| Error::Conflict)?;
        if now()?.checked_sub(at).is_none_or(|age| age > 30)
            || review_digest(&review.body)? != review.context
        {
            return Err(StageFundingError::State);
        }
        let policy = if replacement {
            Some(crate::LocalRefundReplacementPolicy {
                max_fee_sat: cap,
                min_fee_increment_sat: purity_wire::uint(
                    &review.body["replacement"]["min_fee_increment_sat"],
                )
                .map_err(|_| Error::Conflict)?,
            })
        } else {
            None
        };
        let mut current = prepare_refund(journal, trade, assets, backend, fee, cap, policy)?.body;
        current["reviewed_at_utc"] = review.body["reviewed_at_utc"].clone();
        if current != review.body || now()?.checked_sub(at).is_none_or(|age| age > 30) {
            return Err(StageFundingError::State);
        }
        Ok(())
    };
    check(journal)?;
    if !approve(review) {
        return Ok(None);
    }
    check(journal)?;
    let mut context = load(journal, trade, assets)?;
    let terms = context.agreement.validated();
    let leg = if context.first {
        terms.first()
    } else {
        terms.second()
    };
    let unsigned = leg.htlc.spend(
        context.point,
        leg.amount,
        leg.refund_script.clone(),
        fee,
        true,
    )?;
    let signature = purity_swap::sign_htlc_spend_with(
        &SpendIntent {
            contract: &leg.htlc,
            prevout: context.point,
            amount: leg.amount,
            destination: leg.refund_script.clone(),
            fee_cap: cap,
            min_net_amount: leg.min_net_amount,
            refund: true,
        },
        &SignRequest {
            unsigned_tx: unsigned.clone(),
        },
        signer,
    )?;
    check(journal)?;
    let mut signed = unsigned;
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        Vec::new(),
        leg.htlc.script().into_bytes(),
    ]);
    leg.htlc.verify_signed_spend(
        &signed,
        context.point,
        &TxOut {
            value: Amount::from_sat(leg.amount),
            script_pubkey: leg.htlc.script_pubkey(),
        },
        true,
    )?;
    let txid = signed.compute_txid();
    context.state.as_object_mut().ok_or(Error::Conflict)?.entry("emergency_refunds")
        .or_insert_with(||json!([])).as_array_mut().ok_or(Error::Conflict)?
        .push(json!({"body":review.body,"context":review.context,"raw_hex":hex::encode(serialize(&signed)),"txid":txid.to_string()}));
    journal.commit_inner(
        trade,
        context.revision,
        &context.state,
        &[],
        CommitAuthority::EmergencyRefund,
    )?;
    Ok(Some(txid))
}

pub fn dispatch_regtest_emergency_refund_with_replacement<'a, A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    policy: crate::LocalRefundReplacementPolicy,
    approve: A,
) -> Result<EmergencyRefundDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    dispatch_refund(
        journal,
        trade,
        assets,
        backend.into(),
        policy.max_fee_sat,
        Some(policy),
        approve,
    )
}

/// Each attempt needs fresh, explicit approval. Restart only reuses the durable
/// candidate; the writer fence covers the final chain check and network effect.
pub fn dispatch_regtest_emergency_refund<'a, A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    max_fee_sat: u64,
    approve: A,
) -> Result<EmergencyRefundDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    dispatch_refund(
        journal,
        trade,
        assets,
        backend.into(),
        max_fee_sat,
        None,
        approve,
    )
}

fn dispatch_refund<A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: RegtestRecoverySource<'_>,
    max_fee_sat: u64,
    replacement: Option<crate::LocalRefundReplacementPolicy>,
    approve: A,
) -> Result<EmergencyRefundDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    let RegtestRecoverySource::Electrum(electrum) = backend;
    let context = load(journal, trade, assets)?;
    validate_state(trade, &context.state)?;
    let record = context.state["emergency_refunds"]
        .as_array()
        .and_then(|a| a.last())
        .ok_or(StageFundingError::State)?;
    let fee = purity_wire::uint(&record["body"]["fee_sat"]).map_err(|_| Error::Conflict)?;
    if fee > max_fee_sat {
        return Err(StageFundingError::LocalPolicy);
    }
    let is_replacement = record["body"]["kind"] == "regtest-emergency-refund-replacement-v1";
    let min_increment = if let Some(policy) = replacement {
        if !is_replacement || policy.min_fee_increment_sat == 0 {
            return Err(StageFundingError::LocalPolicy);
        }
        let signed_min = purity_wire::uint(&record["body"]["replacement"]["min_fee_increment_sat"])
            .map_err(|_| Error::Conflict)?;
        let previous_fee = purity_wire::uint(&record["body"]["replacement"]["previous_fee_sat"])
            .map_err(|_| Error::Conflict)?;
        let min = signed_min.max(policy.min_fee_increment_sat);
        if previous_fee.checked_add(min).is_none_or(|n| fee < n) {
            return Err(StageFundingError::LocalPolicy);
        }
        Some(min)
    } else {
        None
    };
    let (chain, tip) = observe(&context, backend)?;
    let merged = merged_refund_state(&context.state)?;
    if is_replacement
        && replacement.is_some()
        && merged["refund_attempts"]
            .as_array()
            .and_then(|a| a.last())
            .is_none_or(|last| last["txid"] != record["txid"])
    {
        return Err(StageFundingError::LocalPolicy);
    }
    if chain["status"]["state"] != "unspent" {
        let observation = crate::observe_regtest_htlc_resolution(
            &context.agreement,
            context.first,
            context.point,
            backend,
        )?;
        return Ok(EmergencyRefundDispatch::Observed {
            status: observation.status,
        });
    }
    if chain["refund_mature"] != true {
        return Err(StageFundingError::State);
    }
    if is_replacement && replacement.is_none() {
        return Err(StageFundingError::LocalPolicy);
    }
    let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let txid = signed.compute_txid();
    let action = ElectrumAction::EmergencyRefund;
    let outcome = |receipt| match receipt {
        ElectrumReceipt::Accepted => BroadcastOutcome::Accepted { txid },
        ElectrumReceipt::Unknown => BroadcastOutcome::Unknown { txid },
    };
    if let Some(receipt) = action.blocking_receipt(&context.state, true)? {
        return Ok(EmergencyRefundDispatch::RecordedSubmission {
            outcome: outcome(receipt),
        });
    }
    if unresolved_refund_submission(&context.state, Some(&json!(txid))) {
        return Err(StageFundingError::LocalPolicy);
    }
    let at = now()?;
    let recheck = || -> Result<(), StageFundingError> {
        let (current, current_tip) = observe(&context, backend)?;
        if current != chain
            || !crate::watch::same_tip(&tip, &current_tip)
            || now()?.checked_sub(at).is_none_or(|age| age > 30)
        {
            return Err(StageFundingError::State);
        }
        Ok(())
    };
    let mut public = json!({"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),"candidate_context":record["context"],
        "fee_sat":fee.to_string(),"chain":chain,"new_trades_allowed":false,"other_chain_checked":false});
    if is_replacement {
        public["replacement"] = json!({"min_fee_increment_sat":min_increment.ok_or(StageFundingError::LocalPolicy)?.to_string(),
            "previous_txid":record["body"]["replacement"]["previous_txid"],"current_conflict":null});
    }
    if !approve(&public) {
        return Ok(EmergencyRefundDispatch::NotApproved);
    }
    recheck()?;
    let receipt = electrum_submission::submit(
        journal,
        ElectrumSubmission {
            action,
            trade,
            revision: context.revision,
            state: &context.state,
            backend: electrum,
            signed: &signed,
            tip: &tip,
            opposite_tip: None,
            now_utc: at,
        },
        recheck,
    )?;
    Ok(EmergencyRefundDispatch::Broadcast {
        outcome: outcome(receipt),
    })
}

pub(crate) fn merged_refund_state(state: &Value) -> Result<Value, Error> {
    let mut merged = state.clone();
    let Some(records) = state.get("emergency_refunds") else {
        return Ok(merged);
    };
    let records = records
        .as_array()
        .filter(|r| !r.is_empty())
        .ok_or(Error::Conflict)?;
    let mut refunds = match state.get("refund_attempts") {
        Some(value) => value
            .as_array()
            .filter(|r| !r.is_empty())
            .ok_or(Error::Conflict)?
            .clone(),
        None => Vec::new(),
    };
    for record in records {
        let index = refunds.iter().position(|old| old["txid"] == record["txid"]);
        let predecessor = match index {
            Some(0) => None,
            Some(i) => refunds.get(i - 1),
            None => refunds.last(),
        };
        let fee = purity_wire::uint(&record["body"]["fee_sat"]).map_err(|_| Error::Conflict)?;
        if fee == 0
            || predecessor.is_some_and(|old| {
                purity_wire::uint(&old["fee_sat"])
                    .ok()
                    .is_none_or(|n| fee <= n)
            })
        {
            return Err(Error::Conflict);
        }
        let projected = json!({"agreement_id":record["body"]["agreement_id"],"leg":record["body"]["leg"],
            "outpoint":record["body"]["outpoint"],"txid":record["txid"],"raw_hex":record["raw_hex"],
            "fee_sat":record["body"]["fee_sat"],"previous_txid":predecessor.map(|p|p["txid"].clone())});
        if let Some(i) = index {
            if refunds[i] != projected {
                return Err(Error::Conflict);
            }
        } else {
            refunds.push(projected);
        }
    }
    merged["refund_attempts"] = json!(refunds);
    Ok(merged)
}

pub(crate) fn validate_state(trade: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get("emergency_refunds") else {
        return Ok(());
    };
    let records = records
        .as_array()
        .filter(|r| !r.is_empty() && r.len() <= 128)
        .ok_or(Error::Conflict)?;
    let events = crate::validate_transcript_against_state(trade, state)?.ok_or(Error::Conflict)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let ctx = &terms["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: ctx["base_asset_profile"].as_str().ok_or(Error::Conflict)?,
        quote_asset_profile: ctx["quote_asset_profile"].as_str().ok_or(Error::Conflict)?,
        base_chain_profile: ctx["base_chain_profile"].as_str().ok_or(Error::Conflict)?,
        quote_chain_profile: ctx["quote_chain_profile"].as_str().ok_or(Error::Conflict)?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement =
        purity_swap::validate_signed_agreement(&events[0], &events[1], &events[2], &assets)
            .map_err(|_| Error::Conflict)?;
    let first = match state["ready_event"]["payload"]["sender_role"].as_str() {
        Some("Initiator") => true,
        Some("Participant") => false,
        _ => return Err(Error::Conflict),
    };
    let leg = if first {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    let frozen: Transaction = deserialize(
        &hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(Error::Conflict)?,
        )
        .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let merged = merged_refund_state(state)?;
    let history = merged["refund_attempts"]
        .as_array()
        .ok_or(Error::Conflict)?;
    let mut last_fee = 0;
    let mut replacement_seen = false;
    for record in records {
        let body = &record["body"];
        let mut fields = vec![
            "kind",
            "trade_id",
            "agreement_id",
            "leg",
            "outpoint",
            "journal_revision",
            "writer_epoch",
            "restored_revision",
            "state_digest",
            "chain",
            "fee_sat",
            "max_fee_sat",
            "unsigned_tx",
            "reviewed_at_utc",
            "other_chain_checked",
            "new_trades_allowed",
        ];
        let replacement = body["kind"] == "regtest-emergency-refund-replacement-v1";
        if !replacement && replacement_seen {
            return Err(Error::Conflict);
        }
        replacement_seen |= replacement;
        if replacement {
            fields.push("replacement");
        }
        let hash = |value: &Value| {
            value.as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
        };
        if body.as_object().is_none_or(|o| {
            o.len() != fields.len() || o.keys().any(|k| !fields.contains(&k.as_str()))
        }) || !hash(&body["state_digest"])
            || !hash(&body["chain"]["funding_block"])
            || !hash(&body["chain"]["tip"]["hash"])
            || !hash(&body["chain"]["tip"]["chainwork"])
            || body["chain"].as_object().map(|o| o.len()) != Some(6)
            || body["chain"]["tip"].as_object().map(|o| o.len()) != Some(5)
            || (!replacement && body["chain"]["status"] != json!({"state":"unspent"}))
            || purity_wire::uint(&body["chain"]["funding_confirmations"])
                .map_err(|_| Error::Conflict)?
                == 0
        {
            return Err(Error::Conflict);
        }
        purity_wire::uint(&body["chain"]["tip"]["height"]).map_err(|_| Error::Conflict)?;
        let chain = &body["chain"];
        match (
            chain.get("mempool_sequence"),
            chain.get("electrum_script_mempool"),
        ) {
            (Some(sequence), None) => {
                purity_wire::uint(sequence).map_err(|_| Error::Conflict)?;
            }
            (None, Some(digest))
                if hash(digest) && chain["status"] == json!({"state":"unspent"}) => {}
            _ => return Err(Error::Conflict),
        }
        let raw = record["raw_hex"]
            .as_str()
            .filter(|s| s.len() <= 2000)
            .ok_or(Error::Conflict)?;
        let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
            .map_err(|_| Error::Conflict)?;
        let point = signed.input.first().ok_or(Error::Conflict)?.previous_output;
        let output = frozen
            .output
            .get(point.vout as usize)
            .ok_or(Error::Conflict)?;
        let fee = purity_wire::uint(&body["fee_sat"]).map_err(|_| Error::Conflict)?;
        let cap = purity_wire::uint(&body["max_fee_sat"]).map_err(|_| Error::Conflict)?;
        let mut unsigned = signed.clone();
        unsigned.input[0].witness = Witness::new();
        if record.as_object().map(|o| o.len()) != Some(4)
            || body.as_object().map(|o| o.len()) != Some(if replacement { 17 } else { 16 })
            || (!replacement && body["kind"] != "regtest-emergency-refund-v1")
            || body["trade_id"] != trade
            || body["agreement_id"] != agreement.validated().agreement_id()
            || body["leg"] != if first { "first" } else { "second" }
            || body["outpoint"] != point.to_string()
            || body["other_chain_checked"] != false
            || body["new_trades_allowed"] != false
            || review_digest(body)? != record["context"]
            || raw != hex::encode(serialize(&signed))
            || record["txid"] != signed.compute_txid().to_string()
            || point.txid != frozen.compute_txid()
            || state["funding_released"] != true
            || output.script_pubkey != leg.htlc.script_pubkey()
            || output.value.to_sat() != leg.amount
            || fee <= last_fee
            || fee > cap
            || cap > leg.fee_cap
            || leg
                .amount
                .checked_sub(fee)
                .is_none_or(|n| n < leg.min_net_amount.max(546))
            || body["unsigned_tx"] != hex::encode(serialize(&unsigned))
            || unsigned
                != leg
                    .htlc
                    .spend(point, leg.amount, leg.refund_script.clone(), fee, true)
                    .map_err(|_| Error::Conflict)?
            || (!replacement && body["chain"]["status"]["state"] != "unspent")
            || body["chain"]["refund_mature"] != true
            || body["chain"]["tip"]["chain_profile"] != leg.chain_profile
            || !leg.htlc.refund_available(
                purity_wire::uint(&body["chain"]["tip"]["mtp"]).map_err(|_| Error::Conflict)?,
            )
        {
            return Err(Error::Conflict);
        }
        if replacement {
            let r = &body["replacement"];
            let fields = [
                "previous_txid",
                "previous_fee_sat",
                "min_fee_increment_sat",
                "package_fee_sat",
                "package_count",
                "rbf",
            ];
            let index = history
                .iter()
                .position(|p| p["txid"] == record["txid"])
                .ok_or(Error::Conflict)?;
            let previous = index
                .checked_sub(1)
                .and_then(|i| history.get(i))
                .ok_or(Error::Conflict)?;
            let prev_fee =
                purity_wire::uint(&r["previous_fee_sat"]).map_err(|_| Error::Conflict)?;
            let increment =
                purity_wire::uint(&r["min_fee_increment_sat"]).map_err(|_| Error::Conflict)?;
            let package_fee =
                purity_wire::uint(&r["package_fee_sat"]).map_err(|_| Error::Conflict)?;
            let unspent = body["chain"]["status"] == json!({"state":"unspent"});
            let count = purity_wire::uint(&r["package_count"]).map_err(|_| Error::Conflict)?;
            let evidence_valid = if unspent {
                r["rbf"] == "not_checked" && package_fee == 0 && count == 0
            } else {
                r["rbf"] == "always"
                    && package_fee >= prev_fee
                    && count > 0
                    && package_fee.checked_add(increment).is_some_and(|n| fee >= n)
                    && body["chain"]["status"]
                        == json!({"state":"mempool_spend","txid":previous["txid"],"refund":true})
            };
            if r.as_object().is_none_or(|o| {
                o.len() != fields.len() || o.keys().any(|k| !fields.contains(&k.as_str()))
            }) || !evidence_valid
                || r["previous_txid"] != previous["txid"]
                || prev_fee
                    != purity_wire::uint(&previous["fee_sat"]).map_err(|_| Error::Conflict)?
                || increment == 0
                || prev_fee.checked_add(increment).is_none_or(|n| fee < n)
            {
                return Err(Error::Conflict);
            }
        }
        for field in [
            "journal_revision",
            "writer_epoch",
            "restored_revision",
            "reviewed_at_utc",
        ] {
            if purity_wire::uint(&body[field]).map_err(|_| Error::Conflict)? == 0 {
                return Err(Error::Conflict);
            }
        }
        leg.htlc
            .verify_signed_spend(&signed, point, output, true)
            .map_err(|_| Error::Conflict)?;
        last_fee = fee;
    }
    if state["recovery_only"] != true && merged_refund_state(state)? != *state {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let Some(previous) = previous else {
        return if !restoring && state.get("emergency_refunds").is_some() {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    };
    if !authorized {
        return if previous.get("emergency_refunds") == state.get("emergency_refunds") {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let old = previous["emergency_refunds"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let new = state["emergency_refunds"]
        .as_array()
        .ok_or(Error::Conflict)?;
    let mut expected = previous.clone();
    expected["emergency_refunds"] = state["emergency_refunds"].clone();
    if previous["recovery_only"] != true
        || expected != *state
        || new.len() != old.len() + 1
        || !new.starts_with(old)
        || new.last().ok_or(Error::Conflict)?["body"]["state_digest"] != digest(previous)?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use bitcoin::{absolute, transaction, PublicKey};
    use std::str::FromStr;

    pub(crate) fn fixture(fee: u64) -> (String, Value) {
        let vectors: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let terms = &vectors[2]["event"]["payload"]["settlement"];
        let trade = terms["trade_id"].as_str().unwrap().to_owned();
        let leg = &terms["first"];
        let contract = purity_swap::Htlc::new(
            hex::decode(terms["secret_hash"].as_str().unwrap())
                .unwrap()
                .try_into()
                .unwrap(),
            PublicKey::from_str(leg["redeem_pubkey"].as_str().unwrap()).unwrap(),
            PublicKey::from_str(leg["refund_pubkey"].as_str().unwrap()).unwrap(),
            purity_wire::uint(&leg["refund_locktime"]).unwrap() as u32,
        )
        .unwrap();
        let amount = purity_wire::uint(&leg["amount"]).unwrap();
        let frozen = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![],
            output: vec![TxOut {
                value: Amount::from_sat(amount),
                script_pubkey: contract.script_pubkey(),
            }],
        };
        let point = OutPoint::new(frozen.compute_txid(), 0);
        let destination = bitcoin::ScriptBuf::from_bytes(
            hex::decode(leg["refund_script"].as_str().unwrap()).unwrap(),
        );
        let unsigned = contract
            .spend(point, amount, destination.clone(), fee, true)
            .unwrap();
        let cap = purity_wire::uint(&leg["fee_cap"]).unwrap();
        let mut key = [0; 32];
        key[31] = 12;
        let sig = purity_swap::sign_htlc_spend(
            &SpendIntent {
                contract: &contract,
                prevout: point,
                amount,
                destination,
                fee_cap: cap,
                min_net_amount: 546,
                refund: true,
            },
            &SignRequest {
                unsigned_tx: unsigned.clone(),
            },
            &key,
        )
        .unwrap();
        let mut signed = unsigned.clone();
        signed.input[0].witness =
            Witness::from_slice(&[sig.to_vec(), Vec::new(), contract.script().into_bytes()]);
        let mut state = json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001","future_tolerance_seconds":"0",
            "order":vectors[0]["event"],"take":vectors[1]["event"],"accept":vectors[2]["event"]},
            "ready_event":vectors[6]["event"],"funding_released":true,"frozen_funding":{"raw_hex":hex::encode(serialize(&frozen)),"txid":frozen.compute_txid().to_string()},
            "recovery_only":true,"restored_revision":2,"secret_exposure_possible":true,
            "watch_reorg_pending":{"first":true,"second":true}});
        let body = json!({"kind":"regtest-emergency-refund-v1","trade_id":trade,
            "agreement_id":vectors[2]["event"]["payload"]["agreement_id"],"leg":"first","outpoint":point.to_string(),
            "journal_revision":"3","writer_epoch":"1","restored_revision":"2","state_digest":digest(&state).unwrap(),
            "chain":{"tip":{"chain_profile":leg["chain_profile"],"hash":"11".repeat(32),"height":"120",
                "mtp":(purity_wire::uint(&leg["refund_locktime"]).unwrap()+1).to_string(),"chainwork":"22".repeat(32)},
                "funding_block":"33".repeat(32),"funding_confirmations":"6","status":{"state":"unspent"},"mempool_sequence":"1","refund_mature":true},
            "fee_sat":fee.to_string(),"max_fee_sat":cap.to_string(),"unsigned_tx":hex::encode(serialize(&unsigned)),
            "reviewed_at_utc":"1800000001","other_chain_checked":false,"new_trades_allowed":false});
        state["emergency_refunds"] = json!([{"context":review_digest(&body).unwrap(),"body":body,
            "raw_hex":hex::encode(serialize(&signed)),"txid":signed.compute_txid().to_string()}]);
        (trade, state)
    }

    fn replacement_fixture() -> (String, Value) {
        let (trade, old) = fixture(100);
        let (_, new) = fixture(400);
        let mut state = old.clone();
        let mut record = new["emergency_refunds"][0].clone();
        let previous = &old["emergency_refunds"][0];
        let body = &mut record["body"];
        body["kind"] = json!("regtest-emergency-refund-replacement-v1");
        body["state_digest"] = digest(&old).unwrap().into();
        body["chain"]["status"] =
            json!({"state":"mempool_spend","txid":previous["txid"],"refund":true});
        body["replacement"] = json!({"previous_txid":previous["txid"],"previous_fee_sat":"100",
            "min_fee_increment_sat":"100","package_fee_sat":"200","package_count":"2","rbf":"always"});
        record["context"] = purity_wire::digest("Purity/LocalEmergencyRefundReplacement/v1", body)
            .unwrap()
            .into();
        state["emergency_refunds"]
            .as_array_mut()
            .unwrap()
            .push(record);
        (trade, state)
    }

    #[test]
    fn ordinary_refund_archive_binds_electrum_pending_set_without_rpc_sequence() {
        let (trade, mut state) = fixture(100);
        let record = &mut state["emergency_refunds"][0];
        let body = &mut record["body"];
        body["chain"]
            .as_object_mut()
            .unwrap()
            .remove("mempool_sequence");
        body["chain"]["electrum_script_mempool"] = "44".repeat(32).into();
        record["context"] = review_digest(body).unwrap().into();
        validate_state(&trade, &state).unwrap();
        for marker in [json!(1), json!("not a digest")] {
            let mut altered = state.clone();
            let record = &mut altered["emergency_refunds"][0];
            record["body"]["chain"]["electrum_script_mempool"] = marker;
            record["context"] = review_digest(&record["body"]).unwrap().into();
            assert!(validate_state(&trade, &altered).is_err());
        }
    }

    #[test]
    fn replacement_record_requires_known_predecessor_package_fee_and_separate_domain() {
        let (trade, state) = replacement_fixture();
        validate_state(&trade, &state).unwrap();
        let mut before = state.clone();
        before["emergency_refunds"].as_array_mut().unwrap().pop();
        validate_transition(Some(&before), &state, false, true).unwrap();
        assert!(validate_transition(Some(&before), &state, false, false).is_err());
        for (field, value) in [
            ("previous_txid", json!("00".repeat(32))),
            ("previous_fee_sat", json!("101")),
            ("min_fee_increment_sat", json!("0")),
            ("min_fee_increment_sat", json!("201")),
            ("package_fee_sat", json!("99")),
            ("package_fee_sat", json!("301")),
            ("package_count", json!("0")),
            ("rbf", json!("unknown")),
        ] {
            let mut bad = state.clone();
            bad["emergency_refunds"][1]["body"]["replacement"][field] = value;
            bad["emergency_refunds"][1]["context"] = purity_wire::digest(
                "Purity/LocalEmergencyRefundReplacement/v1",
                &bad["emergency_refunds"][1]["body"],
            )
            .unwrap()
            .into();
            assert!(validate_state(&trade, &bad).is_err(), "{field}");
        }
        let mut bad = state.clone();
        bad["emergency_refunds"][1]["context"] = purity_wire::digest(
            "Purity/LocalEmergencyRefund/v1",
            &bad["emergency_refunds"][1]["body"],
        )
        .unwrap()
        .into();
        assert!(validate_state(&trade, &bad).is_err());
        let merged = merged_refund_state(&state).unwrap();
        assert_eq!(
            merged["refund_attempts"][1]["previous_txid"],
            merged["refund_attempts"][0]["txid"]
        );
        assert_eq!(merged["refund_attempts"][1]["fee_sat"], "400");
    }

    #[test]
    fn unspent_reprice_requires_zero_conflict_evidence_and_a_positive_predecessor_increment() {
        let (trade, mut state) = replacement_fixture();
        let body = &mut state["emergency_refunds"][1]["body"];
        body["chain"]["status"] = json!({"state":"unspent"});
        body["replacement"]["package_fee_sat"] = json!("0");
        body["replacement"]["package_count"] = json!("0");
        body["replacement"]["rbf"] = json!("not_checked");
        state["emergency_refunds"][1]["context"] =
            review_digest(&state["emergency_refunds"][1]["body"])
                .unwrap()
                .into();
        validate_state(&trade, &state).unwrap();
        for (field, value) in [
            ("package_fee_sat", json!("100")),
            ("package_count", json!("1")),
            ("rbf", json!("always")),
            ("min_fee_increment_sat", json!("301")),
        ] {
            let mut bad = state.clone();
            bad["emergency_refunds"][1]["body"]["replacement"][field] = value;
            bad["emergency_refunds"][1]["context"] =
                review_digest(&bad["emergency_refunds"][1]["body"])
                    .unwrap()
                    .into();
            assert!(validate_state(&trade, &bad).is_err(), "{field}");
        }
    }

    #[test]
    fn replacement_history_can_follow_ordinary_refund_but_cannot_omit_its_predecessor() {
        let (trade, mut state) = replacement_fixture();
        let merged = merged_refund_state(&state).unwrap();
        state["refund_attempts"] = json!([merged["refund_attempts"][0]]);
        state["emergency_refunds"].as_array_mut().unwrap().remove(0);
        validate_state(&trade, &state).unwrap();
        let mut missing = state.clone();
        missing.as_object_mut().unwrap().remove("refund_attempts");
        assert!(validate_state(&trade, &missing).is_err());
        let mut active = merged_refund_state(&state).unwrap();
        active["recovery_only"] = false.into();
        validate_state(&trade, &active).unwrap();
        assert_eq!(active["refund_attempts"].as_array().unwrap().len(), 2);
        let mut before = state.clone();
        before.as_object_mut().unwrap().remove("emergency_refunds");
        let mut changed = state.clone();
        changed["watch_reorg_pending"] = json!({});
        assert!(validate_transition(Some(&before), &changed, false, true).is_err());
        let (_, later_initial) = fixture(700);
        let mut bypass = state.clone();
        bypass["emergency_refunds"]
            .as_array_mut()
            .unwrap()
            .push(later_initial["emergency_refunds"][0].clone());
        assert!(validate_state(&trade, &bypass).is_err());
        let mut overflow = state.clone();
        overflow["emergency_refunds"][0]["body"]["replacement"]["package_fee_sat"] =
            u64::MAX.to_string().into();
        overflow["emergency_refunds"][0]["context"] =
            review_digest(&overflow["emergency_refunds"][0]["body"])
                .unwrap()
                .into();
        assert!(validate_state(&trade, &overflow).is_err());
    }

    #[test]
    fn emergency_record_checks_signature_contract_and_strict_review_shape() {
        let (trade, state) = fixture(100);
        validate_state(&trade, &state).unwrap();
        for (field, value) in [
            ("fee_sat", json!("101")),
            ("leg", json!("second")),
            ("other_chain_checked", json!(true)),
            ("new_trades_allowed", json!(true)),
            ("writer_epoch", json!("0")),
        ] {
            let mut bad = state.clone();
            bad["emergency_refunds"][0]["body"][field] = value;
            bad["emergency_refunds"][0]["context"] =
                review_digest(&bad["emergency_refunds"][0]["body"])
                    .unwrap()
                    .into();
            assert!(validate_state(&trade, &bad).is_err(), "{field}");
        }
        let mut bad = state.clone();
        bad["emergency_refunds"][0]["body"]
            .as_object_mut()
            .unwrap()
            .remove("state_digest");
        bad["emergency_refunds"][0]["body"]["unexpected"] = json!("replacement field");
        bad["emergency_refunds"][0]["context"] =
            review_digest(&bad["emergency_refunds"][0]["body"])
                .unwrap()
                .into();
        assert!(validate_state(&trade, &bad).is_err());
        let mut bad = state.clone();
        bad["emergency_refunds"][0]["body"]["chain"]["funding_confirmations"] = json!("0");
        bad["emergency_refunds"][0]["context"] =
            review_digest(&bad["emergency_refunds"][0]["body"])
                .unwrap()
                .into();
        assert!(validate_state(&trade, &bad).is_err());
    }

    #[test]
    fn scoped_commit_only_appends_and_never_clears_risk_or_recovery_isolation() {
        let (_, state) = fixture(100);
        let mut before = state.clone();
        before.as_object_mut().unwrap().remove("emergency_refunds");
        assert!(validate_transition(Some(&before), &state, false, true).is_ok());
        assert!(validate_transition(Some(&before), &state, false, false).is_err());
        for (field, value) in [
            ("recovery_only", json!(false)),
            ("secret_exposure_possible", json!(false)),
            ("watch_reorg_pending", json!({})),
            ("restored_revision", json!(1)),
        ] {
            let mut bad = state.clone();
            bad[field] = value;
            assert!(validate_transition(Some(&before), &bad, false, true).is_err());
        }
        assert!(validate_transition(Some(&state), &before, false, true).is_err());
        assert!(validate_transition(None, &state, true, false).is_ok());
        assert!(validate_transition(None, &state, false, false).is_err());
    }
    #[test]
    fn active_emergency_history_must_already_have_ordinary_refund_projection() {
        let (trade, mut state) = fixture(100);
        state["recovery_only"] = false.into();
        assert!(validate_state(&trade, &state).is_err());
    }
}
