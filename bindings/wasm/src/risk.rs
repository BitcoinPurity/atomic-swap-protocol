use crate::{
    chain::{bytes, BrowserOutpointScan},
    network,
    script_scan::BrowserSignetScriptScan,
    swap::integer,
    transactions::{decode, signet_market_for_context, Context},
};
use bitcoin::{
    hashes::{sha256, Hash},
    OutPoint, Txid, Wtxid,
};
use purity_swap::{ChainEvidence, ChainRisk, RevealPolicy, SignedAgreement, ValidatedLeg};
use purity_wire::{verify, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use std::str::FromStr;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid or unsupported browser reveal risk")
}

/// Reads a canonical decimal amount of work. One mainnet block already exceeds u64.
pub(super) fn chainwork(value: &str) -> Option<u128> {
    value.parse().ok().filter(|n: &u128| n.to_string() == value)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LocalChainRisk {
    min_confirmations: String,
    min_chainwork_delta: String,
    mtp_advance: String,
    mtp_lag: String,
    confirmation_budget: String,
    observation_budget: String,
    reorg_margin: String,
    fee_bump_margin: String,
    max_age: String,
    require_mempool: bool,
    require_replacement: bool,
}
impl LocalChainRisk {
    pub(super) fn approved(&self) -> Result<ChainRisk, JsValue> {
        Ok(ChainRisk {
            min_confirmations: integer(&self.min_confirmations)?
                .try_into()
                .map_err(|_| invalid())?,
            min_chainwork_delta: chainwork(&self.min_chainwork_delta).ok_or_else(invalid)?,
            mtp_advance: integer(&self.mtp_advance)?,
            mtp_lag: integer(&self.mtp_lag)?,
            confirmation_budget: integer(&self.confirmation_budget)?,
            observation_budget: integer(&self.observation_budget)?,
            reorg_margin: integer(&self.reorg_margin)?,
            fee_bump_margin: integer(&self.fee_bump_margin)?,
            max_age: integer(&self.max_age)?,
            require_mempool: self.require_mempool,
            require_replacement: self.require_replacement,
        })
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalPolicy {
    first: LocalChainRisk,
    second: LocalChainRisk,
    latest_reveal: String,
    max_clock_uncertainty: String,
    max_first_amount: String,
    max_second_amount: String,
    first_fee_budget: String,
    second_fee_budget: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    first_notice: Value,
    second_notice: Value,
    policy: LocalPolicy,
    utc_lower: String,
    utc_upper: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetRequest {
    review: Request,
    first_funding_wtxid: String,
    second_funding_wtxid: String,
}

type ChainReview = (ChainEvidence, Value, u64);

pub(super) fn notice_binding(
    context: &Context,
    agreement: &SignedAgreement,
    raw: &Value,
    name: &str,
    outpoint: bitcoin::OutPoint,
) -> Result<String, JsValue> {
    let at = purity_wire::uint(&raw["created_at"]).map_err(|_| invalid())?;
    if at > integer(&context.now_utc)? {
        return Err(invalid());
    }
    let time = VerifyTime {
        now: at,
        future_tolerance: 0,
    };
    let notice = verify(raw.to_string().as_bytes(), time).map_err(|_| invalid())?;
    let payload = &notice.value()["payload"];
    let ready = payload["ready_events"]
        .as_array()
        .filter(|r| r.len() == 2)
        .ok_or_else(invalid)?;
    let initiator = verify(ready[0].to_string().as_bytes(), time).map_err(|_| invalid())?;
    let participant = verify(ready[1].to_string().as_bytes(), time).map_err(|_| invalid())?;
    agreement
        .validate_ready_pair(&initiator, &participant, at)
        .map_err(|_| invalid())?;
    let terms = agreement.validated();
    let (leg, author, cutoff) = if name == "first" {
        (terms.first(), initiator.author(), terms.first_funding_utc())
    } else {
        (
            terms.second(),
            participant.author(),
            terms.second_funding_utc(),
        )
    };
    if notice.kind() != "FUNDING_NOTICE"
        || notice.author() != author
        || notice.value()["network_context"] != context.order["network_context"]
        || payload["trade_id"] != terms.trade_id()
        || payload["agreement_id"] != terms.agreement_id()
        || payload["leg"] != name
        || payload["txid"] != outpoint.txid.to_string()
        || purity_wire::uint(&payload["vout"]).map_err(|_| invalid())? != u64::from(outpoint.vout)
        || purity_wire::uint(&payload["amount"]).map_err(|_| invalid())? != leg.amount
        || payload["script_hash"] != sha256::Hash::hash(leg.htlc.script().as_bytes()).to_string()
        || at >= cutoff
    {
        return Err(invalid());
    }
    Ok(notice.id().into())
}

pub(super) fn chain_input(
    scan: &BrowserOutpointScan,
    leg: &ValidatedLeg,
    risk: &ChainRisk,
    fee: u64,
    now: u64,
    locktime: u64,
) -> Result<(ChainEvidence, Value, u64), JsValue> {
    let (proof, work, expires) = scan.risk_snapshot(now)?;
    let tip = &proof.scanned_through;
    if proof.is_coinbase
        || proof.spend.is_some()
        || tip.profile != leg.chain_profile
        || proof.output.script_pubkey != leg.htlc.script_pubkey()
        || proof.output.value.to_sat() != leg.amount
    {
        return Err(invalid());
    }
    let delta = checked_chain_budget(work, leg, risk, fee)?;
    let evidence = ChainEvidence {
        profile: decode_hash(&tip.profile)?,
        tip: decode_hash(&tip.tip_hash)?,
        funding_txid: proof.outpoint.txid.to_byte_array(),
        funding_vout: proof.outpoint.vout,
        observed_utc: tip.observed_at_utc,
        mtp: tip.mtp,
        refund_locktime: locktime,
        confirmations: proof
            .creation
            .confirmations
            .try_into()
            .map_err(|_| invalid())?,
        chainwork_delta: delta,
        // These booleans are only assumptions about the fully scanned fixed path and declared fee budget.
        unspent: true,
        mempool: false,
        replacement_reliable: false,
        fee_reserve_sufficient: true,
    };
    let summary = json!({"chain_profile":tip.profile,"tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),
        "tip_chainwork":tip.chainwork,"mtp":tip.mtp.to_string(),"observed_at_utc":tip.observed_at_utc.to_string(),
        "funding_txid":proof.outpoint.txid.to_string(),"funding_vout":proof.outpoint.vout.to_string(),
        "funding_block":proof.creation.block_hash.to_string(),"funding_height":proof.creation.height.to_string(),
        "amount_sat":leg.amount.to_string(),"script_pubkey":hex::encode(proof.output.script_pubkey.as_bytes()),
        "confirmations":evidence.confirmations.to_string(),"chainwork_delta":delta.to_string(),
        "refund_locktime":evidence.refund_locktime.to_string(),"declared_fee_budget":fee.to_string()});
    Ok((
        evidence,
        summary,
        expires.min(
            tip.observed_at_utc
                .checked_add(risk.max_age)
                .ok_or_else(invalid)?,
        ),
    ))
}

fn decode_hash(raw: &str) -> Result<[u8; 32], JsValue> {
    hex::decode(raw)
        .map_err(|_| invalid())?
        .try_into()
        .map_err(|_| invalid())
}

fn checked_chain_budget(
    work: [u8; 32],
    leg: &ValidatedLeg,
    risk: &ChainRisk,
    fee: u64,
) -> Result<u128, JsValue> {
    if fee == 0
        || fee > leg.fee_cap
        || leg
            .amount
            .checked_sub(leg.min_net_amount)
            .is_none_or(|amount| amount < fee)
        || risk.require_mempool
        || risk.require_replacement
        || work[..16].iter().any(|b| *b != 0)
    {
        return Err(invalid());
    }
    Ok(u128::from_be_bytes(
        work[16..].try_into().map_err(|_| invalid())?,
    ))
}

struct SignetFunding<'a> {
    scan: &'a BrowserSignetScriptScan,
    market: &'a Value,
    notice: &'a Value,
    wtxid: &'a str,
}

fn signet_chain_input(
    funding: SignetFunding<'_>,
    leg: &ValidatedLeg,
    risk: &ChainRisk,
    fee: u64,
    now: u64,
    locktime: u64,
) -> Result<ChainReview, JsValue> {
    if funding.market["profiles"][funding.scan.chain.as_str()]["id"] != leg.chain_profile {
        return Err(invalid());
    }
    let payload = &funding.notice["payload"];
    let txid = payload["txid"].as_str().ok_or_else(invalid)?;
    bytes(txid, 32)?;
    bytes(funding.wtxid, 32)?;
    let txid = Txid::from_str(txid).map_err(|_| invalid())?;
    let wtxid = Wtxid::from_str(funding.wtxid).map_err(|_| invalid())?;
    if payload["vout"] != "0" || txid == Txid::all_zeros() || wtxid == Wtxid::all_zeros() {
        return Err(invalid());
    }
    let proof = funding
        .scan
        .risk_snapshot(OutPoint::new(txid, 0), wtxid, now)?;
    if proof.output.script_pubkey != leg.htlc.script_pubkey()
        || proof.output.value.to_sat() != leg.amount
    {
        return Err(invalid());
    }
    let delta = checked_chain_budget(proof.funding_work, leg, risk, fee)?;
    let confirmations = (proof.tip_height - proof.creation_height + 1)
        .try_into()
        .map_err(|_| invalid())?;
    let evidence = ChainEvidence {
        profile: decode_hash(&leg.chain_profile)?,
        tip: decode_hash(&proof.tip.to_string())?,
        funding_txid: txid.to_byte_array(),
        funding_vout: 0,
        observed_utc: proof.observed_at,
        mtp: proof.mtp,
        refund_locktime: locktime,
        confirmations,
        chainwork_delta: delta,
        unspent: true,
        mempool: false,
        replacement_reliable: false,
        fee_reserve_sufficient: true,
    };
    let summary = json!({"chain_profile":leg.chain_profile,"tip_hash":proof.tip.to_string(),
        "tip_height":proof.tip_height.to_string(),"tip_chainwork":hex::encode(proof.segment_work),
        "mtp":proof.mtp.to_string(),"observed_at_utc":proof.observed_at.to_string(),
        "funding_txid":txid.to_string(),"funding_wtxid":wtxid.to_string(),"funding_vout":"0",
        "funding_block":proof.creation_block.to_string(),"funding_height":proof.creation_height.to_string(),
        "amount_sat":leg.amount.to_string(),"script_pubkey":hex::encode(proof.output.script_pubkey.as_bytes()),
        "confirmations":confirmations.to_string(),"chainwork_delta":delta.to_string(),
        "refund_locktime":locktime.to_string(),"declared_fee_budget":fee.to_string()});
    let expires = proof.expires.min(
        proof
            .observed_at
            .checked_add(risk.max_age)
            .ok_or_else(invalid)?,
    );
    Ok((evidence, summary, expires))
}

#[wasm_bindgen]
pub fn assess_swap_reveal(
    context_json: &str,
    request_json: &str,
    first_scan: &BrowserOutpointScan,
    second_scan: &BrowserOutpointScan,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Request = decode(request_json)?;
    let result = assess_reveal(
        &context,
        &request,
        &decode::<Value>(request_json)?["policy"],
        |agreement, policy, upper| {
            let terms = agreement.validated();
            Ok([
                chain_input(
                    first_scan,
                    terms.first(),
                    &policy.first,
                    integer(&request.policy.first_fee_budget)?,
                    upper,
                    purity_wire::uint(&terms.terms()["first"]["refund_locktime"])
                        .map_err(|_| invalid())?,
                )?,
                chain_input(
                    second_scan,
                    terms.second(),
                    &policy.second,
                    integer(&request.policy.second_fee_budget)?,
                    upper,
                    purity_wire::uint(&terms.terms()["second"]["refund_locktime"])
                        .map_err(|_| invalid())?,
                )?,
            ])
        },
    )?;
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn assess_signet_swap_reveal(
    context_json: &str,
    request_json: &str,
    first_scan: &BrowserSignetScriptScan,
    second_scan: &BrowserSignetScriptScan,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: SignetRequest = decode(request_json)?;
    let market = signet_market_for_context(&context.order["network_context"])?;
    if context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let mut result = assess_reveal(
        &context,
        &request.review,
        &decode::<Value>(request_json)?["review"]["policy"],
        |agreement, policy, upper| {
            let terms = agreement.validated();
            Ok([
                signet_chain_input(
                    SignetFunding {
                        scan: first_scan,
                        market: &market,
                        notice: &request.review.first_notice,
                        wtxid: &request.first_funding_wtxid,
                    },
                    terms.first(),
                    &policy.first,
                    integer(&request.review.policy.first_fee_budget)?,
                    upper,
                    purity_wire::uint(&terms.terms()["first"]["refund_locktime"])
                        .map_err(|_| invalid())?,
                )?,
                signet_chain_input(
                    SignetFunding {
                        scan: second_scan,
                        market: &market,
                        notice: &request.review.second_notice,
                        wtxid: &request.second_funding_wtxid,
                    },
                    terms.second(),
                    &policy.second,
                    integer(&request.review.policy.second_fee_budget)?,
                    upper,
                    purity_wire::uint(&terms.terms()["second"]["refund_locktime"])
                        .map_err(|_| invalid())?,
                )?,
            ])
        },
    )?;
    result["format"] = json!("purity-signet-reveal-review-v1");
    result["network"] = json!(network::name());
    Ok(result.to_string())
}

fn assess_reveal(
    context: &Context,
    request: &Request,
    policy_json: &Value,
    scan: impl FnOnce(&SignedAgreement, &RevealPolicy, u64) -> Result<[ChainReview; 2], JsValue>,
) -> Result<Value, JsValue> {
    let agreement = context.agreement()?;
    let terms = agreement.validated();
    let policy = RevealPolicy {
        first: request.policy.first.approved()?,
        second: request.policy.second.approved()?,
        latest_reveal: integer(&request.policy.latest_reveal)?,
        max_clock_uncertainty: integer(&request.policy.max_clock_uncertainty)?,
    };
    let lower = integer(&request.utc_lower)?;
    let upper = integer(&request.utc_upper)?;
    let now = integer(&context.now_utc)?;
    if request.first_notice["payload"]["ready_events"]
        != request.second_notice["payload"]["ready_events"]
        || now < lower
        || now > upper
        || policy.latest_reveal > terms.latest_reveal_utc()
        || policy.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| invalid())?
        || terms.first().amount > integer(&request.policy.max_first_amount)?
        || terms.second().amount > integer(&request.policy.max_second_amount)?
    {
        return Err(invalid());
    }
    for (leg, risk) in [
        (terms.first(), &policy.first),
        (terms.second(), &policy.second),
    ] {
        purity_swap::check_signed_reveal_chain_risk(terms.terms(), &leg.chain_profile, risk)
            .map_err(|_| invalid())?;
    }
    let [(first, mut first_summary, first_expires), (second, mut second_summary, second_expires)] =
        scan(&agreement, &policy, upper)?;
    first_summary["notice_event_id"] = notice_binding(
        context,
        &agreement,
        &request.first_notice,
        "first",
        bitcoin::OutPoint::new(
            Txid::from_byte_array(first.funding_txid),
            first.funding_vout,
        ),
    )?
    .into();
    second_summary["notice_event_id"] = notice_binding(
        context,
        &agreement,
        &request.second_notice,
        "second",
        bitcoin::OutPoint::new(
            Txid::from_byte_array(second.funding_txid),
            second.funding_vout,
        ),
    )?
    .into();
    purity_swap::evaluate_reveal(&policy, &first, &second, lower, upper).map_err(|_| invalid())?;
    Ok(
        json!({"trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"accept_event_id":agreement.accept_event_id(),
        "decision":"passes_declared_fixed_path_assumptions","first":first_summary,"second":second_summary,
        "policy":policy_json,"utc_lower":lower.to_string(),"utc_upper":upper.to_string(),"checked_at_utc":upper.to_string(),
        "expires_at_utc":first_expires.min(second_expires).min(policy.latest_reveal - 1).to_string(),
        "mempool_status":"unknown","utxo_status":"unknown","fee_assumption":"declared-budget-only",
        "funds_authorized":false,"secret_exposure_authorized":false}),
    )
}

pub(super) fn historical_risk(
    context_json: &str,
    request_json: &str,
    value: &Value,
) -> Result<(), JsValue> {
    use crate::recovery_authorization::{fields, hash, number};
    let context: Context = decode(context_json)?;
    let request: Request = decode(request_json)?;
    let request_value: Value = decode(request_json)?;
    let agreement = context.agreement()?;
    let terms = agreement.validated();
    let policy = RevealPolicy {
        first: request.policy.first.approved()?,
        second: request.policy.second.approved()?,
        latest_reveal: integer(&request.policy.latest_reveal)?,
        max_clock_uncertainty: integer(&request.policy.max_clock_uncertainty)?,
    };
    let lower = integer(&request.utc_lower)?;
    let upper = integer(&request.utc_upper)?;
    let now = integer(&context.now_utc)?;
    fields(
        value,
        &[
            "trade_id",
            "agreement_id",
            "accept_event_id",
            "decision",
            "first",
            "second",
            "policy",
            "utc_lower",
            "utc_upper",
            "checked_at_utc",
            "expires_at_utc",
            "mempool_status",
            "utxo_status",
            "fee_assumption",
            "funds_authorized",
            "secret_exposure_authorized",
        ],
    )?;
    if value["trade_id"] != terms.trade_id()
        || value["agreement_id"] != terms.agreement_id()
        || value["accept_event_id"] != agreement.accept_event_id()
        || value["decision"] != "passes_declared_fixed_path_assumptions"
        || value["mempool_status"] != "unknown"
        || value["utxo_status"] != "unknown"
        || value["fee_assumption"] != "declared-budget-only"
        || value["funds_authorized"] != false
        || value["secret_exposure_authorized"] != false
        || value["policy"] != request_value["policy"]
        || value["utc_lower"] != request.utc_lower
        || value["utc_upper"] != request.utc_upper
        || value["checked_at_utc"] != request.utc_upper
        || request.first_notice["payload"]["ready_events"]
            != request.second_notice["payload"]["ready_events"]
        || now < lower
        || now > upper
        || policy.latest_reveal > terms.latest_reveal_utc()
        || policy.max_clock_uncertainty
            > purity_wire::uint(&terms.terms()["risk"]["clock_uncertainty_seconds"])
                .map_err(|_| invalid())?
        || terms.first().amount > integer(&request.policy.max_first_amount)?
        || terms.second().amount > integer(&request.policy.max_second_amount)?
    {
        return Err(invalid());
    }
    let decode_hash = |v: &Value| -> Result<[u8; 32], JsValue> {
        hash(v)?;
        hex::decode(v.as_str().ok_or_else(invalid)?)
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())
    };
    let mut evidence = Vec::new();
    let mut expiry_ceiling = policy.latest_reveal.checked_sub(1).ok_or_else(invalid)?;
    for (name, leg, risk, fee) in [
        (
            "first",
            terms.first(),
            &policy.first,
            integer(&request.policy.first_fee_budget)?,
        ),
        (
            "second",
            terms.second(),
            &policy.second,
            integer(&request.policy.second_fee_budget)?,
        ),
    ] {
        purity_swap::check_signed_reveal_chain_risk(terms.terms(), &leg.chain_profile, risk)
            .map_err(|_| invalid())?;
        let summary = &value[name];
        fields(
            summary,
            &[
                "chain_profile",
                "tip_hash",
                "tip_height",
                "tip_chainwork",
                "mtp",
                "observed_at_utc",
                "funding_txid",
                "funding_vout",
                "funding_block",
                "funding_height",
                "amount_sat",
                "script_pubkey",
                "confirmations",
                "chainwork_delta",
                "refund_locktime",
                "declared_fee_budget",
                "notice_event_id",
            ],
        )?;
        let tip = number(&summary["tip_height"])?;
        let creation = number(&summary["funding_height"])?;
        let work = decode_hash(&summary["tip_chainwork"])?;
        let delta = summary["chainwork_delta"]
            .as_str()
            .and_then(chainwork)
            .ok_or_else(invalid)?;
        let mtp = number(&summary["mtp"])?;
        let outpoint = bitcoin::OutPoint::new(
            summary["funding_txid"]
                .as_str()
                .ok_or_else(invalid)?
                .parse::<Txid>()
                .map_err(|_| invalid())?,
            number(&summary["funding_vout"])?
                .try_into()
                .map_err(|_| invalid())?,
        );
        hash(&summary["funding_txid"])?;
        hash(&summary["funding_block"])?;
        let lock =
            purity_wire::uint(&terms.terms()[name]["refund_locktime"]).map_err(|_| invalid())?;
        if summary["chain_profile"] != leg.chain_profile
            || number(&summary["amount_sat"])? != leg.amount
            || summary["script_pubkey"] != hex::encode(leg.htlc.script_pubkey().as_bytes())
            || number(&summary["declared_fee_budget"])? != fee
            || fee == 0
            || fee > leg.fee_cap
            || leg
                .amount
                .checked_sub(leg.min_net_amount)
                .is_none_or(|n| fee > n)
            || number(&summary["refund_locktime"])? != lock
            || mtp > u64::from(u32::MAX)
            || creation == 0
            || creation > tip
            || tip > u64::from(u32::MAX)
            || number(&summary["confirmations"])? != tip - creation + 1
            || delta == 0
            || work == [0; 32]
            || work[..16].iter().all(|b| *b == 0)
                && delta > u128::from_be_bytes(work[16..].try_into().map_err(|_| invalid())?)
            || risk.require_mempool
            || risk.require_replacement
            || summary["notice_event_id"]
                != notice_binding(
                    &context,
                    &agreement,
                    &request_value[format!("{name}_notice")],
                    name,
                    outpoint,
                )?
        {
            return Err(invalid());
        }
        let observed = number(&summary["observed_at_utc"])?;
        expiry_ceiling =
            expiry_ceiling.min(observed.checked_add(risk.max_age).ok_or_else(invalid)?);
        evidence.push(ChainEvidence {
            profile: decode_hash(&summary["chain_profile"])?,
            tip: decode_hash(&summary["tip_hash"])?,
            funding_txid: outpoint.txid.to_byte_array(),
            funding_vout: outpoint.vout,
            observed_utc: observed,
            mtp,
            refund_locktime: lock,
            confirmations: number(&summary["confirmations"])?
                .try_into()
                .map_err(|_| invalid())?,
            chainwork_delta: delta,
            unspent: true,
            mempool: false,
            replacement_reliable: false,
            fee_reserve_sufficient: true,
        });
    }
    let expires = number(&value["expires_at_utc"])?;
    if expires < upper || expires > expiry_ceiling {
        return Err(invalid());
    }
    purity_swap::evaluate_reveal(&policy, &evidence[0], &evidence[1], lower, upper)
        .map_err(|_| invalid())?;
    Ok(())
}
