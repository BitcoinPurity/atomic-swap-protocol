use crate::{
    chain::bytes,
    network,
    recovery_contract::spend_semantics,
    risk::notice_binding,
    swap::integer,
    transactions::{
        decode, signet_market_for_context, verify_signet_signed_funding, Context, Funding,
    },
};
use bitcoin::{OutPoint, Transaction, Txid, Wtxid};
use purity_swap::{SignedAgreement, ValidatedLeg};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Signet contract funding binding")
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Binding {
    #[serde(rename = "notice")]
    Notice { leg: String, event: Value },
    #[serde(rename = "frozen")]
    Frozen {
        request_json: String,
        wallet_pubkey: String,
        signed_tx_hex: String,
        frozen_at_utc: String,
    },
}

pub(super) struct BoundContract {
    pub agreement: SignedAgreement,
    pub name: String,
    pub point: OutPoint,
    pub funding_wtxid: Option<Wtxid>,
    pub summary: Value,
}

pub(super) fn bind(
    chain: &str,
    context_json: &str,
    actor: &str,
    binding_json: &str,
    now_utc: &str,
) -> Result<BoundContract, JsValue> {
    let mut context: Context = decode(context_json)?;
    let market = signet_market_for_context(&context.order["network_context"])?;
    let now = integer(now_utc)?;
    if !matches!(chain, "bitcoin" | "purity")
        || context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
        || now < integer(&context.now_utc)?
    {
        return Err(invalid());
    }
    let agreement = context.agreement()?;
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == actor;
    if maker == (terms["taker_pubkey"] == actor) {
        return Err(invalid());
    }
    let (name, point, funding_wtxid, notice_id, frozen_at) = match decode(binding_json)? {
        Binding::Notice { leg, event } => {
            let txid = event["payload"]["txid"].as_str().ok_or_else(invalid)?;
            if bytes(txid, 32)?.len() != 32
                || purity_wire::uint(&event["payload"]["vout"]).map_err(|_| invalid())? != 0
                || !matches!(leg.as_str(), "first" | "second")
            {
                return Err(invalid());
            }
            let point = OutPoint::new(txid.parse::<Txid>().map_err(|_| invalid())?, 0);
            context.now_utc = now_utc.into();
            let id = notice_binding(&context, &agreement, &event, &leg, point)?;
            (leg, point, None, Some(id), None)
        }
        Binding::Frozen {
            request_json,
            wallet_pubkey,
            signed_tx_hex,
            frozen_at_utc,
        } => {
            if integer(&frozen_at_utc)? > now {
                return Err(invalid());
            }
            let request: Funding = decode(&request_json)?;
            let local_initiator = (terms["initiator_party"] == "maker") == maker;
            if !matches!(request.leg.as_str(), "first" | "second")
                || (request.leg == "first") != local_initiator
            {
                return Err(invalid());
            }
            context.now_utc = frozen_at_utc.clone();
            let verified: Value = decode(&verify_signet_signed_funding(
                chain,
                &serde_json::to_string(&context).map_err(|_| invalid())?,
                &request_json,
                &wallet_pubkey,
                &signed_tx_hex,
            )?)?;
            let point = OutPoint::new(
                verified["txid"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .parse()
                    .map_err(|_| invalid())?,
                0,
            );
            let wtxid = verified["wtxid"]
                .as_str()
                .ok_or_else(invalid)?
                .parse()
                .map_err(|_| invalid())?;
            (request.leg, point, Some(wtxid), None, Some(frozen_at_utc))
        }
    };
    let leg = if name == "first" {
        agreement.validated().first()
    } else {
        agreement.validated().second()
    };
    if market["profiles"][chain]["id"] != leg.chain_profile {
        return Err(invalid());
    }
    let summary = json!({"format":"purity-signet-contract-binding-v1","network":network::name(),"chain":chain,
        "trade_id":agreement.validated().trade_id(),"agreement_id":agreement.validated().agreement_id(),
        "accept_event_id":agreement.accept_event_id(),"local_author_pubkey":actor,"leg":name,
        "chain_profile":leg.chain_profile,"asset_profile":leg.asset_profile,
        "outpoint_txid":point.txid.to_string(),"outpoint_vout":"0",
        "funding_wtxid":funding_wtxid.map(|id: Wtxid| id.to_string()),"binding_type":if notice_id.is_some(){"notice"}else{"frozen"},
        "notice_event_id":notice_id,"frozen_at_utc":frozen_at,
        "amount_sat":leg.amount.to_string(),"script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()),
        "refund_locktime":terms[&name]["refund_locktime"],"fee_cap":leg.fee_cap.to_string(),"min_net_amount":leg.min_net_amount.to_string(),
        "ownership_verified":false,"funds_authorized":false,"broadcast_authorized":false,
        "secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(BoundContract {
        agreement,
        name,
        point,
        funding_wtxid,
        summary,
    })
}

#[wasm_bindgen]
pub fn verify_signet_contract_binding(
    chain: &str,
    context_json: &str,
    actor: &str,
    binding_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    Ok(bind(chain, context_json, actor, binding_json, now_utc)?
        .summary
        .to_string())
}

pub(super) fn checked_semantics(
    tx: &Transaction,
    point: OutPoint,
    leg: &ValidatedLeg,
    secret_hash: &Value,
    parent_mtp: u64,
) -> Option<Value> {
    let result = spend_semantics(tx, point, leg, secret_hash, parent_mtp);
    (result["agreed_payment"] == true).then_some(result)
}
