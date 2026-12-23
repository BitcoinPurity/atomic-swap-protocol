use purity_swap::{ApprovedAssetLimits, SignedAgreement, ValidatedLeg};
use purity_wire::{verify, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LocalAssetLimits {
    base_asset_profile: String,
    quote_asset_profile: String,
    base_chain_profile: String,
    quote_chain_profile: String,
    base_decimals: String,
    quote_decimals: String,
    base_max_money: String,
    quote_max_money: String,
    base_dust: String,
    quote_dust: String,
}

pub(super) fn integer(value: &str) -> Result<u64, JsValue> {
    purity_wire::uint(&Value::String(value.into()))
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

impl LocalAssetLimits {
    pub(super) fn market(&self) -> Result<purity_order_protocol::MarketLimits, JsValue> {
        purity_order_protocol::MarketLimits::new(
            &self.base_asset_profile,
            integer(&self.base_decimals)?
                .try_into()
                .map_err(|_| JsValue::from_str("invalid base decimals"))?,
            integer(&self.base_max_money)?,
            &self.quote_asset_profile,
            integer(&self.quote_decimals)?
                .try_into()
                .map_err(|_| JsValue::from_str("invalid quote decimals"))?,
            integer(&self.quote_max_money)?,
        )
        .map_err(|error| JsValue::from_str(&error.to_string()))
    }
    pub(super) fn approved(&self) -> Result<ApprovedAssetLimits<'_>, JsValue> {
        Ok(ApprovedAssetLimits {
            base_asset_profile: &self.base_asset_profile,
            quote_asset_profile: &self.quote_asset_profile,
            base_chain_profile: &self.base_chain_profile,
            quote_chain_profile: &self.quote_chain_profile,
            base_max_money: integer(&self.base_max_money)?,
            quote_max_money: integer(&self.quote_max_money)?,
            base_dust: integer(&self.base_dust)?,
            quote_dust: integer(&self.quote_dust)?,
        })
    }
}

pub(super) fn signed_agreement(
    order: &str,
    take: &str,
    accept: &str,
    assets: &str,
    now: u64,
) -> Result<SignedAgreement, JsValue> {
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let events = [order, take, accept]
        .map(|raw| verify(raw.as_bytes(), time))
        .into_iter()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let raw = purity_wire::parse_strict(assets.as_bytes())
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let limits: LocalAssetLimits =
        serde_json::from_value(raw).map_err(|_| JsValue::from_str("invalid local asset limits"))?;
    let approved = limits.approved()?;
    let market = limits.market()?;
    purity_order_protocol::validate_take(&events[0], &events[1], &market)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    purity_swap::validate_signed_agreement(&events[0], &events[1], &events[2], &approved)
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

fn leg(leg: &ValidatedLeg) -> Value {
    json!({
        "chain_profile": leg.chain_profile,
        "asset_profile": leg.asset_profile,
        "amount": leg.amount.to_string(),
        "witness_script": hex::encode(leg.htlc.script().as_bytes()),
        "script_pubkey": hex::encode(leg.htlc.script_pubkey().as_bytes()),
    })
}

#[wasm_bindgen]
pub fn validate_swap_agreement(
    order_json: &str,
    take_json: &str,
    accept_json: &str,
    asset_limits_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let agreement = signed_agreement(
        order_json,
        take_json,
        accept_json,
        asset_limits_json,
        integer(now_utc)?,
    )?;
    let validated = agreement.validated();
    Ok(json!({
        "trade_id": validated.trade_id(),
        "agreement_id": validated.agreement_id(),
        "accept_event_id": agreement.accept_event_id(),
        "terms": validated.terms(),
        "first": leg(validated.first()),
        "second": leg(validated.second()),
    })
    .to_string())
}

#[wasm_bindgen]
pub fn validate_swap_ready_pair(
    order_json: &str,
    take_json: &str,
    accept_json: &str,
    asset_limits_json: &str,
    initiator_ready_json: &str,
    participant_ready_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let agreement = signed_agreement(order_json, take_json, accept_json, asset_limits_json, now)?;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let initiator = verify(initiator_ready_json.as_bytes(), time)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let participant = verify(participant_ready_json.as_bytes(), time)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let pair = agreement
        .validate_ready_pair(&initiator, &participant, now)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    Ok(json!({
        "trade_id": pair.trade_id(),
        "agreement_id": pair.agreement_id(),
        "initiator_ready_event_id": pair.initiator_event_id(),
        "participant_ready_event_id": pair.participant_event_id(),
        "checked_at_utc": now.to_string(),
    })
    .to_string())
}
