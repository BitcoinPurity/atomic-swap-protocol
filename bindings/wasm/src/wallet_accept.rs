use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_orders::Entropy;
use crate::wallet_signer::encoded;
use purity_wire::{verify, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;
fn invalid() -> JsValue {
    JsValue::from_str("invalid local wallet ACCEPT")
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    expires_at: String,
    reservation_deadline: String,
    first_locktime: String,
    second_locktime: String,
    first_funding_utc: String,
    second_funding_utc: String,
    latest_reveal_utc: String,
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_accept(
    profiles: &str,
    limits: &str,
    public: &str,
    ledger: &str,
    take: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    crate::order_discovery::local_market(profiles, limits)?;
    prepare_accept(
        limits, public, ledger, take, draft, nonce, now_utc, "regtest",
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn prepare_accept(
    limits: &str,
    public: &str,
    ledger: &str,
    take: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
    network: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let l: LocalAssetLimits = decode(limits)?;
    let market = crate::order_discovery::market_metadata(&l)?;
    let approved = l.approved()?;
    let ledger: String = crate::order_ledger::validate_browser_order_ledger(ledger, now_utc)?;
    let state: Value = decode(&ledger)?;
    if state["asset_limits_json"] != limits {
        return Err(invalid());
    }
    let order = verify(
        state["order_json"].as_str().ok_or_else(invalid)?.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let take = verify(
        take.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    purity_order_protocol::validate_take(&order, &take, &l.market()?).map_err(|_| invalid())?;
    let v: Value = decode(public)?;
    let d: Draft = decode(draft)?;
    let o = &order.value()["payload"];
    let t = &take.value()["payload"];
    let initiator = o["initiator_party"] == "maker";
    if v["format"] != "purity-wallet-signer-public-v1"
        || v["network"] != network
        || v["identity_pubkey"] != order.author()
        || v["role"]
            != if initiator {
                "Initiator"
            } else {
                "Participant"
            }
        || v["funds_authorized"] != false
        || v["signing_authorized"] != false
        || v["broadcast_authorized"] != false
        || !initiator && v["secret_hash"] != Value::Null
        || order.value()["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let secret = if initiator {
        v["secret_hash"].as_str().ok_or_else(invalid)?
    } else {
        t["secret_hash"].as_str().ok_or_else(invalid)?
    };
    encoded(secret)?;
    encoded(nonce)?;
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&encoded(order.id())?[..]);
    bytes.extend_from_slice(&encoded(take.id())?[..]);
    bytes.extend_from_slice(&encoded(nonce)?[..]);
    let trade = hex::encode(purity_wire::tagged("Purity/Trade/v1", &bytes));
    crate::order_ledger::check_wallet_accept_inventory(&ledger, &take, &trade, secret, now)?;
    let number = |value: &Value| purity_wire::uint(value).map_err(|_| invalid());
    let base_amount = number(&t["base_amount"])?;
    let quote_amount = number(&t["quote_amount"])?;
    let constraints = &t["constraints"];
    let first_lock = integer(&d.first_locktime)?;
    let second_lock = integer(&d.second_locktime)?;
    let gap = first_lock.checked_sub(second_lock).ok_or_else(invalid)?;
    let expiry = integer(&d.expires_at)?;
    let reservation = integer(&d.reservation_deadline)?;
    let first_utc = integer(&d.first_funding_utc)?;
    let second_utc = integer(&d.second_funding_utc)?;
    let reveal = integer(&d.latest_reveal_utc)?;
    if expiry <= now
        || expiry > number(&order.value()["expires_at"])?
        || expiry > number(&take.value()["expires_at"])?
        || expiry > first_utc
        || reservation <= now
        || reservation >= first_utc
        || reservation > expiry
        || first_utc <= now
        || first_utc > number(&constraints["latest_first_funding_utc"])?
        || second_utc > number(&constraints["latest_second_funding_utc"])?
        || reveal > number(&constraints["latest_reveal_utc"])?
        || gap < number(&constraints["min_lock_gap"])?
        || gap > number(&constraints["max_lock_gap"])?
    {
        return Err(invalid());
    }
    let context = &o["context"];
    let first_base = (o["side"] == "SELL") == initiator;
    let leg = |is_base: bool, maker_funds: bool, locktime: &str| -> Result<Value, JsValue> {
        let prefix = if is_base { "base" } else { "quote" };
        let chain = &context[format!("{prefix}_chain_profile")];
        let asset = if is_base { "purity" } else { "bitcoin" };
        let amount = if is_base { base_amount } else { quote_amount };
        let lookup = |field: &str| -> Result<&Value, JsValue> {
            t[field]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .find(|e| e["chain_profile"] == *chain)
                .ok_or_else(invalid)
        };
        let keys = lookup("keysets")?;
        let destination = lookup("destinations")?;
        let fee = constraints["fees"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .find(|e| e["chain_profile"] == *chain)
            .ok_or_else(invalid)?;
        let cap = number(&fee["max_fee"])?;
        let min_net = amount.checked_sub(cap).ok_or_else(invalid)?;
        if min_net < number(&fee["min_net_amount"])? {
            return Err(invalid());
        }
        Ok(
            json!({"chain_profile":chain,"asset_profile":context[format!("{prefix}_asset_profile")],"amount":amount.to_string(),
            "redeem_pubkey":if maker_funds { &keys["redeem_pubkey"] } else { &v[asset]["redeem_pubkey"] },
            "refund_pubkey":if maker_funds { &v[asset]["refund_pubkey"] } else { &keys["refund_pubkey"] },
            "payout_script":if maker_funds { &destination["payout_script"] } else { &v[asset]["script_pubkey"] },
            "refund_script":if maker_funds { &v[asset]["script_pubkey"] } else { &destination["refund_script"] },
            "refund_locktime":locktime,"fee_cap":fee["max_fee"],"min_net_amount":min_net.to_string(),"cpfp_reserve":fee["min_cpfp_reserve"]}),
        )
    };
    let terms = json!({"terms_version":"1","swap_version":"1","template_id":"p2wsh-sha256-cltv-v1","trade_id":trade,
        "order_id":order.id(),"take_id":take.id(),"context":context,"maker_pubkey":order.author(),"taker_pubkey":take.author(),"initiator_party":o["initiator_party"],
        "first":leg(first_base,initiator,&d.first_locktime)?,"second":leg(!first_base,!initiator,&d.second_locktime)?,
        "secret_hash":secret,"secret_size":"32","deadlines":{"first_funding_utc":d.first_funding_utc,"second_funding_utc":d.second_funding_utc,"latest_reveal_utc":d.latest_reveal_utc},"risk":constraints["risk"]});
    let agreement = purity_wire::digest("Purity/Settlement/v1", &terms).map_err(|_| invalid())?;
    let approval = purity_swap::AgreementApproval {
        context,
        order_id: order.id(),
        take_id: take.id(),
        accept_nonce: nonce,
        maker_pubkey: order.author(),
        taker_pubkey: take.author(),
        maker_side: o["side"].as_str().ok_or_else(invalid)?,
        initiator_party: o["initiator_party"].as_str().ok_or_else(invalid)?,
        base_amount,
        quote_amount,
        base_max_money: approved.base_max_money,
        quote_max_money: approved.quote_max_money,
        base_dust: approved.base_dust,
        quote_dust: approved.quote_dust,
    };
    purity_swap::validate_agreement(&terms.to_string().into_bytes(), &agreement, &approval)
        .map_err(|_| invalid())?;
    let body = json!({"protocol":"purity-order","protocol_version":"1","message_type":"ACCEPT","network_context":order.value()["network_context"],
        "author_pubkey":order.author(),"created_at":now_utc,"expires_at":d.expires_at,"nonce":nonce,"extensions":[],
        "payload":{"order_id":order.id(),"take_id":take.id(),"trade_id":trade,"fill_amount":t["fill_amount"],"price":o["price"],"settlement":terms,"agreement_id":agreement,"reservation_deadline":d.reservation_deadline}});
    purity_wire::validate_unsigned(
        &body,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(json!({"body":body,"funds_authorized":false}).to_string())
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_accept(
    seed: &str,
    session_nonce: &str,
    material: &str,
    profiles: &str,
    limits: &str,
    ledger: &str,
    take: &str,
    draft: &str,
    entropy: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let public = crate::wallet_signer::derive_wallet_signer_public(seed, session_nonce, material)?;
    let e: Entropy = decode(entropy)?;
    let prepared: Value = decode(&prepare_wallet_accept(
        profiles, limits, &public, ledger, take, draft, &e.nonce, now_utc,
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
    crate::order_ledger::prepare_browser_order_accept(ledger, take, &signed, now_utc)?;
    let state: Value = decode(ledger)?;
    let context = json!({"order":decode::<Value>(state["order_json"].as_str().ok_or_else(invalid)?)?,"take":decode::<Value>(take)?,"accept":decode::<Value>(&signed)?,"asset_limits":decode::<Value>(limits)?,"now_utc":now_utc});
    crate::wallet_signer::validate_wallet_swap_binding(
        seed,
        session_nonce,
        material,
        profiles,
        &context.to_string(),
    )?;
    Ok(signed)
}
