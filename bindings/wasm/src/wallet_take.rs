use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_orders::{contact, Contact, Entropy};
use crate::wallet_signer::encoded;
use bitcoin::{PublicKey, ScriptBuf};
use purity_order_protocol::Price;
use purity_wire::{verify, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use std::str::FromStr;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid local wallet TAKE")
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    observed_revision: String,
    fill_amount: String,
    expires_at: String,
    constraints: Value,
}
fn point(value: &Value) -> Result<PublicKey, JsValue> {
    let raw = value.as_str().ok_or_else(invalid)?;
    if raw.len() != 66 || !(raw.as_bytes().starts_with(b"02") || raw.as_bytes().starts_with(b"03"))
    {
        return Err(invalid());
    }
    let key = PublicKey::from_str(raw).map_err(|_| invalid())?;
    if key.to_string() != raw {
        return Err(invalid());
    }
    Ok(key)
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_take(
    profiles: &str,
    limits: &str,
    session: &str,
    order: &str,
    controls: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let limits = crate::order_discovery::local_market(profiles, limits)?;
    prepare_take(
        &limits, session, order, controls, draft, nonce, now_utc, "regtest",
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn prepare_take(
    l: &LocalAssetLimits,
    session: &str,
    order: &str,
    controls: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
    network: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let market = crate::order_discovery::market_metadata(l)?;
    let view: Value = decode(&crate::order_discovery::project_order(
        l, order, controls, now_utc,
    )?)?;
    let d: Draft = decode(draft)?;
    let approved = l.approved()?;
    let ids = (approved.quote_chain_profile, approved.base_chain_profile);
    let o = verify(
        order.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let v: Value = decode(session)?;
    let expiry = integer(&d.expires_at)?;
    let first =
        purity_wire::uint(&d.constraints["latest_first_funding_utc"]).map_err(|_| invalid())?;
    if view["selectable"] != true
        || d.observed_revision != view["revision"]
        || market["network_context"] != o.value()["network_context"]
        || expiry <= now
        || expiry > purity_wire::uint(&o.value()["expires_at"]).map_err(|_| invalid())?
        || expiry > first
        || first <= now
        || v["format"] != "purity-wallet-signer-public-v1"
        || v.get("maker_origin").is_some()
        || v["funds_authorized"] != false
        || v["signing_authorized"] != false
        || v["broadcast_authorized"] != false
        || v["network"] != network
        || v["identity_pubkey"] == o.value()["author_pubkey"]
    {
        return Err(invalid());
    }
    encoded(nonce)?;
    encoded(v["session_id"].as_str().ok_or_else(invalid)?)?;
    let owner = v["identity_pubkey"].as_str().ok_or_else(invalid)?;
    let initiator = o.value()["payload"]["initiator_party"] == "taker";
    if v["role"]
        != if initiator {
            "Initiator"
        } else {
            "Participant"
        }
        || !initiator && v["secret_hash"] != Value::Null
    {
        return Err(invalid());
    }
    if initiator {
        encoded(v["secret_hash"].as_str().ok_or_else(invalid)?)?;
    }
    let c = &v["contact"];
    let expected_contact = contact(
        owner,
        c["encryption_pubkey"].as_str().ok_or_else(invalid)?,
        c["mailbox_salt"].as_str().ok_or_else(invalid)?,
    )?;
    if c != &expected_contact {
        return Err(invalid());
    }
    let p = &o.value()["payload"];
    let price = Price::new(
        purity_wire::uint(&p["price"]["N"]).map_err(|_| invalid())?,
        purity_wire::uint(&p["price"]["D"]).map_err(|_| invalid())?,
        8,
    )
    .map_err(|_| invalid())?;
    let fill = integer(&d.fill_amount)?;
    let step = u64::try_from(price.step()).map_err(|_| invalid())?;
    let remaining = purity_wire::uint(&view["remaining_amount"]).map_err(|_| invalid())?;
    let reserved = purity_wire::uint(&view["reserved_amount"]).map_err(|_| invalid())?;
    if fill == 0
        || fill > remaining - reserved
        || !fill.is_multiple_of(step)
        || fill < purity_wire::uint(&p["min_fill"]).map_err(|_| invalid())?
            && !(fill == remaining && reserved == 0)
    {
        return Err(invalid());
    }
    let quote = price.quote(fill).map_err(|_| invalid())?;
    let mut keys = Vec::new();
    let mut destinations = Vec::new();
    for (asset, id) in [("bitcoin", ids.0), ("purity", ids.1)] {
        let a = &v[asset];
        let funding = point(&a["pubkey"])?;
        let redeem = point(&a["redeem_pubkey"])?;
        let refund = point(&a["refund_pubkey"])?;
        let script = ScriptBuf::new_p2wpkh(&funding.wpubkey_hash().map_err(|_| invalid())?);
        if redeem == refund || a["script_pubkey"] != script.to_hex_string() {
            return Err(invalid());
        }
        keys.push(json!({"chain_profile":id,"redeem_pubkey":redeem.to_string(),"refund_pubkey":refund.to_string()}));
        destinations.push(json!({"chain_profile":id,"payout_script":a["script_pubkey"],"refund_script":a["script_pubkey"]}));
    }
    keys.sort_by_key(|k| k["chain_profile"].as_str().unwrap_or_default().to_owned());
    destinations.sort_by_key(|k| k["chain_profile"].as_str().unwrap_or_default().to_owned());
    let mut payload = json!({"order_id":o.id(),"observed_revision":d.observed_revision,"fill_amount":d.fill_amount,
        "base_amount":fill.to_string(),"quote_amount":quote.to_string(),"keysets":keys,"destinations":destinations,"contact":expected_contact,"constraints":d.constraints});
    if initiator {
        payload["secret_hash"] = v["secret_hash"].clone();
    }
    let body = json!({"protocol":"purity-order","protocol_version":"1","message_type":"TAKE","network_context":o.value()["network_context"],
        "author_pubkey":owner,"created_at":now_utc,"expires_at":d.expires_at,"nonce":nonce,"extensions":[],"payload":payload});
    purity_wire::validate_unsigned(
        &body,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let constraints = &body["payload"]["constraints"];
    let number = |v: &Value| purity_wire::uint(v).map_err(|_| invalid());
    if number(&constraints["min_lock_gap"])? > number(&constraints["max_lock_gap"])?
        || first >= number(&constraints["latest_second_funding_utc"])?
        || number(&constraints["latest_second_funding_utc"])?
            >= number(&constraints["latest_reveal_utc"])?
        || constraints["swap_versions"] != p["capabilities"]["swap_versions"]
        || constraints["template_ids"] != p["capabilities"]["template_ids"]
    {
        return Err(invalid());
    }
    for entries in [&constraints["fees"], &constraints["risk"]["chains"]] {
        let actual: Vec<&Value> = entries
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|e| &e["chain_profile"])
            .collect();
        let expected: Vec<&Value> = body["payload"]["keysets"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|e| &e["chain_profile"])
            .collect();
        if actual != expected {
            return Err(invalid());
        }
    }
    for fee in constraints["fees"].as_array().ok_or_else(invalid)? {
        let base = fee["chain_profile"] == approved.base_chain_profile;
        let (gross, dust, max_money) = if base {
            (fill, approved.base_dust, approved.base_max_money)
        } else {
            (quote, approved.quote_dust, approved.quote_max_money)
        };
        let min_net = number(&fee["min_net_amount"])?;
        if gross < dust
            || min_net < dust
            || min_net
                .checked_add(number(&fee["max_fee"])?)
                .ok_or_else(invalid)?
                > gross
            || number(&fee["min_cpfp_reserve"])? > max_money
        {
            return Err(invalid());
        }
    }
    Ok(json!({"body":body,"quote_amount":quote.to_string(),"fill_step":step.to_string(),"funds_authorized":false}).to_string())
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_take(
    seed: &str,
    session_nonce: &str,
    material: &str,
    contact_material: &str,
    profiles: &str,
    limits: &str,
    order: &str,
    controls: &str,
    draft: &str,
    entropy: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let mut public: Value = decode(&crate::wallet_signer::derive_wallet_signer_public(
        seed,
        session_nonce,
        material,
    )?)?;
    let c: Contact = decode(contact_material)?;
    let e: Entropy = decode(entropy)?;
    let encryption: Value = decode(&crate::wallet_signer::derive_wallet_encryption_public(
        &c.encryption_key_hex,
    )?)?;
    public["contact"] = contact(
        public["identity_pubkey"].as_str().ok_or_else(invalid)?,
        encryption["public_key"].as_str().ok_or_else(invalid)?,
        &c.mailbox_salt,
    )?;
    let prepared: Value = decode(&prepare_wallet_take(
        profiles,
        limits,
        &public.to_string(),
        order,
        controls,
        draft,
        &e.nonce,
        now_utc,
    )?)?;
    let private: Value = decode(material)?;
    let key = encoded(private["identity_key_hex"].as_str().ok_or_else(invalid)?)?;
    let aux = encoded(&e.aux)?;
    let key_hex = Zeroizing::new(hex::encode(&key[..]));
    let signed = crate::sign_event(
        &prepared["body"].to_string(),
        &key_hex,
        &hex::encode(&aux[..]),
        now_utc,
    )?;
    let time = VerifyTime {
        now: integer(now_utc)?,
        future_tolerance: 0,
    };
    let order = verify(order.as_bytes(), time).map_err(|_| invalid())?;
    let take = verify(signed.as_bytes(), time).map_err(|_| invalid())?;
    let l: LocalAssetLimits = decode(limits)?;
    purity_order_protocol::validate_take(&order, &take, &l.market()?).map_err(|_| invalid())?;
    Ok(signed)
}
