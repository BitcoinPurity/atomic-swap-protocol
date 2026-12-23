use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_orders::Entropy;
use crate::wallet_signer::encoded;
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid owned Signet order action")
}
struct OwnedLedger {
    value: Value,
    order: VerifiedEvent,
    limits: LocalAssetLimits,
}
fn owned_ledger(
    seed: &[u8],
    nonce: &[u8; 32],
    raw: &str,
    now: &str,
) -> Result<OwnedLedger, JsValue> {
    if seed.len() != 32 || *nonce == [0; 32] {
        return Err(invalid());
    }
    let ledger: Value = decode(&crate::order_ledger::validate_browser_order_ledger(
        raw, now,
    )?)?;
    let order = verify(
        ledger["order_json"]
            .as_str()
            .ok_or_else(invalid)?
            .as_bytes(),
        VerifyTime {
            now: integer(now)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let market = crate::transactions::signet_market_for_context(&order.value()["network_context"])?;
    let limits: Value = decode(ledger["asset_limits_json"].as_str().ok_or_else(invalid)?)?;
    let public = crate::wallet::signet_swap_public(seed, nonce)?;
    let owner = public["identity_pubkey"].as_str().ok_or_else(invalid)?;
    if limits != market["asset_limits"]
        || order.value()["network_context"] != market["network_context"]
        || order.value()["payload"]["context"] != market["context"]
        || order.author() != owner
        || ledger["maker_pubkey"] != owner
        || order.value()["payload"]["contact"]
            != crate::wallet::signet_swap_mailbox(seed, nonce, owner)?.1
    {
        return Err(invalid());
    }
    Ok(OwnedLedger {
        value: ledger,
        order,
        limits: serde_json::from_value(limits).map_err(|_| invalid())?,
    })
}
fn deadline(raw: &str, now: &str, limits: &[u64]) -> Result<(), JsValue> {
    let expiry = integer(raw)?;
    if expiry <= integer(now)? || limits.iter().any(|limit| expiry > *limit) {
        return Err(invalid());
    }
    Ok(())
}
fn reason(raw: &str) -> Result<(), JsValue> {
    if raw.is_empty()
        || raw.len() > 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(invalid());
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(tag = "message_type", deny_unknown_fields)]
enum ControlDraft {
    #[serde(rename = "ORDER_UPDATE")]
    Update { expires_at: String },
    #[serde(rename = "CANCEL")]
    Cancel {
        expires_at: String,
        reason_code: String,
    },
}

#[wasm_bindgen]
pub fn prepare_signet_order_control(
    seed: Vec<u8>,
    order_nonce: &str,
    ledger_json: &str,
    draft_json: &str,
    event_nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let parent = encoded(order_nonce)?;
    encoded(event_nonce)?;
    let owned = owned_ledger(&seed, &parent, ledger_json, now_utc)?;
    if owned.value["closed"] != false {
        return Err(invalid());
    }
    let draft: ControlDraft = decode(draft_json)?;
    let (kind, expiry) = match &draft {
        ControlDraft::Update { expires_at } => ("ORDER_UPDATE", expires_at),
        ControlDraft::Cancel { expires_at, .. } => ("CANCEL", expires_at),
    };
    deadline(
        expiry,
        now_utc,
        &[purity_wire::uint(&owned.order.value()["expires_at"]).map_err(|_| invalid())?],
    )?;
    let mut revision = 0u64;
    let mut previous = owned.order.id().to_owned();
    for entry in owned.value["entries"].as_array().ok_or_else(invalid)? {
        if entry["kind"] == "Control" {
            let control: Value = decode(entry["event_json"].as_str().ok_or_else(invalid)?)?;
            revision = purity_wire::uint(&control["payload"]["revision"]).map_err(|_| invalid())?;
            previous = control["event_id"].as_str().ok_or_else(invalid)?.to_owned();
        }
    }
    let mut payload = json!({"order_id":owned.order.id(),"revision":revision.checked_add(1).ok_or_else(invalid)?.to_string(),"previous_update_id":previous});
    match &draft {
        ControlDraft::Cancel { reason_code, .. } => {
            reason(reason_code)?;
            payload["reason_code"] = reason_code.clone().into();
        }
        ControlDraft::Update { .. } => {
            let remaining =
                purity_wire::uint(&owned.value["remaining_amount"]).map_err(|_| invalid())?;
            let reserved =
                purity_wire::uint(&owned.value["reserved_amount"]).map_err(|_| invalid())?;
            let initial = purity_wire::uint(&owned.order.value()["payload"]["amount"])
                .map_err(|_| invalid())?;
            payload["remaining_amount"] = owned.value["remaining_amount"].clone();
            payload["reserved_amount"] = owned.value["reserved_amount"].clone();
            payload["status"] = json!(if remaining == 0 {
                "FILLED"
            } else if reserved == remaining {
                "RESERVED"
            } else if remaining < initial {
                "PARTIALLY_FILLED"
            } else {
                "OPEN"
            });
        }
    }
    let body = json!({"protocol":"purity-order","protocol_version":"1","message_type":kind,"network_context":owned.order.value()["network_context"],
        "author_pubkey":owned.order.author(),"created_at":now_utc,"expires_at":expiry,"nonce":event_nonce,"extensions":[],"payload":payload});
    purity_wire::validate_unsigned(
        &body,
        VerifyTime {
            now: integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(json!({"body":body,"funds_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_order_control(
    seed: Vec<u8>,
    order_nonce: &str,
    ledger_json: &str,
    draft_json: &str,
    entropy_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy: Entropy = decode(entropy_json)?;
    let parent = encoded(order_nonce)?;
    let prepared = prepare_signet_order_control(
        seed.to_vec(),
        order_nonce,
        ledger_json,
        draft_json,
        &entropy.nonce,
        now_utc,
    )?;
    let signed = crate::signet_negotiation::sign(&prepared, &seed, &parent, &entropy, now_utc)?;
    crate::order_ledger::prepare_browser_order_control(ledger_json, &signed, now_utc)?;
    Ok(signed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RejectDraft {
    reason_code: String,
    expires_at: String,
}

#[wasm_bindgen]
pub fn prepare_signet_reject(
    seed: Vec<u8>,
    order_nonce: &str,
    ledger_json: &str,
    take_json: &str,
    draft_json: &str,
    event_nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let parent = encoded(order_nonce)?;
    encoded(event_nonce)?;
    let owned = owned_ledger(&seed, &parent, ledger_json, now_utc)?;
    let time = VerifyTime {
        now: integer(now_utc)?,
        future_tolerance: 0,
    };
    let take = verify(take_json.as_bytes(), time).map_err(|_| invalid())?;
    purity_order_protocol::validate_take(&owned.order, &take, &owned.limits.market()?)
        .map_err(|_| invalid())?;
    for keys in take.value()["payload"]["keysets"]
        .as_array()
        .ok_or_else(invalid)?
    {
        for name in ["redeem_pubkey", "refund_pubkey"] {
            let key =
                hex::decode(keys[name].as_str().ok_or_else(invalid)?).map_err(|_| invalid())?;
            if key.len() != 33 {
                return Err(invalid());
            }
            bitcoin::PublicKey::from_slice(&key).map_err(|_| invalid())?;
        }
    }
    for entry in owned.value["entries"].as_array().ok_or_else(invalid)? {
        if entry["kind"] == "Accept" {
            let previous: Value = decode(entry["take_json"].as_str().ok_or_else(invalid)?)?;
            if previous["event_id"] == take.id() {
                return Err(invalid());
            }
        }
    }
    let draft: RejectDraft = decode(draft_json)?;
    reason(&draft.reason_code)?;
    deadline(
        &draft.expires_at,
        now_utc,
        &[
            purity_wire::uint(&owned.order.value()["expires_at"]).map_err(|_| invalid())?,
            purity_wire::uint(&take.value()["expires_at"]).map_err(|_| invalid())?,
        ],
    )?;
    let body = json!({"protocol":"purity-order","protocol_version":"1","message_type":"REJECT","network_context":owned.order.value()["network_context"],
        "author_pubkey":owned.order.author(),"created_at":now_utc,"expires_at":draft.expires_at,"nonce":event_nonce,"extensions":[],
        "payload":{"order_id":owned.order.id(),"take_id":take.id(),"reason_code":draft.reason_code}});
    purity_wire::validate_unsigned(&body, time).map_err(|_| invalid())?;
    Ok(json!({"body":body,"funds_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_reject(
    seed: Vec<u8>,
    order_nonce: &str,
    ledger_json: &str,
    take_json: &str,
    draft_json: &str,
    entropy_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy: Entropy = decode(entropy_json)?;
    let parent = encoded(order_nonce)?;
    let prepared = prepare_signet_reject(
        seed.to_vec(),
        order_nonce,
        ledger_json,
        take_json,
        draft_json,
        &entropy.nonce,
        now_utc,
    )?;
    let signed = crate::signet_negotiation::sign(&prepared, &seed, &parent, &entropy, now_utc)?;
    let owned = owned_ledger(&seed, &parent, ledger_json, now_utc)?;
    let time = VerifyTime {
        now: integer(now_utc)?,
        future_tolerance: 0,
    };
    let take = verify(take_json.as_bytes(), time).map_err(|_| invalid())?;
    let reject = verify(signed.as_bytes(), time).map_err(|_| invalid())?;
    purity_order_protocol::validate_reject(&owned.order, &take, &reject).map_err(|_| invalid())?;
    Ok(signed)
}
