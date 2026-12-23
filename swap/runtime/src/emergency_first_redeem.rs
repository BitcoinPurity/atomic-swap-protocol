use crate::electrum_submission::{self, ElectrumAction, ElectrumReceipt, ElectrumSubmission};
use crate::emergency_refund::{digest, now, observe_contract};
use crate::{
    CommitAuthority, Error, Journal, RegtestHtlcStatus, RegtestRecoverySource, StageFundingError,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    Amount, OutPoint, Transaction, TxOut, Txid, Witness,
};
use purity_chain_backends::BroadcastOutcome;
use purity_swap::{ApprovedAssetLimits, SignRequest, SignedAgreement, SpendIntent};
use serde::Serialize;
use serde_json::{json, Value};
use std::str::FromStr;
use zeroize::Zeroizing;

#[derive(Clone, Debug, Serialize)]
pub struct EmergencyFirstRedeemReview {
    body: Value,
    context: String,
}
impl EmergencyFirstRedeemReview {
    pub fn body(&self) -> &Value {
        &self.body
    }
    pub fn context(&self) -> &str {
        &self.context
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum EmergencyFirstRedeemDispatch {
    NotApproved,
    Observed { status: RegtestHtlcStatus },
    RecordedSubmission { outcome: BroadcastOutcome },
    Broadcast { outcome: BroadcastOutcome },
}

struct Context {
    agreement: SignedAgreement,
    revision: u64,
    state: Value,
    point: OutPoint,
    second: OutPoint,
    secret: Zeroizing<[u8; 32]>,
    source: Txid,
}

fn review_digest(body: &Value) -> Result<String, Error> {
    purity_wire::digest("Purity/LocalEmergencyFirstRedeem/v1", body).map_err(|_| Error::Conflict)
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
        || state["ready_event"]["payload"]["sender_role"] != "Participant"
    {
        return Err(StageFundingError::State);
    }
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let second = crate::owned_frozen_regtest_htlc_outpoint(journal, &agreement)?;
    let recovered = crate::load_regtest_observed_secret(journal, &agreement, second)?;
    let point = crate::funding::load_peer_first_funding_outpoint(journal, &agreement)?;
    if recovered.revision != revision {
        return Err(StageFundingError::State);
    }
    Ok(Context {
        agreement,
        revision,
        state,
        point,
        second,
        secret: Zeroizing::new(recovered.secret),
        source: recovered.source_txid,
    })
}

pub fn prepare_regtest_emergency_first_redeem<'a>(
    journal: &Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    fee_sat: u64,
    max_fee_sat: u64,
) -> Result<EmergencyFirstRedeemReview, StageFundingError> {
    let ctx = load(journal, trade, assets)?;
    let terms = ctx.agreement.validated();
    let leg = terms.first();
    if ctx.state.get("queued_first_redeem").is_some()
        || ctx.state.get("emergency_first_redeem").is_some()
    {
        return Err(StageFundingError::State);
    }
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
    let (chain, _) = observe_contract(&ctx.agreement, true, ctx.point, backend.into())?;
    if chain["status"]["state"] != "unspent" {
        return Err(StageFundingError::State);
    }
    let unsigned = leg.htlc.spend(
        ctx.point,
        leg.amount,
        leg.payout_script.clone(),
        fee_sat,
        false,
    )?;
    let body = json!({"kind":"regtest-emergency-first-redeem-v1","trade_id":trade,"agreement_id":terms.agreement_id(),
        "first_outpoint":ctx.point.to_string(),"second_outpoint":ctx.second.to_string(),"source_txid":ctx.source.to_string(),
        "secret_hash":terms.terms()["secret_hash"],"journal_revision":ctx.revision.to_string(),"writer_epoch":journal.writer_epoch.to_string(),
        "restored_revision":ctx.state["restored_revision"].as_u64().ok_or(Error::Conflict)?.to_string(),
        "state_digest":digest(&ctx.state)?,"chain":chain,"fee_sat":fee_sat.to_string(),"max_fee_sat":max_fee_sat.to_string(),
        "unsigned_tx":hex::encode(serialize(&unsigned)),"reviewed_at_utc":now()?.to_string(),"other_chain_checked":false,"new_trades_allowed":false});
    if journal.load(trade)? != Some((ctx.revision, ctx.state)) {
        return Err(StageFundingError::State);
    }
    journal.current_writer()?;
    Ok(EmergencyFirstRedeemReview {
        context: review_digest(&body)?,
        body,
    })
}

pub fn stage_regtest_emergency_first_redeem<'a, A, S>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    review: &EmergencyFirstRedeemReview,
    approve: A,
    signer: S,
) -> Result<Option<Txid>, StageFundingError>
where
    A: FnOnce(&EmergencyFirstRedeemReview) -> bool,
    S: FnOnce(
        &SpendIntent<'_>,
        &SignRequest,
    ) -> Result<bitcoin::ecdsa::Signature, purity_swap::Error>,
{
    let backend = backend.into();
    let fee = purity_wire::uint(&review.body["fee_sat"]).map_err(|_| Error::Conflict)?;
    let cap = purity_wire::uint(&review.body["max_fee_sat"]).map_err(|_| Error::Conflict)?;
    let check = |journal: &Journal| -> Result<(), StageFundingError> {
        let at = purity_wire::uint(&review.body["reviewed_at_utc"]).map_err(|_| Error::Conflict)?;
        if now()?.checked_sub(at).is_none_or(|age| age > 30)
            || review_digest(&review.body)? != review.context
        {
            return Err(StageFundingError::State);
        }
        let mut current =
            prepare_regtest_emergency_first_redeem(journal, trade, assets, backend, fee, cap)?.body;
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
    let mut ctx = load(journal, trade, assets)?;
    let leg = ctx.agreement.validated().first();
    let mut signed =
        leg.htlc
            .spend(ctx.point, leg.amount, leg.payout_script.clone(), fee, false)?;
    let signature = purity_swap::sign_htlc_spend_with(
        &SpendIntent {
            contract: &leg.htlc,
            prevout: ctx.point,
            amount: leg.amount,
            destination: leg.payout_script.clone(),
            fee_cap: cap,
            min_net_amount: leg.min_net_amount,
            refund: false,
        },
        &SignRequest {
            unsigned_tx: signed.clone(),
        },
        signer,
    )?;
    check(journal)?;
    signed.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        ctx.secret.to_vec(),
        vec![1],
        leg.htlc.script().into_bytes(),
    ]);
    leg.htlc.verify_signed_spend(
        &signed,
        ctx.point,
        &TxOut {
            value: Amount::from_sat(leg.amount),
            script_pubkey: leg.htlc.script_pubkey(),
        },
        false,
    )?;
    let txid = signed.compute_txid();
    ctx.state["queued_first_redeem"] = json!({"agreement_id":ctx.agreement.validated().agreement_id(),"first_outpoint":ctx.point.to_string(),
        "source_txid":ctx.source.to_string(),"txid":txid.to_string(),"raw_hex":hex::encode(serialize(&signed))});
    ctx.state["emergency_first_redeem"] =
        json!({"body":review.body,"context":review.context,"txid":txid.to_string()});
    journal.commit_inner(
        trade,
        ctx.revision,
        &ctx.state,
        &[],
        CommitAuthority::EmergencyFirstRedeem,
    )?;
    Ok(Some(txid))
}

pub fn dispatch_regtest_emergency_first_redeem<'a, A>(
    journal: &mut Journal,
    trade: &str,
    assets: &ApprovedAssetLimits<'_>,
    backend: impl Into<RegtestRecoverySource<'a>>,
    max_fee_sat: u64,
    approve: A,
) -> Result<EmergencyFirstRedeemDispatch, StageFundingError>
where
    A: FnOnce(&Value) -> bool,
{
    let backend = backend.into();
    let RegtestRecoverySource::Electrum(electrum) = backend;
    if !(1..=2_100_000_000_000_000).contains(&max_fee_sat) {
        return Err(StageFundingError::LocalPolicy);
    }
    let ctx = load(journal, trade, assets)?;
    let leg = ctx.agreement.validated().first();
    if ctx.state.get("first_redeem_replacements").is_some() {
        return Err(StageFundingError::LocalPolicy);
    }
    let record = ctx
        .state
        .get("queued_first_redeem")
        .ok_or(StageFundingError::State)?;
    let raw = record["raw_hex"].as_str().ok_or(Error::Conflict)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let output = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    leg.htlc
        .verify_signed_spend(&signed, ctx.point, &output, false)?;
    let fee = leg
        .amount
        .checked_sub(signed.output.first().ok_or(Error::Conflict)?.value.to_sat())
        .ok_or(Error::Conflict)?;
    let mut unsigned = signed.clone();
    unsigned.input[0].witness = Witness::new();
    if fee == 0
        || fee > max_fee_sat
        || fee > leg.fee_cap
        || leg.amount - fee < leg.min_net_amount.max(546)
        || record["agreement_id"] != ctx.agreement.validated().agreement_id()
        || record["first_outpoint"] != ctx.point.to_string()
        || record["source_txid"] != ctx.source.to_string()
        || record["txid"] != signed.compute_txid().to_string()
        || raw != hex::encode(serialize(&signed))
        || unsigned
            != leg
                .htlc
                .spend(ctx.point, leg.amount, leg.payout_script.clone(), fee, false)?
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let (chain, tip) = observe_contract(&ctx.agreement, true, ctx.point, backend)?;
    if chain["status"]["state"] != "unspent" {
        return Ok(EmergencyFirstRedeemDispatch::Observed {
            status: crate::observe_regtest_htlc_resolution(
                &ctx.agreement,
                true,
                ctx.point,
                backend,
            )?
            .status,
        });
    }
    let action = ElectrumAction::EmergencyFirstRedeem;
    let txid = signed.compute_txid();
    let outcome = |receipt| match receipt {
        ElectrumReceipt::Accepted => BroadcastOutcome::Accepted { txid },
        ElectrumReceipt::Unknown => BroadcastOutcome::Unknown { txid },
    };
    if let Some(receipt) = action
        .blocking_receipt(&ctx.state, true)?
        .or(ElectrumAction::FirstRedeem.prior_receipt(&ctx.state)?)
    {
        return Ok(EmergencyFirstRedeemDispatch::RecordedSubmission {
            outcome: outcome(receipt),
        });
    }
    let at = now()?;
    let public = json!({"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),
        "fee_sat":fee.to_string(),"chain":chain,"source_txid":ctx.source.to_string(),
        "new_trades_allowed":false,"other_chain_checked":false});
    if !approve(&public) {
        return Ok(EmergencyFirstRedeemDispatch::NotApproved);
    }
    let check = || -> Result<(), StageFundingError> {
        let (current, current_tip) = observe_contract(&ctx.agreement, true, ctx.point, backend)?;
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
            backend: electrum,
            signed: &signed,
            tip: &tip,
            opposite_tip: None,
            now_utc: at,
        },
        check,
    )?;
    Ok(EmergencyFirstRedeemDispatch::Broadcast {
        outcome: outcome(receipt),
    })
}

pub(crate) fn validate_state(trade: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("emergency_first_redeem") else {
        return Ok(());
    };
    let body = &record["body"];
    let fields = [
        "kind",
        "trade_id",
        "agreement_id",
        "first_outpoint",
        "second_outpoint",
        "source_txid",
        "secret_hash",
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
    if record.as_object().map(|o| o.len()) != Some(3)
        || body.as_object().is_none_or(|o| {
            o.len() != fields.len() || o.keys().any(|k| !fields.contains(&k.as_str()))
        })
    {
        return Err(Error::Conflict);
    }
    let events = crate::validate_transcript_against_state(trade, state)?.ok_or(Error::Conflict)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let c = &terms["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().ok_or(Error::Conflict)?,
        quote_asset_profile: c["quote_asset_profile"].as_str().ok_or(Error::Conflict)?,
        base_chain_profile: c["base_chain_profile"].as_str().ok_or(Error::Conflict)?,
        quote_chain_profile: c["quote_chain_profile"].as_str().ok_or(Error::Conflict)?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement =
        purity_swap::validate_signed_agreement(&events[0], &events[1], &events[2], &assets)
            .map_err(|_| Error::Conflict)?;
    let leg = agreement.validated().first();
    let event = &state["first_funding_notice_event"];
    let at = purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?;
    let notice = purity_wire::verify(
        &serde_json::to_vec(event).map_err(|_| Error::Conflict)?,
        purity_wire::VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    let point = crate::funding::validate_peer_first_funding_notice(state, &agreement, &notice, at)
        .map_err(|_| Error::Conflict)?;
    let queued = &state["queued_first_redeem"];
    let raw = queued["raw_hex"]
        .as_str()
        .filter(|s| s.len() <= 2000)
        .ok_or(Error::Conflict)?;
    let signed: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let fee = purity_wire::uint(&body["fee_sat"]).map_err(|_| Error::Conflict)?;
    let cap = purity_wire::uint(&body["max_fee_sat"]).map_err(|_| Error::Conflict)?;
    let second = OutPoint::from_str(body["second_outpoint"].as_str().ok_or(Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    let frozen: Transaction = deserialize(
        &hex::decode(
            state["frozen_funding"]["raw_hex"]
                .as_str()
                .ok_or(Error::Conflict)?,
        )
        .map_err(|_| Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let own = frozen
        .output
        .get(second.vout as usize)
        .ok_or(Error::Conflict)?;
    let mut unsigned = signed.clone();
    unsigned.input.first_mut().ok_or(Error::Conflict)?.witness = Witness::new();
    let hash = |v: &Value| {
        v.as_str().is_some_and(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    };
    if body["kind"] != "regtest-emergency-first-redeem-v1"
        || body["trade_id"] != trade
        || body["agreement_id"] != agreement.validated().agreement_id()
        || body["first_outpoint"] != point.to_string()
        || queued["first_outpoint"] != body["first_outpoint"]
        || state["first_funding_notice_event_id"] != notice.id()
        || state["first_funding_outpoint"]
            != json!({"txid":point.txid.to_string(),"vout":point.vout.to_string()})
        || second.txid != frozen.compute_txid()
        || own.script_pubkey != agreement.validated().second().htlc.script_pubkey()
        || own.value.to_sat() != agreement.validated().second().amount
        || body["second_outpoint"] != state["observed_secret"]["second_outpoint"]
        || body["source_txid"] != state["observed_secret"]["spending_txid"]
        || body["secret_hash"] != terms["secret_hash"]
        || state["observed_secret"]["secret_hash"] != terms["secret_hash"]
        || body["other_chain_checked"] != false
        || body["new_trades_allowed"] != false
        || review_digest(body)? != record["context"]
        || record["txid"] != queued["txid"]
        || record["txid"] != signed.compute_txid().to_string()
        || raw != hex::encode(serialize(&signed))
        || fee == 0
        || fee > cap
        || cap > leg.fee_cap
        || leg
            .amount
            .checked_sub(fee)
            .is_none_or(|n| n < leg.min_net_amount.max(546))
        || unsigned
            != leg
                .htlc
                .spend(point, leg.amount, leg.payout_script.clone(), fee, false)
                .map_err(|_| Error::Conflict)?
        || body["unsigned_tx"] != hex::encode(serialize(&unsigned))
        || !hash(&body["state_digest"])
        || !hash(&body["source_txid"])
        || !hash(&body["chain"]["funding_block"])
        || !hash(&body["chain"]["tip"]["hash"])
        || !hash(&body["chain"]["tip"]["chainwork"])
        || body["chain"].as_object().map(|o| o.len()) != Some(6)
        || body["chain"]["tip"].as_object().map(|o| o.len()) != Some(5)
        || body["chain"]["tip"]["chain_profile"] != leg.chain_profile
        || body["chain"]["status"] != json!({"state":"unspent"})
        || purity_wire::uint(&body["chain"]["funding_confirmations"])
            .map_err(|_| Error::Conflict)?
            == 0
        || body["chain"]["refund_mature"]
            != leg.htlc.refund_available(
                purity_wire::uint(&body["chain"]["tip"]["mtp"]).map_err(|_| Error::Conflict)?,
            )
    {
        return Err(Error::Conflict);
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
    purity_wire::uint(&body["chain"]["tip"]["height"]).map_err(|_| Error::Conflict)?;
    let chain = &body["chain"];
    match (
        chain.get("mempool_sequence"),
        chain.get("electrum_script_mempool"),
    ) {
        (Some(sequence), None) => {
            purity_wire::uint(sequence).map_err(|_| Error::Conflict)?;
        }
        (None, Some(digest)) if hash(digest) => {}
        _ => return Err(Error::Conflict),
    }
    leg.htlc
        .verify_signed_spend(
            &signed,
            point,
            &TxOut {
                value: Amount::from_sat(leg.amount),
                script_pubkey: leg.htlc.script_pubkey(),
            },
            false,
        )
        .map_err(|_| Error::Conflict)?;
    Ok(())
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let Some(previous) = previous else {
        return if !restoring && state.get("emergency_first_redeem").is_some() {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    };
    if !authorized {
        return if previous.get("emergency_first_redeem") == state.get("emergency_first_redeem") {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    let mut expected = previous.clone();
    expected["emergency_first_redeem"] = state["emergency_first_redeem"].clone();
    expected["queued_first_redeem"] = state["queued_first_redeem"].clone();
    if previous["recovery_only"] != true
        || previous.get("observed_secret").is_none()
        || previous.get("queued_first_redeem").is_some()
        || previous.get("emergency_first_redeem").is_some()
        || expected != *state
        || state["emergency_first_redeem"]["body"]["state_digest"] != digest(previous)?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{absolute, transaction, PublicKey};

    fn fixture() -> (String, Value, Value) {
        let events: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let terms = &events[2]["event"]["payload"]["settlement"];
        let contract = |leg: &str| {
            purity_swap::Htlc::new(
                hex::decode(terms["secret_hash"].as_str().unwrap())
                    .unwrap()
                    .try_into()
                    .unwrap(),
                PublicKey::from_str(terms[leg]["redeem_pubkey"].as_str().unwrap()).unwrap(),
                PublicKey::from_str(terms[leg]["refund_pubkey"].as_str().unwrap()).unwrap(),
                purity_wire::uint(&terms[leg]["refund_locktime"]).unwrap() as u32,
            )
            .unwrap()
        };
        let first = contract("first");
        let second = contract("second");
        let frozen = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![],
            output: vec![TxOut {
                value: Amount::from_sat(purity_wire::uint(&terms["second"]["amount"]).unwrap()),
                script_pubkey: second.script_pubkey(),
            }],
        };
        let own = OutPoint::new(frozen.compute_txid(), 0);
        let mut notice = events[8]["event"].clone();
        notice["payload"]["script_hash"] = {
            use bitcoin::hashes::Hash;
            bitcoin::hashes::sha256::Hash::hash(first.script().as_bytes())
                .to_string()
                .into()
        };
        notice.as_object_mut().unwrap().remove("event_id");
        notice.as_object_mut().unwrap().remove("signature");
        let mut identity = [0; 32];
        identity[31] = if terms["initiator_party"] == "maker" {
            1
        } else {
            2
        };
        let at = purity_wire::uint(&notice["created_at"]).unwrap();
        let notice = purity_wire::sign(
            notice,
            &identity,
            &[0; 32],
            purity_wire::VerifyTime {
                now: at,
                future_tolerance: 0,
            },
        )
        .unwrap();
        let notice = notice.value();
        let point = OutPoint::new(
            Txid::from_str(notice["payload"]["txid"].as_str().unwrap()).unwrap(),
            purity_wire::uint(&notice["payload"]["vout"]).unwrap() as u32,
        );
        let trade = terms["trade_id"].as_str().unwrap().to_owned();
        let before = json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001","future_tolerance_seconds":"0",
            "order":events[0]["event"],"take":events[1]["event"],"accept":events[2]["event"]},
            "ready_sent":true,"watch_installed":true,"ready_event":events[7]["event"],"ready_event_id":events[7]["event"]["event_id"],
            "peer_ready_event":events[6]["event"],"peer_ready_event_id":events[6]["event"]["event_id"],
            "watch_plan":{"agreement_id":events[2]["event"]["payload"]["agreement_id"],"first":{"chain_profile":terms["first"]["chain_profile"],"script_pubkey":hex::encode(first.script_pubkey().as_bytes())}},
            "first_funding_notice_event":notice,"first_funding_notice_event_id":notice["event_id"],"first_funding_outpoint":{"txid":point.txid.to_string(),"vout":point.vout.to_string()},
            "funding_released":true,"frozen_funding":{"raw_hex":hex::encode(serialize(&frozen)),"txid":frozen.compute_txid().to_string()},
            "observed_secret":{"agreement_id":events[2]["event"]["payload"]["agreement_id"],"second_outpoint":own.to_string(),"spending_txid":"44".repeat(32),"secret_hex":hex::encode([7;32]),"secret_hash":terms["secret_hash"],"observed_tip":"55".repeat(32),"location":"mempool"},
            "recovery_only":true,"restored_revision":2,"secret_exposure_possible":false,"watch_reorg_pending":{"first":true,"second":true}});
        let amount = purity_wire::uint(&terms["first"]["amount"]).unwrap();
        let destination = bitcoin::ScriptBuf::from_bytes(
            hex::decode(terms["first"]["payout_script"].as_str().unwrap()).unwrap(),
        );
        let unsigned = first
            .spend(point, amount, destination.clone(), 100, false)
            .unwrap();
        let public =
            PublicKey::from_str(terms["first"]["redeem_pubkey"].as_str().unwrap()).unwrap();
        let key = (1..100)
            .find_map(|n| {
                let mut key = [0; 32];
                key[31] = n;
                let sk = bitcoin::secp256k1::SecretKey::from_slice(&key).unwrap();
                (PublicKey::new(sk.public_key(&bitcoin::secp256k1::Secp256k1::new())) == public)
                    .then_some(key)
            })
            .unwrap();
        let sig = purity_swap::sign_htlc_spend(
            &SpendIntent {
                contract: &first,
                prevout: point,
                amount,
                destination,
                fee_cap: 1000,
                min_net_amount: 546,
                refund: false,
            },
            &SignRequest {
                unsigned_tx: unsigned.clone(),
            },
            &key,
        )
        .unwrap();
        let mut signed = unsigned.clone();
        signed.input[0].witness = Witness::from_slice(&[
            sig.to_vec(),
            vec![7; 32],
            vec![1],
            first.script().into_bytes(),
        ]);
        let body = json!({"kind":"regtest-emergency-first-redeem-v1","trade_id":trade,"agreement_id":events[2]["event"]["payload"]["agreement_id"],
            "first_outpoint":point.to_string(),"second_outpoint":own.to_string(),"source_txid":"44".repeat(32),"secret_hash":terms["secret_hash"],
            "journal_revision":"3","writer_epoch":"1","restored_revision":"2","state_digest":digest(&before).unwrap(),
            "chain":{"tip":{"chain_profile":terms["first"]["chain_profile"],"hash":"11".repeat(32),"height":"120","mtp":"1","chainwork":"22".repeat(32)},
            "funding_block":"33".repeat(32),"funding_confirmations":"6","status":{"state":"unspent"},"mempool_sequence":"1","refund_mature":false},
            "fee_sat":"100","max_fee_sat":"1000","unsigned_tx":hex::encode(serialize(&unsigned)),"reviewed_at_utc":"1800000001","other_chain_checked":false,"new_trades_allowed":false});
        let mut after = before.clone();
        after["queued_first_redeem"] = json!({"agreement_id":body["agreement_id"],"first_outpoint":point.to_string(),"source_txid":body["source_txid"],"txid":signed.compute_txid().to_string(),"raw_hex":hex::encode(serialize(&signed))});
        after["emergency_first_redeem"] = json!({"context":review_digest(&body).unwrap(),"body":body,"txid":signed.compute_txid().to_string()});
        (trade, before, after)
    }

    #[test]
    fn emergency_first_redeem_record_binds_signature_amount_source_and_contract() {
        let (trade, _, state) = fixture();
        validate_state(&trade, &state).unwrap();
        for (field, value) in [
            ("fee_sat", json!("101")),
            ("source_txid", json!("99".repeat(32))),
            ("secret_hash", json!("99".repeat(32))),
            ("other_chain_checked", json!(true)),
            ("new_trades_allowed", json!(true)),
            ("writer_epoch", json!("0")),
        ] {
            let mut bad = state.clone();
            bad["emergency_first_redeem"]["body"][field] = value;
            bad["emergency_first_redeem"]["context"] =
                review_digest(&bad["emergency_first_redeem"]["body"])
                    .unwrap()
                    .into();
            assert!(validate_state(&trade, &bad).is_err(), "{field}");
        }
        let mut bad = state.clone();
        let raw = bad["queued_first_redeem"]["raw_hex"].as_str().unwrap();
        let mut tx: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
        tx.output[0].value = Amount::from_sat(tx.output[0].value.to_sat() - 1);
        bad["queued_first_redeem"]["raw_hex"] = hex::encode(serialize(&tx)).into();
        assert!(validate_state(&trade, &bad).is_err());
    }

    #[test]
    fn emergency_first_redeem_scope_keeps_isolation_history_and_existing_candidate() {
        let (_, before, after) = fixture();
        validate_transition(Some(&before), &after, false, true).unwrap();
        assert!(validate_transition(Some(&before), &after, false, false).is_err());
        for field in [
            "recovery_only",
            "observed_secret",
            "watch_reorg_pending",
            "secret_exposure_possible",
            "restored_revision",
        ] {
            let mut bad = after.clone();
            bad.as_object_mut().unwrap().remove(field);
            assert!(
                validate_transition(Some(&before), &bad, false, true).is_err(),
                "{field}"
            );
        }
        assert!(validate_transition(Some(&after), &after, false, true).is_err());
        let mut active = after.clone();
        active["recovery_only"] = false.into();
        validate_transition(Some(&after), &active, false, false).unwrap();
        validate_state(
            active["emergency_first_redeem"]["body"]["trade_id"]
                .as_str()
                .unwrap(),
            &active,
        )
        .unwrap();
    }
}
