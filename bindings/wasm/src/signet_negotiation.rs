use crate::network;
use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_orders::Entropy;
use crate::wallet_signer::encoded;
use purity_wire::{verify, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid owned Signet negotiation")
}

fn role(order: &Value, maker: bool) -> Result<&'static str, JsValue> {
    let initiator = match order["payload"]["initiator_party"].as_str() {
        Some("maker") => maker,
        Some("taker") => !maker,
        _ => return Err(invalid()),
    };
    Ok(if initiator {
        "Initiator"
    } else {
        "Participant"
    })
}

fn signer_public(
    seed: &[u8],
    nonce: &[u8; 32],
    identity_nonce: Option<&[u8; 32]>,
    role: &str,
) -> Result<Value, JsValue> {
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let swap = match identity_nonce {
        Some(parent) => crate::wallet::signet_maker_trade_public(seed, parent, nonce)?,
        None => crate::wallet::signet_swap_public(seed, nonce)?,
    };
    let mut public = crate::wallet::signet_public_wallet(seed).map_err(JsValue::from_str)?;
    public["format"] = json!("purity-wallet-signer-public-v1");
    public["session_id"] = json!(hex::encode(nonce));
    public["identity_pubkey"] = swap["identity_pubkey"].clone();
    public["role"] = json!(role);
    public["secret_hash"] = if role == "Initiator" {
        swap["secret_hash"].clone()
    } else {
        Value::Null
    };
    for asset in ["bitcoin", "purity"] {
        for key in ["redeem_pubkey", "refund_pubkey"] {
            public[asset][key] = swap[asset][key].clone();
        }
    }
    public["contact"] = crate::wallet::signet_swap_mailbox(
        seed,
        identity_nonce.unwrap_or(nonce),
        swap["identity_pubkey"].as_str().ok_or_else(invalid)?,
    )?
    .1;
    Ok(public)
}

pub(super) fn sign(
    prepared: &str,
    seed: &[u8],
    identity_nonce: &[u8; 32],
    entropy: &Entropy,
    now: &str,
) -> Result<String, JsValue> {
    let prepared: Value = decode(prepared)?;
    let key = crate::wallet::signet_swap_identity_key(seed, identity_nonce)?;
    let hex = Zeroizing::new(hex::encode(key.as_slice()));
    encoded(&entropy.aux)?;
    crate::sign_event(&prepared["body"].to_string(), &hex, &entropy.aux, now)
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_signet_take(
    seed: Vec<u8>,
    session_nonce: &str,
    order: &str,
    controls: &str,
    draft: &str,
    event_nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(session_nonce)?;
    let order_value: Value = decode(order)?;
    let public = signer_public(&seed, &nonce, None, role(&order_value, false)?)?;
    let market = crate::transactions::signet_market_for_context(&order_value["network_context"])?;
    let limits: LocalAssetLimits =
        serde_json::from_value(market["asset_limits"].clone()).map_err(|_| invalid())?;
    crate::wallet_take::prepare_take(
        &limits,
        &public.to_string(),
        order,
        controls,
        draft,
        event_nonce,
        now_utc,
        network::name(),
    )
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_signet_take(
    seed: Vec<u8>,
    session_nonce: &str,
    order: &str,
    controls: &str,
    draft: &str,
    entropy: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(session_nonce)?;
    let entropy: Entropy = decode(entropy)?;
    let prepared = prepare_signet_take(
        seed.to_vec(),
        session_nonce,
        order,
        controls,
        draft,
        &entropy.nonce,
        now_utc,
    )?;
    let signed = sign(&prepared, &seed, &nonce, &entropy, now_utc)?;
    let time = VerifyTime {
        now: integer(now_utc)?,
        future_tolerance: 0,
    };
    let order = verify(order.as_bytes(), time).map_err(|_| invalid())?;
    let take = verify(signed.as_bytes(), time).map_err(|_| invalid())?;
    let limits: LocalAssetLimits = serde_json::from_value(
        crate::transactions::signet_market_for_context(&order.value()["network_context"])?
            ["asset_limits"]
            .clone(),
    )
    .map_err(|_| invalid())?;
    purity_order_protocol::validate_take(&order, &take, &limits.market()?)
        .map_err(|_| invalid())?;
    Ok(signed)
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_signet_accept(
    seed: Vec<u8>,
    order_nonce: &str,
    trade_nonce: &str,
    ledger: &str,
    take: &str,
    draft: &str,
    event_nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let parent = encoded(order_nonce)?;
    let child = encoded(trade_nonce)?;
    let state: Value = decode(ledger)?;
    let order: Value = decode(state["order_json"].as_str().ok_or_else(invalid)?)?;
    let public = signer_public(&seed, &child, Some(&parent), role(&order, true)?)?;
    if order["payload"]["contact"] != public["contact"] {
        return Err(invalid());
    }
    let market = crate::transactions::signet_market_for_context(&order["network_context"])?;
    let prepared = crate::wallet_accept::prepare_accept(
        &market["asset_limits"].to_string(),
        &public.to_string(),
        ledger,
        take,
        draft,
        event_nonce,
        now_utc,
        network::name(),
    )?;
    for entry in state["entries"].as_array().ok_or_else(invalid)? {
        if let Some(raw) = entry["accept_json"].as_str() {
            let old: Value = decode(raw)?;
            for asset in ["bitcoin", "purity"] {
                for key in ["redeem_pubkey", "refund_pubkey"] {
                    for leg in ["first", "second"] {
                        for old_key in ["redeem_pubkey", "refund_pubkey"] {
                            if public[asset][key] == old["payload"]["settlement"][leg][old_key] {
                                return Err(invalid());
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(prepared)
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_signet_accept(
    seed: Vec<u8>,
    order_nonce: &str,
    trade_nonce: &str,
    ledger: &str,
    take: &str,
    draft: &str,
    entropy: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let parent = encoded(order_nonce)?;
    let entropy: Entropy = decode(entropy)?;
    let prepared = prepare_signet_accept(
        seed.to_vec(),
        order_nonce,
        trade_nonce,
        ledger,
        take,
        draft,
        &entropy.nonce,
        now_utc,
    )?;
    let signed = sign(&prepared, &seed, &parent, &entropy, now_utc)?;
    crate::order_ledger::prepare_browser_order_accept(ledger, take, &signed, now_utc)?;
    let state: Value = decode(ledger)?;
    let order: Value = decode(state["order_json"].as_str().ok_or_else(invalid)?)?;
    let context = json!({"order":order,
        "take":decode::<Value>(take)?,"accept":decode::<Value>(&signed)?,
        "asset_limits":crate::transactions::signet_market_for_context(&order["network_context"])?["asset_limits"],"now_utc":now_utc,"maker_identity_nonce":order_nonce});
    crate::transactions::verify_signet_swap_ownership(
        seed.to_vec(),
        trade_nonce,
        &context.to_string(),
    )?;
    Ok(signed)
}

#[wasm_bindgen]
pub fn project_signet_order(order: &str, controls: &str, now_utc: &str) -> Result<String, JsValue> {
    let value: Value = decode(order)?;
    let market = crate::transactions::signet_market_for_context(&value["network_context"])?;
    if value["network_context"] != market["network_context"]
        || value["payload"]["context"] != market["context"]
    {
        return Err(invalid());
    }
    let limits: LocalAssetLimits =
        serde_json::from_value(market["asset_limits"].clone()).map_err(|_| invalid())?;
    crate::order_discovery::project_order(&limits, order, controls, now_utc)
}

struct MailboxKeys {
    signing: Zeroizing<[u8; 32]>,
    encryption: Zeroizing<[u8; 32]>,
}

fn mailbox_keys(
    seed: &[u8],
    nonce: &[u8; 32],
    context_json: &str,
    now: &str,
) -> Result<MailboxKeys, JsValue> {
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Value = decode(context_json)?;
    let order: Value = decode(context["order_json"].as_str().ok_or_else(invalid)?)?;
    let market = crate::transactions::signet_market_for_context(&order["network_context"])?;
    let limits: Value = decode(context["asset_limits_json"].as_str().ok_or_else(invalid)?)?;
    let public = crate::wallet::signet_swap_public(seed, nonce)?;
    let owner = public["identity_pubkey"].as_str().ok_or_else(invalid)?;
    if context["local_author_pubkey"] != owner
        || limits != market["asset_limits"]
        || order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let own = if order["author_pubkey"] == owner {
        order
    } else {
        decode(context["take_json"].as_str().ok_or_else(invalid)?)?
    };
    let (encryption, contact) = crate::wallet::signet_swap_mailbox(seed, nonce, owner)?;
    if own["author_pubkey"] != owner || own["payload"]["contact"] != contact {
        return Err(invalid());
    }
    let key_hex = Zeroizing::new(hex::encode(encryption.as_slice()));
    crate::order_messages::browser_order_mailbox(context_json, &key_hex, now)?;
    Ok(MailboxKeys {
        signing: crate::wallet::signet_swap_identity_key(seed, nonce)?,
        encryption,
    })
}

#[wasm_bindgen]
pub fn signet_order_mailbox(
    seed: Vec<u8>,
    identity_nonce: &str,
    context_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(identity_nonce)?;
    let MailboxKeys { encryption, .. } = mailbox_keys(&seed, &nonce, context_json, now_utc)?;
    let key_hex = Zeroizing::new(hex::encode(encryption.as_slice()));
    crate::order_messages::browser_order_mailbox(context_json, &key_hex, now_utc)
}

#[wasm_bindgen]
pub fn seal_signet_order_message(
    seed: Vec<u8>,
    identity_nonce: &str,
    context_json: &str,
    inner: &str,
    entropy: Vec<u8>,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy = Zeroizing::new(entropy);
    if entropy.len() != 96 || entropy[..32].iter().all(|byte| *byte == 0) {
        return Err(invalid());
    }
    let nonce = encoded(identity_nonce)?;
    let MailboxKeys { signing, .. } = mailbox_keys(&seed, &nonce, context_json, now_utc)?;
    let key_hex = Zeroizing::new(hex::encode(signing.as_slice()));
    let randomness = Zeroizing::new(json!({"nonce":hex::encode(&entropy[..32]),"entropy":hex::encode(&entropy[32..64]),"aux":hex::encode(&entropy[64..])}).to_string());
    crate::order_messages::seal_browser_order_message(
        context_json,
        inner,
        &key_hex,
        &randomness,
        now_utc,
    )
}

#[wasm_bindgen]
pub fn open_signet_order_message(
    seed: Vec<u8>,
    identity_nonce: &str,
    context_json: &str,
    outer: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(identity_nonce)?;
    let MailboxKeys { encryption, .. } = mailbox_keys(&seed, &nonce, context_json, now_utc)?;
    let key_hex = Zeroizing::new(hex::encode(encryption.as_slice()));
    crate::order_messages::open_browser_order_message(context_json, outer, &key_hex, now_utc)
}
