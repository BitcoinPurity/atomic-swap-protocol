use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_signer::profile_ids;
use purity_order_protocol::{OrderView, ViewChange};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser order discovery")
}
fn historical(value: &Value, now: u64) -> Result<VerifiedEvent, JsValue> {
    let created = purity_wire::uint(&value["created_at"]).map_err(|_| invalid())?;
    if created > now {
        return Err(invalid());
    }
    verify(
        value.to_string().as_bytes(),
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
pub(super) fn local_market(profiles: &str, limits_json: &str) -> Result<LocalAssetLimits, JsValue> {
    let ids = profile_ids(profiles)?;
    let limits: LocalAssetLimits = decode(limits_json)?;
    let approved = limits.approved()?;
    let market = limits.market()?;
    let asset =
        |ticker: &str, chain: &str| -> Result<String, JsValue> {
            Ok(hex::encode(purity_wire::tagged("Purity/AssetProfile/v1", &purity_wire::canonical(
            &json!({"asset_version":"1","ticker":ticker,"chain_profile":chain,"decimals":"8"})
        ).map_err(|_| invalid())?)))
        };
    if approved.base_chain_profile != ids.1
        || approved.quote_chain_profile != ids.0
        || (approved.base_asset_profile != asset("BTC1", &ids.1)?
            && approved.base_asset_profile != asset("PUR", &ids.1)?)
        || approved.quote_asset_profile != asset("BTC", &ids.0)?
        || market.base_decimals() != 8
        || integer(
            decode::<Value>(limits_json)?["quote_decimals"]
                .as_str()
                .ok_or_else(invalid)?,
        )? != 8
    {
        return Err(invalid());
    }
    Ok(limits)
}

#[wasm_bindgen]
pub fn validate_browser_order_market(profiles: &str, limits: &str) -> Result<String, JsValue> {
    let l = local_market(profiles, limits)?;
    Ok(market_metadata(&l)?.to_string())
}

pub(super) fn market_metadata(l: &LocalAssetLimits) -> Result<Value, JsValue> {
    let a = l.approved()?;
    let asset = |ticker: &str| -> Result<String, JsValue> {
        purity_wire::digest("Purity/AssetProfile/v1", &json!({
            "asset_version":"1","ticker":ticker,"chain_profile":a.base_chain_profile,"decimals":"8"
        })).map_err(|_| invalid())
    };
    let market = if a.base_asset_profile == asset("BTC1")? {
        "BTC1/BTC"
    } else if a.base_asset_profile == asset("PUR")? {
        "PUR/BTC"
    } else {
        return Err(invalid());
    };
    let context = json!({"context_version":"1","market":market,"base_asset_profile":a.base_asset_profile,"quote_asset_profile":a.quote_asset_profile,"base_chain_profile":a.base_chain_profile,"quote_chain_profile":a.quote_chain_profile});
    let network = hex::encode(purity_wire::tagged(
        "Purity/NetworkContext/v1",
        &purity_wire::canonical(&context).map_err(|_| invalid())?,
    ));
    Ok(json!({"network_context":network,"context":context,"funds_authorized":false}))
}

#[wasm_bindgen]
pub fn project_browser_order(
    profiles: &str,
    limits: &str,
    order: &str,
    controls: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let limits = local_market(profiles, limits)?;
    project_order(&limits, order, controls, now_utc)
}

pub(super) fn project_order(
    limits: &LocalAssetLimits,
    order: &str,
    controls: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    if order.len() > 32768 || controls.len() > 4 * 1024 * 1024 {
        return Err(invalid());
    }
    let now = integer(now_utc)?;
    let approved = limits.approved()?;
    let market = limits.market()?;
    let root: Value = decode(order)?;
    let order = historical(&root, now)?;
    if root["payload"]["context"]["base_chain_profile"] != approved.base_chain_profile
        || root["payload"]["context"]["quote_chain_profile"] != approved.quote_chain_profile
    {
        return Err(invalid());
    }
    let mut view = OrderView::new(order.clone(), &market).map_err(|_| invalid())?;
    let raw: Vec<Value> = decode(controls)?;
    if raw.len() > 4096 {
        return Err(invalid());
    }
    let mut events = raw
        .iter()
        .map(|value| historical(value, now))
        .collect::<Result<Vec<_>, _>>()?;
    events.sort_by_key(|e| {
        (
            purity_wire::uint(&e.value()["payload"]["revision"]).unwrap_or(0),
            e.id().to_owned(),
        )
    });
    let mut remaining = root["payload"]["amount"].clone();
    let mut reserved = json!("0");
    let mut status = "OPEN".to_owned();
    let mut revision = json!("0");
    let mut missing = false;
    let mut conflict = false;
    let mut cancellation = false;
    for event in &events {
        if purity_wire::uint(&event.value()["created_at"]).map_err(|_| invalid())?
            < purity_wire::uint(&root["created_at"]).map_err(|_| invalid())?
        {
            return Err(invalid());
        }
        match view.apply(event).map_err(|_| invalid())? {
            ViewChange::Applied => {
                revision = event.value()["payload"]["revision"].clone();
                if event.kind() == "CANCEL" {
                    status = "CANCELLED".into();
                } else {
                    remaining = event.value()["payload"]["remaining_amount"].clone();
                    reserved = event.value()["payload"]["reserved_amount"].clone();
                    status = event.value()["payload"]["status"]
                        .as_str()
                        .ok_or_else(invalid)?
                        .into();
                }
            }
            ViewChange::Duplicate => {}
            ViewChange::MissingPredecessor => {
                missing = true;
                cancellation |= event.kind() == "CANCEL";
            }
            ViewChange::Equivocation => conflict = true,
        }
    }
    let expired = now >= purity_wire::uint(&root["expires_at"]).map_err(|_| invalid())?;
    let selectable = view.can_take(now) && !missing && !conflict && !cancellation;
    if conflict {
        status = "CONFLICT".into();
    } else if missing {
        status = if cancellation {
            "CANCEL_PENDING"
        } else {
            "MISSING_HISTORY"
        }
        .into();
    } else if expired && status != "CANCELLED" && status != "FILLED" {
        status = "EXPIRED".into();
    }
    let available = purity_wire::uint(&remaining)
        .map_err(|_| invalid())?
        .checked_sub(purity_wire::uint(&reserved).map_err(|_| invalid())?)
        .ok_or_else(invalid)?;
    Ok(json!({"order_id":order.id(),"revision":revision,"remaining_amount":remaining,"reserved_amount":reserved,
        "available_amount":available.to_string(),"status":status,"selectable":selectable,"funds_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn validate_browser_order_frame(raw: &str) -> Result<String, JsValue> {
    if raw.len() > 65536 {
        return Err(invalid());
    }
    let v = purity_wire::parse_strict(raw.as_bytes()).map_err(|_| invalid())?;
    let fields: &[&str] = match v["type"].as_str() {
        Some("SNAPSHOT_BEGIN" | "SNAPSHOT_END") => {
            &["type", "request_id", "subscription_id", "boundary_cursor"]
        }
        Some("SNAPSHOT_EVENT" | "EVENT") => {
            &["type", "request_id", "subscription_id", "cursor", "event"]
        }
        Some("ERROR") => &["type", "request_id", "code"],
        _ => return Err(invalid()),
    };
    let object = v.as_object().ok_or_else(invalid)?;
    if object.len() != fields.len() || fields.iter().any(|k| !object.contains_key(*k)) {
        return Err(invalid());
    }
    for k in fields.iter().filter(|k| **k != "event") {
        if !v[k].as_str().is_some_and(|s| {
            !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| (0x21..=0x7e).contains(&b))
        }) {
            return Err(invalid());
        }
    }
    if object.contains_key("event") && !v["event"].is_object() {
        return Err(invalid());
    }
    Ok(v.to_string())
}
