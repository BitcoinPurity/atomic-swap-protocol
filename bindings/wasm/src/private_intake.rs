use crate::transactions::{decode, Context};
use purity_swap::{Role, SignedAgreement};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid private mailbox evidence")
}
pub(super) struct PeerContext {
    agreement: SignedAgreement,
    pub(super) metadata: Value,
    key: Zeroizing<[u8; 32]>,
    peer_role: Role,
}
fn peer_context(raw: &str, actor: &str, private_key: &str) -> Result<PeerContext, JsValue> {
    peer_context_with_agreements(raw, actor, private_key, None)
}
fn peer_context_with_agreements(
    raw: &str,
    actor: &str,
    private_key: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<PeerContext, JsValue> {
    let context: Context = decode(raw)?;
    let agreement = context.agreement_with(agreements)?;
    let value = purity_wire::parse_strict(raw.as_bytes()).map_err(|_| invalid())?;
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == actor;
    let taker = terms["taker_pubkey"] == actor;
    if maker == taker
        || private_key.len() != 64
        || !private_key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    let key = Zeroizing::new(crate::key32(private_key)?);
    let own = &value[if maker { "order" } else { "take" }];
    let contact = &own["payload"]["contact"];
    if purity_wire::private_key_id(&key).map_err(|_| invalid())? != contact["recipient_key_id"] {
        return Err(invalid());
    }
    let initiator = (terms["initiator_party"] == "maker") == maker;
    let metadata = json!({"format":"purity-browser-mailbox-v1","trade_id":agreement.validated().trade_id(),
        "agreement_id":agreement.validated().agreement_id(),"local_author_pubkey":actor,
        "peer_pubkey":terms[if maker {"taker_pubkey"} else {"maker_pubkey"}],
        "recipient_mailbox":contact["recipient_mailbox"],"recipient_key_id":contact["recipient_key_id"],
        "network_context":own["network_context"],"local_role":if initiator {"Initiator"} else {"Participant"}});
    Ok(PeerContext {
        agreement,
        metadata,
        key,
        peer_role: if initiator {
            Role::Participant
        } else {
            Role::Initiator
        },
    })
}

#[wasm_bindgen]
pub fn browser_swap_mailbox(
    context_json: &str,
    local_author: &str,
    private_key: &str,
) -> Result<String, JsValue> {
    Ok(peer_context(context_json, local_author, private_key)?
        .metadata
        .to_string())
}

pub(super) fn opened_peer(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<(PeerContext, VerifiedEvent, VerifiedEvent), JsValue> {
    opened_peer_with_agreements(
        context_json,
        local_author,
        outer_json,
        private_key,
        now_utc,
        None,
    )
}

pub(super) fn opened_peer_with_agreements(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<(PeerContext, VerifiedEvent, VerifiedEvent), JsValue> {
    let pinned = peer_context_with_agreements(context_json, local_author, private_key, agreements)?;
    let now = crate::swap::integer(now_utc)?;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let outer = verify(outer_json.as_bytes(), time).map_err(|_| invalid())?;
    if outer.kind() != "PRIVATE"
        || outer.value()["author_pubkey"] != pinned.metadata["peer_pubkey"]
        || outer.value()["network_context"] != pinned.metadata["network_context"]
        || outer.value()["payload"]["recipient_key_id"] != pinned.metadata["recipient_key_id"]
    {
        return Err(invalid());
    }
    let mailbox = pinned.metadata["recipient_mailbox"]
        .as_str()
        .ok_or_else(invalid)?;
    let inner =
        purity_wire::open_private(&outer, &pinned.key, mailbox, time).map_err(|_| invalid())?;
    Ok((pinned, outer, inner))
}

#[wasm_bindgen]
pub fn browser_swap_private_disposition(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let pinned = peer_context(context_json, local_author, private_key)?;
    let outer = verify(
        outer_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    if outer.kind() == "PRIVATE"
        && outer.value()["author_pubkey"] == pinned.metadata["peer_pubkey"]
        && outer.value()["payload"]["recipient_mailbox"] == pinned.metadata["recipient_mailbox"]
        && outer.value()["payload"]["recipient_key_id"] == pinned.metadata["recipient_key_id"]
        && outer.value()["network_context"] != pinned.metadata["network_context"]
    {
        return Ok(json!({"disposition":"unrelated","message_type":"PRIVATE","funds_authorized":false,"secret_exposure_authorized":false}).to_string());
    }
    let (_, _, inner) = opened_peer(context_json, local_author, outer_json, private_key, now_utc)?;
    let context: Value = decode(context_json)?;
    let maker = context["order"]["author_pubkey"] == local_author;
    let unrelated = (maker && inner.kind() == "TAKE")
        || (!maker
            && matches!(inner.kind(), "ACCEPT" | "REJECT")
            && (inner.value()["payload"]["order_id"] != context["order"]["event_id"]
                || inner.value()["payload"]["take_id"] != context["take"]["event_id"]
                || inner.kind() == "ACCEPT" && inner.id() == context["accept"]["event_id"]));
    let unrelated = unrelated
        || (matches!(
            inner.kind(),
            "FUNDING_NOTICE" | "ABORT" | "ABORT_ACK" | "RECEIPT_PROPOSE"
        ) && inner.value()["payload"]["trade_id"] != context["accept"]["payload"]["trade_id"]
            && inner.value()["payload"]["agreement_id"]
                != context["accept"]["payload"]["agreement_id"]);
    Ok(
        json!({"disposition":if unrelated {"unrelated"} else {"candidate"},"message_type":inner.kind(),
        "funds_authorized":false,"secret_exposure_authorized":false})
        .to_string(),
    )
}

#[wasm_bindgen]
pub fn open_browser_peer_ready(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    open_browser_peer_ready_with_agreements(
        context_json,
        local_author,
        outer_json,
        private_key,
        now_utc,
        None,
    )
}
pub(super) fn open_browser_peer_ready_with_agreements(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let (pinned, outer, inner) = opened_peer_with_agreements(
        context_json,
        local_author,
        outer_json,
        private_key,
        now_utc,
        agreements,
    )?;
    let now = crate::swap::integer(now_utc)?;
    pinned
        .agreement
        .validate_ready(&inner, pinned.peer_role, now)
        .map_err(|_| invalid())?;
    let inner_json =
        String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    let mut result = pinned.metadata;
    result["format"] = "purity-browser-peer-ready-v1".into();
    result["outer_event_id"] = outer.id().into();
    result["inner_event_id"] = inner.id().into();
    result["inner_event_json"] = inner_json.into();
    result["funds_authorized"] = false.into();
    result["secret_exposure_authorized"] = false.into();
    Ok(result.to_string())
}

pub(super) fn funding_notice_with_agreements(
    context_json: &str,
    local_author: &str,
    inner: &VerifiedEvent,
    now_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<Value, JsValue> {
    let mut context: Context = decode(context_json)?;
    context.now_utc = now_utc.into();
    let agreement = context.agreement_with(agreements)?;
    let terms = agreement.validated().terms();
    if inner.kind() != "FUNDING_NOTICE"
        || !(terms["maker_pubkey"] == local_author || terms["taker_pubkey"] == local_author)
    {
        return Err(invalid());
    }
    let payload = &inner.value()["payload"];
    let leg = payload["leg"].as_str().ok_or_else(invalid)?;
    let point = bitcoin::OutPoint {
        txid: payload["txid"]
            .as_str()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?,
        vout: purity_wire::uint(&payload["vout"])
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?,
    };
    crate::risk::notice_binding(&context, &agreement, inner.value(), leg, point)?;
    let raw = String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())?;
    Ok(
        json!({"format":"purity-browser-funding-notice-v1","trade_id":agreement.validated().trade_id(),
        "agreement_id":agreement.validated().agreement_id(),"local_author_pubkey":local_author,
        "sender_pubkey":inner.author(),"leg":leg,"txid":point.txid.to_string(),"vout":point.vout.to_string(),
        "amount":payload["amount"],"script_hash":payload["script_hash"],"inner_event_id":inner.id(),
        "inner_event_json":raw,"funds_authorized":false,"secret_exposure_authorized":false}),
    )
}

#[wasm_bindgen]
pub fn validate_browser_funding_notice(
    context_json: &str,
    local_author: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    validate_browser_funding_notice_with_agreements(
        context_json,
        local_author,
        inner_json,
        now_utc,
        None,
    )
}
pub(super) fn validate_browser_funding_notice_with_agreements(
    context_json: &str,
    local_author: &str,
    inner_json: &str,
    now_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(
        funding_notice_with_agreements(context_json, local_author, &inner, now_utc, agreements)?
            .to_string(),
    )
}

#[wasm_bindgen]
pub fn open_browser_peer_funding_notice(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    open_browser_peer_funding_notice_with_agreements(
        context_json,
        local_author,
        outer_json,
        private_key,
        now_utc,
        None,
    )
}
pub(super) fn open_browser_peer_funding_notice_with_agreements(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<String, JsValue> {
    let (_, outer, inner) = opened_peer_with_agreements(
        context_json,
        local_author,
        outer_json,
        private_key,
        now_utc,
        agreements,
    )?;
    let mut result =
        funding_notice_with_agreements(context_json, local_author, &inner, now_utc, agreements)?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

fn peer_abort(
    context_json: &str,
    local_author: &str,
    inner: &VerifiedEvent,
) -> Result<Value, JsValue> {
    let context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    let value = purity_wire::parse_strict(context_json.as_bytes()).map_err(|_| invalid())?;
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == local_author;
    let taker = terms["taker_pubkey"] == local_author;
    let peer = &terms[if maker {
        "taker_pubkey"
    } else {
        "maker_pubkey"
    }];
    let own = &value[if maker { "order" } else { "take" }];
    if maker == taker
        || inner.kind() != "ABORT"
        || inner.value()["author_pubkey"] != *peer
        || inner.value()["network_context"] != own["network_context"]
        || inner.value()["payload"]["trade_id"] != agreement.validated().trade_id()
        || inner.value()["payload"]["agreement_id"] != agreement.validated().agreement_id()
    {
        return Err(invalid());
    }
    let inner_json =
        String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    Ok(
        json!({"format":"purity-browser-peer-abort-v1","trade_id":agreement.validated().trade_id(),
        "agreement_id":agreement.validated().agreement_id(),"local_author_pubkey":local_author,"peer_pubkey":peer,
        "local_role":if (terms["initiator_party"] == "maker") == maker {"Initiator"} else {"Participant"},
        "inner_event_id":inner.id(),"inner_event_json":inner_json,"funds_authorized":false,"secret_exposure_authorized":false}),
    )
}

fn local_terminal_control(
    context_json: &str,
    local_author: &str,
    ready_json: &str,
    inner_json: &str,
    now_utc: &str,
    kind: &str,
    before_ready: bool,
) -> Result<(VerifiedEvent, Value), JsValue> {
    let context: Context = decode(context_json)?;
    let agreement = context.agreement()?;
    let source: Value = decode(context_json)?;
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == local_author;
    let taker = terms["taker_pubkey"] == local_author;
    let role = if (terms["initiator_party"] == "maker") == maker {
        Role::Initiator
    } else {
        Role::Participant
    };
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let created = purity_wire::uint(&inner.value()["created_at"]).map_err(|_| invalid())?;
    let expires = purity_wire::uint(&inner.value()["expires_at"]).map_err(|_| invalid())?;
    let ready_at = if before_ready {
        if !matches!(kind, "ABORT" | "ABORT_ACK")
            || !ready_json.is_empty()
            || (kind == "ABORT"
                && (inner.value()["payload"]["phase"] != "NEGOTIATED"
                    || inner.value()["payload"]["known_transactions"] != json!([])))
        {
            return Err(invalid());
        }
        0
    } else {
        let ready_value: Value = decode(ready_json)?;
        let ready_at = purity_wire::uint(&ready_value["created_at"]).map_err(|_| invalid())?;
        let ready = verify(
            ready_json.as_bytes(),
            VerifyTime {
                now: ready_at,
                future_tolerance: 0,
            },
        )
        .map_err(|_| invalid())?;
        agreement
            .validate_ready(&ready, role, ready_at)
            .map_err(|_| invalid())?;
        ready_at
    };
    if maker == taker
        || inner.kind() != kind
        || inner.author() != local_author
        || inner.value()["network_context"] != source["order"]["network_context"]
        || inner.value()["payload"]["trade_id"] != agreement.validated().trade_id()
        || inner.value()["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || created < ready_at
        || created < purity_wire::uint(&source["accept"]["created_at"]).map_err(|_| invalid())?
        || !expires
            .checked_sub(created)
            .is_some_and(|lifetime| (1..=3600).contains(&lifetime))
    {
        return Err(invalid());
    }
    let canonical =
        String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    let result = json!({"format":if before_ready {if kind == "ABORT" {"purity-browser-local-pre-ready-abort-v1"} else {"purity-browser-local-pre-ready-abort-ack-v1"}} else if kind == "ABORT" {"purity-browser-local-abort-v1"} else {"purity-browser-local-abort-ack-v1"},
        "trade_id":agreement.validated().trade_id(),"agreement_id":agreement.validated().agreement_id(),
        "local_author_pubkey":local_author,"local_role":if role == Role::Initiator {"Initiator"} else {"Participant"},
        "inner_event_id":inner.id(),"inner_event_json":canonical,"funds_authorized":false,"secret_exposure_authorized":false});
    Ok((inner, result))
}

#[wasm_bindgen]
pub fn validate_browser_pre_ready_abort(
    context_json: &str,
    local_author: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, result) = local_terminal_control(
        context_json,
        local_author,
        "",
        inner_json,
        now_utc,
        "ABORT",
        true,
    )?;
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn validate_browser_local_abort(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, result) = local_terminal_control(
        context_json,
        local_author,
        own_ready_json,
        inner_json,
        now_utc,
        "ABORT",
        false,
    )?;
    Ok(result.to_string())
}

fn local_abort_ack(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    saved_peer_abort_json: &str,
    inner_json: &str,
    now_utc: &str,
    before_ready: bool,
) -> Result<String, JsValue> {
    let (inner, mut result) = local_terminal_control(
        context_json,
        local_author,
        own_ready_json,
        inner_json,
        now_utc,
        "ABORT_ACK",
        before_ready,
    )?;
    let peer_value: Value = decode(saved_peer_abort_json)?;
    let peer_at = purity_wire::uint(&peer_value["created_at"]).map_err(|_| invalid())?;
    let source: Value = decode(context_json)?;
    let accepted_at = purity_wire::uint(&source["accept"]["created_at"]).map_err(|_| invalid())?;
    let peer = verify(
        saved_peer_abort_json.as_bytes(),
        VerifyTime {
            now: peer_at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    if before_ready {
        pre_ready_peer_abort(context_json, local_author, &peer)?;
    } else {
        peer_abort(context_json, local_author, &peer)?;
    }
    if inner.value()["payload"]["abort_id"] != peer.id()
        || peer_at < accepted_at
        || peer_at > purity_wire::uint(&inner.value()["created_at"]).map_err(|_| invalid())?
        || !inner.value()["payload"]["stopped_actions"]
            .as_array()
            .is_some_and(|a| a.is_empty())
    {
        return Err(invalid());
    }
    result["abort_id"] = peer.id().into();
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn validate_browser_local_abort_ack(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    saved_peer_abort_json: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    local_abort_ack(
        context_json,
        local_author,
        own_ready_json,
        saved_peer_abort_json,
        inner_json,
        now_utc,
        false,
    )
}

#[wasm_bindgen]
pub fn validate_browser_pre_ready_local_abort_ack(
    context_json: &str,
    local_author: &str,
    saved_peer_abort_json: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    local_abort_ack(
        context_json,
        local_author,
        "",
        saved_peer_abort_json,
        inner_json,
        now_utc,
        true,
    )
}

fn pre_ready_peer_abort(
    context_json: &str,
    local_author: &str,
    inner: &VerifiedEvent,
) -> Result<Value, JsValue> {
    let mut result = peer_abort(context_json, local_author, inner)?;
    let raw = result["inner_event_json"].as_str().ok_or_else(invalid)?;
    let created = purity_wire::uint(&inner.value()["created_at"]).map_err(|_| invalid())?;
    local_terminal_control(
        context_json,
        inner.author(),
        "",
        raw,
        &created.to_string(),
        "ABORT",
        true,
    )?;
    result["format"] = "purity-browser-pre-ready-peer-abort-v1".into();
    Ok(result)
}

#[wasm_bindgen]
pub fn validate_browser_pre_ready_peer_abort(
    context_json: &str,
    local_author: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(pre_ready_peer_abort(context_json, local_author, &inner)?.to_string())
}

#[wasm_bindgen]
pub fn open_browser_pre_ready_peer_abort(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, outer, inner) =
        opened_peer(context_json, local_author, outer_json, private_key, now_utc)?;
    let mut result = pre_ready_peer_abort(context_json, local_author, &inner)?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

fn peer_abort_ack(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    local_abort_json: &str,
    inner: &VerifiedEvent,
    before_ready: bool,
) -> Result<Value, JsValue> {
    let source: Value = decode(context_json)?;
    let original: Value = decode(local_abort_json)?;
    let created = purity_wire::uint(&original["created_at"]).map_err(|_| invalid())?;
    let (abort, mut result) = local_terminal_control(
        context_json,
        local_author,
        own_ready_json,
        local_abort_json,
        &created.to_string(),
        "ABORT",
        before_ready,
    )?;
    let peer = &source[if source["order"]["author_pubkey"] == local_author {
        "take"
    } else {
        "order"
    }]["author_pubkey"];
    if inner.kind() != "ABORT_ACK"
        || inner.value()["author_pubkey"] != *peer
        || inner.value()["network_context"] != source["order"]["network_context"]
        || inner.value()["payload"]["trade_id"] != result["trade_id"]
        || inner.value()["payload"]["agreement_id"] != result["agreement_id"]
        || inner.value()["payload"]["abort_id"] != abort.id()
        || purity_wire::uint(&inner.value()["created_at"]).map_err(|_| invalid())? < created
    {
        return Err(invalid());
    }
    result["format"] = if before_ready {
        "purity-browser-pre-ready-peer-abort-ack-v1"
    } else {
        "purity-browser-peer-abort-ack-v1"
    }
    .into();
    result["peer_pubkey"] = peer.clone();
    result["abort_id"] = abort.id().into();
    result["inner_event_id"] = inner.id().into();
    result["inner_event_json"] =
        String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?
            .into();
    Ok(result)
}

#[wasm_bindgen]
pub fn validate_browser_peer_abort_ack(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    local_abort_json: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(peer_abort_ack(
        context_json,
        local_author,
        own_ready_json,
        local_abort_json,
        &inner,
        false,
    )?
    .to_string())
}

#[wasm_bindgen]
pub fn open_browser_peer_abort_ack(
    context_json: &str,
    local_author: &str,
    own_ready_json: &str,
    local_abort_json: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, outer, inner) =
        opened_peer(context_json, local_author, outer_json, private_key, now_utc)?;
    let mut result = peer_abort_ack(
        context_json,
        local_author,
        own_ready_json,
        local_abort_json,
        &inner,
        false,
    )?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn validate_browser_pre_ready_peer_abort_ack(
    context_json: &str,
    local_author: &str,
    local_abort_json: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(peer_abort_ack(
        context_json,
        local_author,
        "",
        local_abort_json,
        &inner,
        true,
    )?
    .to_string())
}

#[wasm_bindgen]
pub fn open_browser_pre_ready_peer_abort_ack(
    context_json: &str,
    local_author: &str,
    local_abort_json: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, outer, inner) =
        opened_peer(context_json, local_author, outer_json, private_key, now_utc)?;
    let mut result = peer_abort_ack(
        context_json,
        local_author,
        "",
        local_abort_json,
        &inner,
        true,
    )?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn validate_browser_peer_abort(
    context_json: &str,
    local_author: &str,
    inner_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let inner = verify(
        inner_json.as_bytes(),
        VerifyTime {
            now: crate::swap::integer(now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    Ok(peer_abort(context_json, local_author, &inner)?.to_string())
}

#[wasm_bindgen]
pub fn open_browser_peer_abort(
    context_json: &str,
    local_author: &str,
    outer_json: &str,
    private_key: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let (_, outer, inner) =
        opened_peer(context_json, local_author, outer_json, private_key, now_utc)?;
    let mut result = peer_abort(context_json, local_author, &inner)?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    #[serde(rename = "type")]
    kind: String,
    request_id: String,
    subscription_id: Option<String>,
    boundary_cursor: Option<String>,
    cursor: Option<String>,
    event: Option<Box<RawValue>>,
    code: Option<String>,
}
fn bounded_ascii(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.bytes().all(|b| (0x21..=0x7e).contains(&b))
}
#[wasm_bindgen]
pub fn validate_private_mailbox_frame(raw: &str, now_utc: &str) -> Result<String, JsValue> {
    validate_mailbox_frame(raw, now_utc, "PRIVATE", "outer_event_json")
}
pub(super) fn validate_mailbox_frame(
    raw: &str,
    now_utc: &str,
    event_kind: &str,
    event_field: &str,
) -> Result<String, JsValue> {
    let now = crate::swap::integer(now_utc)?;
    if raw.len() > 65536 {
        return Err(invalid());
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
    if value["type"] == "WELCOME" {
        return crate::validate_relay_control(raw);
    }
    let frame: Frame = serde_json::from_str(raw).map_err(|_| invalid())?;
    if !bounded_ascii(&frame.request_id, 64) {
        return Err(invalid());
    }
    let names: &[&str] = match frame.kind.as_str() {
        "SNAPSHOT_BEGIN" | "SNAPSHOT_END" => {
            &["type", "request_id", "subscription_id", "boundary_cursor"]
        }
        "EVENT" | "SNAPSHOT_EVENT" => &["type", "request_id", "subscription_id", "cursor", "event"],
        "ERROR" => &["type", "request_id", "code"],
        _ => return Err(invalid()),
    };
    if !value
        .as_object()
        .is_some_and(|o| o.len() == names.len() && names.iter().all(|name| o.contains_key(*name)))
    {
        return Err(invalid());
    }
    if frame.kind == "ERROR" {
        if !frame.code.as_deref().is_some_and(|s| bounded_ascii(s, 64)) {
            return Err(invalid());
        }
        return Ok(value.to_string());
    }
    if !frame
        .subscription_id
        .as_deref()
        .is_some_and(|s| bounded_ascii(s, 64))
    {
        return Err(invalid());
    }
    if let Some(cursor) = frame.boundary_cursor {
        if !bounded_ascii(&cursor, 128) {
            return Err(invalid());
        }
        return Ok(value.to_string());
    }
    if !frame
        .cursor
        .as_deref()
        .is_some_and(|s| bounded_ascii(s, 128))
    {
        return Err(invalid());
    }
    let event_raw = frame.event.ok_or_else(invalid)?;
    let event = verify(
        event_raw.get().as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    if event.kind() != event_kind {
        return Err(invalid());
    }
    let mut result = json!({"type":frame.kind,"request_id":frame.request_id,"subscription_id":frame.subscription_id,"cursor":frame.cursor});
    result[event_field] = json!(event_raw.get());
    Ok(result.to_string())
}
