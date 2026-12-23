//! Carries complete signed Purity events inside Nostr events, as the relay
//! transport specification defines.
use crate::{canonical, parse_strict, uint, verify, Error, Result, VerifiedEvent, VerifyTime};
use bitcoin::secp256k1::{
    schnorr::Signature, Keypair, Message, Secp256k1, SecretKey, XOnlyPublicKey,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

pub const KIND_PUBLIC: u64 = 8787;
pub const KIND_PRIVATE: u64 = 8788;
pub const MAX_MESSAGE_BYTES: usize = 65536;
const FUTURE_TOLERANCE: u64 = 120;
const FILTER_TAGS: [(&str, &str); 4] = [
    ("message_types", "#y"),
    ("authors", "#u"),
    ("order_ids", "#o"),
    ("mailboxes", "#b"),
];

fn kind(event: &Value) -> u64 {
    if event["message_type"] == "PRIVATE" {
        KIND_PRIVATE
    } else {
        KIND_PUBLIC
    }
}

fn tombstone(event: &Value) -> bool {
    event["message_type"] == "CANCEL"
        || (event["message_type"] == "ORDER_UPDATE" && event["payload"]["status"] == "CANCELLED")
}

fn order_id(event: &Value) -> Option<&Value> {
    if event["message_type"] == "ORDER" {
        Some(&event["event_id"])
    } else {
        event["payload"].get("order_id").filter(|id| id.is_string())
    }
}

/// Tags derived from signed fields, in their specified order.
pub fn tags(event: &Value) -> Value {
    let mut tags = vec![
        json!(["c", event["network_context"]]),
        json!(["y", event["message_type"]]),
        json!(["u", event["author_pubkey"]]),
    ];
    if event["message_type"] == "PRIVATE" {
        tags.push(json!(["b", event["payload"]["recipient_mailbox"]]));
    } else if let Some(id) = order_id(event) {
        tags.push(json!(["o", id]));
    }
    if !tombstone(event) {
        tags.push(json!(["expiration", event["expires_at"]]));
    }
    Value::Array(tags)
}

fn digest(v: &Value) -> [u8; 32] {
    let serialized = json!([
        0,
        v["pubkey"],
        v["created_at"],
        v["kind"],
        v["tags"],
        v["content"]
    ]);
    Sha256::digest(serialized.to_string()).into()
}

/// The NIP-01 event ID of an event's `pubkey`, `created_at`, `kind`, `tags` and `content`.
pub fn event_id(v: &Value) -> String {
    hex::encode(digest(v))
}

/// Wraps a signed event under the given one-time Nostr key.
pub fn wrap(event: &VerifiedEvent, key: &[u8; 32], aux: &[u8; 32]) -> Result<Value> {
    let e = event.value();
    let secp = Secp256k1::new();
    let mut secret = SecretKey::from_slice(key).map_err(|_| Error::Signature)?;
    let mut pair = Keypair::from_secret_key(&secp, &secret);
    secret.non_secure_erase();
    let mut v = json!({
        "pubkey": pair.x_only_public_key().0.to_string(),
        "created_at": uint(&e["created_at"])?,
        "kind": kind(e),
        "tags": tags(e),
        "content": String::from_utf8(canonical(e)?).map_err(|_| Error::Malformed)?,
    });
    let id = digest(&v);
    let sig = secp.sign_schnorr_with_aux_rand(&Message::from_digest(id), &pair, aux);
    pair.non_secure_erase();
    v["id"] = hex::encode(id).into();
    v["sig"] = sig.to_string().into();
    Ok(v)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    id: String,
    pubkey: String,
    created_at: u64,
    kind: u64,
    tags: Vec<Vec<String>>,
    content: String,
    sig: String,
}

/// Checks a received Nostr event and its content, and returns the signed event
/// unless it is expired at `now` (cancellations excepted) or too far in the future.
pub fn unwrap(raw: &[u8], now: u64) -> Result<VerifiedEvent> {
    if raw.len() > MAX_MESSAGE_BYTES {
        return Err(Error::TooLarge);
    }
    let n: Envelope = serde_json::from_slice(raw).map_err(|_| Error::Malformed)?;
    let id = digest(
        &json!({"pubkey":n.pubkey,"created_at":n.created_at,"kind":n.kind,"tags":n.tags,"content":n.content}),
    );
    if hex::encode(id) != n.id {
        return Err(Error::Signature);
    }
    let sig = hex::decode(&n.sig)
        .ok()
        .and_then(|bytes| Signature::from_slice(&bytes).ok())
        .ok_or(Error::Signature)?;
    let pubkey: XOnlyPublicKey = n.pubkey.parse().map_err(|_| Error::Signature)?;
    Secp256k1::verification_only()
        .verify_schnorr(&sig, &Message::from_digest(id), &pubkey)
        .map_err(|_| Error::Signature)?;
    let content = parse_strict(n.content.as_bytes())?;
    if canonical(&content)? != n.content.as_bytes() {
        return Err(Error::Commitment);
    }
    let created = uint(&content["created_at"])?;
    let event = verify(
        n.content.as_bytes(),
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )?;
    let e = event.value();
    if n.kind != kind(e) || n.created_at != created || json!(n.tags) != tags(e) {
        return Err(Error::Commitment);
    }
    let tolerance = if event.kind() == "PRIVATE" {
        FUTURE_TOLERANCE
    } else {
        0
    };
    if created > now.saturating_add(tolerance) || (uint(&e["expires_at"])? <= now && !tombstone(e))
    {
        return Err(Error::Time);
    }
    Ok(event)
}

/// Maps a session filter to a Nostr filter.
pub fn filter(session: &Value) -> Result<Value> {
    let mut out = Map::new();
    for (name, values) in session.as_object().ok_or(Error::Malformed)? {
        let tag = FILTER_TAGS
            .iter()
            .find(|(field, _)| field == name)
            .ok_or(Error::Malformed)?
            .1;
        let list = values
            .as_array()
            .filter(|list| list.len() <= 64 && list.iter().all(Value::is_string))
            .ok_or(Error::Malformed)?;
        if !list.is_empty() {
            out.insert(tag.into(), values.clone());
        }
    }
    // Some relays truncate mailbox snapshots when combined with kinds or other tags.
    // The complete session filter is still checked by matches after verification.
    if let Some(mailboxes) = out.remove("#b") {
        // Request the browser mailbox intake budget explicitly; relay defaults may return only one event.
        return Ok(json!({"#b": mailboxes, "limit": 1024}));
    }
    out.insert("kinds".into(), json!([KIND_PUBLIC]));
    Ok(Value::Object(out))
}

/// Applies a valid session filter to an unwrapped event.
pub fn matches(session: &Value, event: &VerifiedEvent) -> bool {
    let e = event.value();
    let private = event.kind() == "PRIVATE";
    let field = |name: &str| {
        session
            .get(name)
            .and_then(Value::as_array)
            .filter(|list| !list.is_empty())
    };
    if private != field("mailboxes").is_some() {
        return false;
    }
    [
        ("message_types", Some(event.kind())),
        ("authors", Some(event.author())),
        ("order_ids", order_id(e).and_then(Value::as_str)),
        ("mailboxes", e["payload"]["recipient_mailbox"].as_str()),
    ]
    .into_iter()
    .all(|(name, value)| field(name).is_none_or(|list| list.iter().any(|x| x.as_str() == value)))
}
