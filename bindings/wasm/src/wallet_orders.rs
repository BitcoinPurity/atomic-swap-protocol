use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use crate::wallet_signer::{encoded, profile_ids};
use bitcoin::secp256k1::XOnlyPublicKey;
use purity_order_protocol::{Inventory, Price};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::{Zeroize, Zeroizing};
fn invalid() -> JsValue {
    JsValue::from_str("invalid local maker order")
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rational {
    #[serde(rename = "N")]
    n: String,
    #[serde(rename = "D")]
    d: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    side: String,
    price: Rational,
    amount: String,
    min_fill: String,
    expires_at: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Contact {
    pub(super) encryption_key_hex: String,
    pub(super) mailbox_salt: String,
}
impl Drop for Contact {
    fn drop(&mut self) {
        self.encryption_key_hex.zeroize();
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entropy {
    pub(super) nonce: String,
    pub(super) aux: String,
}
pub(super) fn contact(owner: &str, public: &str, salt: &str) -> Result<Value, JsValue> {
    let o = encoded(owner)?;
    let p = encoded(public)?;
    let s = encoded(salt)?;
    XOnlyPublicKey::from_slice(&*o).map_err(|_| invalid())?;
    let mut bytes = Vec::from(o.as_slice());
    bytes.extend_from_slice(p.as_slice());
    bytes.extend_from_slice(s.as_slice());
    Ok(
        json!({"owner_pubkey":owner,"encryption_pubkey":public,"mailbox_salt":salt,"recipient_key_id":hex::encode(purity_wire::tagged("Purity/EncryptionKey/v1",p.as_slice())),"recipient_mailbox":hex::encode(purity_wire::tagged("Purity/Mailbox/v1",&bytes)),"transport_hints":[]}),
    )
}
#[wasm_bindgen]
pub fn prepare_wallet_maker_order(
    profiles: &str,
    limits: &str,
    session: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    prepare_maker_order(
        profile_ids(profiles)?,
        ("BTC1", "BTC1/BTC"),
        limits,
        session,
        draft,
        nonce,
        now_utc,
    )
}

fn prepare_maker_order(
    ids: (String, String),
    (ticker, market_pair): (&str, &str),
    limits: &str,
    session: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let l: LocalAssetLimits = decode(limits)?;
    let approved = l.approved()?;
    let market = l.market()?;
    let v: Value = decode(session)?;
    let d: Draft = decode(draft)?;
    let now = integer(now_utc)?;
    let expiry = integer(&d.expires_at)?;
    if approved.base_chain_profile != ids.1
        || approved.quote_chain_profile != ids.0
        || market.base_decimals() != 8
        || !matches!(d.side.as_str(), "BUY" | "SELL")
        || expiry <= now
        || expiry - now > 86400
    {
        return Err(invalid());
    }
    let raw: Value = decode(limits)?;
    if raw["quote_decimals"] != "8" {
        return Err(invalid());
    }
    let asset = |ticker: &str, chain: &str| -> Result<String, JsValue> {
        Ok(hex::encode(purity_wire::tagged(
            "Purity/AssetProfile/v1",
            &purity_wire::canonical(
                &json!({"asset_version":"1","ticker":ticker,"chain_profile":chain,"decimals":"8"}),
            )
            .map_err(|_| invalid())?,
        )))
    };
    if approved.base_asset_profile != asset(ticker, &ids.1)?
        || approved.quote_asset_profile != asset("BTC", &ids.0)?
    {
        return Err(invalid());
    }
    let price = Price::new(integer(&d.price.n)?, integer(&d.price.d)?, 8).map_err(|_| invalid())?;
    let amount = integer(&d.amount)?;
    let minimum = integer(&d.min_fill)?;
    let step = u64::try_from(price.step()).map_err(|_| invalid())?;
    Inventory::new(amount, minimum, step).map_err(|_| invalid())?;
    let quote = price.quote(amount).map_err(|_| invalid())?;
    if amount > approved.base_max_money || quote > approved.quote_max_money {
        return Err(invalid());
    }
    encoded(nonce)?;
    let owner = v["identity_pubkey"].as_str().ok_or_else(invalid)?;
    let role = v["role"].as_str().ok_or_else(invalid)?;
    if !matches!(role, "Initiator" | "Participant") {
        return Err(invalid());
    }
    let c = &v["contact"];
    let expected = contact(
        owner,
        c["encryption_pubkey"].as_str().ok_or_else(invalid)?,
        c["mailbox_salt"].as_str().ok_or_else(invalid)?,
    )?;
    if c != &expected {
        return Err(invalid());
    }
    let context = json!({"context_version":"1","market":market_pair,"base_asset_profile":approved.base_asset_profile,"quote_asset_profile":approved.quote_asset_profile,"base_chain_profile":ids.1,"quote_chain_profile":ids.0});
    let network = hex::encode(purity_wire::tagged(
        "Purity/NetworkContext/v1",
        &purity_wire::canonical(&context).map_err(|_| invalid())?,
    ));
    let body = json!({"protocol":"purity-order","protocol_version":"1","message_type":"ORDER","network_context":network,"author_pubkey":owner,"created_at":now_utc,"expires_at":d.expires_at,"nonce":nonce,"extensions":[],"payload":{"context":context,"side":d.side,"price":{"N":d.price.n,"D":d.price.d},"amount":d.amount,"min_fill":d.min_fill,"initiator_party":if role=="Initiator"{"maker"}else{"taker"},"capabilities":{"swap_versions":["1"],"template_ids":["p2wsh-sha256-cltv-v1"]},"contact":expected}});
    Ok(json!({"body":body,"quote_amount":quote.to_string(),"fill_step":step.to_string(),"funds_authorized":false}).to_string())
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_maker_order(
    seed: &str,
    session_nonce: &str,
    material: &str,
    contact_material: &str,
    profiles: &str,
    limits: &str,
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
    let prepared: Value = decode(&prepare_wallet_maker_order(
        profiles,
        limits,
        &public.to_string(),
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
    crate::order_ledger::create_browser_order_ledger(
        &signed,
        limits,
        public["identity_pubkey"].as_str().ok_or_else(invalid)?,
        now_utc,
    )?;
    Ok(signed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetOrderPublic {
    identity_pubkey: String,
    role: String,
    contact: Value,
}

#[wasm_bindgen]
pub fn prepare_signet_maker_order(
    session: &str,
    draft: &str,
    nonce: &str,
    now_utc: &str,
    network_context: Option<String>,
) -> Result<String, JsValue> {
    let session: SignetOrderPublic = decode(session)?;
    let market = match network_context {
        Some(id) => crate::transactions::signet_market_for_context(&json!(id))?,
        None => crate::transactions::signet_market()?,
    };
    prepare_maker_order(
        (
            market["profiles"]["bitcoin"]["id"].as_str().ok_or_else(invalid)?.into(),
            market["profiles"]["purity"]["id"].as_str().ok_or_else(invalid)?.into(),
        ),
        (
            market["assets"]["purity"]["asset"]["ticker"].as_str().ok_or_else(invalid)?,
            market["context"]["market"].as_str().ok_or_else(invalid)?,
        ),
        &market["asset_limits"].to_string(),
        &json!({"identity_pubkey":session.identity_pubkey,"role":session.role,"contact":session.contact}).to_string(),
        draft,
        nonce,
        now_utc,
    )
}

fn signet_order_public(seed: &[u8], nonce: &[u8; 32], role: &str) -> Result<String, JsValue> {
    if *nonce == [0; 32] || !matches!(role, "Initiator" | "Participant") {
        return Err(invalid());
    }
    let key = crate::wallet::signet_swap_identity_key(seed, nonce)?;
    let mut secret = bitcoin::secp256k1::SecretKey::from_slice(&*key).map_err(|_| invalid())?;
    let public = bitcoin::secp256k1::PublicKey::from_secret_key(
        &bitcoin::secp256k1::Secp256k1::new(),
        &secret,
    );
    secret.non_secure_erase();
    let owner = public.x_only_public_key().0.to_string();
    let (_, contact) = crate::wallet::signet_swap_mailbox(seed, nonce, &owner)?;
    Ok(json!({"identity_pubkey":owner,"role":role,"contact":contact}).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_maker_order(
    seed: Vec<u8>,
    session_nonce: &str,
    role: &str,
    draft: &str,
    entropy: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(session_nonce)?;
    let session = signet_order_public(&seed, &nonce, role)?;
    let entropy: Entropy = decode(entropy)?;
    let prepared: Value = decode(&prepare_signet_maker_order(
        &session,
        draft,
        &entropy.nonce,
        now_utc,
        None,
    )?)?;
    let key = crate::wallet::signet_swap_identity_key(&seed, &nonce)?;
    let key_hex = Zeroizing::new(hex::encode(key.as_slice()));
    encoded(&entropy.aux)?;
    let signed = crate::sign_event(
        &prepared["body"].to_string(),
        &key_hex,
        &entropy.aux,
        now_utc,
    )?;
    verify_signet_maker_order(seed.to_vec(), session_nonce, role, draft, &signed, now_utc)?;
    Ok(signed)
}

#[wasm_bindgen]
pub fn verify_signet_maker_order(
    seed: Vec<u8>,
    session_nonce: &str,
    role: &str,
    draft: &str,
    event: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = encoded(session_nonce)?;
    let session = signet_order_public(&seed, &nonce, role)?;
    let mut body: Value = decode(event)?;
    let created = body["created_at"].as_str().ok_or_else(invalid)?;
    let at = integer(created)?;
    if at > integer(now_utc)? {
        return Err(invalid());
    }
    let prepared: Value = decode(&prepare_signet_maker_order(
        &session,
        draft,
        body["nonce"].as_str().ok_or_else(invalid)?,
        created,
        Some(body["network_context"].as_str().ok_or_else(invalid)?.into()),
    )?)?;
    let verified = purity_wire::verify(
        event.as_bytes(),
        purity_wire::VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let fields = body.as_object_mut().ok_or_else(invalid)?;
    fields.remove("event_id");
    fields.remove("signature");
    if body != prepared["body"]
        || purity_wire::canonical(verified.value()).map_err(|_| invalid())? != event.as_bytes()
    {
        return Err(invalid());
    }
    let market =
        crate::transactions::signet_market_for_context(&verified.value()["network_context"])?;
    crate::order_ledger::create_browser_order_ledger(
        event,
        &market["asset_limits"].to_string(),
        verified.author(),
        &at.to_string(),
    )?;
    Ok(verified.id().into())
}
