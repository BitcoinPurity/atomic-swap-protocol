use crate::history_input::HistoryInput;
use crate::{state::BrowserSwapState, swap::integer};
use bitcoin::{
    hashes::{sha256, Hash},
    secp256k1,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid negotiated browser swap")
}
fn decode<T: DeserializeOwned>(raw: &str) -> Result<T, JsValue> {
    let value = purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())?;
    serde_json::from_value(value).map_err(|_| invalid())
}
fn key(raw: &str) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    if raw.len() != 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    Ok(Zeroizing::new(crate::key32(raw)?))
}
fn public(raw: &str) -> Result<secp256k1::PublicKey, JsValue> {
    let bytes = key(raw)?;
    let secret = secp256k1::SecretKey::from_slice(bytes.as_slice()).map_err(|_| invalid())?;
    Ok(secp256k1::PublicKey::from_secret_key(
        &secp256k1::Secp256k1::new(),
        &secret,
    ))
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SwapKey {
    chain_profile: String,
    purpose: String,
    key_hex: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Material {
    identity_key_hex: String,
    encryption_key_hex: String,
    swap_keys: Vec<SwapKey>,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret_hex: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    format: String,
    source_kind: String,
    source_id: String,
    action_id: String,
    created_at_utc: String,
    source_json: String,
}
#[wasm_bindgen]
pub fn prepare_browser_negotiated_swap(
    kind: &str,
    source: &str,
    action: &str,
    material_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let (context_json, actor, source_id) = match kind {
        "maker" => {
            let selected: Value = decode(
                &crate::order_ledger::check_browser_maker_private_action(source, action, now_utc)?,
            )?;
            let selected_context: Value =
                decode(selected["context_json"].as_str().ok_or_else(invalid)?)?;
            let read = |name: &str| -> Result<Value, JsValue> {
                decode(selected_context[name].as_str().ok_or_else(invalid)?)
            };
            let order = read("order_json")?;
            (json!({"order":order,"take":read("take_json")?,"accept":decode::<Value>(selected["inner_json"].as_str().ok_or_else(invalid)?)?,"asset_limits":read("asset_limits_json")?,"now_utc":now_utc}).to_string(),
            selected_context["local_author_pubkey"].as_str().ok_or_else(invalid)?.to_owned(),order["event_id"].as_str().ok_or_else(invalid)?.to_owned())
        }
        "taker" => {
            let selected: Value = decode(
                &crate::order_messages::check_browser_taker_reply_current(source, now_utc)?,
            )?;
            let candidate = &selected["candidate"];
            if action
                != format!(
                    "{}:ACCEPT",
                    candidate["inner_event_id"].as_str().ok_or_else(invalid)?
                )
            {
                return Err(invalid());
            }
            let context = candidate["signed_context_json"]
                .as_str()
                .ok_or_else(invalid)?
                .to_owned();
            let value: Value = decode(&context)?;
            (
                context,
                value["take"]["author_pubkey"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .to_owned(),
                value["take"]["event_id"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .to_owned(),
            )
        }
        _ => return Err(invalid()),
    };
    let context: Value = decode(&context_json)?;
    let terms = &context["accept"]["payload"]["settlement"];
    if now
        >= integer(
            terms["deadlines"]["first_funding_utc"]
                .as_str()
                .ok_or_else(invalid)?,
        )?
    {
        return Err(invalid());
    }
    let control = BrowserSwapState::new(&context_json, &actor)?;
    let meta: Value = decode(&control.snapshot())?;
    let creator = meta["state"]["role"] == "Initiator";
    let input: Value = decode(material_json)?;
    let material: Material = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
    if input != serde_json::to_value(&material).map_err(|_| invalid())?
        || material.swap_keys.len() != 2
    {
        return Err(invalid());
    }
    let identity = public(&material.identity_key_hex)?
        .x_only_public_key()
        .0
        .to_string();
    let contact = &context[if kind == "maker" { "order" } else { "take" }]["payload"]["contact"];
    if identity != actor
        || purity_wire::private_key_id(&*key(&material.encryption_key_hex)?)
            .map_err(|_| invalid())?
            != contact["recipient_key_id"]
    {
        return Err(invalid());
    }
    for (i, name) in ["first", "second"].iter().enumerate() {
        let k = &material.swap_keys[i];
        let purpose = if creator == (i == 0) {
            "refund"
        } else {
            "redeem"
        };
        let public = public(&k.key_hex)?;
        if k.chain_profile != terms[*name]["chain_profile"]
            || k.purpose != purpose
            || public.to_string() != terms[*name][format!("{purpose}_pubkey")]
            || public.x_only_public_key().0.to_string() == identity
            || k.key_hex == material.encryption_key_hex
        {
            return Err(invalid());
        }
    }
    let mut private = json!({"signed_context_json":context_json,"local_author_pubkey":actor,
        "negotiation_binding":Binding {format:"purity-browser-negotiated-binding-v1".into(),source_kind:kind.into(),source_id,action_id:action.into(),created_at_utc:now_utc.into(),source_json:source.into()},
        "negotiation_keys":{"identity_key_hex":material.identity_key_hex,"encryption_key_hex":material.encryption_key_hex,"swap_keys":material.swap_keys}});
    if creator {
        let secret = material.secret_hex.as_ref().ok_or_else(invalid)?;
        if sha256::Hash::hash(key(secret)?.as_slice()).to_string() != terms["secret_hash"] {
            return Err(invalid());
        }
        if kind == "taker" {
            let intent: Value = decode(source)?;
            let original: Value = decode(
                intent["private_material_json"]
                    .as_str()
                    .ok_or_else(invalid)?,
            )?;
            if original["secret_hex"] != *secret {
                return Err(invalid());
            }
        }
        private["local_secret"] = json!({"secret_hash":terms["secret_hash"],"secret_hex":secret});
    } else if material.secret_hex.is_some() {
        return Err(invalid());
    }
    Ok(json!({"trade_id":meta["trade_id"],"agreement_id":meta["agreement_id"],"state":meta["state"],"private_material":private,"runtime":{},"outbox":[]}).to_string())
}

#[wasm_bindgen]
pub fn validate_browser_negotiated_binding(snapshot_json: &str) -> Result<String, JsValue> {
    validate_binding(HistoryInput::Raw(snapshot_json))
}
pub(super) fn validate_binding(input: HistoryInput<'_>) -> Result<String, JsValue> {
    let parsed = input.read(|raw| {
        #[cfg(test)]
        crate::history_input::note_parse(raw);
        purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
    })?;
    let snapshot = parsed.as_ref();
    let private = &snapshot["private_material"];
    let binding: Binding =
        serde_json::from_value(private["negotiation_binding"].clone()).map_err(|_| invalid())?;
    if binding.format != "purity-browser-negotiated-binding-v1" {
        return Err(invalid());
    }
    let mut material = private["negotiation_keys"].clone();
    if !material.is_object() {
        return Err(invalid());
    }
    if let Some(secret) = private.get("local_secret") {
        if secret.as_object().is_none_or(|o| o.len() != 2) {
            return Err(invalid());
        }
        material["secret_hex"] = secret["secret_hex"].clone();
    }
    let expected: Value = decode(&prepare_browser_negotiated_swap(
        &binding.source_kind,
        &binding.source_json,
        &binding.action_id,
        &material.to_string(),
        &binding.created_at_utc,
    )?)?;
    if snapshot["trade_id"] != expected["trade_id"]
        || snapshot["agreement_id"] != expected["agreement_id"]
        || snapshot["state"]["role"] != expected["state"]["role"]
        || expected["private_material"]
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .any(|(k, v)| private.get(k) != Some(v))
        || (private.get("local_secret").is_some()
            && expected["private_material"].get("local_secret").is_none())
    {
        return Err(invalid());
    }
    Ok(json!({"trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"funds_authorized":false,"secret_exposure_authorized":false}).to_string())
}
