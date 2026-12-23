use crate::{Error, Htlc, Role};
use bitcoin::secp256k1::XOnlyPublicKey;
use bitcoin::{pow::Work, PublicKey, ScriptBuf};
use serde::Deserialize;
use serde_json::Value;
use std::str::FromStr;

/// Values established from locally approved profiles and verified ORDER/TAKE/ACCEPT linkage.
/// Constructing this object alone is not wallet authorization or proof of chain identity.
pub struct AgreementApproval<'a> {
    pub context: &'a Value,
    pub order_id: &'a str,
    pub take_id: &'a str,
    pub accept_nonce: &'a str,
    pub maker_pubkey: &'a str,
    pub taker_pubkey: &'a str,
    pub maker_side: &'a str,
    pub initiator_party: &'a str,
    pub base_amount: u64,
    pub quote_amount: u64,
    pub base_max_money: u64,
    pub quote_max_money: u64,
    pub base_dust: u64,
    pub quote_dust: u64,
}

#[derive(Clone, Copy)]
pub struct ApprovedAssetLimits<'a> {
    pub base_asset_profile: &'a str,
    pub quote_asset_profile: &'a str,
    pub base_chain_profile: &'a str,
    pub quote_chain_profile: &'a str,
    pub base_max_money: u64,
    pub quote_max_money: u64,
    pub base_dust: u64,
    pub quote_dust: u64,
}

impl<'a> AgreementApproval<'a> {
    /// Extracts signed identity/amount claims; caller still checks ORDER/TAKE business constraints.
    pub fn from_events(
        order: &'a purity_wire::VerifiedEvent,
        take: &'a purity_wire::VerifiedEvent,
        accept: &'a purity_wire::VerifiedEvent,
        assets: &ApprovedAssetLimits<'_>,
    ) -> Result<Self, Error> {
        let o = &order.value()["payload"];
        let t = &take.value()["payload"];
        let a = &accept.value()["payload"];
        let c = &o["context"];
        if order.kind() != "ORDER"
            || take.kind() != "TAKE"
            || accept.kind() != "ACCEPT"
            || order.author() == take.author()
            || accept.author() != order.author()
            || t["order_id"] != order.id()
            || a["order_id"] != order.id()
            || a["take_id"] != take.id()
            || a["fill_amount"] != t["fill_amount"]
            || a["price"] != o["price"]
            || a["settlement"]["context"] != *c
            || a["settlement"]["maker_pubkey"] != order.author()
            || a["settlement"]["taker_pubkey"] != take.author()
            || a["settlement"]["initiator_party"] != o["initiator_party"]
            || c["base_asset_profile"] != assets.base_asset_profile
            || c["quote_asset_profile"] != assets.quote_asset_profile
            || c["base_chain_profile"] != assets.base_chain_profile
            || c["quote_chain_profile"] != assets.quote_chain_profile
            || [take, accept]
                .iter()
                .any(|e| e.value()["network_context"] != order.value()["network_context"])
        {
            return Err(Error::Contract);
        }
        Ok(Self {
            context: c,
            order_id: order.id(),
            take_id: take.id(),
            accept_nonce: accept.value()["nonce"].as_str().ok_or(Error::Contract)?,
            maker_pubkey: order.author(),
            taker_pubkey: take.author(),
            maker_side: o["side"].as_str().ok_or(Error::Contract)?,
            initiator_party: o["initiator_party"].as_str().ok_or(Error::Contract)?,
            base_amount: purity_wire::uint(&t["base_amount"]).map_err(|_| Error::Contract)?,
            quote_amount: purity_wire::uint(&t["quote_amount"]).map_err(|_| Error::Contract)?,
            base_max_money: assets.base_max_money,
            quote_max_money: assets.quote_max_money,
            base_dust: assets.base_dust,
            quote_dust: assets.quote_dust,
        })
    }
}

#[derive(Clone)]
pub struct ValidatedLeg {
    pub chain_profile: String,
    pub asset_profile: String,
    pub amount: u64,
    pub htlc: Htlc,
    pub payout_script: ScriptBuf,
    pub refund_script: ScriptBuf,
    pub fee_cap: u64,
    pub min_net_amount: u64,
    pub cpfp_reserve: u64,
}

#[derive(Clone)]
pub struct ValidatedAgreement {
    agreement_id: String,
    trade_id: String,
    first: ValidatedLeg,
    second: ValidatedLeg,
    first_funding_utc: u64,
    second_funding_utc: u64,
    latest_reveal_utc: u64,
    earliest_first_refund_utc: u64,
    earliest_second_refund_utc: u64,
    first_min_confirmations: u64,
    first_min_chainwork_delta: u64,
    first_requires_mempool: bool,
    second_requires_mempool: bool,
    first_requires_replacement: bool,
    second_requires_replacement: bool,
    first_mtp_headroom_seconds: u64,
    second_mtp_headroom_seconds: u64,
    terms: Value,
}

/// Local observation capabilities; a caller must establish these from its own
/// chain backend rather than from a counterparty's READY claim.
#[derive(Clone, Copy)]
pub struct ObservedChainCapabilities {
    pub confirmed_scan: bool,
    pub mempool_query: bool,
    pub full_rbf: bool,
}

/// Settlement semantics bound to a specific signed ACCEPT and its referenced ORDER/TAKE.
/// This is not a funding permission: local chain, wallet, READY and risk gates still apply.
#[derive(Clone)]
pub struct SignedAgreement {
    validated: ValidatedAgreement,
    accept_event_id: String,
    network_context: String,
}

/// Both signed READY claims for one agreement; watch installation and durable
/// delivery remain runtime obligations, so this is not a funding permit.
pub struct ReadyPair {
    trade_id: String,
    agreement_id: String,
    initiator_event_id: String,
    participant_event_id: String,
    initiator_event: Value,
    participant_event: Value,
    validated_at_utc: u64,
    expires_at_utc: u64,
}

impl ReadyPair {
    pub fn trade_id(&self) -> &str {
        &self.trade_id
    }
    pub fn agreement_id(&self) -> &str {
        &self.agreement_id
    }
    pub fn initiator_event_id(&self) -> &str {
        &self.initiator_event_id
    }
    pub fn participant_event_id(&self) -> &str {
        &self.participant_event_id
    }
    pub fn initiator_event(&self) -> &Value {
        &self.initiator_event
    }
    pub fn participant_event(&self) -> &Value {
        &self.participant_event
    }
    pub fn is_fresh(&self, now_utc: u64) -> bool {
        now_utc >= self.validated_at_utc && now_utc < self.expires_at_utc
    }
}

impl SignedAgreement {
    pub fn validated(&self) -> &ValidatedAgreement {
        &self.validated
    }
    pub fn accept_event_id(&self) -> &str {
        &self.accept_event_id
    }
    pub fn validate_ready(
        &self,
        event: &purity_wire::VerifiedEvent,
        role: Role,
        now_utc: u64,
    ) -> Result<u64, Error> {
        let terms = self.validated.terms();
        let maker = terms["maker_pubkey"].as_str().ok_or(Error::Contract)?;
        let taker = terms["taker_pubkey"].as_str().ok_or(Error::Contract)?;
        let maker_initiates = terms["initiator_party"] == "maker";
        let (author, sender_role) = match (role, maker_initiates) {
            (Role::Initiator, true) | (Role::Participant, false) => (maker, role),
            _ => (taker, role),
        };
        let sender_role = match sender_role {
            Role::Initiator => "Initiator",
            Role::Participant => "Participant",
        };
        let mut profiles = [
            self.validated.first().chain_profile.as_str(),
            self.validated.second().chain_profile.as_str(),
        ];
        profiles.sort_unstable();
        let payload = &event.value()["payload"];
        let expires =
            purity_wire::uint(&event.value()["expires_at"]).map_err(|_| Error::Contract)?;
        let created =
            purity_wire::uint(&event.value()["created_at"]).map_err(|_| Error::Contract)?;
        if event.kind() != "READY"
            || event.author() != author
            || event.value()["network_context"] != self.network_context
            || payload["trade_id"] != self.validated.trade_id()
            || payload["agreement_id"] != self.validated.agreement_id()
            || payload["sender_role"] != sender_role
            || created > now_utc
            || created >= self.validated.first_funding_utc()
            || now_utc >= expires
        {
            return Err(Error::Contract);
        }
        for field in ["observation_start", "capabilities"] {
            let entries = payload[field].as_array().ok_or(Error::Contract)?;
            if entries.len() != 2
                || entries[0]["chain_profile"] != profiles[0]
                || entries[1]["chain_profile"] != profiles[1]
            {
                return Err(Error::Contract);
            }
        }
        Ok(expires)
    }

    pub fn validate_ready_pair(
        &self,
        initiator: &purity_wire::VerifiedEvent,
        participant: &purity_wire::VerifiedEvent,
        now_utc: u64,
    ) -> Result<ReadyPair, Error> {
        if initiator.id() == participant.id() {
            return Err(Error::Contract);
        }
        let expires_at_utc = self
            .validate_ready(initiator, Role::Initiator, now_utc)?
            .min(self.validate_ready(participant, Role::Participant, now_utc)?);
        Ok(ReadyPair {
            trade_id: self.validated.trade_id().into(),
            agreement_id: self.validated.agreement_id().into(),
            initiator_event_id: initiator.id().into(),
            participant_event_id: participant.id().into(),
            initiator_event: initiator.value().clone(),
            participant_event: participant.value().clone(),
            validated_at_utc: now_utc,
            expires_at_utc,
        })
    }
}

impl ValidatedAgreement {
    pub fn agreement_id(&self) -> &str {
        &self.agreement_id
    }
    pub fn trade_id(&self) -> &str {
        &self.trade_id
    }
    pub fn first(&self) -> &ValidatedLeg {
        &self.first
    }
    pub fn second(&self) -> &ValidatedLeg {
        &self.second
    }
    pub fn first_funding_utc(&self) -> u64 {
        self.first_funding_utc
    }
    pub fn second_funding_utc(&self) -> u64 {
        self.second_funding_utc
    }
    pub fn latest_reveal_utc(&self) -> u64 {
        self.latest_reveal_utc
    }
    pub fn first_min_confirmations(&self) -> u64 {
        self.first_min_confirmations
    }
    pub fn check_funding_backend_capabilities(
        &self,
        first: ObservedChainCapabilities,
        second: ObservedChainCapabilities,
    ) -> Result<(), Error> {
        if !first.confirmed_scan
            || !second.confirmed_scan
            || self.first_requires_mempool && !first.mempool_query
            || self.second_requires_mempool && !second.mempool_query
            || self.first_requires_replacement && (!first.full_rbf || !first.mempool_query)
            || self.second_requires_replacement && (!second.full_rbf || !second.mempool_query)
        {
            return Err(Error::Risk);
        }
        Ok(())
    }
    pub fn check_first_funding_confirmations(
        &self,
        requested_minimum: u64,
        observed: u64,
    ) -> Result<(), Error> {
        if requested_minimum < self.first_min_confirmations || observed < requested_minimum {
            return Err(Error::Risk);
        }
        Ok(())
    }
    pub fn check_first_funding_chainwork(&self, observed: Work) -> Result<(), Error> {
        let mut minimum = [0u8; 32];
        minimum[24..].copy_from_slice(&self.first_min_chainwork_delta.to_be_bytes());
        if observed < Work::from_be_bytes(minimum) {
            return Err(Error::Risk);
        }
        Ok(())
    }
    /// Checks a local wall-clock reserve against signed MTP advance and clock assumptions.
    pub fn check_funding_utc_headroom(
        &self,
        now_utc: u64,
        reserve_seconds: u64,
    ) -> Result<(), Error> {
        if reserve_seconds == 0
            || now_utc.checked_add(reserve_seconds).is_none_or(|limit| {
                limit >= self.earliest_first_refund_utc || limit >= self.earliest_second_refund_utc
            })
        {
            return Err(Error::Risk);
        }
        Ok(())
    }
    /// Rechecks the signed confirmation, observation, reorg and fee margins
    /// against current chain MTP before either funding leg is authorized.
    pub fn check_funding_mtp_headroom(&self, first_mtp: u64, second_mtp: u64) -> Result<(), Error> {
        let first_lock = u64::from(self.first.htlc.locktime);
        let second_lock = u64::from(self.second.htlc.locktime);
        if first_mtp
            .checked_add(self.first_mtp_headroom_seconds)
            .is_none_or(|limit| limit >= first_lock)
            || second_mtp
                .checked_add(self.second_mtp_headroom_seconds)
                .is_none_or(|limit| limit >= second_lock)
        {
            return Err(Error::Risk);
        }
        Ok(())
    }
    pub fn terms(&self) -> &Value {
        &self.terms
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Terms {
    terms_version: String,
    swap_version: String,
    template_id: String,
    trade_id: String,
    order_id: String,
    take_id: String,
    context: Value,
    maker_pubkey: String,
    taker_pubkey: String,
    initiator_party: String,
    first: Leg,
    second: Leg,
    secret_hash: String,
    secret_size: String,
    deadlines: Deadlines,
    risk: Risk,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Leg {
    chain_profile: String,
    asset_profile: String,
    amount: String,
    redeem_pubkey: String,
    refund_pubkey: String,
    payout_script: String,
    refund_script: String,
    refund_locktime: String,
    fee_cap: String,
    min_net_amount: String,
    cpfp_reserve: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Deadlines {
    first_funding_utc: String,
    second_funding_utc: String,
    latest_reveal_utc: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Risk {
    policy_version: String,
    clock_uncertainty_seconds: String,
    chains: Vec<RiskChain>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RiskChain {
    chain_profile: String,
    min_confirmations: String,
    min_chainwork_delta: String,
    mtp_advance_seconds: String,
    mtp_lag_seconds: String,
    confirmation_budget_seconds: String,
    observation_budget_seconds: String,
    reorg_margin_seconds: String,
    fee_bump_margin_seconds: String,
    required_observation: String,
    require_replacement: bool,
}

fn number(s: &str) -> Result<u64, Error> {
    purity_wire::uint(&Value::String(s.to_owned())).map_err(|_| Error::Contract)
}

fn hex32(s: &str) -> Result<[u8; 32], Error> {
    if s.len() != 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::Contract);
    }
    hex::decode(s)
        .map_err(|_| Error::Contract)?
        .try_into()
        .map_err(|_| Error::Contract)
}

fn script(s: &str) -> Result<ScriptBuf, Error> {
    if s.len() != 44
        || !s.starts_with("0014")
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::Contract);
    }
    let script = ScriptBuf::from_hex(s).map_err(|_| Error::Contract)?;
    if !script.is_p2wpkh() {
        return Err(Error::Contract);
    }
    Ok(script)
}

fn validated_leg(
    raw: Leg,
    secret_hash: [u8; 32],
    max_money: u64,
    dust: u64,
) -> Result<ValidatedLeg, Error> {
    hex32(&raw.chain_profile)?;
    hex32(&raw.asset_profile)?;
    let amount = number(&raw.amount)?;
    let fee_cap = number(&raw.fee_cap)?;
    let min_net_amount = number(&raw.min_net_amount)?;
    let cpfp_reserve = number(&raw.cpfp_reserve)?;
    let locktime = u32::try_from(number(&raw.refund_locktime)?).map_err(|_| Error::Contract)?;
    if amount == 0
        || amount > max_money
        || amount.checked_sub(fee_cap).ok_or(Error::Contract)? < min_net_amount
        || min_net_amount <= dust
        || cpfp_reserve == 0
    {
        return Err(Error::Contract);
    }
    let redeem = PublicKey::from_str(&raw.redeem_pubkey).map_err(|_| Error::Contract)?;
    let refund = PublicKey::from_str(&raw.refund_pubkey).map_err(|_| Error::Contract)?;
    if raw.redeem_pubkey.len() != 66
        || raw.refund_pubkey.len() != 66
        || raw.redeem_pubkey != redeem.to_string()
        || raw.refund_pubkey != refund.to_string()
    {
        return Err(Error::Contract);
    }
    Ok(ValidatedLeg {
        chain_profile: raw.chain_profile,
        asset_profile: raw.asset_profile,
        amount,
        htlc: Htlc::new(secret_hash, redeem, refund, locktime)?,
        payout_script: script(&raw.payout_script)?,
        refund_script: script(&raw.refund_script)?,
        fee_cap,
        min_net_amount,
        cpfp_reserve,
    })
}

fn checked_sum(values: &[u64]) -> Result<u64, Error> {
    values
        .iter()
        .try_fold(0u64, |sum, x| sum.checked_add(*x).ok_or(Error::Contract))
}

fn budget(chain: &RiskChain) -> Result<(u64, u64, u64, u64, u64), Error> {
    if u32::try_from(number(&chain.min_confirmations)?).map_err(|_| Error::Contract)? == 0
        || number(&chain.confirmation_budget_seconds)? == 0
        || number(&chain.observation_budget_seconds)? == 0
        || !matches!(
            chain.required_observation.as_str(),
            "mempool" | "confirmed-only"
        )
    {
        return Err(Error::Contract);
    }
    number(&chain.min_chainwork_delta)?;
    Ok((
        number(&chain.mtp_advance_seconds)?,
        number(&chain.mtp_lag_seconds)?,
        number(&chain.confirmation_budget_seconds)?,
        number(&chain.observation_budget_seconds)?,
        checked_sum(&[
            number(&chain.reorg_margin_seconds)?,
            number(&chain.fee_bump_margin_seconds)?,
        ])?,
    ))
}

/// Checks SettlementTerms syntax, cross-chain mapping, identifiers, and declared timing budgets.
/// The caller must separately verify signed ORDER/TAKE/ACCEPT, local profile approval, keys,
/// chain observations, READY and funding-input isolation before authorizing a funds action.
pub fn validate_agreement(
    raw: &[u8],
    agreement_id: &str,
    approval: &AgreementApproval<'_>,
) -> Result<ValidatedAgreement, Error> {
    let value = purity_wire::parse_strict(raw).map_err(|_| Error::Contract)?;
    let calculated =
        purity_wire::digest("Purity/Settlement/v1", &value).map_err(|_| Error::Contract)?;
    if hex32(agreement_id).is_err() || calculated != agreement_id {
        return Err(Error::Contract);
    }
    let t: Terms = serde_json::from_value(value.clone()).map_err(|_| Error::Contract)?;
    if t.terms_version != "1"
        || t.swap_version != "1"
        || t.template_id != "p2wsh-sha256-cltv-v1"
        || t.secret_size != "32"
        || t.risk.policy_version != "test-v1"
        || t.context != *approval.context
        || t.order_id != approval.order_id
        || t.take_id != approval.take_id
        || t.maker_pubkey != approval.maker_pubkey
        || t.taker_pubkey != approval.taker_pubkey
        || t.initiator_party != approval.initiator_party
        || !matches!(t.initiator_party.as_str(), "maker" | "taker")
        || t.maker_pubkey == t.taker_pubkey
    {
        return Err(Error::Contract);
    }
    for s in [
        &t.order_id,
        &t.take_id,
        &t.trade_id,
        &t.maker_pubkey,
        &t.taker_pubkey,
    ] {
        hex32(s)?;
    }
    for key in [&t.maker_pubkey, &t.taker_pubkey] {
        XOnlyPublicKey::from_str(key).map_err(|_| Error::Contract)?;
    }
    let mut trade_data = Vec::with_capacity(96);
    trade_data.extend(hex32(&t.order_id)?);
    trade_data.extend(hex32(&t.take_id)?);
    trade_data.extend(hex32(approval.accept_nonce)?);
    if hex::encode(purity_wire::tagged("Purity/Trade/v1", &trade_data)) != t.trade_id {
        return Err(Error::Contract);
    }
    let context = t.context.as_object().ok_or(Error::Contract)?;
    if context.len() != 6
        || t.context["context_version"] != "1"
        || purity_wire::validate_market_assets(&t.context).is_err()
    {
        return Err(Error::Contract);
    }
    for name in [
        "base_asset_profile",
        "quote_asset_profile",
        "base_chain_profile",
        "quote_chain_profile",
    ] {
        hex32(t.context[name].as_str().ok_or(Error::Contract)?)?;
    }
    if t.context["base_chain_profile"] == t.context["quote_chain_profile"]
        || t.context["base_asset_profile"] == t.context["quote_asset_profile"]
    {
        return Err(Error::Contract);
    }
    let base_chain = t.context["base_chain_profile"]
        .as_str()
        .ok_or(Error::Contract)?;
    let base_asset = t.context["base_asset_profile"]
        .as_str()
        .ok_or(Error::Contract)?;
    let quote_chain = t.context["quote_chain_profile"]
        .as_str()
        .ok_or(Error::Contract)?;
    let quote_asset = t.context["quote_asset_profile"]
        .as_str()
        .ok_or(Error::Contract)?;
    let first_is_base = t.first.chain_profile == base_chain && t.first.asset_profile == base_asset;
    let first_is_quote =
        t.first.chain_profile == quote_chain && t.first.asset_profile == quote_asset;
    let second_is_base =
        t.second.chain_profile == base_chain && t.second.asset_profile == base_asset;
    let second_is_quote =
        t.second.chain_profile == quote_chain && t.second.asset_profile == quote_asset;
    if !(first_is_base && second_is_quote || first_is_quote && second_is_base) {
        return Err(Error::Contract);
    }
    let maker_pays_base = match approval.maker_side {
        "SELL" => true,
        "BUY" => false,
        _ => return Err(Error::Contract),
    };
    if first_is_base != (maker_pays_base == (t.initiator_party == "maker")) {
        return Err(Error::Contract);
    }
    let secret_hash = hex32(&t.secret_hash)?;
    let first = validated_leg(
        t.first,
        secret_hash,
        if first_is_base {
            approval.base_max_money
        } else {
            approval.quote_max_money
        },
        if first_is_base {
            approval.base_dust
        } else {
            approval.quote_dust
        },
    )?;
    let second = validated_leg(
        t.second,
        secret_hash,
        if second_is_base {
            approval.base_max_money
        } else {
            approval.quote_max_money
        },
        if second_is_base {
            approval.base_dust
        } else {
            approval.quote_dust
        },
    )?;
    if first.amount
        != if first_is_base {
            approval.base_amount
        } else {
            approval.quote_amount
        }
        || second.amount
            != if second_is_base {
                approval.base_amount
            } else {
                approval.quote_amount
            }
    {
        return Err(Error::Contract);
    }
    let keys = [
        first.htlc.redeem,
        first.htlc.refund,
        second.htlc.redeem,
        second.htlc.refund,
    ];
    if keys
        .iter()
        .enumerate()
        .any(|(i, key)| keys[i + 1..].contains(key))
    {
        return Err(Error::Contract);
    }
    let first_lock = u64::from(first.htlc.locktime);
    let second_lock = u64::from(second.htlc.locktime);
    if first_lock <= second_lock {
        return Err(Error::Contract);
    }
    let first_funding_utc = number(&t.deadlines.first_funding_utc)?;
    let second_funding_utc = number(&t.deadlines.second_funding_utc)?;
    let latest_reveal_utc = number(&t.deadlines.latest_reveal_utc)?;
    if first_funding_utc == 0
        || !(first_funding_utc < second_funding_utc && second_funding_utc < latest_reveal_utc)
        || t.risk.chains.len() != 2
    {
        return Err(Error::Contract);
    }
    let mut risks = t.risk.chains;
    if risks[0].chain_profile >= risks[1].chain_profile {
        return Err(Error::Contract);
    }
    if risks
        .iter()
        .any(|r| r.chain_profile != first.chain_profile && r.chain_profile != second.chain_profile)
    {
        return Err(Error::Contract);
    }
    let first_risk = risks.remove(if risks[0].chain_profile == first.chain_profile {
        0
    } else {
        1
    });
    let second_risk = risks.remove(0);
    let (first_advance, _, first_confirm, _, first_margin) = budget(&first_risk)?;
    let first_min_confirmations = number(&first_risk.min_confirmations)?;
    let first_min_chainwork_delta = number(&first_risk.min_chainwork_delta)?;
    let (second_advance, second_lag, second_confirm, second_observe, second_margin) =
        budget(&second_risk)?;
    let first_mtp_headroom_seconds = checked_sum(&[first_confirm, first_margin, second_observe])?;
    let second_mtp_headroom_seconds = checked_sum(&[second_confirm, second_margin])?;
    let uncertainty = number(&t.risk.clock_uncertainty_seconds)?;
    let earliest_first = first_lock
        .checked_sub(checked_sum(&[first_advance, uncertainty])?)
        .ok_or(Error::Contract)?;
    let earliest_second = second_lock
        .checked_sub(checked_sum(&[second_advance, uncertainty])?)
        .ok_or(Error::Contract)?;
    if checked_sum(&[latest_reveal_utc, second_confirm, second_margin])? >= earliest_second
        || checked_sum(&[
            latest_reveal_utc,
            second_observe,
            first_confirm,
            first_margin,
        ])? >= earliest_first
        || first_lock - second_lock
            <= checked_sum(&[
                second_lag,
                first_advance,
                second_observe,
                first_confirm,
                first_margin,
                uncertainty,
            ])?
    {
        return Err(Error::Contract);
    }
    Ok(ValidatedAgreement {
        agreement_id: calculated,
        trade_id: t.trade_id,
        first,
        second,
        first_funding_utc,
        second_funding_utc,
        latest_reveal_utc,
        earliest_first_refund_utc: earliest_first,
        earliest_second_refund_utc: earliest_second,
        first_min_confirmations,
        first_min_chainwork_delta,
        first_requires_mempool: first_risk.required_observation == "mempool",
        second_requires_mempool: second_risk.required_observation == "mempool",
        first_requires_replacement: first_risk.require_replacement,
        second_requires_replacement: second_risk.require_replacement,
        first_mtp_headroom_seconds,
        second_mtp_headroom_seconds,
        terms: value,
    })
}

/// Enforces the signed taker's constraints after validating the exact ACCEPT terms.
/// The order layer still checks price arithmetic, inventory, and acceptance races.
pub fn validate_signed_agreement(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    accept: &purity_wire::VerifiedEvent,
    assets: &ApprovedAssetLimits<'_>,
) -> Result<SignedAgreement, Error> {
    let approval = AgreementApproval::from_events(order, take, accept, assets)?;
    let accepted = &accept.value()["payload"];
    let terms = &accepted["settlement"];
    let agreement_id = accepted["agreement_id"].as_str().ok_or(Error::Contract)?;
    let validated = validate_agreement(
        &serde_json::to_vec(terms).map_err(|_| Error::Contract)?,
        agreement_id,
        &approval,
    )?;
    let constraints = &take.value()["payload"]["constraints"];
    let capabilities = &order.value()["payload"]["capabilities"];
    if constraints["risk"] != terms["risk"]
        || !capabilities["swap_versions"]
            .as_array()
            .ok_or(Error::Contract)?
            .contains(&terms["swap_version"])
        || !capabilities["template_ids"]
            .as_array()
            .ok_or(Error::Contract)?
            .contains(&terms["template_id"])
        || !constraints["swap_versions"]
            .as_array()
            .ok_or(Error::Contract)?
            .contains(&terms["swap_version"])
        || !constraints["template_ids"]
            .as_array()
            .ok_or(Error::Contract)?
            .contains(&terms["template_id"])
    {
        return Err(Error::Contract);
    }
    let number_field = |value: &Value| purity_wire::uint(value).map_err(|_| Error::Contract);
    let gap = u64::from(validated.first.htlc.locktime - validated.second.htlc.locktime);
    if gap < number_field(&constraints["min_lock_gap"])?
        || gap > number_field(&constraints["max_lock_gap"])?
        || validated.first_funding_utc > number_field(&constraints["latest_first_funding_utc"])?
        || validated.second_funding_utc > number_field(&constraints["latest_second_funding_utc"])?
        || validated.latest_reveal_utc > number_field(&constraints["latest_reveal_utc"])?
        || number_field(&accepted["reservation_deadline"])?
            <= number_field(&accept.value()["created_at"])?
        || number_field(&accepted["reservation_deadline"])? >= validated.first_funding_utc
    {
        return Err(Error::Contract);
    }
    let mut profiles = [
        validated.first.chain_profile.as_str(),
        validated.second.chain_profile.as_str(),
    ];
    profiles.sort_unstable();
    for entries in [
        &take.value()["payload"]["keysets"],
        &take.value()["payload"]["destinations"],
        &constraints["fees"],
    ] {
        let list = entries.as_array().ok_or(Error::Contract)?;
        if list.len() != 2
            || list[0]["chain_profile"] != profiles[0]
            || list[1]["chain_profile"] != profiles[1]
        {
            return Err(Error::Contract);
        }
    }
    let maker_initiates = approval.initiator_party == "maker";
    for (leg, taker_funds) in [
        (&validated.first, !maker_initiates),
        (&validated.second, maker_initiates),
    ] {
        let lookup = |field: &str| -> Result<&Value, Error> {
            take.value()["payload"][field]
                .as_array()
                .ok_or(Error::Contract)?
                .iter()
                .find(|entry| entry["chain_profile"] == leg.chain_profile)
                .ok_or(Error::Contract)
        };
        let keyset = lookup("keysets")?;
        let destination = lookup("destinations")?;
        let fee = constraints["fees"]
            .as_array()
            .ok_or(Error::Contract)?
            .iter()
            .find(|entry| entry["chain_profile"] == leg.chain_profile)
            .ok_or(Error::Contract)?;
        let leg_terms = if leg.chain_profile == validated.first.chain_profile {
            &terms["first"]
        } else {
            &terms["second"]
        };
        let (key_field, script_field) = if taker_funds {
            ("refund_pubkey", "refund_script")
        } else {
            ("redeem_pubkey", "payout_script")
        };
        if leg_terms[key_field] != keyset[key_field]
            || leg_terms[script_field] != destination[script_field]
            || leg.fee_cap > number_field(&fee["max_fee"])?
            || leg.min_net_amount < number_field(&fee["min_net_amount"])?
            || leg.cpfp_reserve < number_field(&fee["min_cpfp_reserve"])?
        {
            return Err(Error::Contract);
        }
    }
    let taker_secret = take.value()["payload"].get("secret_hash");
    if maker_initiates && taker_secret.is_some()
        || !maker_initiates && taker_secret != Some(&terms["secret_hash"])
    {
        return Err(Error::Contract);
    }
    Ok(SignedAgreement {
        validated,
        accept_event_id: accept.id().into(),
        network_context: accept.value()["network_context"]
            .as_str()
            .ok_or(Error::Contract)?
            .into(),
    })
}
