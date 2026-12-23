use crate::{
    funding::{electrum_browser_funding, validate_frozen_browser_funding, ElectrumFunding},
    swap::integer,
    transactions::{build_swap_spend, decode, transaction, verify_swap_spend_signature, Context},
};
use bitcoin::{consensus::serialize, OutPoint, Witness};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser refund review")
}

fn electrum_source(
    context: &str,
    frozen_request: &str,
    actor: &str,
    frozen_at: &str,
    source_json: &str,
    now: &str,
) -> Result<ElectrumFunding, JsValue> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Source {
        profile: String,
        proof: Value,
    }
    if source_json.len() > 16_200_000 {
        return Err(invalid());
    }
    let source: Source = serde_json::from_str(source_json).map_err(|_| invalid())?;
    let result = electrum_browser_funding(
        context,
        frozen_request,
        actor,
        frozen_at,
        &source.profile,
        &source.proof.to_string(),
        now,
    )?;
    if !result.unspent {
        return Err(invalid());
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    fee_sat: String,
    local_fee_cap: String,
    local_min_net_amount: String,
    signature_hex: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Parameters {
    fee_sat: String,
    local_fee_cap: String,
    local_min_net_amount: String,
}

fn refund_plan(
    context_json: &str,
    frozen: &Value,
    request: &Parameters,
    observation: &Value,
    mtp: u64,
    now: u64,
) -> Result<(purity_swap::SignedAgreement, Value, String, u64), JsValue> {
    let context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    let name = frozen["leg"].as_str().ok_or_else(invalid)?;
    let terms = agreement.validated();
    let leg = if name == "first" {
        terms.first()
    } else {
        terms.second()
    };
    for key in [
        "trade_id",
        "agreement_id",
        "accept_event_id",
        "local_author_pubkey",
        "leg",
        "txid",
        "wtxid",
    ] {
        if observation[key] != frozen[key] {
            return Err(invalid());
        }
    }
    let locktime =
        purity_wire::uint(&terms.terms()[name]["refund_locktime"]).map_err(|_| invalid())?;
    if observation["profile"] != frozen["chain_profile"]
        || observation["status"] != "confirmed_no_confirmed_spend"
        || observation["start_height"] != "1"
        || observation["funding"]["spend"] != Value::Null
        || observation["funding"]["txid"] != frozen["txid"]
        || observation["funding"]["vout"] != "0"
        || purity_wire::uint(&observation["funding"]["amount_sat"]).map_err(|_| invalid())?
            != leg.amount
        || observation["funding"]["script_pubkey"]
            != hex::encode(leg.htlc.script_pubkey().as_bytes())
        || observation["funds_authorized"] != false
        || observation["broadcast_authorized"] != false
        || observation["secret_exposure_authorized"] != false
        || integer(observation["checked_at_utc"].as_str().ok_or_else(invalid)?)? != now
        || now < integer(frozen["frozen_at_utc"].as_str().ok_or_else(invalid)?)?
        || now > integer(observation["expires_at_utc"].as_str().ok_or_else(invalid)?)?
        || mtp > u64::from(u32::MAX)
        || !leg.htlc.refund_available(mtp)
    {
        return Err(invalid());
    }
    let spend = json!({"leg":name,"branch":"refund","funding_txid":frozen["txid"],"funding_vout":"0",
        "fee_sat":request.fee_sat,"local_fee_cap":request.local_fee_cap,"local_min_net_amount":request.local_min_net_amount}).to_string();
    let built: Value =
        serde_json::from_str(&build_swap_spend(context_json, &spend)?).map_err(|_| invalid())?;
    Ok((agreement, built, spend, locktime))
}

fn record(
    context_json: &str,
    frozen: &Value,
    request_json: &str,
    observation: Value,
    mtp: u64,
    now: u64,
) -> Result<Value, JsValue> {
    let request: Request = decode(request_json)?;
    let parameters = Parameters {
        fee_sat: request.fee_sat.clone(),
        local_fee_cap: request.local_fee_cap.clone(),
        local_min_net_amount: request.local_min_net_amount.clone(),
    };
    let (agreement, built, spend, locktime) =
        refund_plan(context_json, frozen, &parameters, &observation, mtp, now)?;
    let leg = if frozen["leg"] == "first" {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    let unsigned = built["unsigned_tx_hex"].as_str().ok_or_else(invalid)?;
    let verified: Value = serde_json::from_str(&verify_swap_spend_signature(
        context_json,
        &spend,
        unsigned,
        &request.signature_hex,
    )?)
    .map_err(|_| invalid())?;
    let mut signed = transaction(unsigned)?;
    signed.input[0].witness = Witness::from_slice(&[
        hex::decode(verified["signature_hex"].as_str().ok_or_else(invalid)?)
            .map_err(|_| invalid())?,
        Vec::new(),
        leg.htlc.script().as_bytes().to_vec(),
    ]);
    let funding = transaction(frozen["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
    leg.htlc
        .verify_signed_spend(
            &signed,
            OutPoint::new(funding.compute_txid(), 0),
            &funding.output[0],
            true,
        )
        .map_err(|_| invalid())?;
    Ok(
        json!({"format":"purity-browser-refund-v1","frozen_funding_txid":frozen["txid"],"frozen_funding_wtxid":frozen["wtxid"],
        "frozen_at_utc":frozen["frozen_at_utc"],"request_json":request_json,"funding_observation":observation,
        "tip_mtp":mtp.to_string(),"refund_locktime":locktime.to_string(),"unsigned_tx_hex":unsigned,
        "signed_tx_hex":hex::encode(serialize(&signed)),"txid":signed.compute_txid().to_string(),"wtxid":signed.compute_wtxid().to_string(),
        "fee_sat":request.fee_sat,"vsize":signed.vsize().to_string(),"prepared_at_utc":now.to_string(),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}),
    )
}

#[wasm_bindgen]
pub struct BrowserRefundReview {
    record: Value,
}

#[wasm_bindgen]
impl BrowserRefundReview {
    pub fn from_electrum(
        context: &str,
        frozen_request: &str,
        actor: &str,
        frozen_at: &str,
        request: &str,
        source: &str,
        now: &str,
    ) -> Result<BrowserRefundReview, JsValue> {
        let result = electrum_source(context, frozen_request, actor, frozen_at, source, now)?;
        Ok(Self {
            record: record(
                context,
                &result.frozen,
                request,
                result.observation,
                result.mtp,
                integer(now)?,
            )?,
        })
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if now
            < integer(
                self.record["prepared_at_utc"]
                    .as_str()
                    .ok_or_else(invalid)?,
            )?
            || now
                > integer(
                    self.record["funding_observation"]["expires_at_utc"]
                        .as_str()
                        .ok_or_else(invalid)?,
                )?
        {
            return Err(invalid());
        }
        Ok(self.record.to_string())
    }
}

#[wasm_bindgen]
pub fn validate_browser_refund_record(
    context_json: &str,
    frozen_request_json: &str,
    actor: &str,
    frozen_at_utc: &str,
    record_json: &str,
) -> Result<String, JsValue> {
    let frozen: Value = serde_json::from_str(&validate_frozen_browser_funding(
        context_json,
        frozen_request_json,
        actor,
        frozen_at_utc,
    )?)
    .map_err(|_| invalid())?;
    let saved: Value = decode(record_json)?;
    let expected = record(
        context_json,
        &frozen,
        saved["request_json"].as_str().ok_or_else(invalid)?,
        saved["funding_observation"].clone(),
        integer(saved["tip_mtp"].as_str().ok_or_else(invalid)?)?,
        integer(saved["prepared_at_utc"].as_str().ok_or_else(invalid)?)?,
    )?;
    if saved != expected {
        return Err(invalid());
    }
    Ok(expected.to_string())
}

#[wasm_bindgen]
pub struct BrowserRefundPlan {
    plan: Value,
}

#[wasm_bindgen]
impl BrowserRefundPlan {
    pub fn from_electrum(
        context: &str,
        frozen_request: &str,
        actor: &str,
        frozen_at: &str,
        parameters: &str,
        source: &str,
        now: &str,
    ) -> Result<BrowserRefundPlan, JsValue> {
        let result = electrum_source(context, frozen_request, actor, frozen_at, source, now)?;
        Self::build(
            context,
            &result.frozen,
            parameters,
            result.observation,
            result.mtp,
            integer(now)?,
        )
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if now < integer(self.plan["prepared_at_utc"].as_str().ok_or_else(invalid)?)?
            || now > integer(self.plan["expires_at_utc"].as_str().ok_or_else(invalid)?)?
        {
            return Err(invalid());
        }
        Ok(self.plan.to_string())
    }
}

impl BrowserRefundPlan {
    fn build(
        context_json: &str,
        frozen: &Value,
        parameters_json: &str,
        observation: Value,
        mtp: u64,
        now: u64,
    ) -> Result<Self, JsValue> {
        let parameters: Parameters = decode(parameters_json)?;
        let (_agreement, template, spend, locktime) =
            refund_plan(context_json, frozen, &parameters, &observation, mtp, now)?;
        let expires = integer(observation["expires_at_utc"].as_str().ok_or_else(invalid)?)?
            .min(now.checked_add(30).ok_or_else(invalid)?);
        Ok(Self {
            plan: json!({"format":"purity-browser-refund-plan-v1", "frozen_funding_txid":frozen["txid"], "frozen_funding_wtxid":frozen["wtxid"], "frozen_at_utc":frozen["frozen_at_utc"],
            "parameters_json":parameters_json, "funding_observation":observation, "tip_mtp":mtp.to_string(), "refund_locktime":locktime.to_string(), "spend_request_json":spend, "template":template,
            "prepared_at_utc":now.to_string(), "expires_at_utc":expires.to_string(), "funds_authorized":false, "broadcast_authorized":false, "secret_exposure_authorized":false}),
        })
    }
}
