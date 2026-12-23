use bitcoin::secp256k1::{
    schnorr::Signature, Keypair, Message, Secp256k1, SecretKey, XOnlyPublicKey,
};
use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{fmt, sync::OnceLock};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("malformed or unsupported message")]
    Malformed,
    #[error("message exceeds size or depth limits")]
    TooLarge,
    #[error("invalid signature or event identifier")]
    Signature,
    #[error("expired or future message")]
    Time,
    #[error("invalid semantic commitment")]
    Commitment,
}
pub type Result<T> = std::result::Result<T, Error>;

struct Strict(usize, bool, bool);
impl<'de> DeserializeSeed<'de> for Strict {
    type Value = Value;
    fn deserialize<D: de::Deserializer<'de>>(self, d: D) -> std::result::Result<Value, D::Error> {
        if self.0 > 32 {
            return Err(de::Error::custom("depth limit"));
        }
        d.deserialize_any(self)
    }
}
impl<'de> Visitor<'de> for Strict {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("bounded JSON without numeric tokens or duplicate keys")
    }
    fn visit_bool<E: de::Error>(self, v: bool) -> std::result::Result<Value, E> {
        Ok(Value::Bool(v))
    }
    fn visit_unit<E: de::Error>(self) -> std::result::Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_str<E: de::Error>(self, v: &str) -> std::result::Result<Value, E> {
        Ok(Value::String(v.to_owned()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> std::result::Result<Value, E> {
        Ok(Value::String(v))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> std::result::Result<Value, E> {
        if self.2 && v.unsigned_abs() <= 9_007_199_254_740_991 {
            Ok(Value::Number(v.into()))
        } else {
            Err(de::Error::custom("numeric token"))
        }
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> std::result::Result<Value, E> {
        if self.2 && v <= 9_007_199_254_740_991 {
            Ok(Value::Number(v.into()))
        } else {
            Err(de::Error::custom("numeric token"))
        }
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
        let mut v = Vec::new();
        while let Some(x) = a.next_element_seed(Strict(self.0 + 1, self.1, false))? {
            v.push(x);
        }
        Ok(Value::Array(v))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
        let mut m = Map::new();
        while let Some(k) = a.next_key::<String>()? {
            if m.contains_key(&k) {
                return Err(de::Error::custom("duplicate key"));
            }
            let code = self.1 && k == "code";
            m.insert(k, a.next_value_seed(Strict(self.0 + 1, self.1, code))?);
        }
        Ok(Value::Object(m))
    }
}
pub fn parse_strict(raw: &[u8]) -> Result<Value> {
    parse_with_limit(raw, 32768, false)
}
pub fn parse_local_strict(raw: &[u8]) -> Result<Value> {
    parse_with_limit(raw, 1_048_576, false)
}
pub fn parse_archive_strict(raw: &[u8]) -> Result<Value> {
    parse_with_limit(raw, 8_388_608, true)
}
fn parse_with_limit(raw: &[u8], max_bytes: usize, rpc_codes: bool) -> Result<Value> {
    if raw.len() > max_bytes {
        return Err(Error::TooLarge);
    }
    let mut d = serde_json::Deserializer::from_slice(raw);
    let value = Strict(0, rpc_codes, false)
        .deserialize(&mut d)
        .map_err(|_| Error::Malformed)?;
    d.end().map_err(|_| Error::Malformed)?;
    Ok(value)
}
pub fn canonical(v: &Value) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    canonical_into(v, &mut bytes)?;
    Ok(bytes)
}
fn canonical_into(v: &Value, bytes: &mut Vec<u8>) -> Result<()> {
    match v {
        Value::Object(object) => {
            let mut keys: Vec<_> = object.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            bytes.push(b'{');
            for (index, key) in keys.into_iter().enumerate() {
                if index != 0 {
                    bytes.push(b',');
                }
                bytes.extend(serde_jcs::to_vec(key).map_err(|_| Error::Malformed)?);
                bytes.push(b':');
                canonical_into(&object[key], bytes)?;
            }
            bytes.push(b'}');
        }
        Value::Array(array) => {
            bytes.push(b'[');
            for (index, value) in array.iter().enumerate() {
                if index != 0 {
                    bytes.push(b',');
                }
                canonical_into(value, bytes)?;
            }
            bytes.push(b']');
        }
        _ => bytes.extend(serde_jcs::to_vec(v).map_err(|_| Error::Malformed)?),
    }
    Ok(())
}
pub fn tagged(tag: &str, data: &[u8]) -> [u8; 32] {
    let h = Sha256::digest(tag.as_bytes());
    let mut state = Sha256::new();
    state.update(h);
    state.update(h);
    state.update(data);
    state.finalize().into()
}
pub fn digest(tag: &str, v: &Value) -> Result<String> {
    Ok(hex::encode(tagged(tag, &canonical(v)?)))
}
/// Verifies the asset identities committed by either supported market context.
pub fn validate_market_assets(context: &Value) -> Result<()> {
    let ticker = match context["market"].as_str() {
        Some("BTC1/BTC") => "BTC1",
        Some("PUR/BTC") => "PUR",
        _ => return Err(Error::Commitment),
    };
    for (side, ticker) in [("base", ticker), ("quote", "BTC")] {
        let chain = format!("{side}_chain_profile");
        let asset = format!("{side}_asset_profile");
        let expected = digest(
            "Purity/AssetProfile/v1",
            &serde_json::json!({"asset_version":"1","ticker":ticker,"chain_profile":string(context, &chain)?,"decimals":"8"}),
        )?;
        if string(context, &asset)? != expected {
            return Err(Error::Commitment);
        }
    }
    Ok(())
}

pub fn uint(v: &Value) -> Result<u64> {
    let s = v.as_str().ok_or(Error::Malformed)?;
    if s.is_empty() || (s.len() > 1 && s.starts_with('0')) || !s.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error::Malformed);
    }
    s.parse().map_err(|_| Error::Malformed)
}
fn string<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or(Error::Malformed)
}
fn encoded32(v: &Value, k: &str) -> Result<[u8; 32]> {
    hex::decode(string(v, k)?)
        .map_err(|_| Error::Malformed)?
        .try_into()
        .map_err(|_| Error::Malformed)
}
fn check_integer_bounds(v: &Value) -> Result<()> {
    match v {
        Value::Array(a) => {
            for x in a {
                check_integer_bounds(x)?
            }
        }
        Value::Object(o) => {
            for (k, x) in o {
                if k == "extensions" {
                    continue;
                }
                if [
                    "created_at",
                    "expires_at",
                    "amount",
                    "min_fill",
                    "fill_amount",
                    "base_amount",
                    "quote_amount",
                    "remaining_amount",
                    "reserved_amount",
                    "revision",
                    "observed_revision",
                    "reservation_deadline",
                    "N",
                    "D",
                    "refund_locktime",
                    "fee_cap",
                    "min_net_amount",
                    "cpfp_reserve",
                    "min_lock_gap",
                    "max_lock_gap",
                    "max_fee",
                    "min_cpfp_reserve",
                    "height",
                    "block_height",
                    "block_mtp",
                    "settled_time_mtp",
                    "vout",
                    "funding_vout",
                    "retry_after",
                    "min_confirmations",
                    "min_chainwork_delta",
                ]
                .contains(&k.as_str())
                    || k.ends_with("_seconds")
                    || k.ends_with("_utc")
                {
                    uint(x)?;
                }
                check_integer_bounds(x)?;
            }
        }
        _ => {}
    }
    Ok(())
}
#[derive(Clone, Copy)]
pub struct VerifyTime {
    pub now: u64,
    pub future_tolerance: u64,
}
#[derive(Clone, Debug)]
pub struct VerifiedEvent(Value);
impl VerifiedEvent {
    pub fn id(&self) -> &str {
        self.0["event_id"].as_str().expect("verified event")
    }
    pub fn value(&self) -> &Value {
        &self.0
    }
    pub fn kind(&self) -> &str {
        self.0["message_type"].as_str().expect("verified event")
    }
    pub fn author(&self) -> &str {
        self.0["author_pubkey"].as_str().expect("verified event")
    }
}
fn schema() -> &'static jsonschema::Validator {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    VALIDATOR.get_or_init(|| {
        jsonschema::validator_for(
            &serde_json::from_str(include_str!("../../../specs/common/messages.schema.json"))
                .expect("embedded schema JSON"),
        )
        .expect("embedded schema")
    })
}
fn validate_header(value: &Value, length: usize, time: VerifyTime) -> Result<()> {
    if !schema().is_valid(value) {
        return Err(Error::Malformed);
    }
    if value["message_type"] != "PRIVATE" && length > 16384 {
        return Err(Error::TooLarge);
    }
    check_integer_bounds(value)?;
    let created = uint(&value["created_at"])?;
    let expires = uint(&value["expires_at"])?;
    if created >= expires
        || time.now >= expires
        || created > time.now.saturating_add(time.future_tolerance)
    {
        return Err(Error::Time);
    }
    let mut last = "";
    for ext in value["extensions"].as_array().ok_or(Error::Malformed)? {
        let id = string(ext, "id")?;
        if id <= last || ext["critical"] == true {
            return Err(Error::Malformed);
        }
        last = id;
    }
    Ok(())
}
fn validate_payload(value: &Value) -> Result<()> {
    let payload = &value["payload"];
    if value["message_type"] == "ORDER"
        && digest("Purity/NetworkContext/v1", &payload["context"])?
            != string(value, "network_context")?
    {
        return Err(Error::Commitment);
    }
    if value["message_type"] == "ACCEPT" {
        let terms = &payload["settlement"];
        if digest("Purity/Settlement/v1", terms)? != string(payload, "agreement_id")?
            || digest("Purity/NetworkContext/v1", &terms["context"])?
                != string(value, "network_context")?
        {
            return Err(Error::Commitment);
        }
        let mut data = Vec::new();
        data.extend(encoded32(payload, "order_id")?);
        data.extend(encoded32(payload, "take_id")?);
        data.extend(encoded32(value, "nonce")?);
        if hex::encode(tagged("Purity/Trade/v1", &data)) != string(payload, "trade_id")?
            || payload["trade_id"] != terms["trade_id"]
            || payload["order_id"] != terms["order_id"]
            || payload["take_id"] != terms["take_id"]
            || terms["maker_pubkey"] != value["author_pubkey"]
        {
            return Err(Error::Commitment);
        }
    }
    if value["message_type"] == "TRADE_RECEIPT" || value["message_type"] == "RECEIPT_PROPOSE" {
        let receipt = &payload["receipt_body"];
        if digest("Purity/Receipt/v1", receipt)? != string(payload, "receipt_id")?
            || digest("Purity/NetworkContext/v1", &receipt["context"])?
                != string(value, "network_context")?
            || (value["author_pubkey"] != receipt["maker_pubkey"]
                && value["author_pubkey"] != receipt["taker_pubkey"])
        {
            return Err(Error::Commitment);
        }
    }
    if let Some(c) = payload.get("contact") {
        if c["owner_pubkey"] != value["author_pubkey"] {
            return Err(Error::Commitment);
        }
        let encryption = encoded32(c, "encryption_pubkey")?;
        if hex::encode(tagged("Purity/EncryptionKey/v1", &encryption))
            != string(c, "recipient_key_id")?
        {
            return Err(Error::Commitment);
        }
        let mut data = Vec::new();
        data.extend(encoded32(c, "owner_pubkey")?);
        data.extend(encryption);
        data.extend(encoded32(c, "mailbox_salt")?);
        if hex::encode(tagged("Purity/Mailbox/v1", &data)) != string(c, "recipient_mailbox")? {
            return Err(Error::Commitment);
        }
    }
    Ok(())
}

/// Validates local review fields without authenticating an author or creating a signature.
pub fn validate_unsigned(body: &Value, time: VerifyTime) -> Result<()> {
    if body.get("event_id").is_some() || body.get("signature").is_some() {
        return Err(Error::Malformed);
    }
    let mut value = body.clone();
    value["event_id"] = "00".repeat(32).into();
    value["signature"] = "00".repeat(64).into();
    let raw = canonical(&value)?;
    let value = parse_strict(&raw)?;
    validate_header(&value, raw.len(), time)?;
    XOnlyPublicKey::from_slice(&encoded32(&value, "author_pubkey")?)
        .map_err(|_| Error::Signature)?;
    validate_payload(&value)
}

pub fn verify(raw: &[u8], time: VerifyTime) -> Result<VerifiedEvent> {
    let value = parse_strict(raw)?;
    validate_header(&value, raw.len(), time)?;
    let mut body = value.clone();
    let map = body.as_object_mut().ok_or(Error::Malformed)?;
    map.remove("event_id");
    map.remove("signature");
    let tag = format!(
        "Purity/{}/{}/{}",
        string(&value, "protocol")?,
        string(&value, "protocol_version")?,
        string(&value, "message_type")?
    );
    let id = tagged(&tag, &canonical(&body)?);
    if id != encoded32(&value, "event_id")? {
        return Err(Error::Signature);
    }
    let sig = Signature::from_slice(
        &hex::decode(string(&value, "signature")?).map_err(|_| Error::Signature)?,
    )
    .map_err(|_| Error::Signature)?;
    let pk = XOnlyPublicKey::from_slice(&encoded32(&value, "author_pubkey")?)
        .map_err(|_| Error::Signature)?;
    Secp256k1::verification_only()
        .verify_schnorr(&sig, &Message::from_digest(id), &pk)
        .map_err(|_| Error::Signature)?;
    validate_payload(&value)?;
    Ok(VerifiedEvent(value))
}
pub fn sign(
    body: Value,
    key: &[u8; 32],
    aux: &[u8; 32],
    time: VerifyTime,
) -> Result<VerifiedEvent> {
    if body.get("event_id").is_some() || body.get("signature").is_some() {
        return Err(Error::Malformed);
    }
    let secp = Secp256k1::new();
    let mut key = SecretKey::from_slice(key).map_err(|_| Error::Signature)?;
    let mut pair = Keypair::from_secret_key(&secp, &key);
    key.non_secure_erase();
    let signed = (|| {
        if pair.x_only_public_key().0.to_string() != string(&body, "author_pubkey")? {
            return Err(Error::Signature);
        }
        let tag = format!(
            "Purity/{}/{}/{}",
            string(&body, "protocol")?,
            string(&body, "protocol_version")?,
            string(&body, "message_type")?
        );
        let id = tagged(&tag, &canonical(&body)?);
        let signature = secp.sign_schnorr_with_aux_rand(&Message::from_digest(id), &pair, aux);
        let mut e = body;
        e["event_id"] = hex::encode(id).into();
        e["signature"] = signature.to_string().into();
        Ok(e)
    })();
    pair.non_secure_erase();
    let e = signed?;
    verify(&canonical(&e)?, time)
}

pub mod nostr;
mod private;
pub use private::{encryption_public_key, open_private, private_key_id, seal_private, SealKeys};
