use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use bitcoin::hashes::{sha256, Hash};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser order message")
}
fn event(raw: &str, now: u64) -> Result<VerifiedEvent, JsValue> {
    verify(
        raw.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
struct OrderContext {
    order: VerifiedEvent,
    take: Option<VerifiedEvent>,
    limits: LocalAssetLimits,
    assets: Value,
    maker: bool,
    metadata: Value,
}
fn validate_take(context: &OrderContext, take: &VerifiedEvent) -> Result<(), JsValue> {
    purity_order_protocol::validate_take(&context.order, take, &context.limits.market()?)
        .map_err(|_| invalid())?;
    for keys in take.value()["payload"]["keysets"]
        .as_array()
        .ok_or_else(invalid)?
    {
        for name in ["redeem_pubkey", "refund_pubkey"] {
            let bytes =
                hex::decode(keys[name].as_str().ok_or_else(invalid)?).map_err(|_| invalid())?;
            if bytes.len() != 33 {
                return Err(invalid());
            }
            bitcoin::PublicKey::from_slice(&bytes).map_err(|_| invalid())?;
        }
    }
    Ok(())
}
fn context(raw: &str, now: u64) -> Result<OrderContext, JsValue> {
    let value: Value = decode(raw)?;
    let fields = ["order_json", "asset_limits_json", "local_author_pubkey"];
    let object = value.as_object().ok_or_else(invalid)?;
    if !fields
        .iter()
        .all(|name| object.get(*name).is_some_and(Value::is_string))
        || object
            .keys()
            .any(|name| !fields.contains(&name.as_str()) && name != "take_json")
        || object.get("take_json").is_some_and(|v| !v.is_string())
    {
        return Err(invalid());
    }
    let order = event(value["order_json"].as_str().ok_or_else(invalid)?, now)?;
    let assets: Value = decode(value["asset_limits_json"].as_str().ok_or_else(invalid)?)?;
    let limits: LocalAssetLimits = serde_json::from_value(assets.clone()).map_err(|_| invalid())?;
    purity_order_protocol::validate_order(&order, &limits.market()?).map_err(|_| invalid())?;
    let approved = limits.approved()?;
    if order.value()["payload"]["context"]["base_chain_profile"] != approved.base_chain_profile
        || order.value()["payload"]["context"]["quote_chain_profile"]
            != approved.quote_chain_profile
    {
        return Err(invalid());
    }
    let take = value
        .get("take_json")
        .map(|v| event(v.as_str().ok_or_else(invalid)?, now))
        .transpose()?;
    let actor = value["local_author_pubkey"].as_str().ok_or_else(invalid)?;
    let maker = actor == order.author();
    if !maker && take.as_ref().is_none_or(|t| actor != t.author()) {
        return Err(invalid());
    }
    let own = if maker {
        &order
    } else {
        take.as_ref().ok_or_else(invalid)?
    };
    let contact = &own.value()["payload"]["contact"];
    let metadata = json!({"format":"purity-browser-order-mailbox-v1","order_id":order.id(),
        "local_author_pubkey":actor,"local_party":if maker {"maker"} else {"taker"},
        "peer_pubkey":if maker {take.as_ref().map(|t| t.author())} else {Some(order.author())},
        "recipient_mailbox":contact["recipient_mailbox"],"recipient_key_id":contact["recipient_key_id"],
        "network_context":order.value()["network_context"]});
    let context = OrderContext {
        order,
        take,
        limits,
        assets,
        maker,
        metadata,
    };
    if let Some(take) = &context.take {
        validate_take(&context, take)?;
    }
    Ok(context)
}
fn private_key(context: &OrderContext, raw: &str) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    if raw.len() != 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    let key = Zeroizing::new(crate::key32(raw)?);
    if purity_wire::private_key_id(&key).map_err(|_| invalid())?
        != context.metadata["recipient_key_id"]
    {
        return Err(invalid());
    }
    Ok(key)
}
fn candidate(
    context: &OrderContext,
    inner: &VerifiedEvent,
    now: u64,
) -> Result<Option<Value>, JsValue> {
    let payload = &inner.value()["payload"];
    if !matches!(inner.kind(), "TAKE" | "ACCEPT" | "REJECT")
        || payload["order_id"] != context.order.id()
    {
        return Ok(None);
    }
    let take = if inner.kind() == "TAKE" {
        if context.take.as_ref().is_some_and(|t| t.id() != inner.id()) {
            return Ok(None);
        }
        validate_take(context, inner)?;
        if integer(
            payload["constraints"]["latest_first_funding_utc"]
                .as_str()
                .ok_or_else(invalid)?,
        )? <= now
        {
            return Err(invalid());
        }
        inner
    } else {
        let take = context.take.as_ref().ok_or_else(invalid)?;
        if payload["take_id"] != take.id() {
            return Ok(None);
        }
        take
    };
    let mut result = json!({"disposition":"candidate","order_id":context.order.id(),"take_id":take.id(),
        "message_type":inner.kind(),"peer_pubkey":inner.author(),"inner_event_id":inner.id(),
        "inner_event_json":String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?).map_err(|_| invalid())?,
        "inventory_authorized":false,"funds_authorized":false,"secret_exposure_authorized":false});
    if inner.kind() == "ACCEPT" {
        let agreement = purity_swap::validate_signed_agreement(
            &context.order,
            take,
            inner,
            &context.limits.approved()?,
        )
        .map_err(|_| invalid())?;
        if integer(
            payload["reservation_deadline"]
                .as_str()
                .ok_or_else(invalid)?,
        )? <= now
        {
            return Err(invalid());
        }
        result["trade_id"] = agreement.validated().trade_id().into();
        result["agreement_id"] = agreement.validated().agreement_id().into();
        result["signed_context_json"] = json!({"order":context.order.value(),"take":take.value(),
            "accept":inner.value(),"asset_limits":context.assets,"now_utc":now.to_string()})
        .to_string()
        .into();
    } else if inner.kind() == "REJECT" {
        purity_order_protocol::validate_reject(&context.order, take, inner)
            .map_err(|_| invalid())?;
    }
    Ok(Some(result))
}

#[wasm_bindgen]
pub fn browser_order_mailbox(
    context_json: &str,
    key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let context = context(context_json, integer(now_utc)?)?;
    private_key(&context, key)?;
    Ok(context.metadata.to_string())
}

#[wasm_bindgen]
pub fn open_browser_order_message(
    context_json: &str,
    outer_json: &str,
    key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let context = context(context_json, now)?;
    let key = private_key(&context, key)?;
    let outer = event(outer_json, now)?;
    if outer.kind() != "PRIVATE"
        || (!context.metadata["peer_pubkey"].is_null()
            && outer.value()["author_pubkey"] != context.metadata["peer_pubkey"])
        || outer.value()["network_context"] != context.metadata["network_context"]
        || outer.value()["payload"]["recipient_key_id"] != context.metadata["recipient_key_id"]
    {
        return Err(invalid());
    }
    let inner = purity_wire::open_private(
        &outer,
        &key,
        context.metadata["recipient_mailbox"]
            .as_str()
            .ok_or_else(invalid)?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    // One mailbox carries both negotiation and active swap messages.
    if (!context.maker && inner.kind() == "TAKE") || (context.maker && inner.kind() != "TAKE") {
        return Ok(json!({"disposition":"unrelated","funds_authorized":false,
            "inventory_authorized":false,"secret_exposure_authorized":false})
        .to_string());
    }
    let mut result = candidate(&context, &inner, now)?.unwrap_or_else(|| {
        json!({"disposition":"unrelated",
        "funds_authorized":false,"inventory_authorized":false,"secret_exposure_authorized":false})
    });
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

pub(crate) fn checked_outbound(
    context_json: &str,
    inner_json: &str,
    now: u64,
) -> Result<(String, String), JsValue> {
    let context = context(context_json, now)?;
    let inner = event(inner_json, now)?;
    let take = context.take.as_ref().ok_or_else(invalid)?;
    if inner.author() != context.metadata["local_author_pubkey"]
        || (context.maker && !matches!(inner.kind(), "ACCEPT" | "REJECT"))
        || (!context.maker && (inner.kind() != "TAKE" || inner.value() != take.value()))
        || candidate(&context, &inner, now)?.is_none()
    {
        return Err(invalid());
    }
    Ok((
        format!("{}:{}", inner.id(), inner.kind()),
        if context.maker {
            take.value()
        } else {
            context.order.value()
        }
        .to_string(),
    ))
}

#[wasm_bindgen]
pub fn seal_browser_order_message(
    context_json: &str,
    inner_json: &str,
    signing_key: &str,
    randomness_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, recipient) = checked_outbound(context_json, inner_json, integer(now_utc)?)?;
    crate::seal_event(
        inner_json,
        &recipient,
        signing_key,
        randomness_json,
        now_utc,
    )
}

#[wasm_bindgen]
pub fn validate_browser_negotiation_attempt(
    context_json: &str,
    inner_json: &str,
    outer_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let (action, recipient) = checked_outbound(context_json, inner_json, now)?;
    let recipient: Value = decode(&recipient)?;
    let inner: Value = decode(inner_json)?;
    let outer = event(outer_json, now)?;
    let p = &outer.value()["payload"];
    if outer.kind() != "PRIVATE"
        || outer.value()["author_pubkey"] != inner["author_pubkey"]
        || outer.value()["network_context"] != inner["network_context"]
        || outer.value()["created_at"] != inner["created_at"]
        || outer.value()["expires_at"] != inner["expires_at"]
        || p["recipient_mailbox"] != recipient["payload"]["contact"]["recipient_mailbox"]
        || p["recipient_key_id"] != recipient["payload"]["contact"]["recipient_key_id"]
    {
        return Err(invalid());
    }
    Ok(
        json!({"action_id":action,"event_id":outer.id(),"request_id":outer.value()["nonce"],
        "funds_authorized":false,"secret_exposure_authorized":false})
        .to_string(),
    )
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplySource {
    relay_url: String,
    subscription_id: String,
    cursor: String,
}
pub(super) fn validate_private_relay_endpoint(url: &str) -> Result<(), JsValue> {
    let authority = url
        .split_once("://")
        .ok_or_else(invalid)?
        .1
        .split('/')
        .next()
        .ok_or_else(invalid)?;
    if url.len() > 1024
        || !url.bytes().all(|b| (0x21..=0x7e).contains(&b))
        || url.bytes().any(|b| matches!(b, b'@' | b'?' | b'#' | b'\\'))
        || authority.is_empty()
        || !authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b':' | b'-' | b'[' | b']'))
        || !(url.starts_with("wss://")
            || url.starts_with("ws://")
                && ["127.0.0.1", "localhost", "[::1]"].iter().any(|host| {
                    authority == *host
                        || authority.strip_prefix(host).is_some_and(|p| {
                            p.strip_prefix(':').is_some_and(|port| {
                                !port.is_empty()
                                    && port.bytes().all(|b| b.is_ascii_digit())
                                    && port.parse::<u16>().is_ok_and(|n| n > 0)
                            })
                        })
                }))
    {
        return Err(invalid());
    }
    Ok(())
}
impl ReplySource {
    fn validate(&self) -> Result<(), JsValue> {
        validate_private_relay_endpoint(&self.relay_url)?;
        if self.subscription_id.is_empty()
            || self.subscription_id.len() > 64
            || !self
                .subscription_id
                .bytes()
                .all(|b| (0x21..=0x7e).contains(&b))
        {
            return Err(invalid());
        }
        let (epoch, sequence) = self.cursor.split_once(':').ok_or_else(invalid)?;
        if epoch.len() > 39
            || epoch.is_empty()
            || !epoch.bytes().all(|b| b.is_ascii_digit())
            || epoch.len() > 1 && epoch.starts_with('0')
            || epoch.parse::<u128>().is_err()
        {
            return Err(invalid());
        }
        integer(sequence)?;
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IntentReply {
    inner_event_id: String,
    inner_event_json: String,
    outer_event_json: String,
    received_at_utc: String,
    source: ReplySource,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TakerIntent {
    format: String,
    order_id: String,
    take_id: String,
    taker_pubkey: String,
    context_json: String,
    private_material_json: String,
    created_at_utc: String,
    replies: Vec<IntentReply>,
    conflicted: bool,
}
fn taker_context(raw: &str, material: &str, now: u64) -> Result<OrderContext, JsValue> {
    let context = context(raw, now)?;
    let take = context.take.as_ref().ok_or_else(invalid)?;
    if context.maker {
        return Err(invalid());
    }
    let value: Value = decode(material)?;
    let map = value.as_object().ok_or_else(invalid)?;
    if context.order.value()["payload"]["initiator_party"] == "taker" {
        let raw = value["secret_hex"].as_str().ok_or_else(invalid)?;
        if map.len() != 1
            || raw.len() != 64
            || !raw
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
        let secret = Zeroizing::new(crate::key32(raw)?);
        if sha256::Hash::hash(secret.as_slice()).to_string()
            != take.value()["payload"]["secret_hash"]
        {
            return Err(invalid());
        }
    } else if !map.is_empty() {
        return Err(invalid());
    }
    Ok(context)
}
fn reply_candidate(
    context: &OrderContext,
    reply: &IntentReply,
    now: u64,
) -> Result<Value, JsValue> {
    reply.source.validate()?;
    let inner = event(&reply.inner_event_json, now)?;
    let outer = event(&reply.outer_event_json, now)?;
    if !matches!(inner.kind(), "ACCEPT" | "REJECT")
        || inner.id() != reply.inner_event_id
        || outer.kind() != "PRIVATE"
        || outer.author() != inner.author()
        || inner.author() != context.order.author()
        || outer.value()["payload"]["recipient_key_id"] != context.metadata["recipient_key_id"]
        || outer.value()["payload"]["recipient_mailbox"] != context.metadata["recipient_mailbox"]
        || outer.value()["network_context"] != context.metadata["network_context"]
        || outer.value()["created_at"] != inner.value()["created_at"]
        || outer.value()["expires_at"] != inner.value()["expires_at"]
        || String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?
            != reply.inner_event_json
    {
        return Err(invalid());
    }
    let mut result = candidate(context, &inner, now)?.ok_or_else(invalid)?;
    result["outer_event_id"] = outer.id().into();
    Ok(result)
}
fn replay_intent(raw: &str, now: u64) -> Result<TakerIntent, JsValue> {
    if raw.len() > 524288 {
        return Err(invalid());
    }
    let intent: TakerIntent = serde_json::from_str(raw).map_err(|_| invalid())?;
    let created = integer(&intent.created_at_utc)?;
    let context = taker_context(&intent.context_json, &intent.private_material_json, created)?;
    let take = context.take.as_ref().ok_or_else(invalid)?;
    if intent.format != "purity-browser-taker-intent-v1"
        || created > now
        || intent.order_id != context.order.id()
        || intent.take_id != take.id()
        || intent.taker_pubkey != take.author()
        || intent.replies.len() > 16
        || intent.conflicted != (intent.replies.len() > 1)
        || candidate(&context, take, created)?.is_none()
    {
        return Err(invalid());
    }
    let mut ids = BTreeSet::new();
    let mut last = created;
    for reply in &intent.replies {
        let at = integer(&reply.received_at_utc)?;
        if at < last || at > now || !ids.insert(&reply.inner_event_id) {
            return Err(invalid());
        }
        let context = taker_context(&intent.context_json, &intent.private_material_json, at)?;
        reply_candidate(&context, reply, at)?;
        last = at;
    }
    Ok(intent)
}
fn encode_intent(intent: &TakerIntent) -> Result<String, JsValue> {
    let raw = serde_json::to_string(intent).map_err(|_| invalid())?;
    if raw.len() > 524288 {
        return Err(invalid());
    }
    Ok(raw)
}

#[wasm_bindgen]
pub fn create_browser_taker_intent(
    context_json: &str,
    private_material_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let context = taker_context(context_json, private_material_json, now)?;
    let take = context.take.as_ref().ok_or_else(invalid)?;
    if candidate(&context, take, now)?.is_none() {
        return Err(invalid());
    }
    encode_intent(&TakerIntent {
        format: "purity-browser-taker-intent-v1".into(),
        order_id: context.order.id().into(),
        take_id: take.id().into(),
        taker_pubkey: take.author().into(),
        context_json: context_json.into(),
        private_material_json: private_material_json.into(),
        created_at_utc: now_utc.into(),
        replies: Vec::new(),
        conflicted: false,
    })
}

#[wasm_bindgen]
pub fn validate_browser_taker_intent(raw: &str, now_utc: &str) -> Result<String, JsValue> {
    encode_intent(&replay_intent(raw, integer(now_utc)?)?)
}

#[wasm_bindgen]
pub fn check_browser_taker_intent_current(raw: &str, now_utc: &str) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let intent = replay_intent(raw, now)?;
    let context = taker_context(&intent.context_json, &intent.private_material_json, now)?;
    let take = context.take.as_ref().ok_or_else(invalid)?;
    if !intent.replies.is_empty() || candidate(&context, take, now)?.is_none() {
        return Err(invalid());
    }
    let value: Value = decode(&intent.context_json)?;
    Ok(json!({"format":"purity-browser-pending-take-v1","order_id":intent.order_id,"take_id":intent.take_id,
        "context_json":intent.context_json,"take_json":value["take_json"],"action_id":format!("{}:TAKE",take.id()),
        "transport_authorized":false,"funds_authorized":false,"secret_exposure_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn prepare_browser_taker_reply(
    raw: &str,
    outer_json: &str,
    key: &str,
    source_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let mut intent = replay_intent(raw, now)?;
    let source: ReplySource = decode(source_json)?;
    source.validate()?;
    let opened: Value = serde_json::from_str(&open_browser_order_message(
        &intent.context_json,
        outer_json,
        key,
        now_utc,
    )?)
    .map_err(|_| invalid())?;
    if opened["disposition"] != "candidate"
        || !matches!(opened["message_type"].as_str(), Some("ACCEPT" | "REJECT"))
    {
        return Err(invalid());
    }
    if let Some(old) = intent
        .replies
        .iter()
        .find(|r| r.inner_event_id == opened["inner_event_id"])
    {
        let at = integer(&old.received_at_utc)?;
        let context = taker_context(&intent.context_json, &intent.private_material_json, at)?;
        return Ok(json!({"intent_json":encode_intent(&intent)?,"candidate":reply_candidate(&context,old,at)?,"duplicate":true,"conflicted":intent.conflicted,"funds_authorized":false}).to_string());
    }
    if intent.replies.len() >= 16 {
        return Err(invalid());
    }
    intent.replies.push(IntentReply {
        inner_event_id: opened["inner_event_id"]
            .as_str()
            .ok_or_else(invalid)?
            .into(),
        inner_event_json: opened["inner_event_json"]
            .as_str()
            .ok_or_else(invalid)?
            .into(),
        outer_event_json: outer_json.into(),
        source,
        received_at_utc: now_utc.into(),
    });
    intent.conflicted = intent.replies.len() > 1;
    Ok(json!({"intent_json":encode_intent(&intent)?,"candidate":opened,"duplicate":false,"conflicted":intent.conflicted,"funds_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn check_browser_taker_reply_current(raw: &str, now_utc: &str) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let intent = replay_intent(raw, now)?;
    if intent.replies.len() != 1 {
        return Err(invalid());
    }
    let context = taker_context(&intent.context_json, &intent.private_material_json, now)?;
    let candidate = reply_candidate(&context, &intent.replies[0], now)?;
    if candidate["message_type"] != "ACCEPT" {
        return Err(invalid());
    }
    Ok(json!({"candidate":candidate,"conflicted":false,"funds_authorized":false,"secret_exposure_authorized":false}).to_string())
}
